import type { CurveFrame } from '../math/curve';
import { isSelfIntersecting, signedArea } from '../math/polygon';
import type { Vec2 } from '../math/types';
import { cross, dot, rightNormal, sub } from '../math/vec';
import { isCombinedSectionId, mainPartFlags, parseCombinedSectionId } from '../network/combinedSection';
import { isMotorUse, isOneWay } from '../network/crossSections';
import { nodeOnTerrain } from '../network/terrainSegment';
import type { NodeId } from '../network/types';
import type { NetworkView, ReadonlyRoadNode } from '../network/view';
import { type BendShape, buildBend } from './bend';
import { CONTINUATION_MAX_DEVIATION } from './constants';
import { endFrame, lateralPoint } from './frames';
import { type ArmContext, collectArms, throughBend } from './junctionArms';
import { onSurfaceLevel } from './nodeType';

// 辅路接入口（docs/modules/side-join.md）：横路接到主辅路上时，只接它那一侧的辅路。
// 主路、对侧辅路、两条主辅分隔带和中央分隔带都从节点上连续通过；只有横路这一侧辅路的外侧（非机动车道、人行道）
// 在路口范围里断开，横路从断开处接进来。几何上是一条穿过节点的弯道（bend.ts）加每侧一块开口路面。
// 十字（4 条臂）两侧各是一个接入口：同一个 4 条臂节点、共用两条组合臂的退让，两块开口互不相连。
// 满足条件的路口默认就是接入口，不看横路等级；玩家在圆盘选平交时存 joinMode = 'full'。
// 见决策记录 2026-12-09-主辅路路口默认仅辅路和四种接法。

/** 接入口的一侧：一条横路臂，接的是组合横断面哪一侧的辅幅。 */
export interface SideJoinSide {
  /** 横路臂在 arms 里的序号。 */
  readonly cross: number;
  /** 横路在组合路段自身坐标系（面向 start → end）的哪一侧。 */
  readonly side: 'left' | 'right';
  /** 横路接的这一侧辅幅在组合横断面里的幅序。 */
  readonly sidePart: number;
}

/** 接入口的位置：两条直通的组合臂，以及 1（丁字）或 2（十字）条横路臂。 */
export interface SideJoinSite {
  /** 直通的两条组合臂在 arms 里的序号：A 驶入节点（end 端），B 驶出节点（start 端）。 */
  readonly through: readonly [number, number];
  readonly sides: readonly SideJoinSide[];
}

/** 接入口一侧的开口布局。 */
export interface SideJoinSidePlan extends SideJoinSide {
  /** 横路端口离节点的距离。 */
  readonly port: number;
  /** 开口里不画、在路口范围断开的元素序号（组合横断面自身顺序）。 */
  readonly drop: readonly number[];
  /** 这一侧的开口路面（世界坐标，逆时针）。 */
  readonly opening: readonly Vec2[];
  /** 横路两侧的转角人行道（世界坐标，逆时针），每侧两块。 */
  readonly corners: readonly (readonly Vec2[])[];
  /** 转角人行道的外缘（世界坐标，外侧在前进方向右侧），按 through 的两个臂对应；没有这个转角时为 null。地形边坡用。 */
  readonly outerEdges: readonly (readonly Vec2[] | null)[];
}

/** 接入口的布局：端口退让、弯道、每侧的开口路面和转角人行道。 */
export interface SideJoinPlan {
  readonly through: readonly [number, number];
  readonly sides: readonly SideJoinSidePlan[];
  /** 两条组合臂的退让（从各自的端口往里量，也就是开口沿这条路伸进路段的长度），两侧取较大值共用。 */
  readonly clip: readonly [number, number];
  /** 开口里不画、在路口范围断开的元素序号（组合横断面自身顺序），两侧合并。 */
  readonly drop: readonly number[];
  /** 两条组合臂之间的弯道（只画没断开的元素）。 */
  readonly bend: BendShape;
  /** 路口路面：丁字是这一侧的开口；十字是两块开口加中间直通的路面合成的一个多边形（世界坐标，逆时针）。 */
  readonly openingPolygon: readonly Vec2[];
  /** 每侧的转角人行道，按 sides 顺序。 */
  readonly corners: readonly (readonly Vec2[])[];
  /** 转角外缘：每条组合臂、每一侧的横路各一个，junction.ts 按 (through, cross) 找到转角序号。 */
  readonly outerEdges: readonly { readonly through: number; readonly cross: number; readonly edge: readonly Vec2[] }[];
}

/** 横路端口离组合路段外缘的余量（米）。 */
const PORT_CLEARANCE = 0.2;
/** 开口沿组合路段越过横路外缘的余量（米）。 */
const CLIP_MARGIN = 0.3;
/** 交角不小于这个值（弧度，45°，CJJ 37-2012（2016 年版）第 7.2.3 条第 1 款"特殊困难时为 45°"）。 */
const MIN_CROSS_ANGLE = (45 * Math.PI) / 180;
const MAX_ITERATIONS = 4;
/** 判断两个点是否重合（边相消用）。 */
const SAME_POINT = 1e-9;

/** 组合横断面一侧最外幅的范围：最外机动车道边界、外缘、外侧人行道内缘、要断开的元素。 */
interface OuterSide {
  readonly laneEdge: number;
  readonly outerEdge: number;
  readonly walkInner: number;
  readonly drop: readonly number[];
}

/**
 * 节点能不能做辅路接入口（决策记录第 1 节条件表）：3 或 4 条臂；两条同一个组合横断面、方向一致、直通；
 * 每条横路是普通道路、整个在组合路段一侧、交角不小于 45°，两侧的横路分在组合路段两侧；
 * 每条横路这一侧最外一幅是单向辅幅；两条组合臂没有端点偏移、附加车道和进口道展宽，不在桥上或隧道里，
 * 不是主路下穿、上跨的分开段。返回位置信息（不含几何）；不满足时为 null。
 */
export function sideJoinSite(view: NetworkView, node: ReadonlyRoadNode, arms: readonly ArmContext[]): SideJoinSite | null {
  if (arms.length !== 3 && arms.length !== 4) return null;
  // 两条组合臂是同一个组合横断面：一条驶入节点（end 端），一条驶出（start 端）
  const combined = [0, 1, 2, 3].filter((i) => i < arms.length && isCombinedSectionId(arms[i]!.crossSection.id));
  if (combined.length !== 2) return null;
  if (arms[combined[0]!]!.crossSection.id !== arms[combined[1]!]!.crossSection.id) return null;
  const up = combined.find((i) => arms[i]!.end === 'end');
  const down = combined.find((i) => arms[i]!.end === 'start');
  if (up === undefined || down === undefined) return null;
  const a = arms[up]!;
  const b = arms[down]!;
  if (a.segmentId === b.segmentId) return null;
  // 两条组合臂在节点处直通、没有偏移和附加车道、这一端没有进口道展宽
  const bendAngle = throughBend(a, b);
  if (bendAngle === null || bendAngle >= CONTINUATION_MAX_DEVIATION) return null;
  for (const x of [a, b]) {
    if (x.shift !== undefined || x.segment.auxLanes !== undefined || x.profile.approaches[x.end] !== null) return null;
  }
  if (!nodeOnTerrain(view, node) && !onSurfaceLevel(node.elevation - view.ground.heightAt(node.position.x, node.position.y))) return null;
  const parsed = parseCombinedSectionId(a.crossSection.id)!;
  const flags = mainPartFlags(a.lookup, a.crossSection.id);
  // 两条组合臂的路段方向相同，取 B 的离开方向为行驶方向
  const travel = b.outward;
  const rn = rightNormal(travel);
  const others = arms.map((_, i) => i).filter((i) => i !== up && i !== down);
  const sides: SideJoinSide[] = [];
  for (const cross of others) {
    const c = arms[cross]!;
    // 横路是普通道路：不是组合路段、匝道、快速路、高速公路
    const cls = c.crossSection.roadClass;
    if (isCombinedSectionId(c.crossSection.id) || cls === 'ramp' || cls === 'expressway' || cls === 'highway') return null;
    // 横路整个在组合路段一侧，交角不小于 45°
    const lateral = dot(c.outward, rn);
    if (Math.abs(lateral) < 1e-6 || Math.abs(dot(c.outward, travel)) > Math.cos(MIN_CROSS_ANGLE)) return null;
    const side: 'left' | 'right' = lateral > 0 ? 'right' : 'left';
    // 两条横路不能在同一侧
    if (sides.some((s) => s.side === side)) return null;
    // 这一侧最外一幅是单向辅幅
    const part = side === 'left' ? 0 : parsed.parts.length - 1;
    if (flags[part] !== false) return null;
    const section = a.lookup(parsed.parts[part]!.crossSectionId);
    if (!section || !isOneWay(section)) return null;
    sides.push({ cross, side, sidePart: part });
  }
  return { through: [up, down], sides };
}

/** 玩家没选平交时默认做接入口。 */
export function sideJoinChosen(node: ReadonlyRoadNode): boolean {
  return node.joinMode !== 'full';
}

/** 节点上的接入口站位（不看玩家选的接法）：条件满足时返回，否则为 null。圆盘的切换项和规划操作的条件检查用。 */
export function sideJoinAt(view: NetworkView, nodeId: NodeId): SideJoinSite | null {
  const node = view.getNode(nodeId);
  if (!node) return null;
  return sideJoinSite(view, node, collectArms(view, node));
}

/** 组合横断面一侧最外一幅的范围。 */
function outerSide(arm: ArmContext, side: 'left' | 'right'): OuterSide | null {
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

/** 一侧横路的端口、开口路面和两块转角人行道。 */
interface SideShape {
  readonly plan: SideJoinSidePlan;
  /** 组合臂 A、B 在这一侧的机动车道外缘点，十字拼直通路面用。 */
  readonly aLane: Vec2;
  readonly bLane: Vec2;
}

/** 求一侧横路的端口和几何。clipA、clipB 已由两侧共同收敛。 */
function sideGeometry(arms: readonly ArmContext[], through: readonly [number, number], side: SideJoinSide, shape: OuterSide, port: number, clipA: number, clipB: number): SideShape | null {
  const A = arms[through[0]]!;
  const B = arms[through[1]]!;
  const C = arms[side.cross]!;
  const { laneEdge, outerEdge, walkInner, drop } = shape;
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
  const opening = ring([aLane, aEnd, qRight, qLeft, bEnd, bLane]) ?? ring([aLane, bLane, bEnd, qRight, qLeft, aEnd]);
  if (!opening) return null;
  return { plan: { ...side, port, drop, opening, corners, outerEdges }, aLane, bLane };
}

/**
 * 两块开口和两条组合臂之间的直通路面合成一个简单多边形：开口的每条内边都与直通路面共用，
 * 按边相消后剩下的边就是并集的外边界。丁字只有一块开口，直接用它自己的多边形。
 */
function combineOpenings(shapes: readonly SideShape[]): Vec2[] | null {
  if (shapes.length === 1) return shapes[0]!.plan.opening as Vec2[];
  const band = ring([shapes[0]!.aLane, shapes[0]!.bLane, shapes[1]!.bLane, shapes[1]!.aLane]);
  if (!band) return null;
  const rings = [band, ...shapes.map((s) => s.plan.opening as Vec2[])];
  interface Edge {
    readonly p: Vec2;
    readonly q: Vec2;
  }
  const edges: Edge[] = [];
  for (const r of rings) for (let i = 0; i < r.length; i++) edges.push({ p: r[i]!, q: r[(i + 1) % r.length]! });
  const same = (a: Vec2, b: Vec2) => Math.abs(a.x - b.x) < SAME_POINT && Math.abs(a.y - b.y) < SAME_POINT;
  // 相邻多边形共用的边方向相反，成对消掉
  const removed = edges.map(() => false);
  const kept: Edge[] = [];
  for (let i = 0; i < edges.length; i++) {
    if (removed[i]) continue;
    const j = edges.findIndex((e, k) => k > i && !removed[k] && same(edges[i]!.p, e.q) && same(edges[i]!.q, e.p));
    if (j >= 0) {
      removed[i] = true;
      removed[j] = true;
      continue;
    }
    kept.push(edges[i]!);
  }
  // 沿剩下的边首尾相接，走成一圈
  if (kept.length === 0) return null;
  const used = kept.map(() => false);
  const out: Vec2[] = [kept[0]!.p];
  let edge = kept[0]!;
  used[0] = true;
  for (let n = 1; n <= kept.length; n++) {
    out.push(edge.q);
    const next = kept.findIndex((e, k) => !used[k] && same(e.p, edge.q));
    if (next < 0) break;
    used[next] = true;
    edge = kept[next]!;
  }
  if (!used.every((u) => u)) return null;
  // 最后一点回到起点，去掉
  const last = out[out.length - 1]!;
  if (same(last, out[0]!)) out.pop();
  return ring(out);
}

/**
 * 接入口的完整布局：求每条横路的端口位置和两条组合臂的退让（两侧取较大值），画出每侧的开口路面和转角人行道。
 * 斜交到 45° 附近时横路可能只盖住一条组合臂，另一条臂的退让是 0。
 * 做不出来（放不下、形状不合法）时为 null，节点按完整路口处理。
 */
export function sideJoinPlan(node: ReadonlyRoadNode, arms: readonly ArmContext[], site: SideJoinSite): SideJoinPlan | null {
  const [ai, bi] = site.through;
  const A = arms[ai]!;
  const B = arms[bi]!;
  const sides = site.sides;
  const shaping = sides.map((s) => {
    const shape = outerSide(A, s.side);
    return shape ? { side: s, shape, C: arms[s.cross]! } : null;
  });
  if (shaping.some((x) => x === null)) return null;
  const prepared = shaping as { side: SideJoinSide; shape: OuterSide; C: ArmContext }[];
  let clipA = 0;
  let clipB = 0;
  const ports = sides.map(() => 0);
  // 端口位置和退让互相依赖（端口按退让后的端口取，开口沿路要盖过横路的全宽）：迭代几次取最大值。
  // 两条组合臂的退让两侧共用，取两条横路所需的最大值
  for (let it = 0; it < MAX_ITERATIONS; it++) {
    const fA = endFrame(A.curve, A.end, clipA);
    const fB = endFrame(B.curve, B.end, clipB);
    let nextA = clipA;
    let nextB = clipB;
    const nextPorts = [...ports];
    for (const [k, p] of prepared.entries()) {
      const { side, shape, C } = p;
      const sign: 1 | -1 = side.side === 'right' ? 1 : -1;
      const u = C.outward;
      const crossOffsets = [C.outerLeftOffset, C.outerRightOffset, C.carriageLeftOffset, C.carriageRightOffset];
      const fC = endFrame(C.curve, C.end, ports[k]!);
      const rnCNow = rightNormal(fC.tangent);
      let need = 0;
      for (const f of [fA, fB]) {
        const rn = rightNormal(f.tangent);
        const b = dot(u, rn);
        if (sign * b <= 1e-9) return null;
        const origin = lateralPoint(fC, 0, null);
        for (const o of crossOffsets) {
          const base = dot(sub(origin, f.point), rn) + o * dot(rnCNow, rn);
          const d = (sign * shape.outerEdge + PORT_CLEARANCE - sign * base) / (sign * b);
          need = Math.max(need, d);
        }
      }
      nextPorts[k] = Math.max(ports[k]!, need);
      // clipFor 从当前退让处（fA、fB 的位置）量到交点的距离，要加上已有的退让
      nextA = Math.max(nextA, clipA + clipFor(A, fA, fC, shape.outerEdge, [C.outerLeftOffset, C.outerRightOffset]));
      nextB = Math.max(nextB, clipB + clipFor(B, fB, fC, shape.outerEdge, [C.outerLeftOffset, C.outerRightOffset]));
    }
    if (nextA <= clipA + 1e-9 && nextB <= clipB + 1e-9 && nextPorts.every((p, k) => p <= ports[k]! + 1e-9)) break;
    clipA = nextA;
    clipB = nextB;
    nextPorts.forEach((p, k) => (ports[k] = p));
  }
  if (ports.some((p) => !(p > 0))) return null;
  const shapes: SideShape[] = [];
  for (const [k, p] of prepared.entries()) {
    const s = sideGeometry(arms, site.through, p.side, p.shape, ports[k]!, clipA, clipB);
    if (!s) return null;
    shapes.push(s);
  }
  const openingPolygon = combineOpenings(shapes);
  if (!openingPolygon) return null;
  const plans = shapes.map((s) => s.plan);
  const drop = [...new Set(plans.flatMap((p) => p.drop))].sort((x, y) => x - y);
  const fA = endFrame(A.curve, A.end, clipA);
  const fB = endFrame(B.curve, B.end, clipB);
  const bend = buildBend([A, B], [fA, fB], node.elevation, undefined, undefined, undefined, drop);
  if (!bend) return null;
  const outerEdges = plans.flatMap((p) =>
    p.outerEdges.flatMap((edge, k) => (edge ? [{ through: site.through[k]!, cross: p.cross, edge }] : [])),
  );
  return {
    through: site.through,
    sides: plans,
    clip: [clipA, clipB],
    drop,
    bend,
    openingPolygon,
    corners: plans.flatMap((p) => p.corners),
    outerEdges,
  };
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
