import { bezierPoint, tAtLength } from '../math/bezier';
import type { SampledCurve } from '../math/curve';
import { cloneSegment } from '../commands/Changeset';
import { MIN_SEGMENT_LENGTH } from './rules';
import { type MergePart, type MergedRoad, type NewPiece, mergeRoad, nearestOnCurve, replaceRecords } from './seamMerge';
import type { NodeId, RoadSegment, SegmentId } from './types';
import { mirrorLaneCount } from './laneLinks';
import type { NetworkView, ReadonlyRoadSegment } from './view';

// 修路时交点（或吸附到路段上的端点）离已有路段的端点 3–8 m 的处理（docs/modules/road-planning.md"接缝和断头附近"）：
// 端点是接缝（只连两段路）且两侧能无损合成时，先合成一段，再在交点处分割；
// 端点是断头时，去掉断头外剩下的一截，交点成为路口；端点是路口时照旧拒绝。

const fmt = (x: number) => x.toFixed(1);

/** 分割已有路段时要分出去的一处。 */
export interface SplitStop {
  target: { kind: 'node'; nodeId: NodeId } | { kind: 'split'; segmentId: SegmentId; t: number } | { kind: 'free' };
}

export class SeamFixes {
  /** 要合掉的接缝。 */
  private readonly seams = new Set<NodeId>();
  /** 要去掉的断头。 */
  readonly trims = new Set<NodeId>();
  private readonly canMergeCache = new Map<NodeId, boolean>();
  /** 合成的路段：临时编号（负数，只在规划中使用，不进变更集）→ 合成结果。 */
  private readonly merged = new Map<SegmentId, MergedRoad>();
  private nextMergedId = -1;

  constructor(private readonly net: NetworkView) {}

  /**
   * 交点离路段的端点不到 8 m（离最近的端点超过 3 m）。路段很短时两端可能都不到 8 m。
   * 能处理时记下并返回 null，否则返回错误提示。
   */
  accept(ends: readonly { readonly node: NodeId; readonly d: number }[]): string | null {
    const trims: NodeId[] = [];
    const seams: NodeId[] = [];
    for (const { node, d } of [...ends].sort((a, b) => a.d - b.d)) {
      const count = this.net.getNode(node)!.segments.length;
      if (count === 1) trims.push(node);
      else if (count === 2 && this.canMerge(node)) seams.push(node);
      else if (count === 2) return seamMessage(d);
      else return `离已有路口太近（${fmt(d)} m，至少 ${MIN_SEGMENT_LENGTH} m）`;
    }
    // 两端都是断头：整段都会被去掉
    if (trims.length > 1) return '离断头太近，这段路太短';
    for (const n of trims) this.trims.add(n);
    for (const n of seams) this.seams.add(n);
    return null;
  }

  get active(): boolean {
    return this.seams.size > 0 || this.trims.size > 0;
  }

  private canMerge(seam: NodeId): boolean {
    let ok = this.canMergeCache.get(seam);
    if (ok === undefined) {
      ok = mergeRoad(this.net, seam, new Set(), 0) !== null;
      this.canMergeCache.set(seam, ok);
    }
    return ok;
  }

  /**
   * 合成接缝两侧的路段，把落在被合成路段上的分割点改到合成路段上。
   * 新路还要复用要合掉的接缝或要去掉的断头时（例如新路正好贴着它经过），无法处理，写入错误。
   */
  apply(stops: readonly SplitStop[], errors: string[]): void {
    for (const st of stops) {
      if (st.target.kind !== 'node') continue;
      if (this.seams.has(st.target.nodeId)) errors.push(seamMessage(null));
      if (this.trims.has(st.target.nodeId)) errors.push('离断头太近');
    }
    if (errors.length) return;
    const owner = new Map<SegmentId, SegmentId>();
    const done = new Set<NodeId>();
    for (const seam of [...this.seams].sort((a, b) => a - b)) {
      if (done.has(seam)) continue;
      const id = this.nextMergedId--;
      const m = mergeRoad(this.net, seam, this.seams, id);
      if (!m) {
        errors.push(seamMessage(null));
        return;
      }
      this.merged.set(id, m);
      for (const s of m.seams) done.add(s);
      for (const p of m.parts) owner.set(p.segmentId, id);
    }
    for (const st of stops) {
      if (st.target.kind !== 'split') continue;
      const w = owner.get(st.target.segmentId);
      if (w === undefined) continue;
      const p = bezierPoint(this.net.getCurve(st.target.segmentId)!.bezier, st.target.t);
      const c = this.merged.get(w)!.curve;
      st.target = { kind: 'split', segmentId: w, t: tAtLength(c.table, nearestOnCurve(c, p).s) };
    }
  }

  segment(sid: SegmentId): ReadonlyRoadSegment {
    return this.merged.get(sid)?.segment ?? this.net.getSegment(sid)!;
  }

  curve(sid: SegmentId): SampledCurve {
    return this.merged.get(sid)?.curve ?? this.net.getCurve(sid)!;
  }

  /** 被分割的路段换掉的原有路段，按 start → end 排列。 */
  parts(sid: SegmentId): readonly MergePart[] {
    const m = this.merged.get(sid);
    if (m) return m.parts;
    return [{ segmentId: sid, reversed: false, s0: 0, s1: this.net.getCurve(sid)!.length }];
  }

  /** 被删掉的原有路段（快照）。 */
  removedOriginals(sid: SegmentId): RoadSegment[] {
    return this.parts(sid).map((p) => cloneSegment(this.net.getSegment(p.segmentId)! as RoadSegment));
  }

  /** 原有路段与新路段方向相反时它的车道数（车道连接改指时车道号要左右翻转）。 */
  laneCountIfReversed(part: MergePart): number | undefined {
    if (!part.reversed) return undefined;
    const seg = this.net.getSegment(part.segmentId)!;
    return mirrorLaneCount(this.net, seg);
  }

  /** 被分割的路段换成 pieces（没有被覆盖的部分是去掉的断头那一截）时的切分、合并记录。 */
  records(sid: SegmentId, pieces: readonly NewPiece[], newTempId: () => SegmentId): ReturnType<typeof replaceRecords> {
    return replaceRecords(this.parts(sid), pieces, newTempId);
  }
}

function seamMessage(d: number | null): string {
  return d === null ? '离两段路的接缝太近' : `离两段路的接缝太近（${fmt(d)} m，至少 ${MIN_SEGMENT_LENGTH} m）`;
}
