import { type CubicBezier, bezierPoint, bezierTangent, lengthAtT, moveBezierEnd, moveBezierStart, subBezier } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { add, distance, dot, normalize, scale, sub } from '../math/vec';
import { type Changeset, type SegmentSplit, cloneNode, cloneSegment, combineChangesets } from '../commands/Changeset';
import { onSurfaceLevel } from '../geometry/nodeType';
import { isCombinedSectionId } from './combinedSection';
import { carryJunctionSettings, controlResetBy } from './controlLinkage';
import { BUILTIN_CROSS_SECTIONS, totalWidth } from './crossSections';
import { laneLinksResetBy } from './laneLinks';
import { type PlanBase, checkPlannedChange, extendBase, toPlanBase } from './planBase';
import type { RoadNetwork } from './RoadNetwork';
import type { ApproachSignKind, NodeId, RingInfo, RoadNode, RoadSegment, SegmentId } from './types';
import { segmentElevationAt } from './view';

// 环岛的规划（docs/modules/roundabout.md）：把"圆心 + 中心岛半径 + 车道数"和圆周附近已有的道路，
// 变成一圈单向环道路段，每条臂接环处是一个普通 T 形路口，进口设让行标志。
// 环岛没有独立的数据实体：环道路段带 RingInfo，臂和 T 形路口都是普通的路段和节点。

/** 中心岛半径下限（米）：再小环道放不下路口，也不是环岛。 */
export const ROUNDABOUT_MIN_ISLAND_RADIUS = 10;
/** GB 50647-2011 第 4.4.1 条：中心岛半径宜为 15～20 m。 */
export const ROUNDABOUT_ADVISED_RADIUS_MIN = 15;
export const ROUNDABOUT_ADVISED_RADIUS_MAX = 20;
/** 新建环岛的臂数上限（JTG/T 3322-2026 第 5.1.3 条：新建不宜多于 4，改建不宜多于 5；超过 5 拒绝，等于 5 警告）。 */
export const ROUNDABOUT_MAX_ARMS = 5;
/** 臂数超过此值给警告。 */
export const ROUNDABOUT_ADVISED_ARMS = 4;
/** 环道一段圆弧超过此角度（弧度）时在中间加分段点：三次贝塞尔近似圆弧的误差随圆心角快速变大。 */
const MAX_ARC_ANGLE = (2 * Math.PI) / 3;
/** 道路没有碰到圆周、但末端指向圆心时自动接到环上的最大延伸距离（米）、最大偏角（弧度）。 */
const EXTEND_REACH = 40;
const EXTEND_MAX_ANGLE = (30 * Math.PI) / 180;
/** 相邻两条臂的夹角差别超过此倍数时警告（CJJ 152-2010 第 4.6.1 条：夹角宜大致相等）。 */
const ANGLE_IMBALANCE = 2;
/** 引道纵坡不宜大于 3%（CJJ 152-2010 第 4.6.1 条、JTG/T 3322-2026 第 5.5.8 条）。 */
const ARM_GRADE_ADVISED = 0.03;

/** CJJ 152-2010 表 4.6.2-1、表 4.6.2-2：环道设计速度对应的中心岛最小半径、最小交织长度。 */
const RING_SPEEDS: readonly { readonly speed: number; readonly radius: number; readonly weave: number }[] = [
  { speed: 20, radius: 20, weave: 25 },
  { speed: 25, radius: 25, weave: 30 },
  { speed: 30, radius: 35, weave: 35 },
  { speed: 35, radius: 50, weave: 40 },
  { speed: 40, radius: 65, weave: 45 },
];

/** 中心岛半径能支持的环道设计速度（km/h）：表里中心岛最小半径不超过它的最大速度；小于 20 m 时取最低的 20。 */
export function ringSpeedKmh(islandRadius: number): number {
  let speed = RING_SPEEDS[0]!.speed;
  for (const row of RING_SPEEDS) if (islandRadius >= row.radius) speed = row.speed;
  return speed;
}

/** 环道设计速度对应的最小交织长度（米）。 */
export function minWeavingLength(speedKmh: number): number {
  return RING_SPEEDS.find((r) => r.speed === speedKmh)!.weave;
}

export type RingLanes = 1 | 2;

export interface RingLayout {
  readonly crossSectionId: string;
  /** 环道红线宽度（米）：左边是中心岛路缘，右边是外侧人行道。 */
  readonly width: number;
  /** 环道中心线半径：横断面中线到圆心的距离。 */
  readonly centerRadius: number;
  /** 环道外缘（人行道外侧）半径。 */
  readonly outerRadius: number;
}

export function ringLayout(islandRadius: number, lanes: RingLanes): RingLayout {
  const crossSectionId = `ring-${lanes}`;
  const cs = BUILTIN_CROSS_SECTIONS.find((c) => c.id === crossSectionId)!;
  const width = totalWidth(cs);
  return { crossSectionId, width, centerRadius: islandRadius + width / 2, outerRadius: islandRadius + width };
}

export interface RoundaboutRequest {
  readonly center: Vec2;
  /** 中心岛半径（米）。 */
  readonly islandRadius: number;
  readonly lanes: RingLanes;
  /** 各臂进口的让行标志；没有值是减速让行，null 是不设标志（先到先走）。 */
  readonly armSign?: ApproachSignKind | null;
}

export type RoundaboutPlanResult =
  | {
      readonly ok: true;
      readonly changeset: Changeset;
      readonly warnings: string[];
      /** 环岛 id（第一条环道路段的 id）。 */
      readonly roundaboutId: SegmentId;
      /** 环道路段，按逆时针从第一条臂的接环点起。 */
      readonly ringSegmentIds: SegmentId[];
      /** 臂接环处的 T 形路口，与 armSegmentIds 一一对应。 */
      readonly ringNodeIds: NodeId[];
      /** 臂路段（环外的那段，新 id），按逆时针。 */
      readonly armSegmentIds: SegmentId[];
      readonly laneLinksReset: NodeId[];
      readonly controlReset: NodeId[];
    }
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[] };

export type RoundaboutRemovePlan =
  | { readonly ok: true; readonly changeset: Changeset; readonly warnings: string[]; readonly laneLinksReset: NodeId[]; readonly controlReset: NodeId[] }
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[] };

const fail = (errors: string[], warnings: string[] = []) => ({ ok: false as const, errors, warnings });

/** 路网里的环岛：圆心、半径、环道路段和臂接环处的节点。 */
export interface RoundaboutInfo {
  readonly id: SegmentId;
  readonly center: Vec2;
  readonly islandRadius: number;
  readonly lanes: RingLanes;
  /** 环道路段，按 id 升序。 */
  readonly segments: readonly SegmentId[];
  /** 臂接环处的 T 形路口（有环以外的路段的节点），按 id 升序。 */
  readonly junctions: readonly NodeId[];
}

/** 路段所属环岛的 id；不是环道返回 undefined。 */
export function roundaboutIdOf(view: Pick<PlanBase, 'getSegment'>, segmentId: SegmentId): SegmentId | undefined {
  return view.getSegment(segmentId)?.ring?.id;
}

/** 读环岛 id 对应的环岛；环道路段已不存在时返回 null。needSegments 是候选路段 id（环岛的任一环道路段都行，通常传全部路段 id）。 */
export function findRoundabout(view: Pick<PlanBase, 'getSegment' | 'getNode'>, id: SegmentId, candidates: Iterable<SegmentId>): RoundaboutInfo | null {
  const segments: SegmentId[] = [];
  let ring: RingInfo | undefined;
  let lanes: RingLanes = 1;
  for (const sid of candidates) {
    const s = view.getSegment(sid);
    if (!s?.ring || s.ring.id !== id) continue;
    segments.push(sid);
    ring = s.ring;
    lanes = s.crossSectionId === 'ring-2' ? 2 : 1;
  }
  if (!ring) return null;
  segments.sort((a, b) => a - b);
  const nodes = new Set<NodeId>();
  for (const sid of segments) {
    const s = view.getSegment(sid)!;
    for (const nid of [s.start, s.end]) {
      const n = view.getNode(nid)!;
      if (n.segments.some((x) => !view.getSegment(x)?.ring)) nodes.add(nid);
    }
  }
  return { id, center: ring.center, islandRadius: ring.islandRadius, lanes, segments, junctions: [...nodes].sort((a, b) => a - b) };
}

// ---------- 找臂 ----------

interface ArmCut {
  readonly segmentId: SegmentId;
  /** 保留的一段：t0～t1；ringAtStart / ringAtEnd 表示这一段的起点、终点是接环点（新节点）。 */
  readonly t0: number;
  readonly t1: number;
  readonly ringAtStart: boolean;
  readonly ringAtEnd: boolean;
  /** 延伸：末端接环点不在原曲线上，在这个位置（原末端节点沿切向延长）。 */
  readonly extendTo?: Vec2;
}

interface TouchedSegment {
  readonly segment: RoadSegment;
  readonly cuts: ArmCut[];
  /** 切分记录用：各保留段和被去掉的段按 t 排列。 */
  readonly parts: { readonly t0: number; readonly t1: number; readonly keep: ArmCut | null }[];
}

const SAMPLES = 200;

/** 曲线与圆周的交点参数 t，升序。 */
function circleCrossings(bz: CubicBezier, center: Vec2, radius: number): number[] {
  const f = (t: number) => distance(bezierPoint(bz, t), center) - radius;
  const out: number[] = [];
  let prevT = 0;
  let prev = f(0);
  for (let i = 1; i <= SAMPLES; i++) {
    const t = i / SAMPLES;
    const cur = f(t);
    if ((prev < 0 && cur >= 0) || (prev >= 0 && cur < 0)) {
      let lo = prevT;
      let hi = t;
      const flo = prev < 0;
      for (let k = 0; k < 50; k++) {
        const mid = (lo + hi) / 2;
        if (f(mid) < 0 === flo) lo = mid;
        else hi = mid;
      }
      out.push((lo + hi) / 2);
    }
    prevT = t;
    prev = cur;
  }
  return out;
}

function rejectReason(seg: RoadSegment): string | null {
  if (seg.ring) return '与另一个环岛重叠，不能在环岛上再建环岛';
  if (seg.startShift !== undefined || seg.endShift !== undefined || (seg.auxLanes?.length ?? 0) > 0) return '接匝道、带变速车道的路段不能并入环岛';
  if (isCombinedSectionId(seg.crossSectionId)) return '主辅路路段不能并入环岛';
  return null;
}

// ---------- 规划 ----------

interface ArmPoint {
  readonly position: Vec2;
  readonly elevation: number;
  /** 圆周上的方位角（弧度，atan2，(-π, π]）。 */
  readonly angle: number;
  /** 臂路段（环外的那段）的新 id。 */
  segmentId: SegmentId;
  nodeId: NodeId;
}

export function planAddRoundabout(network: RoadNetwork | PlanBase, req: RoundaboutRequest): RoundaboutPlanResult {
  const base = toPlanBase(network);
  const errors: string[] = [];
  const warnings: string[] = [];
  const { center, islandRadius, lanes } = req;
  if (!(islandRadius >= ROUNDABOUT_MIN_ISLAND_RADIUS)) return fail([`中心岛半径不能小于 ${ROUNDABOUT_MIN_ISLAND_RADIUS} m`]);
  const layout = ringLayout(islandRadius, lanes);
  const Rc = layout.centerRadius;

  const reach = Rc + EXTEND_REACH + layout.width;
  const candidates = base.querySegments({ minX: center.x - reach, minY: center.y - reach, maxX: center.x + reach, maxY: center.y + reach });
  const inside = (p: Vec2) => distance(p, center) < Rc;

  // 1 逐条路段分类：整条在环内去掉；穿过圆周的截成臂；末端指向圆心的断头延伸到圆周
  const touched = new Map<SegmentId, TouchedSegment>();
  const removeSegments = new Set<SegmentId>();
  const insideNodes = new Set<NodeId>();
  const extendedEnds = new Set<NodeId>();
  for (const sid of candidates) {
    const seg = base.getSegment(sid) as RoadSegment;
    const bz = base.getCurve(sid)!.bezier;
    const a = base.getNode(seg.start)!;
    const b = base.getNode(seg.end)!;
    const aIn = inside(a.position);
    const bIn = inside(b.position);
    const ts = circleCrossings(bz, center, Rc);
    let cuts: ArmCut[] = [];
    let parts: TouchedSegment['parts'] = [];
    if (aIn && bIn) {
      removeSegments.add(sid);
      insideNodes.add(seg.start);
      insideNodes.add(seg.end);
      continue;
    } else if (aIn || bIn) {
      if (ts.length === 0) {
        errors.push('环内有道路没有穿出圆周，请先调整道路或圆心');
        continue;
      }
      if (aIn) {
        const tb = ts[ts.length - 1]!;
        const cut: ArmCut = { segmentId: sid, t0: tb, t1: 1, ringAtStart: true, ringAtEnd: false };
        cuts = [cut];
        parts = [{ t0: 0, t1: tb, keep: null }, { t0: tb, t1: 1, keep: cut }];
        insideNodes.add(seg.start);
      } else {
        const ta = ts[0]!;
        const cut: ArmCut = { segmentId: sid, t0: 0, t1: ta, ringAtStart: false, ringAtEnd: true };
        cuts = [cut];
        parts = [{ t0: 0, t1: ta, keep: cut }, { t0: ta, t1: 1, keep: null }];
        insideNodes.add(seg.end);
      }
    } else if (ts.length >= 2) {
      const ta = ts[0]!;
      const tb = ts[ts.length - 1]!;
      const c1: ArmCut = { segmentId: sid, t0: 0, t1: ta, ringAtStart: false, ringAtEnd: true };
      const c2: ArmCut = { segmentId: sid, t0: tb, t1: 1, ringAtStart: true, ringAtEnd: false };
      cuts = [c1, c2];
      parts = [{ t0: 0, t1: ta, keep: c1 }, { t0: ta, t1: tb, keep: null }, { t0: tb, t1: 1, keep: c2 }];
    } else {
      // 没碰到圆周：只有断头末端指向圆心时才延伸过去
      for (const end of ['start', 'end'] as const) {
        const node = end === 'start' ? a : b;
        if (node.segments.length !== 1) continue;
        const ext = extensionPoint(bz, end, node.position, center, Rc);
        if (!ext) continue;
        const cut: ArmCut = { segmentId: sid, t0: 0, t1: 1, ringAtStart: end === 'start', ringAtEnd: end === 'end', extendTo: ext };
        cuts.push(cut);
        parts = [{ t0: 0, t1: 1, keep: cut }];
        extendedEnds.add(end === 'start' ? seg.start : seg.end);
        break;
      }
      if (cuts.length === 0) continue;
    }
    // 不能碰的路段：环岛、匝道、主辅路
    const why = rejectReason(seg);
    if (why) {
      errors.push(why);
      continue;
    }
    touched.set(sid, { segment: seg, cuts, parts });
  }
  // 环内的路段如果自己带不能并入的标记，同样拒绝
  for (const sid of removeSegments) {
    const why = rejectReason(base.getSegment(sid) as RoadSegment);
    if (why) errors.push(why);
  }
  // 环外两端都在圆周外、但两端都不是环内节点的整条环道路段：另一个环岛（和它相交）
  if (errors.length > 0) return fail(dedupe(errors), warnings);

  // 环内节点上的路段必须都被处理（去掉或截成臂），否则会留下断在环里的路段
  const removedNodes: NodeId[] = [...insideNodes, ...extendedEnds].sort((x, y) => x - y);
  for (const nid of removedNodes) {
    const n = base.getNode(nid)!;
    for (const sid of n.segments) {
      if (!touched.has(sid) && !removeSegments.has(sid)) errors.push('环内的节点连着环外没有穿出圆周的道路，请先调整道路或圆心');
    }
  }
  if (errors.length > 0) return fail(dedupe(errors), warnings);

  // 2 臂的接环点：每个保留的臂一个
  const armCuts: { cut: ArmCut; touched: TouchedSegment }[] = [];
  for (const t of touched.values()) for (const cut of t.cuts) armCuts.push({ cut, touched: t });
  const armCount = armCuts.length;
  if (armCount < 2) return fail(['环岛至少要接 2 条道路：圆周附近没有足够的道路穿过或指向圆心'], warnings);
  if (armCount > ROUNDABOUT_MAX_ARMS) return fail([`环岛最多接 ${ROUNDABOUT_MAX_ARMS} 条道路（现在有 ${armCount} 条）`], warnings);

  const piecesOf = (c: ArmCut): CubicBezier => {
    const bz = base.getCurve(c.segmentId)!.bezier;
    if (c.extendTo) return c.ringAtEnd ? moveBezierEnd(bz, c.extendTo) : moveBezierStart(bz, c.extendTo);
    return subBezier(bz, c.t0, c.t1);
  };
  const ringPointOf = (c: ArmCut, piece: CubicBezier): { position: Vec2; elevation: number } => {
    const position = c.ringAtStart ? piece.p0 : piece.p3;
    const seg = base.getSegment(c.segmentId) as RoadSegment;
    const curve = base.getCurve(c.segmentId)!;
    const t = c.extendTo ? (c.ringAtStart ? 0 : 1) : c.ringAtStart ? c.t0 : c.t1;
    return { position, elevation: segmentElevationAt(base, seg, lengthAtT(curve.table, t), curve.length) };
  };

  // 编号：先臂的新路段，再环道路段、节点
  let nextSeg = base.peekNextSegmentId();
  let nextNode = base.peekNextNodeId();
  const tempIds: SegmentId[] = [];
  const armPieces = armCuts.map(({ cut, touched: t }) => {
    const piece = piecesOf(cut);
    const point = ringPointOf(cut, piece);
    const h = point.elevation - base.ground.heightAt(point.position.x, point.position.y);
    if (!onSurfaceLevel(h)) errors.push(h > 0 ? '桥上不能建环岛' : '隧道里不能建环岛');
    const angle = Math.atan2(point.position.y - center.y, point.position.x - center.x);
    return { cut, touched: t, piece, point, angle };
  });
  if (errors.length > 0) return fail(dedupe(errors), warnings);
  // 按逆时针（方位角升序）排
  armPieces.sort((x, y) => x.angle - y.angle);
  const arms: (ArmPoint & { cut: ArmCut; piece: CubicBezier; touched: TouchedSegment })[] = armPieces.map((p) => ({
    position: p.point.position,
    elevation: p.point.elevation,
    angle: p.angle,
    segmentId: nextSeg++,
    nodeId: nextNode++,
    cut: p.cut,
    piece: p.piece,
    touched: p.touched,
  }));
  // 被去掉的中间段、内侧段的临时 id 在新路段之后分配
  const splitOf = new Map<SegmentId, SegmentSplit>();
  for (const t of touched.values()) {
    const ids: SegmentId[] = [];
    const at: number[] = [];
    const curve = base.getCurve(t.segment.id)!;
    for (let k = 0; k < t.parts.length; k++) {
      const part = t.parts[k]!;
      if (part.keep) ids.push(arms.find((a) => a.cut === part.keep)!.segmentId);
      else {
        const temp = nextSeg++;
        tempIds.push(temp);
        ids.push(temp);
      }
      if (k > 0) at.push(lengthAtT(curve.table, part.t0) / curve.length);
    }
    splitOf.set(t.segment.id, { whole: t.segment.id, pieces: ids, at });
  }

  // 3 环道：臂接环点之间逆时针连成一圈，圆心角超过 120° 的在中间加分段点
  const ringSegs: RoadSegment[] = [];
  const midNodes: RoadNode[] = [];
  const ringId = nextSeg;
  const ringInfo: RingInfo = { id: ringId, center: { x: center.x, y: center.y }, islandRadius };
  const speed = ringSpeedKmh(islandRadius);
  const presetSpeed = BUILTIN_CROSS_SECTIONS.find((c) => c.id === layout.crossSectionId)!.speedLimitKmh;
  const ringNodesAdded: RoadNode[] = [];
  const inRing = new Map<NodeId, SegmentId[]>();
  const link = (nid: NodeId, sid: SegmentId) => inRing.set(nid, [...(inRing.get(nid) ?? []), sid]);
  const arcPoint = (angle: number): Vec2 => ({ x: center.x + Rc * Math.cos(angle), y: center.y + Rc * Math.sin(angle) });
  const arcSegment = (from: NodeId, to: NodeId, a0: number, a1: number): RoadSegment => {
    const d = a1 - a0;
    const k = (4 / 3) * Math.tan(d / 4) * Rc;
    const p0 = arcPoint(a0);
    const p3 = arcPoint(a1);
    const c1 = add(p0, scale({ x: -Math.sin(a0), y: Math.cos(a0) }, k));
    const c2 = sub(p3, scale({ x: -Math.sin(a1), y: Math.cos(a1) }, k));
    const seg: RoadSegment = { id: nextSeg++, start: from, end: to, c1, c2, crossSectionId: layout.crossSectionId, ring: ringInfo };
    if (speed !== presetSpeed) seg.speedLimitKmh = speed;
    link(from, seg.id);
    link(to, seg.id);
    return seg;
  };
  for (let i = 0; i < arms.length; i++) {
    const from = arms[i]!;
    const to = arms[(i + 1) % arms.length]!;
    let a0 = from.angle;
    let a1 = to.angle;
    while (a1 <= a0 + 1e-6) a1 += 2 * Math.PI;
    if (i === arms.length - 1 && arms.length === 1) a1 = a0 + 2 * Math.PI;
    const pieces = a1 - a0 > MAX_ARC_ANGLE ? Math.ceil((a1 - a0) / (Math.PI / 2)) : 1;
    let prevNode = from.nodeId;
    let prevAngle = a0;
    for (let k = 1; k <= pieces; k++) {
      const angle = k === pieces ? a1 : a0 + ((a1 - a0) * k) / pieces;
      if (k < pieces) {
        const id = nextNode++;
        const pos = arcPoint(angle);
        const frac = k / pieces;
        const seg = arcSegment(prevNode, id, prevAngle, angle);
        ringSegs.push(seg);
        midNodes.push({ id, position: pos, elevation: from.elevation + (to.elevation - from.elevation) * frac, segments: [], splitPoint: true });
        prevNode = id;
        prevAngle = angle;
      } else {
        ringSegs.push(arcSegment(prevNode, to.nodeId, prevAngle, angle));
      }
    }
  }

  // 4 节点：接环点（T 形路口）、分段点
  const sign = req.armSign === undefined ? 'yield' : req.armSign;
  for (const a of arms) {
    const node: RoadNode = {
      id: a.nodeId,
      position: { x: a.position.x, y: a.position.y },
      elevation: a.elevation,
      segments: [a.segmentId, ...(inRing.get(a.nodeId) ?? [])].sort((x, y) => x - y),
      control: { kind: 'unsignalized', signs: sign === null ? [] : [{ approach: a.segmentId, sign }] },
      uturnMode: 'none',
    };
    ringNodesAdded.push(node);
  }
  for (const m of midNodes) m.segments = (inRing.get(m.id) ?? []).sort((x, y) => x - y);

  // 5 臂路段：每条被截的原路段换成新 id 的臂；原来两端节点上的路段 id 跟着换，设定带过去
  const armSegs: RoadSegment[] = [];
  const renamedAt = new Map<NodeId, Map<SegmentId, SegmentId>>();
  for (const a of arms) {
    const src = a.touched.segment;
    const seg: RoadSegment = { ...cloneSegment(src), id: a.segmentId };
    seg.c1 = { x: a.piece.p1.x, y: a.piece.p1.y };
    seg.c2 = { x: a.piece.p2.x, y: a.piece.p2.y };
    if (a.cut.ringAtStart) {
      seg.start = a.nodeId;
      delete seg.startApproach;
      const far = src.end;
      renamedAt.set(far, (renamedAt.get(far) ?? new Map()).set(src.id, seg.id));
    } else {
      seg.end = a.nodeId;
      delete seg.endApproach;
      const far = src.start;
      renamedAt.set(far, (renamedAt.get(far) ?? new Map()).set(src.id, seg.id));
    }
    armSegs.push(seg);
  }
  const added = (id: SegmentId) => armSegs.find((s) => s.id === id);
  const nodesModified: { before: RoadNode; after: RoadNode }[] = [];
  const nodesRemoved = new Set(removedNodes);
  for (const [nid, renamed] of renamedAt) {
    if (nodesRemoved.has(nid)) continue;
    const before = cloneNode(base.getNode(nid) as RoadNode);
    const after = cloneNode(before);
    after.segments = after.segments.map((x) => renamed.get(x) ?? x).sort((x, y) => x - y);
    carryJunctionSettings(before, after, renamed, { base, after: (x) => added(x) ?? base.getSegment(x) });
    nodesModified.push({ before, after });
  }
  nodesModified.sort((x, y) => x.after.id - y.after.id);

  const changeset: Changeset = {
    nodes: {
      added: [...ringNodesAdded, ...midNodes],
      removed: removedNodes.map((id) => cloneNode(base.getNode(id) as RoadNode)),
      modified: nodesModified,
    },
    segments: {
      added: [...armSegs, ...ringSegs],
      removed: [...touched.keys(), ...removeSegments].sort((x, y) => x - y).map((id) => cloneSegment(base.getSegment(id) as RoadSegment)),
      modified: [],
    },
    splits: [...touched.keys()].sort((x, y) => x - y).map((id) => splitOf.get(id)!),
    ...(tempIds.length > 0 ? { tempSegments: tempIds } : {}),
  };

  // 6 检查：规则（臂数、半径、交织、夹角、等级、坡度）和路口形状、重叠
  advise(base, arms, islandRadius, lanes, errors, warnings);
  const newIds = [...armSegs, ...ringSegs].map((s) => s.id);
  if (errors.length === 0) checkPlannedChange(base, changeset, newIds, errors, warnings);
  if (errors.length > 0) return fail(dedupe(errors), dedupe(warnings));
  return {
    ok: true,
    changeset,
    warnings: dedupe(warnings),
    roundaboutId: ringId,
    ringSegmentIds: ringSegs.map((s) => s.id),
    ringNodeIds: arms.map((a) => a.nodeId),
    armSegmentIds: arms.map((a) => a.segmentId),
    laneLinksReset: laneLinksResetBy(changeset),
    controlReset: controlResetBy(changeset),
  };
}

/** 断头末端沿切向延长能碰到圆周、且基本指向圆心时，返回碰到的点；否则 null。 */
function extensionPoint(bz: CubicBezier, end: 'start' | 'end', node: Vec2, center: Vec2, radius: number): Vec2 | null {
  const outward = normalize(end === 'end' ? bezierTangent(bz, 1) : scale(bezierTangent(bz, 0), -1));
  const toCenter = sub(center, node);
  const dist = Math.hypot(toCenter.x, toCenter.y);
  if (dist <= radius) return null;
  const cosAngle = dot(outward, toCenter) / dist;
  if (cosAngle < Math.cos(EXTEND_MAX_ANGLE)) return null;
  const b = dot(outward, sub(node, center));
  const c = dist * dist - radius * radius;
  const disc = b * b - c;
  if (disc < 0) return null;
  const lambda = -b - Math.sqrt(disc);
  if (lambda < 0 || lambda > EXTEND_REACH) return null;
  return add(node, scale(outward, lambda));
}

function dedupe(xs: string[]): string[] {
  return [...new Set(xs)];
}

/** 规范对照：硬错误进 errors，建议进 warnings。 */
function advise(
  base: PlanBase,
  arms: readonly (ArmPoint & { touched: TouchedSegment; cut: ArmCut })[],
  islandRadius: number,
  lanes: RingLanes,
  errors: string[],
  warnings: string[],
): void {
  const speed = ringSpeedKmh(islandRadius);
  if (islandRadius < ROUNDABOUT_ADVISED_RADIUS_MIN) warnings.push(`中心岛半径 ${islandRadius.toFixed(0)} m 小于 GB 50647 建议的 ${ROUNDABOUT_ADVISED_RADIUS_MIN}～${ROUNDABOUT_ADVISED_RADIUS_MAX} m`);
  if (islandRadius < RING_SPEEDS[0]!.radius) warnings.push(`中心岛半径小于 CJJ 152 表 4.6.2-1 的最小值 ${RING_SPEEDS[0]!.radius} m（环道设计速度 ${speed} km/h）`);
  if (arms.length > ROUNDABOUT_ADVISED_ARMS) warnings.push(`环岛接了 ${arms.length} 条道路，新建不宜多于 ${ROUNDABOUT_ADVISED_ARMS} 条（JTG/T 3322 第 5.1.3 条）`);
  // 夹角和交织长度
  const gaps: number[] = [];
  for (let i = 0; i < arms.length; i++) {
    let d = arms[(i + 1) % arms.length]!.angle - arms[i]!.angle;
    while (d <= 1e-6) d += 2 * Math.PI;
    gaps.push(d);
  }
  const weave = minWeavingLength(speed);
  const tooShort = gaps.filter((d) => d * islandRadius < weave).length;
  if (tooShort > 0) warnings.push(`${tooShort} 处相邻两条道路之间的交织段短于 ${weave} m（环道设计速度 ${speed} km/h，CJJ 152 表 4.6.2-2）`);
  if (arms.length > 2 && Math.max(...gaps) > ANGLE_IMBALANCE * Math.min(...gaps)) warnings.push('相邻道路的夹角相差较大，环岛宜接夹角大致相等的道路（CJJ 152 第 4.6.1 条）');
  // 道路等级、进口车道数、纵坡
  const classes = new Set<string>();
  let wide = false;
  let steep = false;
  for (const a of arms) {
    const src = a.touched.segment;
    const cs = base.getCrossSection(src.crossSectionId);
    if (cs) {
      classes.add(cs.roadClass);
      const forward = cs.elements.filter((e) => e.kind === 'lane' && e.direction === 'forward' && e.use !== 'bike').length;
      const backward = cs.elements.filter((e) => e.kind === 'lane' && e.direction === 'backward' && e.use !== 'bike').length;
      if (Math.max(forward, backward) > lanes) wide = true;
    }
    const curve = base.getCurve(src.id)!;
    const za = base.getNode(src.start)!.elevation;
    const zb = base.getNode(src.end)!.elevation;
    if (curve.length > 0 && Math.abs(zb - za) / curve.length >= ARM_GRADE_ADVISED) steep = true;
  }
  if (classes.has('expressway') || classes.has('highway')) errors.push('快速路、高速公路不能接环岛');
  else if (classes.has('arterial')) warnings.push('常规环形交叉口不宜用于主干路相交的路口（CJJ 152 第 4.6.1 条、GB 50647 第 4.4.1 条）');
  if (wide) warnings.push(`有道路单向车道数多于环道的 ${lanes} 条，环道车道数不应少于进口车道数（JTG/T 3322 第 5.6.1 条）`);
  if (steep) warnings.push(`有道路纵坡不小于 ${ARM_GRADE_ADVISED * 100}%，不宜采用环形平面交叉（CJJ 152 第 4.6.1 条）`);
}

// ---------- 拆除、修改 ----------

/** 拆掉环岛的环道：环道路段和只连环道的分段点删掉，臂接环处的节点留下，变成断头（原来的臂保持原样）。 */
export function planRemoveRoundabout(network: RoadNetwork | PlanBase, roundaboutId: SegmentId): RoundaboutRemovePlan {
  const base = toPlanBase(network);
  const segIds = ringSegmentIdsOf(base, roundaboutId);
  if (segIds.length === 0) return fail(['这个环岛已不存在']);
  const ringSet = new Set(segIds);
  const nodeIds = new Set<NodeId>();
  for (const sid of segIds) {
    const s = base.getSegment(sid)!;
    nodeIds.add(s.start);
    nodeIds.add(s.end);
  }
  const removedNodes: RoadNode[] = [];
  const modified: { before: RoadNode; after: RoadNode }[] = [];
  for (const nid of [...nodeIds].sort((x, y) => x - y)) {
    const before = cloneNode(base.getNode(nid) as RoadNode);
    const rest = before.segments.filter((x) => !ringSet.has(x));
    if (rest.length === 0) {
      removedNodes.push(before);
      continue;
    }
    const after = cloneNode(before);
    after.segments = rest;
    carryJunctionSettings(before, after, new Map(), { base, after: (x) => base.getSegment(x) });
    delete after.control;
    delete after.uturnMode;
    modified.push({ before, after });
  }
  const changeset: Changeset = {
    nodes: { added: [], removed: removedNodes, modified },
    segments: { added: [], removed: segIds.map((id) => cloneSegment(base.getSegment(id) as RoadSegment)), modified: [] },
  };
  return { ok: true, changeset, warnings: [], laneLinksReset: laneLinksResetBy(changeset), controlReset: controlResetBy(changeset) };
}

export interface RoundaboutChange {
  readonly islandRadius?: number;
  readonly lanes?: RingLanes;
  readonly armSign?: ApproachSignKind | null;
}

/** 改中心岛半径、车道数：先拆环道，再按新参数在同一个圆心重建；臂在新的圆周上重新接环（变长的臂被截短，变短的断头沿切向延伸）。 */
export function planChangeRoundabout(network: RoadNetwork | PlanBase, roundaboutId: SegmentId, change: RoundaboutChange): RoundaboutPlanResult {
  const base = toPlanBase(network);
  const first = ringSegmentIdsOf(base, roundaboutId)[0];
  if (first === undefined) return fail(['这个环岛已不存在']);
  const ring = base.getSegment(first)!.ring!;
  const lanes: RingLanes = base.getSegment(first)!.crossSectionId === 'ring-2' ? 2 : 1;
  const removal = planRemoveRoundabout(base, roundaboutId);
  if (!removal.ok) return removal;
  const next = planAddRoundabout(extendBase(base, removal.changeset), {
    center: ring.center,
    islandRadius: change.islandRadius ?? ring.islandRadius,
    lanes: change.lanes ?? lanes,
    ...(change.armSign !== undefined ? { armSign: change.armSign } : {}),
  });
  if (!next.ok) return next;
  return { ...next, changeset: combineChangesets(removal.changeset, next.changeset) };
}

/** 环岛的环道路段：在圆心附近按环岛 id 查，环道路段被分段、改建后 id 不再连续也能找全。 */
function ringSegmentIdsOf(base: PlanBase, roundaboutId: SegmentId): SegmentId[] {
  const head = base.getSegment(roundaboutId);
  if (!head?.ring || head.ring.id !== roundaboutId) return [];
  const { center, islandRadius } = head.ring;
  const r = islandRadius + 40;
  const near = base.querySegments({ minX: center.x - r, minY: center.y - r, maxX: center.x + r, maxY: center.y + r });
  return [...near].filter((id) => base.getSegment(id)?.ring?.id === roundaboutId).sort((a, b) => a - b);
}
