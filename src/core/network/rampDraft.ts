import type { Vec2 } from '../math/types';
import { type CubicBezier, splitBezierMulti, tAtLength } from '../math/bezier';
import { type Changeset, type SegmentSplit, cloneNode, cloneSegment } from '../commands/Changeset';
import { setAuxLanes, splitAuxLanes } from './auxSplit';
import { carryJunctionSettings } from './controlLinkage';
import { type PlanBase } from './planBase';
import { type MergedRoad, replaceRecords } from './seamMerge';
import type { NodeId, RoadNode, RoadSegment, SegmentId } from './types';
import { type ReadonlyRoadSegment, segmentElevationAt } from './view';

// 变更集草稿：规划时逐步构造变更集；PlanError 是规划中途放弃时抛出的错误，由 planRamp 等外层函数接住转成错误结果。

export class PlanError extends Error {}

/** 逐步构造变更集：切分已有路段、新建节点和路段、修改路段的附加车道。 */
export class Draft {
  private readonly nodes = new Map<NodeId, RoadNode>();
  private readonly nodeBefore = new Map<NodeId, RoadNode>();
  private readonly fresh = new Set<NodeId>();
  readonly added = new Map<SegmentId, RoadSegment>();
  private readonly removed = new Map<SegmentId, RoadSegment>();
  private readonly modified = new Map<SegmentId, { before: RoadSegment; after: RoadSegment }>();
  private readonly splits: SegmentSplit[] = [];
  private readonly merges: SegmentSplit[] = [];
  private readonly temps: SegmentId[] = [];
  private readonly nodeRemoved = new Map<NodeId, RoadNode>();
  private readonly renamed = new Map<NodeId, Map<SegmentId, SegmentId>>();
  private nextNode: NodeId;
  nextSeg: SegmentId;

  constructor(private readonly base: PlanBase) {
    this.nextNode = base.peekNextNodeId();
    this.nextSeg = base.peekNextSegmentId();
  }

  node(id: NodeId): RoadNode {
    let n = this.nodes.get(id);
    if (!n) {
      const b = this.base.getNode(id);
      if (!b) throw new PlanError(`节点 ${id} 不存在`);
      this.nodeBefore.set(id, cloneNode(b as RoadNode));
      n = cloneNode(b as RoadNode);
      this.nodes.set(id, n);
    }
    return n;
  }

  newNode(position: Vec2, elevation: number): NodeId {
    const id = this.nextNode++;
    this.nodes.set(id, { id, position, elevation, segments: [] });
    this.fresh.add(id);
    return id;
  }

  segment(id: SegmentId): ReadonlyRoadSegment | undefined {
    if (this.removed.has(id)) return undefined;
    return this.added.get(id) ?? this.modified.get(id)?.after ?? this.base.getSegment(id);
  }

  /** 可以直接改的路段快照（新增的就是它本身，已有的记为修改）。 */
  edit(id: SegmentId): RoadSegment {
    const a = this.added.get(id);
    if (a) return a;
    let m = this.modified.get(id);
    if (!m) {
      const b = this.base.getSegment(id);
      if (!b) throw new PlanError(`路段 ${id} 不存在`);
      m = { before: cloneSegment(b as RoadSegment), after: cloneSegment(b as RoadSegment) };
      this.modified.set(id, m);
    }
    return m.after;
  }

  addSegment(seg: RoadSegment): void {
    this.added.set(seg.id, seg);
    for (const nid of new Set([seg.start, seg.end])) this.node(nid).segments.push(seg.id);
  }

  /** 节点的位置（新建的或已有的）。 */
  position(id: NodeId): Vec2 {
    return (this.nodes.get(id) ?? this.base.getNode(id)!).position;
  }

  /**
   * 在弧长 at（升序，都在 (0, L) 内）处切开已有路段，返回按 start → end 排列的新路段和切点节点。
   * 附加车道按 auxSplit 分配；写切分记录（M2-B7：车辆按弧长比例搬到新路段）。
   */
  split(sid: SegmentId, at: readonly number[], fullAux = false): { pieces: SegmentId[]; nodes: NodeId[] } {
    const seg = this.base.getSegment(sid);
    const c = this.base.getCurve(sid);
    if (!seg || !c || this.added.has(sid) || this.modified.has(sid) || this.removed.has(sid)) throw new PlanError(`路段 ${sid} 不能切分`);
    // fullAux：切开后各段的附加车道由调用方重写（贯通、恢复变速车道），按满宽切，切点可以落在原来的渐变段里
    // 端点偏移只留在接那个节点的一段：边缘对齐的变宽点上较窄一条的偏移（与 operations.ts 切路段的规则相同），以及父匝道
    // 接主线一端的匝道偏移（匝道之间的分合流）。切出的一段控制点在原控制柄上，从它向节点的圆作切线仍切在原端点，端点不动
    const keepStart = seg.startShift !== undefined;
    const keepEnd = seg.endShift !== undefined;
    const plain = keepStart || keepEnd ? { ...seg, ...(keepStart ? { startShift: undefined } : {}), ...(keepEnd ? { endShift: undefined } : {}) } : seg;
    const src = fullAux && plain.auxLanes ? { ...plain, auxLanes: plain.auxLanes.map((a) => ({ width: a.width, ...(a.left ? { left: true as const } : {}), ...(a.part !== undefined ? { part: a.part } : {}) })) } : plain;
    const aux = splitAuxLanes(src, c.length, at);
    if (!aux.ok) throw new PlanError(aux.error);
    const parts = splitBezierMulti(
      c.bezier,
      at.map((s) => tAtLength(c.table, s)),
    );
    const cuts = at.map((s, k) => this.newNode(parts[k]!.p3, segmentElevationAt(this.base, seg, s, c.length)));
    const ends = [seg.start, ...cuts, seg.end];
    const pieces: SegmentId[] = [];
    this.removed.set(sid, cloneSegment(seg as RoadSegment));
    parts.forEach((pc, k) => {
      const id = this.nextSeg++;
      pieces.push(id);
      const piece = setAuxLanes({ ...cloneSegment(seg as RoadSegment), id, start: ends[k]!, end: ends[k + 1]!, c1: pc.p1, c2: pc.p2 }, aux.auxLanes[k]);
      if (k > 0) delete piece.startShift;
      if (k < parts.length - 1) delete piece.endShift;
      if (k > 0) delete piece.startApproach;
      if (k < parts.length - 1) delete piece.endApproach;
      this.added.set(id, piece);
      this.nodes.get(ends[k]!) ?? this.node(ends[k]!);
    });
    for (const [nid, to] of [
      [seg.start, pieces[0]!],
      [seg.end, pieces[pieces.length - 1]!],
    ] as const) {
      const n = this.node(nid);
      n.segments = n.segments.map((s) => (s === sid ? to : s));
      const r = this.renamed.get(nid) ?? new Map<SegmentId, SegmentId>();
      r.set(sid, to);
      this.renamed.set(nid, r);
    }
    cuts.forEach((nid, k) => this.nodes.get(nid)!.segments.push(pieces[k]!, pieces[k + 1]!));
    this.splits.push({ whole: sid, pieces, at: at.map((s) => s / c.length) });
    return { pieces, nodes: cuts };
  }

  /**
   * 把合成的一段（mergeRoad 的结果，几条原路段和中间的接缝）换成在弧长 at 处切开的新路段：
   * 原路段和接缝节点删掉，切分、合并记录按 replaceRecords（先切成小段、再合成新路段）。
   */
  replaceMerged(m: MergedRoad, at: readonly number[]): { pieces: SegmentId[]; nodes: NodeId[] } {
    const c = m.curve;
    // 端点偏移（变宽点上的偏移、父匝道接主线一端的匝道偏移）与 split 相同，只留在接那个节点的一段
    const seg0 = m.segment;
    const keepStart = seg0.startShift !== undefined;
    const keepEnd = seg0.endShift !== undefined;
    const plain = keepStart || keepEnd ? { ...seg0, ...(keepStart ? { startShift: undefined } : {}), ...(keepEnd ? { endShift: undefined } : {}) } : seg0;
    const aux = splitAuxLanes(plain, c.length, at);
    if (!aux.ok) throw new PlanError(aux.error);
    const parts = splitBezierMulti(
      c.bezier,
      at.map((s) => tAtLength(c.table, s)),
    );
    const n1 = m.segment.start;
    const n2 = m.segment.end;
    const z1 = this.base.getNode(n1)!.elevation;
    const z2 = this.base.getNode(n2)!.elevation;
    const cuts = at.map((s, k) => this.newNode(parts[k]!.p3, z1 + ((z2 - z1) * s) / c.length));
    const ends = [n1, ...cuts, n2];
    const pieces: SegmentId[] = [];
    for (const p of m.parts) {
      const seg = this.base.getSegment(p.segmentId)!;
      if (this.added.has(seg.id) || this.modified.has(seg.id) || this.removed.has(seg.id)) throw new PlanError(`路段 ${seg.id} 不能切分`);
      this.removed.set(seg.id, cloneSegment(seg as RoadSegment));
    }
    for (const nid of m.seams) {
      this.nodeRemoved.set(nid, cloneNode(this.base.getNode(nid)! as RoadNode));
      this.nodes.delete(nid);
    }
    parts.forEach((pc, k) => {
      const id = this.nextSeg++;
      pieces.push(id);
      const piece = setAuxLanes({ ...cloneSegment(m.segment), id, start: ends[k]!, end: ends[k + 1]!, c1: pc.p1, c2: pc.p2 }, aux.auxLanes[k]);
      if (k > 0) delete piece.startShift;
      if (k < parts.length - 1) delete piece.endShift;
      if (k > 0) delete piece.startApproach;
      if (k < parts.length - 1) delete piece.endApproach;
      this.added.set(id, piece);
    });
    const partIds = new Set(m.parts.map((p) => p.segmentId));
    for (const [nid, to, from] of [
      [n1, pieces[0]!, m.parts[0]!.segmentId],
      [n2, pieces[pieces.length - 1]!, m.parts[m.parts.length - 1]!.segmentId],
    ] as const) {
      const n = this.node(nid);
      n.segments = [...n.segments.filter((s) => !partIds.has(s)), to];
      const r = this.renamed.get(nid) ?? new Map<SegmentId, SegmentId>();
      r.set(from, to);
      this.renamed.set(nid, r);
    }
    cuts.forEach((nid, k) => this.nodes.get(nid)!.segments.push(pieces[k]!, pieces[k + 1]!));
    const bounds = [0, ...at, c.length];
    const rec = replaceRecords(
      m.parts,
      pieces.map((id, k) => ({ id, s0: bounds[k]!, s1: bounds[k + 1]! })),
      () => this.nextSeg++,
    );
    this.splits.push(...rec.splits);
    this.merges.push(...rec.merges);
    this.temps.push(...rec.temps);
    return { pieces, nodes: cuts };
  }

  /** 当前草稿里路段的贝塞尔（路段端点按草稿里的节点位置，不含偏移：只用于主线）。 */
  bezier(id: SegmentId): CubicBezier {
    const s = this.segment(id)!;
    return { p0: this.position(s.start), p1: s.c1, p2: s.c2, p3: this.position(s.end) };
  }

  changeset(): Changeset {
    const nodeAdded: RoadNode[] = [];
    const nodeModified: { before: RoadNode; after: RoadNode }[] = [];
    for (const id of [...this.nodes.keys()].sort((a, b) => a - b)) {
      const n = this.nodes.get(id)!;
      const after: RoadNode = { ...n, segments: [...new Set(n.segments)].sort((a, b) => a - b) };
      if (this.fresh.has(id)) {
        nodeAdded.push(after);
        continue;
      }
      const before = this.nodeBefore.get(id)!;
      const same = before.segments.length === after.segments.length && before.segments.every((s, k) => s === after.segments[k]);
      if (same) continue;
      carryJunctionSettings(before, after, this.renamed.get(id) ?? new Map(), { base: this.base, after: (s) => this.segment(s) });
      nodeModified.push({ before, after });
    }
    const byId = <T extends { id: number }>(xs: Iterable<T>) => [...xs].sort((a, b) => a.id - b.id);
    return {
      nodes: { added: nodeAdded, removed: byId(this.nodeRemoved.values()), modified: nodeModified },
      segments: {
        added: byId(this.added.values()),
        removed: byId(this.removed.values()),
        modified: [...this.modified.values()].sort((a, b) => a.after.id - b.after.id),
      },
      splits: this.splits,
      ...(this.merges.length ? { merges: this.merges } : {}),
      ...(this.temps.length ? { tempSegments: [...this.temps].sort((a, b) => a - b) } : {}),
    };
  }
}
