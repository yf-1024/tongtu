import type { Vec2 } from '../core/math/types';
import { DOOR_SNAP, DoorPlanner, doorWarnings, failedChecks, type PlacedDoor } from '../core/parcels/doors';
import type { DoorKind, Parcel, ParcelMarkerId } from '../core/parcels/types';
import type { DoorMark } from '../render/ParcelOverlay';
import type { EditorContext, LabelLine } from './EditorContext';

// 区划工具里拖地块的门（docs/design/zoning.md"门"）：指着门按住拖，门沿地块临路红线走，松开提交；
// 离路口不够远只提示不拒绝。断头路成的门随路走，不能拖。

const DOOR_NAMES: Readonly<Record<DoorKind, string>> = { vehicle: '车行门', pedestrian: '人行门' };

interface DoorRef {
  readonly marker: ParcelMarkerId;
  readonly parcel: Parcel;
  /** DoorPlanner.of(parcel).doors 里的下标。 */
  readonly index: number;
  readonly kind: DoorKind;
  readonly door: PlacedDoor;
}

export class DoorDrag {
  /** 光标指着的门。 */
  hover: DoorRef | null = null;
  /** 正在拖的门和拖到的位置（落不上红线时为 null）。 */
  private drag: { ref: DoorRef; placed: PlacedDoor | null; at: Vec2 } | null = null;
  private revision = -1;
  private doors: DoorRef[] = [];

  constructor(private readonly editor: EditorContext) {}

  get dragging(): boolean {
    return this.drag !== null;
  }

  /** 全部可拖的门（路网变了才重算）。 */
  all(): readonly DoorRef[] {
    if (this.revision !== this.editor.revision) {
      this.revision = this.editor.revision;
      this.doors = [];
      for (const d of new DoorPlanner(this.editor.parcels, this.editor.geometry).all()) {
        d.doors.forEach((door, index) => {
          if (door.kind !== 'road') this.doors.push({ marker: d.marker.id, parcel: d.parcel, index, kind: door.kind, door });
        });
      }
    }
    return this.doors;
  }

  /** 更新指着的门：p 周围 radius 以内最近的门。 */
  pointAt(p: Vec2 | null, radius: number): void {
    if (this.drag) return;
    let best: { ref: DoorRef; d: number } | null = null;
    if (p) {
      for (const ref of this.all()) {
        const d = Math.hypot(ref.door.point.x - p.x, ref.door.point.y - p.y);
        if (d <= radius && (!best || d < best.d)) best = { ref, d };
      }
    }
    this.hover = best?.ref ?? null;
  }

  /** 指着门时开始拖并返回 true。 */
  start(): boolean {
    if (!this.hover) return false;
    this.drag = { ref: this.hover, placed: this.hover.door, at: this.hover.door.point };
    return true;
  }

  move(p: Vec2): void {
    if (!this.drag) return;
    const planner = new DoorPlanner(this.editor.parcels, this.editor.geometry);
    this.drag.placed = planner.place(this.drag.ref.parcel, this.drag.ref.kind, p, DOOR_SNAP);
    this.drag.at = p;
  }

  /** 松开：落得上就提交，警告用通知提示。 */
  finish(): void {
    const drag = this.drag;
    this.drag = null;
    if (!drag) return;
    const { ref, placed } = drag;
    if (!placed || (placed.point.x === ref.door.point.x && placed.point.y === ref.door.point.y)) return;
    const r = this.editor.actions.moveParcelDoor(ref.marker, ref.index, placed.point, `拖${DOOR_NAMES[ref.kind]}`);
    if (!r.ok) this.editor.notify(r.errors.join('；'), 'error');
    else if (r.warnings.length > 0) this.editor.notify(r.warnings.join('；'), 'warn');
  }

  /** 拖到一半时放弃，返回 true；没在拖返回 false。 */
  cancel(): boolean {
    if (!this.drag) return false;
    this.drag = null;
    return true;
  }

  /** 画在图上的门点：正在拖的门画在拖到的位置。 */
  marks(): DoorMark[] {
    const out: DoorMark[] = [];
    for (const ref of this.all()) {
      const dragged = this.drag?.ref === ref;
      const door = dragged ? this.drag!.placed : ref.door;
      if (!door) continue;
      out.push({ point: door.point, kind: ref.kind, ok: failedChecks(door).length === 0, active: dragged || this.hover === ref });
    }
    return out;
  }

  /** 光标旁的说明：门的种类、所临道路和离路口的距离；拖到红线以外时说明落不上。 */
  label(): LabelLine[] {
    const ref = this.drag?.ref ?? this.hover;
    if (!ref) return [];
    const door = this.drag ? this.drag.placed : ref.door;
    const name = DOOR_NAMES[ref.kind];
    if (!door) {
      return [{ text: ref.kind === 'vehicle' ? '车行门要开在临支路或次干路的红线上' : '人行门要开在临路的红线上', tone: 'error' }];
    }
    const lines: LabelLine[] = [{ text: `${name} · ${door.auto ? '自动开的' : '玩家放的'}${this.drag ? '' : ' · 按住拖动'}`, tone: 'info' }];
    for (const c of door.checks) if (c.distance >= c.required) lines.push({ text: `距路口停止线 ${Math.round(c.distance)} m（要 ≥ ${c.required} m）`, tone: 'ok' });
    for (const w of doorWarnings(door)) lines.push({ text: w, tone: 'warn' });
    return lines;
  }
}
