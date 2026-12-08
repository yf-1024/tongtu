import type { CurveFrame } from '../math/curve';
import { isSelfIntersecting, signedArea } from '../math/polygon';
import type { Vec2 } from '../math/types';
import { cross, dot, rightNormal, sub } from '../math/vec';
import { isCombinedSectionId, mainPartFlags, parseCombinedSectionId } from '../network/combinedSection';
import { isMotorUse, isOneWay } from '../network/crossSections';
import { nodeOnTerrain } from '../network/terrainSegment';
import type { NodeId, RoadClass } from '../network/types';
import type { NetworkView, ReadonlyRoadNode } from '../network/view';
import { type BendShape, buildBend } from './bend';
import { CONTINUATION_MAX_DEVIATION } from './constants';
import { endFrame, lateralPoint } from './frames';
import { type ArmContext, collectArms, throughBend } from './junctionArms';
import { onSurfaceLevel } from './nodeType';

// 辅路接入口（docs/modules/side-join.md）：横路从一侧丁字接到主辅路上时，只接这一侧的辅路。
// 主路、对侧辅路、两条主辅分隔带和中央分隔带都从节点上连续通过；只有这一侧辅路的外侧（非机动车道、人行道）
// 在路口范围里断开，横路从断开处接进来。几何上是一条穿过节点的弯道（bend.ts）加一块开口路面。
// 判断条件和默认按横路等级见决策记录 2026-12-07-横路只接一侧辅路。

/** 接入口的位置：两条直通的组合臂、横路臂、接的是哪一侧的辅幅。 */
export interface SideJoinSite {
  /** 直通的两条组合臂在 arms 里的序号：A 驶入节点（end 端），B 驶出节点（start 端）。 */
  readonly through: readonly [number, number];
  readonly cross: number;
  /** 横路在组合路段自身坐标系（面向 start → end）的哪一侧。 */
  readonly side: 'left' | 'right';
  /** 横路接的这一侧辅幅在组合横断面里的幅序。 */
  readonly sidePart: number;
  /** 横路的道路等级。 */
  readonly crossClass: RoadClass;
}

/** 接入口的布局：端口退让、弯道、开口路面和两侧转角人行道。 */
export interface SideJoinPlan {
  readonly through: readonly [number, number];
  readonly cross: number;
  readonly side: 'left' | 'right';
  /** 横路接的这一侧辅幅在组合横断面里的幅序。 */
  readonly sidePart: number;
  /** 两条组合臂的退让（从各自的端口往里量，也就是开口沿这条路伸进路段的长度）。 */
  readonly clip: readonly [number, number];
  /** 横路端口离节点的距离。 */
  readonly port: number;
  /** 开口里不画、在路口范围断开的元素序号（组合横断面自身顺序）。 */
  readonly drop: readonly number[];
  /** 两条组合臂之间的弯道（只画没断开的元素）。 */
  readonly bend: BendShape;
  /** 开口路面（世界坐标，逆时针）。 */
  readonly openingPolygon: readonly Vec2[];
  /** 横路两侧的转角人行道（世界坐标，逆时针）。 */
  readonly corners: readonly (readonly Vec2[])[];
  /** 转角人行道的外缘（世界坐标，外侧在前进方向右侧），按 through 的两个臂对应；没有这个转角时为 null。地形边坡用。 */
  readonly outerEdges: readonly (readonly Vec2[] | null)[];
}

/** 横路端口离组合路段外缘的余量（米）。 */
const PORT_CLEARANCE = 0.2;
/** 开口沿组合路段越过横路外缘的余量（米）。 */
const CLIP_MARGIN = 0.3;
/** 交角不小于这个值（弧度，70°）。 */
const MIN_CROSS_ANGLE = (70 * Math.PI) / 180;
const MAX_ITERATIONS = 4;

/**
 * 节点能不能做辅路接入口（决策记录"什么条件下是接入口"）：3 条臂；两条同一个组合横断面、方向一致、直通；
 * 横路是普通道路、整个在组合路段一侧、交角不小于 70°；这一侧最外一幅是单向辅幅；
 * 两条组合臂没有端点偏移、附加车道和进口道展宽，不在桥上或隧道里，不是主路下穿、上跨的分开段。
 * 返回位置信息（不含几何）；不满足时为 null。
 */
export function sideJoinSite(view: NetworkView, node: ReadonlyRoadNode, arms: readonly ArmContext[]): SideJoinSite | null {
  if (arms.length !== 3) return null;
  // 两条组合臂是同一个组合横断面：一条驶入节点（end 端），一条驶出（start 端）
  const combined = [0, 1, 2].filter((i) => isCombinedSectionId(arms[i]!.crossSection.id));
  if (combined.length !== 2) return null;
  if (arms[combined[0]!]!.crossSection.id !== arms[combined[1]!]!.crossSection.id) return null;
  const up = combined.find((i) => arms[i]!.end === 'end');
  const down = combined.find((i) => arms[i]!.end === 'start');
  if (up === undefined || down === undefined) return null;
  const a = arms[up]!;
  const b = arms[down]!;
  if (a.segmentId === b.segmentId) return null;
  const cross = [0, 1, 2].find((i) => i !== up && i !== down)!;
  const c = arms[cross]!;
  // 横路是普通道路：不是组合路段、匝道、快速路、高速公路
  const cls = c.crossSection.roadClass;
  if (isCombinedSectionId(c.crossSection.id) || cls === 'ramp' || cls === 'expressway' || cls === 'highway') return null;
  // 两条组合臂在节点处直通、没有偏移和附加车道、这一端没有进口道展宽
  const bendAngle = throughBend(a, b);
  if (bendAngle === null || bendAngle >= CONTINUATION_MAX_DEVIATION) return null;
  for (const x of [a, b]) {
    if (x.shift !== undefined || x.segment.auxLanes !== undefined || x.profile.approaches[x.end] !== null) return null;
  }
  // 横路整个在组合路段一侧，交角不小于 70°。两条组合臂的路段方向相同，取 B 的离开方向为行驶方向
  const travel = b.outward;
  const rn = rightNormal(travel);
  const lateral = dot(c.outward, rn);
  if (Math.abs(lateral) < 1e-6 || Math.abs(dot(c.outward, travel)) > Math.cos(MIN_CROSS_ANGLE)) return null;
  const side: 'left' | 'right' = lateral > 0 ? 'right' : 'left';
  // 这一侧最外一幅是单向辅幅
  const parsed = parseCombinedSectionId(a.crossSection.id)!;
  const flags = mainPartFlags(a.lookup, a.crossSection.id);
  const part = side === 'left' ? 0 : parsed.parts.length - 1;
  if (flags[part] !== false) return null;
  const section = a.lookup(parsed.parts[part]!.crossSectionId);
  if (!section || !isOneWay(section)) return null;
  if (!nodeOnTerrain(view, node) && !onSurfaceLevel(node.elevation - view.ground.heightAt(node.position.x, node.position.y))) return null;
  return { through: [up, down], cross, side, sidePart: part, crossClass: cls };
}

/** 玩家选过接法、或者没选过时按横路等级默认（支路接入口，其余完整路口）。 */
export function sideJoinChosen(node: ReadonlyRoadNode, site: SideJoinSite): boolean {
  if (node.joinMode === 'full') return false;
  if (node.joinMode === 'side') return true;
  return site.crossClass === 'local';
}

/** 节点上的接入口站位（不看玩家选的接法）：条件满足时返回，否则为 null。圆盘的切换项和规划操作的条件检查用。 */
export function sideJoinAt(view: NetworkView, nodeId: NodeId): SideJoinSite | null {
  const node = view.getNode(nodeId);
  if (!node) return null;
  return sideJoinSite(view, node, collectArms(view, node));
}

/** 组合横断面一侧最外一幅的范围：最外机动车道边界、外缘、外侧人行道内缘、要断开的元素。 */
function outerSide(arm: ArmContext, side: 'left' | 'right') {
  const spans = arm.spans;
  const n = spans.length;
  let firstMotor = n;
  let lastMotor = -1;
  spans.forEach((sp, e) => {
    if (sp.element.kind !== 'lane' || !isMotorUse(sp.element.use)) return;
    firstMotor = Math.min(firstMotor, e);
    lastMotor = e;
  });
  if (lastMotor < 0) return null;
  if (side === 'left') {
    if (firstMotor === 0) return null;
    const laneEdge = spans[firstMotor]!.left;
    const outerEdge = spans[0]!.left;
    const inner = spans[0]!.element.kind === 'sidewalk' ? spans[0]!.right : laneEdge;
    const drop: number[] = [];
    for (let e = 0; e < firstMotor; e++) drop.push(e);
    return { laneEdge, outerEdge, walkInner: inner, drop };
  }
  if (lastMotor === n - 1) return null;
  const laneEdge = spans[lastMotor]!.right;
  const outerEdge = spans[n - 1]!.right;
  const inner = spans[n - 1]!.element.kind === 'sidewalk' ? spans[n - 1]!.left : laneEdge;
  const drop: number[] = [];
  for (let e = lastMotor + 1; e < n; e++) drop.push(e);
  return { laneEdge, outerEdge, walkInner: inner, drop };
}

/** 简单、逆时针的多边形；不合法时返回 null。 */
function ring(points: readonly Vec2[]): Vec2[] | null {
  const out = points.map((p) => ({ x: p.x, y: p.y }));
  if (out.length < 3) return null;
  const area = signedArea(out);
  if (Math.abs(area) < 1e-6) return null;
  if (area < 0) out.reverse();
  return isSelfIntersecting(out) ? null : out;
}

/**
 * 接入口的完整布局：求横路端口的位置和两条组合臂的退让，画出开口路面和两侧转角人行道。
 * 做不出来（交角太斜、放不下、形状不合法）时为 null，节点按完整路口处理。
 */
export function sideJoinPlan(node: ReadonlyRoadNode, arms: readonly ArmContext[], site: SideJoinSite): SideJoinPlan | null {
  const [ai, bi] = site.through;
  const A = arms[ai]!;
  const B = arms[bi]!;
  const C = arms[site.cross]!;
  const shape = outerSide(A, site.side);
  if (!shape) return null;
  const { laneEdge, outerEdge, walkInner, drop } = shape;
  const sign: 1 | -1 = site.side === 'right' ? 1 : -1;
  const u = C.outward;
  const crossOffsets = [C.outerLeftOffset, C.outerRightOffset, C.carriageLeftOffset, C.carriageRightOffset];
  let port = 0;
  let clipA = 0;
  let clipB = 0;
  // 端口位置和退让互相依赖（端口按退让后的端口取，开口沿路要盖过横路的全宽）：迭代几次取最大值
  for (let it = 0; it < MAX_ITERATIONS; it++) {
    const fA = endFrame(A.curve, A.end, clipA);
    const fB = endFrame(B.curve, B.end, clipB);
    const fC = endFrame(C.curve, C.end, port);
    const rnCNow = rightNormal(fC.tangent);
    let need = 0;
    for (const f of [fA, fB]) {
      const rn = rightNormal(f.tangent);
      const b = dot(u, rn);
      if (sign * b <= 1e-9) return null;
      const origin = lateralPoint(fC, 0, null);
      for (const o of crossOffsets) {
        const base = dot(sub(origin, f.point), rn) + o * dot(rnCNow, rn);
        const d = (sign * outerEdge + PORT_CLEARANCE - sign * base) / (sign * b);
        need = Math.max(need, d);
      }
    }
    const nextA = Math.max(clipA, clipFor(A, fA, fC, outerEdge, [C.outerLeftOffset, C.outerRightOffset]));
    const nextB = Math.max(clipB, clipFor(B, fB, fC, outerEdge, [C.outerLeftOffset, C.outerRightOffset]));
    const nextPort = Math.max(port, need);
    if (nextA <= clipA + 1e-9 && nextB <= clipB + 1e-9 && nextPort <= port + 1e-9) break;
    clipA = nextA;
    clipB = nextB;
    port = nextPort;
  }
  if (!(clipA > 0 && clipB > 0 && port > 0)) return null;
  const fA = endFrame(A.curve, A.end, clipA);
  const fB = endFrame(B.curve, B.end, clipB);
  const fC = endFrame(C.curve, C.end, port);
  const atA = (o: number) => lateralPoint(fA, o, null);
  const atB = (o: number) => lateralPoint(fB, o, null);
  const atC = (o: number) => lateralPoint(fC, o, null);
  const aLane = atA(laneEdge);
  const aOut = atA(outerEdge);
  const bLane = atB(laneEdge);
  const bOut = atB(outerEdge);
  const qRight = atC(C.carriageRightOffset);
  const qLeft = atC(C.carriageLeftOffset);
  // 转角人行道：路段人行道的端头接横路人行道的端头，哪一侧的端口点靠近哪个端头按离开节点的方向分
  const outwardA = A.outward;
  const nearA = dot(sub(qRight, qLeft), outwardA) > 0;
  const qA = nearA ? qRight : qLeft;
  const coA = nearA ? atC(C.outerRightOffset) : atC(C.outerLeftOffset);
  const qB = nearA ? qLeft : qRight;
  const coB = nearA ? atC(C.outerLeftOffset) : atC(C.outerRightOffset);
  const corners: Vec2[][] = [];
  const outerEdges: (Vec2[] | null)[] = [null, null];
  const tA = atA(walkInner);
  const tB = atB(walkInner);
  const cornerA = ring([tA, aOut, coA, qA]);
  if (cornerA) {
    corners.push(cornerA);
    outerEdges[0] = [aOut, coA];
  }
  const cornerB = ring([tB, bOut, coB, qB]);
  if (cornerB) {
    corners.push(cornerB);
    outerEdges[1] = [bOut, coB];
  }
  if (corners.length === 0) return null;
  // 开口路面：两条组合臂的这一侧到横路端口。转角人行道占掉的部分不算路面，边界沿它的路缘（tA、tB），
  // 否则路面多边形和转角人行道重叠，按路面多边形算的人行横道会画到人行道上。
  // 两种走向（横路在左、在右），取合法的那一种
  const aEnd = cornerA ? tA : aOut;
  const bEnd = cornerB ? tB : bOut;
  const openingPolygon = ring([aLane, aEnd, qRight, qLeft, bEnd, bLane]) ?? ring([aLane, bLane, bEnd, qRight, qLeft, aEnd]);
  if (!openingPolygon) return null;
  const bend = buildBend([A, B], [fA, fB], node.elevation, undefined, undefined, undefined, drop);
  if (!bend) return null;
  return { through: site.through, cross: site.cross, side: site.side, sidePart: site.sidePart, clip: [clipA, clipB], port, drop, bend, openingPolygon, corners, outerEdges };
}

/** 横路的外缘线交到组合臂外缘线上，离端口沿离开节点方向多远（米）。 */
function clipFor(arm: ArmContext, frame: CurveFrame, fC: CurveFrame, outerEdge: number, offsets: readonly number[]): number {
  const p = lateralPoint(frame, outerEdge, null);
  const t = arm.outward;
  const e = fC.tangent;
  let best = 0;
  for (const o of offsets) {
    const q = lateralPoint(fC, o, null);
    const den = cross(t, e);
    if (Math.abs(den) < 1e-9) continue;
    const s = cross(sub(q, p), e) / den;
    if (s > best) best = s;
  }
  return best > 1e-6 ? best + CLIP_MARGIN : 0;
}
