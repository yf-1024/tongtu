import { approachShortName } from '../core/geometry/directions';
import { CROSSWALK_SHIFT_MAX, UTURN_ZONE_LENGTH_MAX, UTURN_ZONE_LENGTH_MIN, UTURN_ZONE_NEAR, uturnZoneFar } from '../core/geometry/constants';
import { junctionCrossings } from '../core/geometry/crossings';
import { computeJunctionLayout } from '../core/geometry/junctionLayout';
import type { Vec2 } from '../core/math/types';
import { type UturnChoice, crosswalkEditOf, planSetCrosswalk, planSetUturn, uturnChoiceOf, uturnLengthOf } from '../core/network/junctionDetail';
import type { ControlEditResult } from '../core/network/controlOperations';
import type { NodeId, SegmentId } from '../core/network/types';
import { MarkOverlay, type MarkShape } from '../render/MarkOverlay';
import type { EditorContext } from './EditorContext';
import { junctionLaneDots } from './laneLinkEdit';
import { JunctionPick } from './JunctionPick';
import { disambiguate, signalEditInfo } from './signalEditInfo';
import type { SignalEditAction } from './signalEditTypes';
import type { ToolContext, ToolPointerEvent } from './Tool';
import type { JunctionMarkInfo } from './trafficEditTypes';

// 路口的地图标记（docs/modules/traffic-edit.md"路口地图标记"）：选中路口后，按分组只显示一类标记——人行横道（点开关、沿臂拖）、
// 掉头（点路口中心换掉头方式、拖掉头段的端点改长度）、待转区和待行区（点开关）。每次修改是一条撤销记录。

export type MarkKind = 'crosswalk' | 'uturn' | 'zone';

const ON = 0x2ecc71;
const OFF = 0x8a97a6;
const BLOCKED = 0xd9534f;
const WARN = 0xf0a030;
const HOVER = 0xffd23f;
/** 标记圆的半径和点击判定半径（米）。 */
const R = 1.2;
const PICK = 2.2;

/** 一个能点、能拖的标记。 */
interface Mark {
  readonly id: string;
  readonly center: Vec2;
  /** 'drag'：沿 axis 拖；'click'：只能点。 */
  readonly kind: 'drag' | 'click';
  readonly state: 'on' | 'off' | 'blocked' | 'warn';
  readonly hint: string;
  /** 拖动方向（单位向量），kind 为 drag 时有。 */
  readonly axis?: Vec2;
  /** 这个标记自带的底色块（人行横道带、掉头段）。 */
  readonly under?: readonly MarkShape[];
  /** 点击或拖动对应的对象：臂、进口道。 */
  readonly segment?: SegmentId;
}

interface Drag {
  readonly mark: Mark;
  /** 按下时光标在 axis 上的位置。 */
  readonly start: number;
  moved: boolean;
  /** 现在的值：人行横道是往路口里挪的米数，掉头段是长度。 */
  value: number;
}

const stateColor = { on: ON, off: OFF, blocked: BLOCKED, warn: WARN } as const;

export class JunctionMarkEditor {
  private ctx: ToolContext | null = null;
  private overlay: MarkOverlay | null = null;
  private readonly pick: JunctionPick;
  private kind: MarkKind = 'crosswalk';
  private marks: Mark[] = [];
  private hover: Mark | null = null;
  private drag: Drag | null = null;

  constructor(
    private readonly editor: EditorContext,
    private readonly changed: () => void,
    /** 改信号配时（待转区开关）：交给信号编辑器处理。 */
    private readonly applySignal: (id: NodeId, action: SignalEditAction) => void,
  ) {
    this.pick = new JunctionPick(editor, '设掉头方式和人行横道', () => {
      this.hover = null;
      this.drag = null;
      this.refresh();
      this.changed();
    });
  }

  private get nodeId(): NodeId | null {
    return this.pick.nodeId;
  }

  enter(ctx: ToolContext): void {
    this.ctx = ctx;
    this.overlay = new MarkOverlay(ctx.overlay);
    this.pick.start(ctx);
  }

  leave(): void {
    this.overlay?.dispose();
    this.overlay = null;
    this.pick.stop();
    this.marks = [];
    this.hover = null;
    this.drag = null;
    this.ctx = null;
  }

  setKind(kind: MarkKind): void {
    this.kind = kind;
    this.hover = null;
    this.drag = null;
    this.refresh();
    this.changed();
  }

  hint(): string {
    if (this.hover) return this.hover.hint;
    if (this.nodeId === null) return '点路口选中';
    return { crosswalk: '点人行横道标记加上或去掉，拖动沿路挪位置', uturn: '点路口中心换掉头方式，拖掉头段的端点改长度', zone: '点标记打开或关闭待转区、待行区' }[this.kind];
  }

  /** 光标在标记上：能拖的是 'grab'，只能点的是 'pointer'。 */
  cursor(): 'pointer' | 'grab' | null {
    if (this.drag) return 'grab';
    return this.hover ? (this.hover.kind === 'drag' ? 'grab' : 'pointer') : null;
  }

  get selected(): NodeId | null {
    return this.nodeId;
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.pick.move(e);
    const d = this.drag;
    if (d && d.mark.axis) {
      const along = this.alongAxis(e, d.mark);
      if (along === null) return;
      const delta = along - d.start;
      if (Math.abs(delta) > 0.4) d.moved = true;
      if (d.moved) {
        d.value = this.dragValue(d.mark, delta);
        this.refresh();
      }
    }
  }

  hasMarkAt(e: { screenX: number; screenY: number }): boolean {
    return this.nodeId !== null && this.markAt(e) !== null;
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0 || !this.ctx) return;
    if (this.nodeId !== null) {
      const mark = this.markAt(e);
      if (mark) {
        const along = mark.axis ? (this.alongAxis(e, mark) ?? 0) : 0;
        this.drag = { mark, start: along, moved: false, value: this.dragValue(mark, 0) };
        return;
      }
    }
    this.pick.press(e);
  }

  onPointerUp(): void {
    const d = this.drag;
    this.drag = null;
    if (!d || this.nodeId === null) return;
    if (d.moved) this.commitDrag(d);
    else this.click(d.mark);
    this.refresh();
    this.changed();
  }

  onPointerCancel(): void {
    if (this.drag) {
      this.drag = null;
      this.refresh();
    }
  }

  cancel(): boolean {
    if (this.drag) {
      this.drag = null;
      this.refresh();
      return true;
    }
    if (this.nodeId === null) return false;
    this.pick.select(null);
    return true;
  }

  update(): void {
    const revised = this.pick.update();
    if (revised) {
      this.refresh();
      this.changed();
    }
    const p = this.pick.at;
    const over = p && this.nodeId !== null && !this.drag ? this.markAt({ screenX: p.x, screenY: p.y }) : null;
    if (over?.id !== this.hover?.id) {
      this.hover = over;
      this.refresh();
      this.changed();
    }
    this.pick.paintHover(revised, over !== null);
  }

  info(): JunctionMarkInfo | null {
    if (this.nodeId === null) return null;
    const node = this.editor.network.getNode(this.nodeId);
    if (!node) return null;
    return { nodeId: this.nodeId, kind: this.kind, uturn: uturnChoiceOf(node), zoneLength: uturnLengthOf(node) };
  }

  /** 掉头方式：面板上的三个按钮。 */
  setUturn(choice: UturnChoice, length?: number): void {
    if (this.nodeId === null) return;
    const label = choice === 'zone' ? (length === undefined ? '改为路段掉头段' : '修改掉头段长度') : choice === 'inside' ? '改为路口内掉头' : '禁止掉头';
    this.apply(label, planSetUturn(this.editor.network, this.nodeId, choice, length));
  }

  select(id: NodeId | null): void {
    this.pick.select(id);
  }

  // ---------- 内部 ----------

  private apply(label: string, r: ControlEditResult): void {
    if (!r.ok) {
      this.editor.notify(r.errors.join('；'), 'error');
      return;
    }
    this.editor.execute(label, r.changeset);
    if (r.warnings.length > 0) this.editor.notify(r.warnings.join('；'), 'warn');
  }

  private click(mark: Mark): void {
    const id = this.nodeId!;
    if (this.kind === 'crosswalk' && mark.segment !== undefined) {
      const node = this.editor.network.getNode(id)!;
      const removed = crosswalkEditOf(node, mark.segment)?.removed === true;
      this.apply(removed ? '恢复人行横道' : '删除人行横道', planSetCrosswalk(this.editor.network, id, mark.segment, removed ? null : { removed: true }));
    } else if (this.kind === 'uturn' && mark.id === 'uturn-mode') {
      const node = this.editor.network.getNode(id)!;
      const next: UturnChoice = ({ zone: 'inside', inside: 'none', none: 'zone' } as const)[uturnChoiceOf(node)];
      this.setUturn(next);
    } else if (this.kind === 'zone' && mark.segment !== undefined) {
      if (mark.state === 'blocked') {
        this.editor.notify(mark.hint, 'warn');
        return;
      }
      const straight = mark.id.startsWith('straight');
      this.applySignal(id, { kind: straight ? 'straightWaitingZone' : 'waitingZone', approach: mark.segment, on: mark.state !== 'on' });
    }
  }

  private commitDrag(d: Drag): void {
    const id = this.nodeId!;
    if (this.kind === 'crosswalk' && d.mark.segment !== undefined) {
      const shift = Math.round(d.value * 2) / 2;
      const node = this.editor.network.getNode(id)!;
      if (shift === (crosswalkEditOf(node, d.mark.segment)?.shift ?? 0)) return;
      this.apply('挪动人行横道', planSetCrosswalk(this.editor.network, id, d.mark.segment, shift > 0 ? { shift } : null));
    } else if (this.kind === 'uturn') {
      const length = Math.round(d.value);
      const node = this.editor.network.getNode(id)!;
      if (uturnChoiceOf(node) === 'zone' && length === uturnLengthOf(node)) return;
      this.setUturn('zone', length);
    }
  }

  /** 拖动 delta 米（沿 axis）后的值：人行横道往路口里挪的米数，或掉头段长度。 */
  private dragValue(mark: Mark, delta: number): number {
    const node = this.editor.network.getNode(this.nodeId!)!;
    if (this.kind === 'crosswalk') {
      const base = mark.segment === undefined ? 0 : (crosswalkEditOf(node, mark.segment)?.shift ?? 0);
      return Math.min(CROSSWALK_SHIFT_MAX, Math.max(0, base + delta));
    }
    return Math.min(UTURN_ZONE_LENGTH_MAX, Math.max(UTURN_ZONE_LENGTH_MIN, uturnLengthOf(node) + delta));
  }

  /** 光标在标记的拖动轴上的位置（米，轴原点取标记中心）。 */
  private alongAxis(e: { screenX: number; screenY: number }, mark: Mark): number | null {
    const j = this.nodeId === null ? undefined : this.editor.geometry.getJunction(this.nodeId);
    const g = j && this.ctx?.pickGround(e.screenX, e.screenY, j.position.z);
    if (!g || !mark.axis) return null;
    return (g.x - mark.center.x) * mark.axis.x + (g.y - mark.center.y) * mark.axis.y;
  }

  private markAt(e: { screenX: number; screenY: number }): Mark | null {
    const j = this.nodeId === null ? undefined : this.editor.geometry.getJunction(this.nodeId);
    const g = j && this.ctx?.pickGround(e.screenX, e.screenY, j.position.z);
    if (!g) return null;
    let best: Mark | null = null;
    let bestD = PICK;
    for (const m of this.marks) {
      const d = Math.hypot(m.center.x - g.x, m.center.y - g.y);
      if (d <= bestD) {
        best = m;
        bestD = d;
      }
    }
    return best;
  }

  /** 按路网现状重算标记并重画。 */
  private refresh(): void {
    if (!this.ctx || !this.overlay) return;
    const id = this.nodeId;
    this.pick.paintSelected();
    const j = id === null ? undefined : this.editor.geometry.getJunction(id);
    if (!j || id === null) {
      this.marks = [];
      this.overlay.clear();
      return;
    }
    this.marks = this.kind === 'crosswalk' ? this.crosswalkMarks(id) : this.kind === 'uturn' ? this.uturnMarks(id) : this.zoneMarks(id);
    const shapes: MarkShape[] = [];
    for (const m of this.marks) shapes.push(...(m.under ?? []));
    for (const m of this.marks) {
      const hovered = this.hover?.id === m.id || this.drag?.mark.id === m.id;
      const center = this.drag?.moved && this.drag.mark.id === m.id && m.axis ? this.dragCenter(m, this.drag) : m.center;
      if (hovered) shapes.push({ type: 'ring', center, radius: R + 0.5, color: HOVER, opacity: 1 });
      shapes.push({ type: 'disc', center, radius: R + 0.25, color: 0x1b2733, opacity: 0.85 });
      shapes.push({ type: 'disc', center, radius: R, color: stateColor[m.state], opacity: 1 });
    }
    this.overlay.show(shapes, j.position.z);
  }

  private dragCenter(m: Mark, d: Drag): Vec2 {
    const node = this.editor.network.getNode(this.nodeId!)!;
    const base = this.kind === 'crosswalk' ? (m.segment === undefined ? 0 : (crosswalkEditOf(node, m.segment)?.shift ?? 0)) : uturnLengthOf(node);
    const delta = d.value - base;
    return { x: m.center.x + m.axis!.x * delta, y: m.center.y + m.axis!.y * delta };
  }

  private crosswalkMarks(id: NodeId): Mark[] {
    const net = this.editor.network;
    const node = net.getNode(id);
    const layout = computeJunctionLayout(net, id);
    const j = this.editor.geometry.getJunction(id);
    if (!node || !layout || !j) return [];
    const bands = junctionCrossings(layout).bands;
    const names = disambiguate(j.arms.map((a) => approachShortName(a.angle)));
    const marks: Mark[] = [];
    j.arms.forEach((arm, i) => {
      const band = bands.find((b) => b.segmentId === arm.segmentId && b.end === arm.end);
      const edit = crosswalkEditOf(node, arm.segmentId);
      const name = names[i]!;
      if (band) {
        const depth = (band.near + band.far) / 2;
        const center = { x: band.origin.x + band.inward.x * depth, y: band.origin.y + band.inward.y * depth };
        marks.push({
          id: `cw${arm.segmentId}:${arm.end}`,
          center,
          kind: 'drag',
          axis: band.inward,
          state: 'on',
          segment: arm.segmentId,
          hint: `${name}人行横道${edit?.shift ? `（已往路口里挪 ${edit.shift} m）` : ''} · 点击去掉，拖动沿路挪位置`,
          under: [{ type: 'polygon', points: band.outline, color: ON, opacity: 0.35 }],
        });
      } else if (edit?.removed) {
        const c = { x: arm.portCenter.x - arm.direction.x * 3, y: arm.portCenter.y - arm.direction.y * 3 };
        marks.push({ id: `cw${arm.segmentId}:${arm.end}`, center: c, kind: 'click', state: 'off', segment: arm.segmentId, hint: `${name}人行横道已去掉 · 点击恢复` });
      }
    });
    return marks;
  }

  private uturnMarks(id: NodeId): Mark[] {
    const j = this.editor.geometry.getJunction(id);
    const node = this.editor.network.getNode(id);
    if (!j || !node) return [];
    const choice = uturnChoiceOf(node);
    const length = uturnLengthOf(node);
    const names = ({ zone: '路段掉头段', inside: '路口内掉头', none: '禁止掉头' } as const)[choice];
    const next = ({ zone: '路口内掉头', inside: '禁止掉头', none: '路段掉头段' } as const)[choice];
    const marks: Mark[] = [
      {
        id: 'uturn-mode',
        center: { x: j.position.x, y: j.position.y },
        kind: 'click',
        state: choice === 'zone' ? 'on' : choice === 'inside' ? 'warn' : 'blocked',
        hint: `掉头方式：${names} · 点击改为${next}`,
      },
    ];
    if (choice !== 'zone') return marks;
    for (const arm of j.arms) {
      if (!arm.uturnZone) continue;
      const at = (d: number): Vec2 => ({ x: arm.portCenter.x + arm.direction.x * d, y: arm.portCenter.y + arm.direction.y * d });
      marks.push({
        id: `zone${arm.segmentId}:${arm.end}`,
        center: at(uturnZoneFar(length)),
        kind: 'drag',
        axis: arm.direction,
        state: 'on',
        segment: arm.segmentId,
        hint: `掉头段长 ${length} m（${UTURN_ZONE_LENGTH_MIN}–${UTURN_ZONE_LENGTH_MAX} m）· 拖动端点改长度，所有进口一起改`,
        under: [{ type: 'bar', from: at(UTURN_ZONE_NEAR), to: at(uturnZoneFar(length)), width: 3, color: 0xb36bff, opacity: 0.4 }],
      });
    }
    return marks;
  }

  private zoneMarks(id: NodeId): Mark[] {
    const net = this.editor.network;
    const j = this.editor.geometry.getJunction(id);
    if (!j) return [];
    const info = signalEditInfo(net, j, this.editor.autoSignals, this.editor.geometry.getCrosswalks(id));
    const dots = junctionLaneDots(net, this.editor.geometry, id);
    const marks: Mark[] = [];
    for (const a of info?.approaches ?? []) {
      const lanes = dots.inbound.filter((d) => d.ref.segment === a.segmentId);
      if (lanes.length === 0) continue;
      const dir = lanes[0]!.dir;
      const left = { x: -dir.y, y: dir.x };
      // 面向行驶方向，最左的车道在前
      const sorted = [...lanes].sort((p, q) => (q.point.x - p.point.x) * left.x + (q.point.y - p.point.y) * left.y);
      const place = (lane: (typeof sorted)[number], side: number): Vec2 => ({ x: lane.point.x + dir.x * 3.5 + left.x * side, y: lane.point.y + dir.y * 3.5 + left.y * side });
      const noPlan = info?.plan === null ? '这个路口没有信号灯，没有待转区、待行区' : null;
      const single = sorted.length === 1;
      const state = (on: boolean, problem: string | null): Mark['state'] => (on ? 'on' : problem || noPlan ? 'blocked' : 'off');
      const leftCenter = place(sorted[0]!, single ? 0.9 : 0);
      const straightLane = sorted[sorted.length > 2 ? 1 : sorted.length - 1]!;
      const straightCenter = place(straightLane, single ? -0.9 : 0);
      marks.push({
        id: `wait${a.segmentId}`,
        center: leftCenter,
        kind: 'click',
        state: state(a.waitingZone, a.waitingProblem),
        segment: a.segmentId,
        hint: `${a.name}左转待转区：${a.waitingZone ? (a.waitingNote ?? '已打开 · 点击关闭') : (a.waitingProblem ?? noPlan ?? '点击打开')}`,
      });
      marks.push({
        id: `straight${a.segmentId}`,
        center: straightCenter,
        kind: 'click',
        state: state(a.straightZone, a.straightProblem),
        segment: a.segmentId,
        hint: `${a.name}直行待行区：${a.straightZone ? (a.straightNote ?? '已打开 · 点击关闭') : (a.straightProblem ?? noPlan ?? '点击打开')}`,
      });
    }
    return marks;
  }
}
