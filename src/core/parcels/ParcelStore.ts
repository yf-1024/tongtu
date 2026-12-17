import type { EntityChanges } from '../commands/Changeset';
import type { Bounds } from '../math/curve';
import type { Vec2 } from '../math/types';
import { ringBounds } from '../blocks/ring';
import { facilityScale, isFacilityKind } from './facilities';
import { LAYOUTS } from './layouts';
import { FAR_RANGE, SHOP_USES, HEIGHT_RANGE, INTENSITIES, LAND_USES, SHARE_RANGE } from './landUse';
import type { DoorKind, Intensity, LandUse, Layout, ParcelDoor, ParcelFacility, ParcelMarker, ParcelMarkerId, SplitLine, SplitLineId } from './types';

// 地块的权威数据：切分线和标记点。由 RoadNetwork 持有，跟路网一起进存档、走变更集。

export interface ParcelDataJSON {
  readonly splitLines?: readonly { readonly id: SplitLineId; readonly points: readonly { readonly x: number; readonly y: number }[] }[];
  readonly parcelMarkers?: readonly ParcelMarkerJSON[];
  readonly nextSplitLineId?: SplitLineId;
  readonly nextParcelMarkerId?: ParcelMarkerId;
}

export interface ParcelMarkerJSON {
  readonly id: ParcelMarkerId;
  readonly x: number;
  readonly y: number;
  readonly use: LandUse;
  readonly intensity: Intensity;
  readonly far: number;
  readonly height: number;
  readonly commercialShare?: number;
  readonly facility?: ParcelFacility;
  readonly shops?: boolean;
  readonly doors?: readonly ParcelDoor[];
  readonly layout?: Layout;
}

export class ParcelStore {
  private readonly lines = new Map<SplitLineId, SplitLine>();
  private readonly lineBounds = new Map<SplitLineId, Bounds>();
  private readonly markerMap = new Map<ParcelMarkerId, ParcelMarker>();
  private nextLineId = 1;
  private nextMarkerId = 1;
  /** 切分线每变一次加 1：地块形状只取决于街坊和切分线，缓存按它判断是否过期。 */
  lineRevision = 0;

  splitLines(): SplitLine[] {
    return [...this.lines.values()].sort((a, b) => a.id - b.id);
  }

  getSplitLine(id: SplitLineId): SplitLine | undefined {
    return this.lines.get(id);
  }

  /** 包围盒与 b 有交集的切分线，按 id 升序。 */
  splitLinesIn(b: Bounds): SplitLine[] {
    const out: SplitLine[] = [];
    for (const [id, lb] of this.lineBounds) {
      if (lb.maxX < b.minX || lb.minX > b.maxX || lb.maxY < b.minY || lb.minY > b.maxY) continue;
      out.push(this.lines.get(id)!);
    }
    return out.sort((x, y) => x.id - y.id);
  }

  markers(): ParcelMarker[] {
    return [...this.markerMap.values()].sort((a, b) => a.id - b.id);
  }

  getMarker(id: ParcelMarkerId): ParcelMarker | undefined {
    return this.markerMap.get(id);
  }

  get markerCount(): number {
    return this.markerMap.size;
  }

  peekNextSplitLineId(): SplitLineId {
    return this.nextLineId;
  }

  peekNextMarkerId(): ParcelMarkerId {
    return this.nextMarkerId;
  }

  /** 应用前检查：要删除、修改的对象必须与快照相同，新增的 id 不能已存在。返回不一致的说明，一致时为 null。 */
  problem(lines: EntityChanges<SplitLine> | undefined, markers: EntityChanges<ParcelMarker> | undefined): string | null {
    if (lines) {
      const p = entityProblem(lines, this.lines, sameSplitLine, '切分线');
      if (p) return p;
    }
    if (markers) return entityProblem(markers, this.markerMap, sameMarker, '标记点');
    return null;
  }

  /** 应用（已经是要应用的方向）。返回是否有变化。 */
  apply(lines: EntityChanges<SplitLine> | undefined, markers: EntityChanges<ParcelMarker> | undefined): boolean {
    let changed = false;
    if (lines && !isEmpty(lines)) {
      for (const l of lines.removed) {
        this.lines.delete(l.id);
        this.lineBounds.delete(l.id);
      }
      for (const l of [...lines.added, ...lines.modified.map((m) => m.after)]) {
        this.lines.set(l.id, cloneSplitLine(l));
        this.lineBounds.set(l.id, ringBounds(l.points));
        if (l.id >= this.nextLineId) this.nextLineId = l.id + 1;
      }
      this.lineRevision++;
      changed = true;
    }
    if (markers && !isEmpty(markers)) {
      for (const m of markers.removed) this.markerMap.delete(m.id);
      for (const m of [...markers.added, ...markers.modified.map((x) => x.after)]) {
        this.markerMap.set(m.id, cloneMarker(m));
        if (m.id >= this.nextMarkerId) this.nextMarkerId = m.id + 1;
      }
      changed = true;
    }
    return changed;
  }

  /** 存档字段；没有切分线、标记点时只写计数器（计数器大于 1 时）。 */
  toJSON(): ParcelDataJSON {
    const lines = this.splitLines();
    const markers = this.markers();
    return {
      ...(lines.length > 0 ? { splitLines: lines.map((l) => ({ id: l.id, points: l.points.map((p) => ({ x: p.x, y: p.y })) })) } : {}),
      ...(markers.length > 0 ? { parcelMarkers: markers.map(markerJSON) } : {}),
      ...(this.nextLineId > 1 ? { nextSplitLineId: this.nextLineId } : {}),
      ...(this.nextMarkerId > 1 ? { nextParcelMarkerId: this.nextMarkerId } : {}),
    };
  }

  /** 内容（不含计数器），比较两个状态是否相同用。 */
  contentJSON(): Pick<ParcelDataJSON, 'splitLines' | 'parcelMarkers'> {
    const { splitLines, parcelMarkers } = this.toJSON();
    return { ...(splitLines ? { splitLines } : {}), ...(parcelMarkers ? { parcelMarkers } : {}) };
  }

  /** 读存档里的字段；格式不对时调用 fail。 */
  load(data: Record<string, unknown>, fail: (msg: string) => never): void {
    const num = (x: unknown, what: string): number => (typeof x === 'number' && Number.isFinite(x) ? x : fail(`${what} 不是有限数字`));
    const obj = (x: unknown, what: string): Record<string, unknown> =>
      typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : fail(`${what} 不是对象`);
    const inRange = (x: number, r: { readonly min: number; readonly max: number }, what: string): number =>
      x >= r.min && x <= r.max ? x : fail(`${what} ${x} 不在 ${r.min}～${r.max} 之间`);
    const arr = (x: unknown, what: string): unknown[] => (Array.isArray(x) ? x : fail(`${what} 不是数组`));
    const added: SplitLine[] = [];
    if (data['splitLines'] !== undefined) {
      for (const raw of arr(data['splitLines'], 'splitLines')) {
        const l = obj(raw, '切分线');
        const id = num(l['id'], 'splitLine.id');
        const points = arr(l['points'], `切分线 ${id} 的 points`).map((p) => {
          const o = obj(p, `切分线 ${id} 的点`);
          return { x: num(o['x'], 'splitLine.x'), y: num(o['y'], 'splitLine.y') };
        });
        if (points.length < 2) fail(`切分线 ${id} 少于两个点`);
        for (let i = 0; i + 1 < points.length; i++) {
          if (points[i]!.x === points[i + 1]!.x && points[i]!.y === points[i + 1]!.y) fail(`切分线 ${id} 有重合的相邻点`);
        }
        if (this.lines.has(id) || added.some((x) => x.id === id)) fail(`切分线 id ${id} 重复`);
        added.push({ id, points });
      }
    }
    const markers: ParcelMarker[] = [];
    if (data['parcelMarkers'] !== undefined) {
      for (const raw of arr(data['parcelMarkers'], 'parcelMarkers')) {
        const m = obj(raw, '标记点');
        const id = num(m['id'], 'parcelMarker.id');
        if (markers.some((x) => x.id === id)) fail(`标记点 id ${id} 重复`);
        const use = m['use'];
        if (!LAND_USES.includes(use as LandUse)) fail(`标记点 ${id} 的用地性质 ${String(use)} 不认识`);
        const intensity = m['intensity'];
        if (!INTENSITIES.includes(intensity as Intensity)) fail(`标记点 ${id} 的强度档 ${String(intensity)} 不认识`);
        const share = m['commercialShare'];
        if ((use === 'mixed') !== (share !== undefined)) fail(`标记点 ${id}：商业占比只有商住混合有，且必须有`);
        let facility: ParcelFacility | undefined;
        if (m['facility'] !== undefined) {
          const f = obj(m['facility'], `标记点 ${id} 的设施`);
          const candidate = { kind: f['kind'], scale: f['scale'] };
          if (!isFacilityKind(candidate.kind)) fail(`标记点 ${id} 的设施种类 ${String(candidate.kind)} 不认识`);
          facility = { kind: candidate.kind as ParcelFacility['kind'], scale: String(candidate.scale) };
          if (!facilityScale(facility)) fail(`标记点 ${id} 的设施规模 ${facility.scale} 不认识`);
        }
        if ((use === 'public') !== (facility !== undefined)) fail(`标记点 ${id}：设施只有公共服务地块有，且必须有`);
        const shops = m['shops'];
        if (shops !== undefined && (shops !== true || !SHOP_USES.has(use as LandUse))) fail(`标记点 ${id}：沿街底商只能是 true，且只有居住、商住混合、办公地块能开`);
        const doors =
          m['doors'] === undefined
            ? undefined
            : arr(m['doors'], `标记点 ${id} 的 doors`).map((raw): ParcelDoor => {
                const d = obj(raw, `标记点 ${id} 的门`);
                const kind = d['kind'];
                if (kind !== 'vehicle' && kind !== 'pedestrian') fail(`标记点 ${id} 的门种类 ${String(kind)} 不认识`);
                return { kind: kind as DoorKind, x: num(d['x'], 'door.x'), y: num(d['y'], 'door.y') };
              });
        const layout = m['layout'];
        if (layout !== undefined && !LAYOUTS.includes(layout as Layout)) fail(`标记点 ${id} 的排法 ${String(layout)} 不认识`);
        markers.push({
          id,
          position: { x: num(m['x'], 'parcelMarker.x'), y: num(m['y'], 'parcelMarker.y') },
          use: use as LandUse,
          intensity: intensity as Intensity,
          far: inRange(num(m['far'], 'parcelMarker.far'), FAR_RANGE, `标记点 ${id} 的容积率`),
          height: inRange(num(m['height'], 'parcelMarker.height'), HEIGHT_RANGE, `标记点 ${id} 的限高`),
          ...(share !== undefined ? { commercialShare: inRange(num(share, 'parcelMarker.commercialShare'), SHARE_RANGE, `标记点 ${id} 的商业占比`) } : {}),
          ...(facility ? { facility } : {}),
          ...(shops ? { shops: true } : {}),
          ...(doors ? { doors } : {}),
          ...(layout !== undefined ? { layout: layout as Layout } : {}),
        });
      }
    }
    this.apply({ added, removed: [], modified: [] }, { added: markers, removed: [], modified: [] });
    if (data['nextSplitLineId'] !== undefined) this.nextLineId = Math.max(this.nextLineId, num(data['nextSplitLineId'], 'nextSplitLineId'));
    if (data['nextParcelMarkerId'] !== undefined) this.nextMarkerId = Math.max(this.nextMarkerId, num(data['nextParcelMarkerId'], 'nextParcelMarkerId'));
  }
}

function isEmpty<T>(c: EntityChanges<T>): boolean {
  return c.added.length === 0 && c.removed.length === 0 && c.modified.length === 0;
}

function entityProblem<T extends { readonly id: number }>(c: EntityChanges<T>, cur: ReadonlyMap<number, T>, same: (a: T, b: T) => boolean, what: string): string | null {
  for (const x of c.removed) {
    const now = cur.get(x.id);
    if (!now || !same(now, x)) return `待删除的${what} ${x.id} 不存在或已变化`;
  }
  for (const m of c.modified) {
    const now = cur.get(m.before.id);
    if (!now || !same(now, m.before) || m.before.id !== m.after.id) return `待修改的${what} ${m.before.id} 不存在或已变化`;
  }
  const removed = new Set(c.removed.map((x) => x.id));
  for (const x of c.added) if (cur.has(x.id) && !removed.has(x.id)) return `${what} ${x.id} 已存在`;
  return null;
}

export function cloneSplitLine(l: SplitLine): SplitLine {
  return { id: l.id, points: l.points.map((p) => ({ x: p.x, y: p.y })) };
}

/** 复制全部字段（后续任务加的规划字段也一起复制）。 */
export function cloneMarker(m: ParcelMarker): ParcelMarker {
  return { ...m, position: { x: m.position.x, y: m.position.y } };
}

function markerJSON(m: ParcelMarker): ParcelMarkerJSON {
  const { id, position, ...plan } = m;
  return { id, x: position.x, y: position.y, ...plan };
}

export function sameSplitLine(a: SplitLine, b: SplitLine): boolean {
  return a.id === b.id && a.points.length === b.points.length && a.points.every((p, i) => samePoint(p, b.points[i]!));
}

export function sameMarker(a: ParcelMarker, b: ParcelMarker): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function samePoint(a: Vec2, b: Vec2): boolean {
  return a.x === b.x && a.y === b.y;
}
