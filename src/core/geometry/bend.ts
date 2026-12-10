import type { CurveFrame } from '../math/curve';
import type { Vec2, Vec3 } from '../math/types';
import { cross, dot, leftNormal, neg, rightNormal, rotate, signedAngle, sub, withZ } from '../math/vec';
import { type ElementSpan, isMotorUse, mirroredElements, openedMedianRuns } from '../network/crossSections';
import { GORE_OUTLINE_WIDTH, RAMP_DIVIDER_WIDTH, RAMP_SOLID_MIN, SIDE_CHANNEL_WIDTH, SIDE_GREEN_MIN_REST } from '../network/rampConstants';
import type { CrossSectionElement } from '../network/types';
import {
  CENTER_DASH,
  CORNER_SAMPLE_SPACING,
  CORNER_SAMPLE_TURN,
  DOUBLE_LINE_HALF_SPACING,
  GIVE_WAY_DASH,
  GIVE_WAY_DASH_GAP,
  GIVE_WAY_LINE_GAP,
  GIVE_WAY_LINE_WIDTH,
  MARKING_WIDTH,
  laneDash,
} from './constants';
import { dashedMarkings, giveWayMarkings, sliceLine } from './controlMarkings';
import { lateralPoint, polyline3 } from './frames';
import { goreChevrons } from './goreChevrons';
import { edgeColor } from './segment';
import type { ArmContext } from './junctionArms';
import { type BendSide, type SideChannel, type SideGore, type SideOpeningShape, type SideStripPiece, sideOpeningShape } from './sideOpening';
import type { Marking, MarkingColor, MarkingKind, SurfaceStrip } from './types';

// 同一条路的转弯（决策记录"同一条路的转弯按弯道画"）：2 条臂、横断面接得上、折角 ≥ 10° 的路口不画成一整块沥青，
// 而是让每个横断面元素沿转角圆弧从一个端口接续到另一个端口。端口（退让）与普通路口相同，路段几何和车道连接不变。
// 掉头开口（决策记录"掉头开口"）用同样的元素条带，折角接近 0 时两个端口之间是直线。

/** 圆弧内侧最靠里的元素边缘的最小半径（米）：再小就按普通路口画（规划和不变量保证的退让下不会出现）。 */
const MIN_INNER_RADIUS = 0.5;

/** 转弯的平面形状。元素按从 arms[0] 走向 arms[1] 的行驶方向从左到右排；车道方向以这个行驶方向为 forward。 */
export interface BendShape {
  readonly elements: readonly CrossSectionElement[];
  /** boundaries[k]：元素 k 的左边缘（k = 元素数时是最后一个元素的右边缘），点从 arms[0] 的端口排到 arms[1] 的端口。 */
  readonly boundaries: readonly (readonly Vec3[])[];
  readonly surfaces: readonly SurfaceStrip[];
  /** 车行道部分（不含两侧人行道），逆时针。 */
  readonly polygon: readonly Vec2[];
  /** 两侧人行道条带（逆时针）。 */
  readonly sidewalks: readonly Vec2[][];
  readonly markings: readonly Marking[];
  /** 中心线的中点和那里的切向（高架转弯的桥墩立在这里）。 */
  readonly mid: { readonly point: Vec2; readonly direction: Vec2 };
  /** 掉头开口：开口内机动车道（含中间换成路面的分隔带）的范围，逆时针；掉头路径要落在里面。不是开口时没有。 */
  readonly motorPolygon?: readonly Vec2[];
  /** 掉头开口里换成路面的分隔带：条带序号和原来的元素（渲染在开口两端画它的端面）。 */
  readonly openedMedians?: readonly OpenedMedian[];
  /** 主辅路进出口：斜切后留在开口两端的分隔带块（换成路面的条带上另画）。 */
  readonly sidePieces?: readonly SideStripPiece[];
  /** 主辅路进出口：驶出车道、驶入车道靠分隔带一侧的两条边界之间的范围（BendGeometry.sideArea）。 */
  readonly sideArea?: readonly Vec2[];
  /** 主辅路进出口：变速车道与主路最外侧车道之间三角地带的长度（沿车流方向，米）；没有变速车道时没有。 */
  readonly sideGoreLength?: number;
  /** 主辅路进出口：两侧都没有附加车道的加长开口（分隔带窄或放不下车道）：出口还是入口。 */
  readonly sideChannel?: 'exit' | 'entry';
}

export interface OpenedMedian {
  readonly strip: number;
  readonly element: CrossSectionElement;
}

/**
 * 掉头开口哪个方向的车流能掉头（按 arms[0] → arms[1] 的行驶方向）：forward 是从 arms[0] 驶来的车流，backward 是从 arms[1] 驶来的。
 */
export interface BendOpening {
  readonly forward: boolean;
  readonly backward: boolean;
  /** 路段横道：所有实体分隔带（绿化带、护栏）都换成路面，不只对向机动车道之间的。 */
  readonly allMedians?: boolean;
}

/** 纵向分界线断开的弧长区间（从 arms[0] 的端口量起）。 */
export interface MarkingGap {
  readonly from: number;
  readonly to: number;
}

interface Station {
  readonly point: Vec2;
  /** 行驶方向（arms[0] → arms[1]）的单位切向。 */
  readonly tangent: Vec2;
}

/**
 * 臂在节点处的元素边界 k（0 = 最左元素的左边缘）在路段自身坐标系里的偏移。same 表示路段方向与转弯的行驶方向相同
 * （进入节点的一臂在 end 端、离开节点的一臂在 start 端）；相反时元素顺序反过来、左右互换。
 * 端口处的点用这个偏移按 lateralPoint 求，与路段条带的端点逐位相同。
 */
function segmentBoundary(spans: readonly ElementSpan[], k: number, same: boolean): number {
  const n = spans.length;
  if (same) return k < n ? spans[k]!.left : spans[n - 1]!.right;
  return k < n ? spans[n - 1 - k]!.right : spans[0]!.left;
}

/**
 * 两条臂之间的转弯；做不出来（端口方向线不在前方相交、折角接近 0 或 180°、内侧边缘翻折）时为 null，
 * 由调用方按普通路口画。arms 是路口布局里的两条臂（横断面已确认接得上），frames 是它们的端口。
 */
export function buildBend(
  arms: readonly [ArmContext, ArmContext],
  frames: readonly [CurveFrame, CurveFrame],
  z: number,
  opening?: BendOpening,
  gap?: MarkingGap,
  side?: BendSide,
  /** 不画的元素序号（辅路接入口：这一侧的非机动车道、人行道在开口里断开）。 */
  drop?: readonly number[],
): BendShape | null {
  const [A, B] = arms;
  const [fA, fB] = frames;
  // 行驶方向：沿 A 驶向节点，再沿 B 离开节点
  const uA = A.end === 'end' ? fA.tangent : neg(fA.tangent);
  const uB = B.end === 'start' ? fB.tangent : neg(fB.tangent);
  const phi = signedAngle(uA, uB);
  const pA = fA.point;
  const pB = fB.point;
  const n = B.spans.length;
  const roadElements = B.end === 'start' ? B.endElements : mirroredElements(B.endElements);
  const elements = opening ? openingElements(roadElements, Boolean(opening.allMedians)) : roadElements;
  if ((opening || side || drop) && Math.abs(phi) <= 1e-3) {
    // 直线上的开口：两个端口之间每个元素是一段直线
    if (!(dot(sub(pB, pA), uA) > 1e-6)) return null;
    const stations: Station[] = [
      { point: pA, tangent: uA },
      { point: pB, tangent: uB },
    ];
    const mid = { point: { x: (pA.x + pB.x) / 2, y: (pA.y + pB.y) / 2 }, direction: uA };
    return assemble(arms, frames, z, stations, elements, roadElements, opening, mid, gap, side, drop);
  }
  if (!(Math.abs(phi) > 1e-3 && Math.abs(phi) < Math.PI - 1e-3)) return null;
  const w = { x: pB.x - pA.x, y: pB.y - pA.y };
  const denom = cross(uA, uB);
  const s = cross(w, uB) / denom;
  const t = cross(uA, w) / denom;
  if (!(s > 1e-6 && t > 1e-6)) return null;

  // 两条方向线交于 X：取较短的切线长作圆弧，较长的一侧先走一段直线（弯道两端退让相同时就是一整段圆弧）
  const T = Math.min(s, t);
  const R = T / Math.tan(Math.abs(phi) / 2);
  const X = { x: pA.x + uA.x * s, y: pA.y + uA.y * s };
  const P1 = { x: X.x - uA.x * T, y: X.y - uA.y * T };
  const sign = phi > 0 ? 1 : -1;
  const toCenter = sign > 0 ? leftNormal(uA) : rightNormal(uA);
  const C = { x: P1.x + toCenter.x * R, y: P1.y + toCenter.y * R };

  const offsets = boundaryOffsets(B, B.end === 'start');
  // 向右为正；左转时圆心在左侧，偏移 o 处的半径是 R + o，右转时是 R − o
  const innerRadius = sign > 0 ? R + offsets[0]! : R - offsets[n]!;
  if (!(innerRadius >= MIN_INNER_RADIUS)) return null;
  const outerRadius = sign > 0 ? R + offsets[n]! : R - offsets[0]!;

  const stations: Station[] = [{ point: pA, tangent: uA }];
  const EPS = 1e-6;
  if (s - T > EPS) stations.push({ point: P1, tangent: uA });
  const m = Math.min(64, Math.max(1, Math.ceil(Math.abs(phi) / CORNER_SAMPLE_TURN), Math.ceil((outerRadius * Math.abs(phi)) / CORNER_SAMPLE_SPACING)));
  const r0 = { x: P1.x - C.x, y: P1.y - C.y };
  for (let i = 1; i <= m; i++) {
    const a = (phi * i) / m;
    const r = rotate(r0, a);
    const point = i === m && t - T <= EPS ? pB : { x: C.x + r.x, y: C.y + r.y };
    stations.push({ point, tangent: i === m ? uB : rotate(uA, a) });
  }
  if (t - T > EPS) stations.push({ point: pB, tangent: uB });
  const mr = rotate(r0, phi / 2);
  const mid = { point: { x: C.x + mr.x, y: C.y + mr.y }, direction: rotate(uA, phi / 2) };
  return assemble(arms, frames, z, stations, elements, roadElements, opening, mid, gap, side, drop);
}

/** 弯道的第 index 条臂（0 = arms[0]、1 = arms[1]）的第 e 个元素（臂自己的元素顺序）中心在行驶方向坐标系里的横向偏移，向右为正。 */
export function armElementCentre(arm: ArmContext, index: 0 | 1, e: number): number {
  const offsets = boundaryOffsets(arm, isSame(arm, index));
  const k = travelIndex(arm, index, e);
  return (offsets[k]! + offsets[k + 1]!) / 2;
}

/** 臂自己顺序的第 e 个元素，在行驶方向（从左到右）顺序里的序号。 */
export function travelIndex(arm: ArmContext, index: 0 | 1, e: number): number {
  return isSame(arm, index) ? e : arm.spans.length - 1 - e;
}

/** 臂的路段方向与行驶方向（arms[0] → arms[1]）相同：arms[0] 在 end 端、arms[1] 在 start 端。 */
function isSame(arm: ArmContext, index: 0 | 1): boolean {
  return index === 0 ? arm.end === 'end' : arm.end === 'start';
}

/** 臂的元素边界在行驶方向（arms[0] → arms[1]）坐标系里的横向偏移，向右为正。 */
function boundaryOffsets(arm: ArmContext, same: boolean): number[] {
  const offsets: number[] = [];
  for (let k = 0; k <= arm.spans.length; k++) {
    const o = segmentBoundary(arm.spans, k, same);
    offsets.push(same ? o : -o);
  }
  return offsets;
}

/**
 * 开口里的元素：对向机动车道之间的分隔带（两侧最近的车道都是机动车道且方向相反）换成同宽的路面，就是开口；其余不变。
 * allMedians（路段横道）时所有实体分隔带都换成路面，机非分隔带也断开，人行横道连续画过去（CJJ 193-2012 第 5.5.5 条）。
 */
function openingElements(elements: readonly CrossSectionElement[], allMedians: boolean): CrossSectionElement[] {
  const laneAt = (from: number, step: number) => {
    for (let k = from; k >= 0 && k < elements.length; k += step) {
      const e = elements[k]!;
      if (e.kind === 'lane') return e;
      if (e.kind !== 'median') return null;
    }
    return null;
  };
  return elements.map((e, k) => {
    if (e.kind !== 'median' || e.style === 'paint') return e;
    if (allMedians) return { kind: 'median', style: 'paint', width: e.width };
    const l = laneAt(k - 1, -1);
    const r = laneAt(k + 1, 1);
    if (!l || !r || !isMotorUse(l.use) || !isMotorUse(r.use) || l.direction === r.direction) return e;
    return { kind: 'median', style: 'paint', width: e.width };
  });
}

/** 由行驶方向上的一串位置（端口、圆弧采样点、端口）生成元素条带、轮廓和标线。 */
function assemble(
  arms: readonly [ArmContext, ArmContext],
  frames: readonly [CurveFrame, CurveFrame],
  z: number,
  stations: readonly Station[],
  elements: readonly CrossSectionElement[],
  roadElements: readonly CrossSectionElement[],
  opening: BendOpening | undefined,
  mid: BendShape['mid'],
  gap: MarkingGap | undefined,
  side: BendSide | undefined,
  drop: readonly number[] | undefined,
): BendShape | null {
  const [A, B] = arms;
  const dropped = new Set(drop ?? []);
  const [fA, fB] = frames;
  const sameA = A.end === 'end';
  const sameB = B.end === 'start';
  const offsets = boundaryOffsets(B, sameB);
  const last = stations.length - 1;
  let sideShape: SideOpeningShape | null = null;
  if (side) {
    // 主辅路进出口：两幅之间高出路面的分隔带换成路面，斜切后剩下的块另画
    const along = stationLengths(stations);
    // 带附加车道时两个端口的元素边界不同（一臂满宽、另一臂是补出来的窄车道）
    const offsetsA = boundaryOffsets(A, sameA);
    const ends = side.fromElement === undefined && side.toElement === undefined ? undefined : side.forward ? { up: offsetsA, down: offsets } : { up: offsets, down: offsetsA };
    sideShape = sideOpeningShape(
      roadElements,
      offsets,
      side,
      along[last]!,
      (x, y) => {
        const st = stationAt(stations, along, x);
        const rn = rightNormal(st.tangent);
        return { x: st.point.x + rn.x * y, y: st.point.y + rn.y * y, z };
      },
      ends,
    );
    if (!sideShape) return null;
    const opened = new Set(sideShape.opened);
    elements = elements.map((e, k) => (opened.has(k) ? { kind: 'median', style: 'paint', width: e.width } : e));
  }

  const boundaries: Vec3[][] = offsets.map((o, k) =>
    stations.map((st, i) => {
      if (i === 0) return withZ(lateralPoint(fA, segmentBoundary(A.spans, k, sameA), null), z);
      if (i === last) return withZ(lateralPoint(fB, segmentBoundary(B.spans, k, sameB), null), z);
      const rn = rightNormal(st.tangent);
      return { x: st.point.x + rn.x * o, y: st.point.y + rn.y * o, z };
    }),
  );
  const surfaces: SurfaceStrip[] = elements.flatMap((element, k) =>
    dropped.has(k) ? [] : [{ elementIndex: k, element, left: boundaries[k]!, right: boundaries[k + 1]! }],
  );

  const xy = (p: Vec3): Vec2 => ({ x: p.x, y: p.y });
  const strip = (k: number): Vec2[] => [...boundaries[k + 1]!.map(xy), ...[...boundaries[k]!].reverse().map(xy)];
  const kept = elements.flatMap((_, k) => (dropped.has(k) ? [] : [k]));
  if (kept.length === 0) return null;
  const firstKept = kept[0]!;
  const lastKept = kept[kept.length - 1]!;
  const cl = elements[firstKept]!.kind === 'sidewalk' ? firstKept + 1 : firstKept;
  const cr = elements[lastKept]!.kind === 'sidewalk' ? lastKept : lastKept + 1;
  const polygon = [...boundaries[cr]!.map(xy), ...[...boundaries[cl]!].reverse().map(xy)];
  const sidewalks: Vec2[][] = [];
  if (elements[firstKept]!.kind === 'sidewalk') sidewalks.push(strip(firstKept));
  if (elements[lastKept]!.kind === 'sidewalk' && lastKept > firstKept) sidewalks.push(strip(lastKept));

  const noLaneChange = Boolean(A.segment.noLaneChange || B.segment.noLaneChange);
  // 标线按原来的元素判断：开口里换成路面的分隔带两侧不画车行道边缘线；断开的元素只画它与相邻车道之间的分界
  const markings = bendMarkings(
    roadElements,
    stations,
    offsets,
    z,
    B.crossSection.speedLimitKmh,
    noLaneChange,
    opening,
    gap,
    side && sideShape ? { side, shape: sideShape, offsetsA: boundaryOffsets(A, sameA) } : undefined,
    dropped.size > 0 ? dropped : undefined,
  );
  let motorPolygon: Vec2[] | undefined;
  if (opening) {
    const motor = elements.flatMap((e, k) => (e.kind === 'lane' && isMotorUse(e.use) ? [k] : []));
    if (motor.length === 0) return null;
    const kl = motor[0]!;
    const kr = motor[motor.length - 1]! + 1;
    motorPolygon = [...boundaries[kr]!.map(xy), ...[...boundaries[kl]!].reverse().map(xy)];
  }
  let sideArea: Vec2[] | undefined;
  if (side && sideShape) {
    const e = sideAreaBoundaries(roadElements, offsets, side);
    sideArea = [...boundaries[e.from]!.map(xy), ...[...boundaries[e.to]!].reverse().map(xy)];
  }
  const openedMedians = side ? [] : elements.flatMap((e, k) => (e !== roadElements[k] ? [{ strip: k, element: roadElements[k]! }] : []));
  return {
    elements,
    boundaries,
    surfaces,
    polygon,
    sidewalks,
    markings,
    mid,
    ...(motorPolygon ? { motorPolygon } : {}),
    ...(openedMedians.length ? { openedMedians } : {}),
    ...(sideShape ? { sidePieces: sideShape.pieces } : {}),
    ...(sideArea ? { sideArea } : {}),
    // 三角地带长 = 开口长（弯道长）：路段上的粗实线长 = 出入口段的 1/3 − 开口长
    ...(sideShape?.gore ? { sideGoreLength: stationLengths(stations).at(-1)! } : {}),
    ...(sideShape?.channel ? { sideChannel: sideShape.channel.exit ? ('exit' as const) : ('entry' as const) } : {}),
  };
}

/**
 * 平行式进出口两块三角地带的标线：外围三条边 20 cm 白实线（直边、斜边、宽端），内部 V 形线尖端都朝上游（GB 5768.3-2025 图 94）。
 * 主路一侧的直边在主路边缘线上，整段开口里都是三角地带的外围线，不再另画车行道边缘线。
 */
function parallelGoreMarkings(
  gores: readonly SideGore[],
  forward: boolean,
  length: number,
  along: readonly number[],
  stations: readonly Station[],
  z: number,
): Marking[] {
  const out: Marking[] = [];
  const toX = (t: number) => (forward ? t : length - t);
  const at = (t: number, y: number): Vec3 => {
    const st = stationAt(stations, along, toX(t));
    const rn = rightNormal(st.tangent);
    return { x: st.point.x + rn.x * y, y: st.point.y + rn.y * y, z };
  };
  for (const g of gores) {
    const lo = Math.min(g.tipT, g.wideT);
    const hi = Math.max(g.tipT, g.wideT);
    const W = Math.abs(g.farY - g.edgeY);
    if (hi - lo < 1e-6 || W < 0.05) continue;
    // 沿行驶方向 t 处三角地带离直边的宽度
    const width = (t: number) => (W * Math.abs(t - g.tipT)) / (hi - lo);
    const sy = g.farY >= g.edgeY ? 1 : -1;
    // 采样点：两端加上中间弯道位置（直线上的开口只有两个位置）
    const ts = [lo, ...along.map((x) => (forward ? x : length - x)).filter((t) => t > lo + 1e-6 && t < hi - 1e-6).sort((a, b) => a - b), hi];
    const polyline = (f: (t: number) => number): Vec3[] => ts.map((t) => at(t, f(t)));
    const wall = (t: number) => ({ kind: 'gore-outline' as const, color: 'white' as const, width: GORE_OUTLINE_WIDTH, points: [at(t, g.edgeY), at(t, g.farY)] });
    out.push({ kind: 'gore-outline', color: 'white', width: GORE_OUTLINE_WIDTH, points: polyline(() => g.edgeY) });
    out.push({ kind: 'gore-outline', color: 'white', width: GORE_OUTLINE_WIDTH, points: polyline((t) => g.edgeY + sy * width(t)) });
    // 宽端窄于 SIDE_GREEN_MIN_REST 时，相邻路段的分隔带是画线分隔的条带，同一块导流线区接着画，宽端不封口
    if (W >= SIDE_GREEN_MIN_REST) out.push(wall(g.wideT));
    // V 形线：u 沿行驶方向，v 离直边；尖端朝上游
    out.push(
      ...goreChevrons({
        kind: 'diverge',
        u: [lo, hi].map((t) => t - lo),
        d: [lo, hi].map(width),
        toWorld: (u, v) => at(lo + u, g.edgeY + sy * v),
      }),
    );
  }
  return out;
}

/**
 * 加长开口里通道的标线：主路一侧车道边在通道跨过的一段改画白色虚线（其余段是三角地带的直边）；
 * 减速让行线（GB 5768.3-2025 第 6.2.3、6.2.4 条）：出口画在辅路最靠分隔带的车道上、通道接入点上游，垂直于辅路方向，辅路车让出主路的车；
 * 入口画在通道里靠主路一端，垂直于通道方向，进主路的车让主路车。都只覆盖需要让行的那条车道，带倒三角。
 */
function channelMarkings(
  channel: SideChannel,
  side: BendSide,
  sideEdges: { from: number; to: number },
  elements: readonly CrossSectionElement[],
  offsets: readonly number[],
  stations: readonly Station[],
  along: readonly number[],
  z: number,
  speedKmh: number,
): Marking[] {
  const out: Marking[] = [];
  const length = along[along.length - 1]!;
  const toX = (t: number) => (side.forward ? t : length - t);
  const world = (t: number, y: number): Vec3 => {
    const st = stationAt(stations, along, toX(t));
    const rn = rightNormal(st.tangent);
    return { x: st.point.x + rn.x * y, y: st.point.y + rn.y * y, z };
  };
  // 主路一侧车道边：出口在 t ∈ [0, tail]、入口在 t ∈ [length − tail, length] 跨过通道
  const mainBoundary = channel.exit ? sideEdges.from : sideEdges.to;
  const [t0, t1] = channel.exit ? [0, channel.tail] : [length - channel.tail, length];
  const ts = [t0, ...along.map((x) => (side.forward ? x : length - x)).filter((t) => t > t0 + 1e-6 && t < t1 - 1e-6).sort((a, b) => a - b), t1];
  const edge = polyline3(ts.map((t) => world(t, offsets[mainBoundary]!)));
  const dash = laneDash(speedKmh);
  out.push(...dashedMarkings(edge, 0, edge.lengths[edge.lengths.length - 1]!, dash.length, dash.gap, 'edge-line', MARKING_WIDTH, 'white'));

  // 让行线：局部 (t, y) 平面里按通道走向取 cdir、垂直方向 perp，再换到路面点
  const slope = (side.toY > side.fromY ? 1 : -1) * (channel.gap / channel.lg);
  const norm = Math.hypot(1, slope);
  const cdir: [number, number] = [1 / norm, slope / norm];
  const perp: [number, number] = [-slope / norm, 1 / norm];
  const place = (centre: [number, number]) => (offset: number, ds: number): Vec3 =>
    world(centre[0] + cdir[0] * ds + perp[0] * offset, centre[1] + cdir[1] * ds + perp[1] * offset);
  if (channel.exit) {
    // 垂直于辅路：局部坐标系取路段方向，覆盖驶入车道（辅路最靠分隔带的机动车道）的宽度
    const k = elements.findIndex((e, i) => e.kind === 'lane' && offsets[i]! < side.toY && offsets[i + 1]! > side.toY);
    if (k >= 0) {
      const at = (offset: number, ds: number) => world(channel.lg + ds, offset);
      out.push(...giveWayMarkings('yield', at, offsets[k]!, offsets[k + 1]!, { lanes: [[offsets[k]!, offsets[k + 1]!]], up: -1, room: channel.lg }));
    }
  } else {
    // 垂直于通道：横跨通道宽度，位置在通道中线离主路车道边 SIDE_CHANNEL_WIDTH / 2 处（通道一侧斜边刚好碰到主路车道边）
    const half = (SIDE_CHANNEL_WIDTH / 2) * (1 / norm);
    const centre: [number, number] = [channel.lg, channel.yAt(SIDE_CHANNEL_WIDTH / 2)];
    out.push(...giveWayMarkings('yield', place(centre), -half, half, { lanes: [[-half, half]], up: -1, room: channel.lg }));
  }
  return out;
}

/**
 * 点选范围的两条边界（offsets 序号）。没有变速车道时是驶出、驶入车道靠分隔带一侧的边界；
 * 带变速车道时开口连同两块三角地带都算：从变速车道的主路一侧边界到辅路一侧新增车道的远侧边界（没有新增车道时到驶入、驶出车道靠分隔带一侧的边界）。
 */
function sideAreaBoundaries(elements: readonly CrossSectionElement[], offsets: readonly number[], side: BendSide): { from: number; to: number } {
  const e = sideBoundaries(elements, offsets, side);
  if (side.auxAtFrom === undefined) return e;
  const auxEdge = side.auxAtFrom ? e.from : e.to;
  const auxElement = (side.auxAtFrom ? side.fromElement : side.toElement) ?? -1;
  const otherEdge = side.auxAtFrom ? e.to : e.from;
  const otherElement = side.auxAtFrom ? side.toElement : side.fromElement;
  const main = auxEdge === auxElement ? auxElement + 1 : auxElement;
  const far = otherElement === undefined ? otherEdge : otherEdge === otherElement ? otherElement + 1 : otherElement;
  return { from: main, to: far };
}

/** 各位置离第一个位置的折线长度。 */
function stationLengths(stations: readonly Station[]): number[] {
  const out = [0];
  for (let i = 1; i < stations.length; i++) out.push(out[i - 1]! + Math.hypot(stations[i]!.point.x - stations[i - 1]!.point.x, stations[i]!.point.y - stations[i - 1]!.point.y));
  return out;
}

/** 沿位置折线长度 x 处的点和切向（切向在相邻两个位置之间按长度插值）。 */
function stationAt(stations: readonly Station[], along: readonly number[], x: number): Station {
  let i = 1;
  while (i < stations.length - 1 && along[i]! < x) i++;
  const a = stations[i - 1]!;
  const b = stations[i]!;
  const span = along[i]! - along[i - 1]!;
  const f = span > 1e-9 ? Math.max(0, Math.min(1, (x - along[i - 1]!) / span)) : 0;
  const t = { x: a.tangent.x + (b.tangent.x - a.tangent.x) * f, y: a.tangent.y + (b.tangent.y - a.tangent.y) * f };
  const l = Math.hypot(t.x, t.y);
  return { point: { x: a.point.x + (b.point.x - a.point.x) * f, y: a.point.y + (b.point.y - a.point.y) * f }, tangent: { x: t.x / l, y: t.y / l } };
}

/** 驶出车道、驶入车道靠分隔带一侧的边界在 offsets 里的序号。 */
function sideBoundaries(elements: readonly CrossSectionElement[], offsets: readonly number[], side: BendSide): { from: number; to: number } {
  const laneAt = (y: number) => elements.findIndex((e, k) => e.kind === 'lane' && offsets[k]! < y && offsets[k + 1]! > y);
  // 带附加车道的一侧按元素序号取：两个端口里它的宽度不同，横向位置在 offsets（臂 B 一端）里可能落在补出来的窄车道之外
  const kf = side.fromElement ?? laneAt(side.fromY);
  const kt = side.toElement ?? laneAt(side.toY);
  const right = side.toY > side.fromY;
  return { from: right ? kf + 1 : kf, to: right ? kt : kt + 1 };
}

/** 机动车道紧挨着路肩 / 路缘带（与 segment.ts 的 isEdgePair 相同）。 */
function isEdgePair(a: CrossSectionElement, b: CrossSectionElement): boolean {
  return a.kind === 'lane' && isMotorUse(a.use) && b.kind === 'median' && b.style === 'paint';
}

/**
 * 转弯里各元素分界上的纵向标线，规则与路段相同（segment.ts 的 buildMarkings）：车行道边缘线、对向分界（双向两车道单黄虚线，
 * 否则双黄实线）、机非分界实线、同向车道分界虚线（两条路段有一条整段禁止变道时画实线）。2 条臂的路口没有停止线和进口道实线。
 * 虚线从 arms[0] 的端口排起。
 */
function bendMarkings(
  elements: readonly CrossSectionElement[],
  stations: readonly Station[],
  offsets: readonly number[],
  z: number,
  speedKmh: number,
  noLaneChange: boolean,
  opening?: BendOpening,
  gap?: MarkingGap,
  side?: { readonly side: BendSide; readonly shape: SideOpeningShape; readonly offsetsA: readonly number[] },
  drop?: ReadonlySet<number>,
): Marking[] {
  const out: Marking[] = [];
  const along = stationLengths(stations);
  const length = along[along.length - 1]!;
  const line = (o: number) =>
    polyline3(
      stations.map((st) => {
        const rn = rightNormal(st.tangent);
        return { x: st.point.x + rn.x * o, y: st.point.y + rn.y * o, z };
      }),
    );
  // 路段横道：纵向分界线在横道带 [from, to]（离 arms[0] 端口的弧长）里断开，车行道边缘线照画
  const ranges = (kind: MarkingKind, total: number): [number, number][] => (gap && kind !== 'edge-line' ? [[0, gap.from], [gap.to, total]] : [[0, total]]);
  const solid = (kind: MarkingKind, color: MarkingColor, o: number) => {
    const l = line(o);
    if (!gap || kind === 'edge-line') {
      out.push({ kind, color, width: MARKING_WIDTH, points: l.points });
      return;
    }
    const total = l.lengths[l.lengths.length - 1]!;
    for (const [a, b] of ranges(kind, total)) {
      if (b - a > 0.1) out.push({ kind, color, width: MARKING_WIDTH, points: sliceLine(l, a, b) });
    }
  };
  const dashed = (kind: MarkingKind, color: MarkingColor, o: number, dash: { length: number; gap: number }) => {
    const l = line(o);
    const total = l.lengths[l.lengths.length - 1]!;
    for (const [a, b] of ranges(kind, total)) out.push(...dashedMarkings(l, a, b, dash.length, dash.gap, kind, MARKING_WIDTH, color));
  };
  const motorLanes = elements.filter((e) => e.kind === 'lane' && isMotorUse(e.use)).length;
  const runs = openedMedianRuns(elements);
  // 开口里中央分隔带与车道之间的分界（元素 k 与 k + 1 之间）：边缘线由下面的黄色线代替
  const openedEdges = new Set(opening ? runs.flatMap((r) => [r.first - 1, r.last]) : []);
  // 主辅路进出口：驶出车道、驶入车道靠分隔带一侧的边界（offsets 序号）在开口里另画
  const sideEdges = side ? sideBoundaries(elements, offsets, side.side) : null;
  // 主路一侧的变速车道边界（开口里是白色实线，靠变速车道的一段是三角地带）
  const auxBoundary = side && sideEdges && side.side.auxAtFrom !== undefined ? (side.side.auxAtFrom ? sideEdges.from : sideEdges.to) : -1;
  const auxElement = side && side.side.auxAtFrom !== undefined ? (side.side.auxAtFrom ? side.side.fromElement : side.side.toElement) ?? -1 : -1;
  const mainSide = auxBoundary >= 0 && auxElement >= 0 ? (auxBoundary === auxElement ? auxElement + 1 : auxElement) : -1;
  // 平行式进出口：开口里的线全由两块三角地带的外围线表示；辅路一侧新增车道的远侧边界也在三角地带的直边上
  const parallel = side !== undefined && side.shape.gores.length > 0;
  const sideLaneElement = side && side.side.auxAtFrom !== undefined ? (side.side.auxAtFrom ? side.side.toElement : side.side.fromElement) : undefined;
  const sideLaneFar =
    parallel && sideEdges && sideLaneElement !== undefined ? (sideLaneElement + 1 === (side.side.auxAtFrom ? sideEdges.to : sideEdges.from) ? sideLaneElement : sideLaneElement + 1) : -1;
  for (let k = 0; k + 1 < elements.length; k++) {
    // 断开的元素与相邻元素之间不画线：断开的一侧已经是开口路面，画了会横贯开口（非机动车道分界线）
    if (drop && (drop.has(k) || drop.has(k + 1))) continue;
    const ea = elements[k]!;
    const eb = elements[k + 1]!;
    const o = offsets[k + 1]!;
    if (sideEdges && (k + 1 === sideEdges.from || k + 1 === sideEdges.to)) continue;
    if (k + 1 === mainSide || k + 1 === sideLaneFar) continue;
    if (isEdgePair(ea, eb) || isEdgePair(eb, ea)) {
      if (openedEdges.has(k)) continue;
      const lane = (ea.kind === 'lane' ? ea : eb) as Extract<CrossSectionElement, { kind: 'lane' }>;
      solid('edge-line', edgeColor(lane.direction, ea.kind === 'lane' ? 'right' : 'left'), o);
      continue;
    }
    if (ea.kind !== 'lane' || eb.kind !== 'lane') continue;
    if (ea.direction !== eb.direction) {
      if (opening) {
        // 开口里的对向分界（GB 5768.3-2025 第 6.3 节）：两侧都能掉头画单虚线；只有一侧能掉头画虚实线，虚线靠能掉头的车流
        const may = (e: typeof ea) => (e.direction === 'forward' ? opening.forward : opening.backward);
        const left = may(ea);
        const right = may(eb);
        if (left && right) dashed('center-line', 'yellow', o, CENTER_DASH);
        else {
          if (left) dashed('center-line', 'yellow', o - DOUBLE_LINE_HALF_SPACING, CENTER_DASH);
          else solid('center-line', 'yellow', o - DOUBLE_LINE_HALF_SPACING);
          if (right) dashed('center-line', 'yellow', o + DOUBLE_LINE_HALF_SPACING, CENTER_DASH);
          else solid('center-line', 'yellow', o + DOUBLE_LINE_HALF_SPACING);
        }
      } else if (motorLanes <= 2) dashed('center-line', 'yellow', o, CENTER_DASH);
      else {
        solid('center-line', 'yellow', o - DOUBLE_LINE_HALF_SPACING);
        solid('center-line', 'yellow', o + DOUBLE_LINE_HALF_SPACING);
      }
      continue;
    }
    if (isMotorUse(ea.use) !== isMotorUse(eb.use)) {
      solid('bike-divider', 'white', o);
      continue;
    }
    if (noLaneChange) solid('lane-divider', 'white', o);
    else dashed('lane-divider', 'white', o, laneDash(speedKmh));
  }
  if (side && sideEdges && !side.shape.channel) {
    // 开口外照常画车行道边缘线（车道紧挨路缘带时）；开口里驶出一侧画白色虚线边缘线，驶入一侧画减速让行线（GB 51038-2015 第 12.11.5 条）
    for (const b of [sideEdges.from, sideEdges.to]) {
      if (parallel && (b === auxBoundary || sideLaneElement !== undefined)) continue;
      const o = offsets[b]!;
      // 附加车道一侧的边缘线随车道渐变（另一臂是补出来的窄车道），沿整个开口画
      const taper =
        (b === sideEdges.from && side.side.fromElement !== undefined) || (b === sideEdges.to && side.side.toElement !== undefined);
      // 纵向范围按分隔带缺口取：车道边界和分隔带之间隔着路缘带时，按车道边界取会比缺口长出一截
      const [x0, x1] = taper ? [0, length] : side.shape.rangeAt(b === sideEdges.from ? side.shape.nearY : side.shape.farY);
      const ea = elements[b - 1];
      const eb = elements[b];
      if (ea && eb && (isEdgePair(ea, eb) || isEdgePair(eb, ea))) {
        const lane = (ea.kind === 'lane' ? ea : eb) as Extract<CrossSectionElement, { kind: 'lane' }>;
        const l = line(o);
        if (!taper) for (const [a, c] of [[0, x0], [x1, length]] as const) {
          if (c - a > 0.1) out.push({ kind: 'edge-line', color: edgeColor(lane.direction, ea.kind === 'lane' ? 'right' : 'left'), width: MARKING_WIDTH, points: sliceLine(l, a, c) });
        }
      }
      // 带变速车道时这条边界在两个端口的位置不同，按到 arms[0] 端口的弧长在两端位置之间线性取
      const edge = (dy: number) =>
        taper
          ? polyline3(
              stations.map((st, i) => {
                const rn = rightNormal(st.tangent);
                const y = side.offsetsA[b]! + (o - side.offsetsA[b]!) * (along[i]! / length) + dy;
                return { x: st.point.x + rn.x * y, y: st.point.y + rn.y * y, z };
              }),
            )
          : line(o + dy);
      if (b === sideEdges.from) {
        // 没有附加车道的开口没有可与车道并排的三角地带，只按 1/3 的比例在驶出一侧的末端画粗实线做保护；
        // 有一侧加了车道时开口由车道接住，不再画
        const solidLen = side.side.fromElement === undefined && side.side.toElement === undefined ? Math.max(RAMP_SOLID_MIN, (x1 - x0) / 3) : 0;
        const dashFrom = side.side.forward ? x0 : x0 + solidLen;
        const dashTo = side.side.forward ? x1 - solidLen : x1;
        if (dashTo - dashFrom > 0.1) out.push(...dashedMarkings(edge(0), dashFrom, dashTo, laneDash(speedKmh).length, laneDash(speedKmh).gap, 'edge-line', MARKING_WIDTH, 'white'));
        if (solidLen > 0) out.push({ kind: 'ramp-divider', color: 'white', width: RAMP_DIVIDER_WIDTH, points: sliceLine(edge(0), side.side.forward ? x1 - solidLen : x0, side.side.forward ? x1 : x0 + solidLen) });
      } else if (!(side.side.toElement !== undefined && side.side.auxAtFrom !== false)) {
        // 驶入一侧没有附加车道时画减速让行线；辅路一侧新增车道的并入处在路段上画（车道渐变段）
        const h = (GIVE_WAY_LINE_WIDTH + GIVE_WAY_LINE_GAP) / 2;
        for (const dy of [-h, h]) out.push(...dashedMarkings(edge(dy), x0, x1, GIVE_WAY_DASH, GIVE_WAY_DASH_GAP, 'yield-line', GIVE_WAY_LINE_WIDTH, 'white'));
      }
    }
  }
  if (side && side.shape.channel && sideEdges) {
    out.push(...parallelGoreMarkings(side.shape.gores, side.side.forward, length, along, stations, z));
    out.push(...channelMarkings(side.shape.channel, side.side, sideEdges, elements, offsets, stations, along, z, speedKmh));
  } else if (side && parallel && mainSide >= 0) {
    out.push(...parallelGoreMarkings(side.shape.gores, side.side.forward, length, along, stations, z));
  } else if (side && sideEdges && mainSide >= 0) {
    // 主路最外侧车道与变速车道之间：全程白色实线（三角地带以外是车行道边缘线，三角地带里是它的北边缘），
    // 三角地带（GB 51038-2015 第 12.11.2 条、GB 5768.3-2025 图 94）：外围 20 cm 白实线，内部 V 形线 45 cm、间距 1 m、与边缘成 45°
    const o = offsets[mainSide]!;
    const edgeLine = line(o);
    const g = side.shape.gore;
    const kf = (side.side.auxAtFrom ? side.side.fromElement : side.side.toElement)!;
    if (g && length > 1e-6) {
      // 三角地带的尖端在变速车道满宽的一端，宽端在分隔带端头：出口的 gore 从尖端到鼻端，入口反过来
      const fwd = side.side.forward;
      const toX = (t: number) => (fwd ? t : length - t);
      const xa = toX(side.side.auxAtFrom ? g.from : g.to);
      const xn = toX(side.side.auxAtFrom ? g.to : g.from);
      const sgn = side.side.toY > side.side.fromY ? 1 : -1;
      const lat = Math.abs(side.side.toY - side.side.fromY);
      const half = Math.max(Math.abs(side.offsetsA[kf + 1]! - side.offsetsA[kf]!), Math.abs(offsets[kf + 1]! - offsets[kf]!)) / 2;
      const auxD = side.side.auxAtFrom ? 0 : lat;
      const dMain = (o - side.side.fromY) * sgn;
      const sMain = dMain >= auxD ? 1 : -1;
      // 驶出、驶入车道靠主路一侧的边缘：从尖端的变速车道边缘渐变到分隔带端头
      const southY = (x: number) => {
        const t = fwd ? x : length - x;
        return side.side.fromY + sgn * ((lat * t) / length + sMain * half);
      };
      const at = (x: number, y: number): Vec3 => {
        const st = stationAt(stations, along, x);
        const rn = rightNormal(st.tangent);
        return { x: st.point.x + rn.x * y, y: st.point.y + rn.y * y, z };
      };
      const lo = Math.min(xa, xn);
      const hi = Math.max(xa, xn);
      const yb = southY(xn);
      if (hi - lo > 1e-6 && Math.abs(yb - o) > 0.1) {
        const xs = [lo, ...along.filter((x) => x > lo + 1e-6 && x < hi - 1e-6), hi];
        out.push({ kind: 'gore-outline', color: 'white', width: GORE_OUTLINE_WIDTH, points: xs.map((x) => at(x, southY(x))) });
        // 三角地带以外是车行道边缘线，靠主路的一边在三角地带里是它的外围线（宽 20 cm）
        for (const [a, b] of [[0, lo], [hi, length]] as const) {
          if (b - a > 0.1) out.push({ kind: 'edge-line', color: 'white', width: MARKING_WIDTH, points: sliceLine(edgeLine, a, b) });
        }
        out.push({ kind: 'gore-outline', color: 'white', width: GORE_OUTLINE_WIDTH, points: sliceLine(edgeLine, lo, hi) });
        out.push({ kind: 'gore-outline', color: 'white', width: GORE_OUTLINE_WIDTH, points: [at(xn, o), at(xn, yb)] });
        // V 形线：u 从尖端量到宽端，V 尖朝尖端（出口朝上游、入口朝下游）
        const U = hi - lo;
        const W = Math.abs(yb - o);
        const vSign = yb >= o ? 1 : -1;
        out.push(
          ...goreChevrons({
            kind: 'diverge',
            u: [0, U],
            d: [0, W],
            toWorld: (u, v) => at(xa + ((xn - xa) * u) / U, o + vSign * v),
          }),
        );
      } else out.push({ kind: 'edge-line', color: 'white', width: MARKING_WIDTH, points: edgeLine.points });
    } else out.push({ kind: 'edge-line', color: 'white', width: MARKING_WIDTH, points: edgeLine.points });
  }
  if (opening) {
    // 开口里实体分隔带换成了路面：两侧各画一条黄色左侧车行道边缘线（GB 5768.3-2025 第 5.4.3 条），
    // 允许掉头的方向一侧画虚线，其余画实线（GB 51038-2015 第 13.2.4 条第 3 款）
    for (const run of runs) {
      const l = elements[run.first - 1] as Extract<CrossSectionElement, { kind: 'lane' }>;
      const r = elements[run.last + 1] as Extract<CrossSectionElement, { kind: 'lane' }>;
      const may = (e: typeof l) => (e.direction === 'forward' ? opening.forward : opening.backward);
      for (const [lane, o] of [[l, offsets[run.first]!], [r, offsets[run.last + 1]!]] as const) {
        if (may(lane)) dashed('center-line', 'yellow', o, CENTER_DASH);
        else solid('center-line', 'yellow', o);
      }
    }
  }
  return out;
}
