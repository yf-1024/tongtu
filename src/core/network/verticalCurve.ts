import { computeJunctionLayout } from '../geometry/junctionLayout';
import { nodeType } from '../geometry/nodeType';
import type { JunctionKind } from '../geometry/types';
import { type VerticalLimit, limitLevel, lowLimitText, verticalCurveLimit } from './alignment';
import { isTerrainSegment } from './terrainSegment';
import { speedOf } from './segmentSpeed';
import type { NodeId } from './types';
import type { NetworkView, ReadonlyRoadNode, ReadonlyRoadSegment } from './view';

// 竖曲线（M5-P142）：2 条路段相接的节点（延续节点、变宽点）上，两侧坡度不同时在节点处自动加一段抛物线。
// 节点高程是变坡点（两条坡度线的交点），路面在节点处偏离变坡点 dg·T/4；切线长 T 两侧相等，不超过各路段可用长度的一半，
// 所以同一路段两端的竖曲线不重叠，也不伸进路口。半径、长度不够规范值时照样修，由 verticalCurveWarnings 提示。
// 规范：匝道 JTG/T D21-2014 表 8.3.3，其余 CJJ 37-2012（2016 年版）第 6.3.6 条。

/** 坡度差小于这个值不加竖曲线（同一坡度上切分出的节点，两侧坡度只差舍入误差）。 */
const MIN_GRADE_CHANGE = 1e-4;

export interface VerticalCurve {
  readonly nodeId: NodeId;
  /** 切线长 T（米）：曲线占节点两侧各 T，总长 2T。 */
  readonly half: number;
  /** 坡度变化 g2 − g1（小数，沿行驶方向，与行驶方向无关）：正为凹形（谷底），负为凸形（顶点）。 */
  readonly dg: number;
  /** 采用的限速（km/h）和按匝道还是城市道路对照。 */
  readonly speedKmh: number;
  readonly kind: 'ramp' | 'urban';
}

/** 离节点 x 米处路面相对"两条坡度线"的高程修正（x ≥ T 时为 0）：dg·(T − x)² / (4T)。 */
export function verticalOffset(c: Pick<VerticalCurve, 'half' | 'dg'>, x: number): number {
  if (x >= c.half) return 0;
  const d = c.half - Math.max(0, x);
  return (c.dg * d * d) / (4 * c.half);
}

/** 节点处的路面高程：节点高程 + dg·T/4。 */
export function curveSurfaceElevation(nodeElevation: number, c: VerticalCurve | null): number {
  return c ? nodeElevation + verticalOffset(c, 0) : nodeElevation;
}

/**
 * 节点上的竖曲线；没有时为 null。条件：恰好 2 条不同的路段、没有掉头开口、节点类型是延续或变宽（两侧退让为 0）、坡度差 ≥ 1e-4。
 * knownKind 是调用方已经算出的节点类型，给了就不再重算。
 */
export function nodeVerticalCurve(view: NetworkView, nodeId: NodeId, knownKind?: JunctionKind): VerticalCurve | null {
  const node = view.getNode(nodeId);
  if (!node || node.segments.length !== 2 || node.segments[0] === node.segments[1] || node.uturnOpening || node.midCrossing || node.sideOpening) return null;
  const sa = view.getSegment(node.segments[0]!);
  const sb = view.getSegment(node.segments[1]!);
  if (!sa || !sb || sa.start === sa.end || sb.start === sb.end) return null;
  // 贴地路段的路面已按平顺后的地形走，不再加竖曲线
  if (isTerrainSegment(view, sa) || isTerrainSegment(view, sb)) return null;
  const la = view.getCurve(sa.id)?.length;
  const lb = view.getCurve(sb.id)?.length;
  if (!la || !lb) return null;
  const up = (seg: ReadonlyRoadSegment, len: number): number => {
    const far = view.getNode(seg.start === nodeId ? seg.end : seg.start);
    return (far!.elevation - node.elevation) / len;
  };
  const dg = up(sa, la) + up(sb, lb);
  if (Math.abs(dg) < MIN_GRADE_CHANGE) return null;
  const kind = knownKind ?? nodeType(view, nodeId)?.kind;
  if (kind !== 'continuation' && kind !== 'transition') return null;
  const ca = view.getCrossSection(sa.crossSectionId);
  const cb = view.getCrossSection(sb.crossSectionId);
  const ramp = ca?.roadClass === 'ramp' && cb?.roadClass === 'ramp';
  const speedKmh = Math.min(speedOf(view, sa), speedOf(view, sb));
  const limit = verticalCurveLimit(ramp ? 'ramp' : 'urban', dg > 0 ? 'sag' : 'crest', speedKmh);
  const wantLength = Math.max(limit.radius.general * Math.abs(dg), limit.length.general);
  // 切线长不超过各路段可用长度（扣掉另一端路口的退让）的一半：同一路段两端的竖曲线不重叠，也不伸进路口
  const half = Math.min(wantLength / 2, usable(view, sa, nodeId, la) / 2, usable(view, sb, nodeId, lb) / 2);
  if (!(half > 0)) return null;
  return { nodeId, half, dg, speedKmh, kind: ramp ? 'ramp' : 'urban' };
}

/** 路段两端的竖曲线；没有时为 null。 */
export function segmentVerticalCurves(view: NetworkView, seg: ReadonlyRoadSegment): { start: VerticalCurve | null; end: VerticalCurve | null } {
  return { start: nodeVerticalCurve(view, seg.start), end: nodeVerticalCurve(view, seg.end) };
}

/** 路段 seg 在节点 nodeId 一侧可以放竖曲线的长度：全长；另一端是路口时扣掉路口在这条路段上的退让。 */
function usable(view: NetworkView, seg: ReadonlyRoadSegment, nodeId: NodeId, length: number): number {
  const farId = seg.start === nodeId ? seg.end : seg.start;
  if (nodeType(view, farId)?.kind !== 'junction') return length;
  const layout = computeJunctionLayout(view, farId);
  const end = seg.start === farId ? 'start' : 'end';
  const arm = layout!.arms.findIndex((a) => a.segmentId === seg.id && a.end === end);
  return Math.max(0, length - layout!.cuts[arm]!.cutback);
}

/** 路段上弧长 s 处（路段全长 length）的竖曲线高程修正：两端竖曲线之和。 */
export function curvesOffsetAt(curves: { start: VerticalCurve | null; end: VerticalCurve | null }, s: number, length: number): number {
  let d = 0;
  if (curves.start) d += verticalOffset(curves.start, s);
  if (curves.end) d += verticalOffset(curves.end, length - s);
  return d;
}

export function hasVerticalCurve(curves: { start: VerticalCurve | null; end: VerticalCurve | null }): boolean {
  return curves.start !== null || curves.end !== null;
}

/** 竖曲线的实际半径（米）：总长 / |坡度变化|。 */
export function curveRadius(c: VerticalCurve): number {
  return (2 * c.half) / Math.abs(c.dg);
}

/** 竖曲线形状对应的限值（一般值、极限值）。 */
function limitOf(c: VerticalCurve): VerticalLimit {
  return verticalCurveLimit(c.kind, c.dg > 0 ? 'sag' : 'crest', c.speedKmh);
}

/** 竖曲线半径达到一般值；容差与 verticalCurveWarnings 相同。 */
export function curveMeetsGeneral(c: VerticalCurve): boolean {
  return limitLevel(curveRadius(c), limitOf(c).radius, 1e-9) === 'ok';
}

/** 节点处竖曲线低于规范的提示（半径、长度各最多一句）；没有竖曲线或都满足时为空。 */
export function verticalCurveWarnings(view: NetworkView, nodeId: NodeId): string[] {
  const c = nodeVerticalCurve(view, nodeId);
  if (!c) return [];
  const limit = limitOf(c);
  const name = c.dg > 0 ? '凹形竖曲线' : '凸形竖曲线';
  const out: string[] = [];
  const r = curveRadius(c);
  // 放得下时竖曲线按一般值取长度，半径回算恰好等于一般值，浮点舍入会略小于一般值：给 1e-9 的相对容差
  const radius = lowLimitText(`${name}半径`, r, 'm', limit.radius, 1e-9);
  if (radius) out.push(radius);
  // 坡度差很小时半径远大于规范值，曲线再短也平顺：只有半径不达标时才对照最小长度
  const length = r < limit.radius.general ? lowLimitText(`${name}长度`, 2 * c.half, 'm', limit.length) : null;
  if (length) out.push(length);
  return out;
}

/** 节点高程（绝对）加竖曲线修正后的路面高程。 */
export function nodeSurfaceElevation(view: NetworkView, node: ReadonlyRoadNode, knownKind?: JunctionKind): number {
  return curveSurfaceElevation(node.elevation, nodeVerticalCurve(view, node.id, knownKind));
}
