import { FLAT_GROUND, type Ground } from '../ground';
import { BELOW_GROUND_EPS, type SegmentTunnel, laneClearance, portalSolidRanges, segmentTunnel, widenEdges } from './tunnel';
import type { Vec3 } from '../math/types';
import { type CurveFrame, type SampledCurve, frameAt, stationsIn } from '../math/curve';
import { withZ } from '../math/vec';
import { type ElementSpan, type LaneInfo, elementSpans, isMainSection, isMotorUse, laneInfos, openedMedianRuns, totalWidth } from '../network/crossSections';
import { parseCombinedSectionId } from '../network/combinedSection';
import { DECEL_ENTRY_FROM, END_STOP_FRACTION, GORE_OUTLINE_WIDTH, RAMP_DIVIDER_WIDTH, SIDE_GREEN_MIN_REST, SIDE_GREEN_MIN_RUN } from '../network/rampConstants';
import { auxTaperAt } from '../network/rampRules';
import { type SegmentProfile, auxWidthAt, endLanes, endSpans } from '../network/segmentProfile';
import type { ApproachSignKind, AuxLane, CrossSection, CrossSectionElement, LaneDirection, SegmentId } from '../network/types';
import {
  CENTER_DASH,
  type DashPattern,
  DOUBLE_LINE_HALF_SPACING,
  MARKING_WIDTH,
  SOLID_APPROACH_LENGTH,
  STOP_LINE_SETBACK,
  STOP_LINE_WIDTH,
  UTURN_ZONE_LENGTH,
  UTURN_ZONE_NEAR,
  laneDash,
  CROSSWALK_WARNING_DISTANCES,
  CROSSWALK_WARNING_LENGTH,
  CROSSWALK_WARNING_LINE_WIDTH,
  CROSSWALK_WARNING_WIDTH,
} from './constants';
import { type ChainRef, type SegmentChains, type TaperChain, inboundLanes } from './approachChain';
import { giveWayMarkings, hasYieldTriangles, stopMarkingHalfDepth } from './controlMarkings';
import { buildStripEnds, stripEndPlans } from './stripEnds';
import { endStation, lateralPoint, polyline3 } from './frames';
import { stripChevrons } from './goreChevrons';
import { buildLaneArrows } from './laneArrows';
import { type MainArrowLane, buildRampArrows } from './rampArrows';
import { CHANGE_LINE_DASH } from './transition';
import { type VerticalCurve, curvesOffsetAt } from '../network/verticalCurve';
import { idealSegmentPiers } from './piers';
import { terrainSurface } from './terrainProfile';
import { type AuxBasicLink, type AuxLayoutOnSegment, type AuxShape, type TaperEnd, type TaperShape, auxEndKind, auxLaneOfElement, auxLayoutOnSegment, auxSpanEdge, localAuxRole, taperSpanEdge } from './segmentAux';
import type {
  ApproachLink,
  AuxLaneGeometry,
  AuxLaneRole,
  LaneGeometry,
  LaneReductionSign,
  Marking,
  MarkingColor,
  MarkingKind,
  Polyline3,
  SegmentEndCap,
  ShoulderWidening,
  SegmentEnd,
  SegmentGeometry,
  SegmentUturnZone,
  SurfaceStrip,
  TaperGeometry,
  TransitionCap,
  TransitionLaneGeometry,
} from './types';

export interface SegmentGeometryInput {
  readonly segmentId: SegmentId;
  readonly curve: SampledCurve;
  readonly crossSection: CrossSection;
  readonly startElevation: number;
  readonly endElevation: number;
  /** 两端节点上的竖曲线（verticalCurve.ts）；没有值表示没有。路面高程在剖面上加这两条曲线的修正。 */
  readonly vertical?: { readonly start: VerticalCurve | null; readonly end: VerticalCurve | null };
  readonly startCap: SegmentEndCap;
  readonly endCap: SegmentEndCap;
  /** 进口道实线长度（米）；没有值时 SOLID_APPROACH_LENGTH。 */
  readonly approachSolidLength?: number;
  /** 环岛的环道路段：进口道实线和导向箭头都不画（环上同向车道分界一律虚线，环道里没有"进口车道"）。 */
  readonly ring?: boolean;
  /** 整段禁止变道：同向机动车道之间全程实线。 */
  readonly noLaneChange?: boolean;
  /** 组合路段里整段禁止变道的幅的元素（基本横断面里的元素对象）：两侧车道都在里面时全程实线。 */
  readonly noLaneChangeElements?: ReadonlySet<CrossSectionElement>;
  /** 路段单独设定的限速（km/h）；没有值时用横断面的限速。导向箭头按它选尺寸。 */
  readonly speedLimitKmh?: number;
  /**
   * 贴地路段沿中心线的平顺地形（terrainProfile.ts）：给了就按 terrainSurface 算路面高程，不立桥墩、不分敞开段和暗埋段（SegmentGeometry.onGround）。
   * 没有值时按两端节点高程线性插值。
   */
  readonly terrain?: (s: number) => number;
  /** 路段的附加车道（RoadSegment.auxLanes）。有附加车道时必须同时给 profile。 */
  readonly auxLanes?: readonly AuxLane[];
  /** 有效横断面（segmentProfile），只在有附加车道时使用。 */
  readonly profile?: SegmentProfile;
  /** 每条附加车道按整条车道的角色（segmentAux.ts 的 auxLaneRoles），与 auxLanes 一一对应；没有值时按路段两端推断。 */
  readonly auxRoles?: readonly AuxLaneRole[];
  /** 内侧附加车道属于主线车道数增减（segmentAux.ts 的 auxBasicLink）：附加车道与主线之间的标线按它改画。 */
  readonly auxBasic?: AuxBasicLink | null;
  /** 起点的附加车道接匝道（入口）时，三角区沿主线的长度（米）：入口粗实线的长度按它取，没有值按 0。 */
  readonly startGoreLength?: number;
  /**
   * 占用分隔带的变速车道接主辅路进出口时，三角地带沿车流方向的长度（米）：出入口的粗实线长度按它取，
   * 三角地带 + 粗实线 = 出入口段总长的 1/3。没有值时是匝道。
   */
  readonly partGoreLength?: number;
  /** 辅路一侧的新增车道（主辅路进出口）：满宽接开口在路段的哪一端。 */
  readonly sideOpeningEnd?: SegmentEnd;
  /** 路网的地面：桥墩按离地高度放。没有值时按平地。 */
  readonly ground?: Ground;
  /**
   * 主路下穿链路的可盖弧长区间（network/coverRanges.ts）：暗埋段只在区间里，区间外深度再深也是敞开段。
   * 没有值或 null 时不限制（普通隧道按深度推出）。
   */
  readonly cover?: readonly (readonly [number, number])[] | null;
  /**
   * 两端所在的进口道链、渐变段链（approachChain.ts 的 segmentChains）：进口道实线、导向箭头、注意车道数变少标志和换道线
   * 跨过延续节点接续。没有值时只看本路段两端。
   */
  readonly chains?: SegmentChains;
}

export const FREE_END: SegmentEndCap = { cutback: 0, kind: 'dead-end', armCount: 1, miter: null };

/** 分合流节点一端的平坡段（SegmentEndCap.flat）：离节点 length 米以内，高程 = 节点高程 + grade × 离节点的弧长。 */
export interface ElevationFlats {
  readonly start?: { readonly length: number; readonly grade: number };
  readonly end?: { readonly length: number; readonly grade: number };
  /** 整条曲线的弧长。 */
  readonly length: number;
}

/**
 * 路面高程剖面：在裁剪区间 [s0, s1] 内从 z0 线性过渡到 z1，区间外（路口内）等于节点高程。
 * 给了平坡段时分段线性：平坡段内按"节点高程 + 坡度 × 离节点的弧长"，两段平坡段末端之间线性过渡；
 * 三角区内匝道和主线路面因此都按主线坡度变化，高程一致。
 * 路段几何和规划时的净空检查都用它，保证两边看到的高程一致。
 */
export function profileElevation(s: number, s0: number, s1: number, z0: number, z1: number, flats?: ElevationFlats): number {
  if (flats && (flats.start || flats.end)) return flatElevation(s, s0, s1, z0, z1, flats);
  if (s <= s0 || s1 <= s0) return z0;
  if (s >= s1) return z1;
  return z0 + ((z1 - z0) * (s - s0)) / (s1 - s0);
}

function flatElevation(s: number, s0: number, s1: number, z0: number, z1: number, f: ElevationFlats): number {
  const L = f.length;
  const startZ = (x: number) => (f.start ? z0 + f.start.grade * Math.max(0, x) : z0);
  const endZ = (x: number) => (f.end ? z1 + f.end.grade * Math.max(0, L - x) : z1);
  const a = f.start ? Math.min(L, Math.max(0, f.start.length)) : s0;
  const b = f.end ? L - Math.min(L, Math.max(0, f.end.length)) : s1;
  // 两端平坡段重叠（路段比两个三角区还短，规划会拒绝）：各取靠近自己一端的一半
  if (a >= b) return s <= (a + b) / 2 ? startZ(s) : endZ(s);
  if (s <= a) return startZ(s);
  if (s >= b) return endZ(s);
  const za = startZ(a);
  const zb = endZ(b);
  return za + ((zb - za) * (s - a)) / (b - a);
}

/** 有冲突车流的真正路口（≥ 3 条臂）：画停止线、进口道改实线。 */
function isIntersection(cap: SegmentEndCap): boolean {
  return cap.kind === 'junction' && cap.armCount >= 3;
}

/** 两个分界点离得比这更近时只取一个，避免产生极短的采样区间。 */
const BREAK_EPS = 1e-6;

/**
 * 区间 [s0, s1] 内的采样弧长：在 breaks（渐变段端点、三角区裁剪点、平坡段端点）处分段采样，
 * 这些位置本身就是采样点，宽度和高程的折点、条带的起止都落在采样点上。没有分界点时与 stationsIn 相同。
 */
export function sampleStations(curve: SampledCurve, s0: number, s1: number, breaks: readonly number[]): number[] {
  const inner = breaks.filter((b) => b > s0 + BREAK_EPS && b < s1 - BREAK_EPS).sort((p, q) => p - q);
  if (inner.length === 0) return stationsIn(curve, s0, s1);
  const out: number[] = [];
  let a = s0;
  for (const b of [...inner, s1]) {
    if (b - a <= BREAK_EPS) continue;
    const part = stationsIn(curve, a, b);
    if (out.length) part.shift();
    out.push(...part);
    a = b;
  }
  return out;
}

/** 第一个不小于 s（容差 BREAK_EPS）的采样点序号。 */
function stationIndex(stations: readonly number[], s: number): number {
  for (let i = 0; i < stations.length; i++) if (stations[i]! >= s - BREAK_EPS) return i;
  return stations.length - 1;
}

/**
 * 路段几何：在两端退让之间裁剪中心线，生成车道路径、表面条带、标线、理想桥墩（实际立墩见 piers.ts）。
 *
 * 高程：在裁剪后的区间内，从起点节点高程线性过渡到终点节点高程（分合流节点一端有平坡段时分段线性）。
 * 这样路面在端口处的高程正好等于节点高程，与水平的路口多边形无缝衔接
 * （若严格按整条曲线插值，坡道接路口时端口处会有 坡度 × 退让 的台阶）。
 *
 * 附加车道（docs/modules/ramp-geometry.md"附加车道的路段几何"）：从基本车行道右缘排开，宽度按 auxWidthAt 随弧长变化，右侧元素整体右移；
 * 车道路径跳过宽度为 0 的采样点，表面条带保留（宽度为 0 处退化成三角形，与右侧元素之间没有缝）。
 * 分合流节点上靠三角区一侧（goreClip）车行道以外的元素条带从裁剪点才开始。
 */
export function buildSegmentGeometry(input: SegmentGeometryInput): SegmentGeometry {
  const { curve, crossSection: cs, startCap, endCap } = input;
  const s0 = endStation(curve, 'start', startCap.cutback);
  let s1 = endStation(curve, 'end', endCap.cutback);
  if (s1 < s0) s1 = s0;
  const L = curve.length;
  const auxLanes = input.auxLanes && input.auxLanes.length > 0 ? input.auxLanes : null;
  const approachStart = input.profile?.approaches.start ?? null;
  const approachEnd = input.profile?.approaches.end ?? null;
  const profile = auxLanes || approachStart || approachEnd ? input.profile : undefined;
  if (auxLanes && !profile) throw new Error(`路段 ${input.segmentId} 有附加车道，路段几何需要有效横断面`);
  const shape: AuxShape | null =
    auxLanes && profile
      ? {
          lanes: auxLanes,
          length: L,
          insertAt: profile.lanes[profile.firstAuxLane + (auxLanes[0]!.left ? auxLanes.length - 1 : 0)]!.elementIndex,
          left: auxLanes[0]!.left === true,
          spans: profile.spans,
          baseSpans: elementSpans(cs),
          ...(profile.medianAt !== undefined ? { medianAt: profile.medianAt } : {}),
        }
      : null;
  // 变宽点的渐变段（这条路段是较宽的一条）；有附加车道的路段不会是变宽点的臂（transition.ts）。
  // 进口道展宽（docs/modules/approach-widening.md）用同一套渐变段：端部布置保持到展宽段末端，再经渐变段过渡到中段布置
  const tStart = startCap.transition?.role === 'wide' ? startCap.transition : null;
  const tEnd = endCap.transition?.role === 'wide' ? endCap.transition : null;
  const taperEnd = (end: SegmentEnd, t: TransitionCap | null, cap: SegmentEndCap): TaperEnd | null => {
    const a = end === 'start' ? approachStart : approachEnd;
    if (a) return { length: a.widening.taper, hold: cap.cutback + a.widening.length, nodeEdges: endSpans(profile!, end).map((sp) => [sp.left, sp.right] as const) };
    if (!t) return null;
    return { length: t.taper, nodeEdges: profile ? profileNodeEdges(cs, profile, t.nodeEdges) : t.nodeEdges };
  };
  const taper: TaperShape | null =
    !shape && (tStart || tEnd || approachStart || approachEnd)
      ? {
          start: taperEnd('start', tStart, startCap),
          end: taperEnd('end', tEnd, endCap),
          length: L,
          spans: profile ? profile.spans : elementSpans(cs),
        }
      : null;
  const startClip = startCap.goreClip ? Math.min(s1, Math.max(s0, startCap.goreClip.length)) : null;
  const endClip = endCap.goreClip ? Math.min(s1, Math.max(s0, L - endCap.goreClip.length)) : null;
  // 普通路口转角路缘弧起点在端口外：这一侧最外侧的人行道从弧起点开始（路段弧长）
  const walkClip = (cap: SegmentEndCap, side: 'left' | 'right', end: SegmentEnd): number | null => {
    const d = cap.sidewalkClip?.[side];
    if (d === undefined) return null;
    return Math.min(s1, Math.max(s0, end === 'start' ? d : L - d));
  };
  const walkClips = {
    start: { left: walkClip(startCap, 'left', 'start'), right: walkClip(startCap, 'right', 'start') },
    end: { left: walkClip(endCap, 'left', 'end'), right: walkClip(endCap, 'right', 'end') },
  };
  const flats: ElevationFlats | undefined = startCap.flat || endCap.flat ? { start: startCap.flat, end: endCap.flat, length: L } : undefined;

  const breaks: number[] = [];
  for (const a of auxLanes ?? []) {
    if (auxTaperAt(a, 'start') > 0) breaks.push(auxTaperAt(a, 'start'));
    if (auxTaperAt(a, 'end') > 0) breaks.push(L - auxTaperAt(a, 'end'));
  }
  for (const c of [walkClips.start.left, walkClips.start.right, walkClips.end.left, walkClips.end.right]) if (c !== null) breaks.push(c);
  if (startClip !== null) breaks.push(startClip);
  if (endClip !== null) breaks.push(endClip);
  for (const t of [taper?.start, taper?.end]) {
    if (!t || t.length <= 0) continue;
    const h = t.hold ?? 0;
    const at = t === taper!.start ? (d: number) => d : (d: number) => L - d;
    if (h > 0) breaks.push(at(h));
    breaks.push(at(h + t.length));
  }
  if (startCap.flat) breaks.push(startCap.flat.length);
  if (endCap.flat) breaks.push(L - endCap.flat.length);
  // 路肩加宽的保持段末端、过渡段末端
  const shoulders = [
    ...(startCap.shoulders ?? []).map((w) => ({ w, fromNode: (s: number) => s })),
    ...(endCap.shoulders ?? []).map((w) => ({ w, fromNode: (s: number) => L - s })),
  ];
  for (const w of startCap.shoulders ?? []) breaks.push(w.hold, w.hold + w.taper);
  for (const w of endCap.shoulders ?? []) breaks.push(L - w.hold, L - w.hold - w.taper);
  // 掉头段两端：车道图在上游端切分车道，渲染在这两处截断中央分隔带
  const zoneEnds = uturnZoneStations(startCap, endCap, s0, s1);
  for (const z of zoneEnds) breaks.push(z.far, z.near);
  const spans = profile ? profile.spans : elementSpans(cs);
  /** 未加宽路肩时元素 e 在弧长 s 处的左右边缘偏移。 */
  const baseEdge = (e: number, side: 'left' | 'right', s: number): number =>
    shape
      ? auxSpanEdge(shape, e, side, s)
      : taper
        ? taperSpanEdge(taper, e, side, s)
        : side === 'left'
          ? spans[e]!.left
          : spans[e]!.right;
  const shoulderAt = shoulderElements(spans);
  /** side 一侧在弧长 s 处的路肩加宽量。 */
  const widenAt = (side: 'left' | 'right', s: number): number =>
    shoulders.reduce((sum, { w, fromNode }) => (w.side === side ? sum + shoulderWidth(w, fromNode(s)) : sum), 0);
  /** 元素 e 在弧长 s 处的左右边缘偏移：路肩元素朝外的边、更外侧元素的两条边按加宽量外移。 */
  const edge = (e: number, side: 'left' | 'right', s: number): number => {
    const x = baseEdge(e, side, s);
    if (shoulders.length === 0) return x;
    if (shoulderAt.right !== null && (e > shoulderAt.right || (e === shoulderAt.right && side === 'right'))) return x + widenAt('right', s);
    if (shoulderAt.left !== null && (e < shoulderAt.left || (e === shoulderAt.left && side === 'left'))) return x - widenAt('left', s);
    return x;
  };
  // 分隔带收口：端头底边不加采样点（加了会让弯路的路面边缘偏离路口多边形的边），轮廓画到底边外侧最近的采样点
  const zoneFar = (end: SegmentEnd) => zoneEnds.find((z) => z.end === end)?.far ?? null;
  const endPlans = stripEndPlans(spans, { start: startCap, end: endCap }, s0, s1, { start: zoneFar('start'), end: zoneFar('end') }, (e, s) => edge(e, 'right', s) - edge(e, 'left', s));
  const stations = sampleStations(curve, s0, s1, breaks);
  const last = stations.length - 1;
  const frames: CurveFrame[] = stations.map((s) => frameAt(curve, s));
  const z0 = input.startElevation;
  const z1 = input.endElevation;
  const vertical = input.vertical && (input.vertical.start || input.vertical.end) ? input.vertical : null;
  const offset = (s: number): number => (vertical ? curvesOffsetAt(vertical, s, L) : 0);
  const terrain = input.terrain;
  const zAt = (s: number): number => (terrain ? terrainSurface(s, s0, s1, z0, z1, terrain) : profileElevation(s, s0, s1, z0, z1, flats) + offset(s));
  const zs = stations.map((s, i) => (i === 0 ? z0 + offset(s) : i === last ? z1 + offset(s) : zAt(s)));

  const point = (i: number, offset: number): Vec3 => {
    const miter = i === 0 ? startCap.miter : i === last ? endCap.miter : null;
    return withZ(lateralPoint(frames[i]!, offset, miter), zs[i]!);
  };

  const centerline = polyline3(frames.map((f, i) => withZ(f.point, zs[i]!)));

  // 车行道以外的元素：最左、最右车道之外的元素，三角区一侧的条带从裁剪点才开始
  let firstLane = spans.length;
  let lastLane = -1;
  spans.forEach((sp, e) => {
    if (sp.element.kind !== 'lane') return;
    firstLane = Math.min(firstLane, e);
    lastLane = e;
  });
  const clipSide = (e: number): 'left' | 'right' | null => (e < firstLane ? 'left' : e > lastLane ? 'right' : null);
  const iStart = startClip === null ? 0 : stationIndex(stations, startClip);
  const iEnd = endClip === null ? last : stationIndex(stations, endClip);
  /** 元素 e 的条带覆盖的采样点序号范围 [i0, i1]。 */
  const stripRange = (e: number): [number, number] => {
    const side = clipSide(e);
    const i0 = side !== null && startCap.goreClip?.side === side ? iStart : 0;
    const i1 = side !== null && endCap.goreClip?.side === side ? iEnd : last;
    const walkSide = spans[e]!.element.kind === 'sidewalk' ? (e === 0 ? 'left' : e === spans.length - 1 ? 'right' : null) : null;
    if (walkSide === null) return [i0, i1];
    const a = walkClips.start[walkSide];
    const b = walkClips.end[walkSide];
    return [a === null ? i0 : Math.max(i0, stationIndex(stations, a)), b === null ? i1 : Math.min(i1, stationIndex(stations, b))];
  };

  const surfaces: SurfaceStrip[] = [];
  /** 画线分隔的分隔带条带用到的采样点序号（连续一段），标线在条带两侧画白实线。 */
  const paintedGores: { idx: number[]; closeStart: boolean; closeEnd: boolean }[] = [];
  /** 每条条带第一个点的采样点序号，与 surfaces 对应（被三角区截短的条带不从 0 起）。 */
  const surfaceFrom: number[] = [];
  for (const sp of spans) {
    const e = sp.elementIndex;
    const [i0, i1] = stripRange(e);
    // 附加车道占用分隔带后剩余不足 SIDE_GREEN_MIN_REST 的一段不留绿化带，改画白实线分隔
    if (shape && shape.medianAt === e && sp.element.kind === 'median' && sp.element.style === 'green') {
      const narrow = (i: number) => edge(e, 'right', stations[i]!) - edge(e, 'left', stations[i]!) < SIDE_GREEN_MIN_REST;
      // 区间 [i, i + 1] 任一端剩余不足就整段画线；夹在画线段之间太短的绿化带不留
      const runs: { a: number; b: number; paint: boolean }[] = [];
      for (let a = i0; a < i1; ) {
        const paint = narrow(a) || narrow(a + 1);
        let b = a + 1;
        while (b < i1 && (narrow(b) || narrow(b + 1)) === paint) b++;
        runs.push({ a, b, paint });
        a = b;
      }
      runs.forEach((r, k) => {
        if (!r.paint && stations[r.b]! - stations[r.a]! < SIDE_GREEN_MIN_RUN && (runs[k - 1]?.paint || runs[k + 1]?.paint)) r.paint = true;
      });
      const merged: typeof runs = [];
      for (const r of runs) {
        const last = merged[merged.length - 1];
        if (last && last.paint === r.paint) last.b = r.b;
        else merged.push({ ...r });
      }
      for (const { a, b, paint } of merged) {
        const idx = range(a, b);
        surfaceFrom.push(a);
        surfaces.push({
          elementIndex: e,
          element: paint ? { ...sp.element, style: 'paint' } : sp.element,
          left: idx.map((i) => point(i, edge(e, 'left', stations[i]!))),
          right: idx.map((i) => point(i, edge(e, 'right', stations[i]!))),
        });
        // 轮廓在路段两端不封口：端点是节点时，接着的是开口的三角地带，同一块导流线区不画横线
        if (paint) paintedGores.push({ idx, closeStart: a > 0, closeEnd: b < last });
      }
      continue;
    }
    if (i0 === 0 && i1 === last) {
      surfaceFrom.push(0);
      surfaces.push({
        elementIndex: e,
        element: sp.element,
        left: stations.map((s, i) => point(i, edge(e, 'left', s))),
        right: stations.map((s, i) => point(i, edge(e, 'right', s))),
      });
      continue;
    }
    // 整条都在三角区里的条带不画
    if (i1 - i0 < 1) continue;
    const idx = range(i0, i1);
    surfaceFrom.push(i0);
    surfaces.push({
      elementIndex: e,
      element: sp.element,
      left: idx.map((i) => point(i, edge(e, 'left', stations[i]!))),
      right: idx.map((i) => point(i, edge(e, 'right', stations[i]!))),
    });
  }

  /** 每条附加车道的路径用到的采样点（宽度为 0 的跳过），与 auxLanes 对应。 */
  const auxStations: number[][] = [];
  /** 渐变段里的车道：路径沿路段方向排的点（反转之前）和用到的采样点，按 laneIndex。 */
  const taperPaths = new Map<number, { idx: number[]; path: Polyline3 }>();
  // 进口道展宽的新车道、中线偏移减掉的出口车道：路径铺满整条路段（宽度为 0 处也保留），
  // 与旁边车道一样长，车道图按弧长比例换道时位置对得上
  const fullLength = new Set<number>();
  for (const a of [approachStart, approachEnd]) {
    if (!a) continue;
    for (const l of [...a.newLanes, ...a.exitLanes]) fullLength.add(l);
    if (a.droppedLane >= 0) fullLength.add(a.droppedLane);
  }
  const lanes: LaneGeometry[] = (profile ? profile.lanes : laneInfos(cs)).map((l) => {
    let pts: Vec3[];
    if (taper) {
      // 渐变段里车道中线随元素边缘横移；收掉、新增的车道在节点处宽度为 0，路径跳过这个采样点
      const e = l.elementIndex;
      let idx = range(0, last);
      const nonZero = idx.filter((i) => edge(e, 'right', stations[i]!) - edge(e, 'left', stations[i]!) > 0);
      if (nonZero.length >= 2 && !fullLength.has(l.laneIndex)) idx = nonZero;
      pts = idx.map((i) => {
        const s = stations[i]!;
        return point(i, (edge(e, 'left', s) + edge(e, 'right', s)) / 2);
      });
      taperPaths.set(l.laneIndex, { idx, path: polyline3([...pts]) });
    } else if (!shape || (shape.left ? l.elementIndex >= shape.insertAt + shape.lanes.length : l.elementIndex < shape.insertAt)) {
      // 附加车道内侧的元素不随附加车道移动
      pts = stations.map((_, i) => point(i, l.offset));
    } else {
      const e = l.elementIndex;
      const k = auxLaneOfElement(shape, e);
      let idx = range(0, last);
      if (k >= 0) {
        const nonZero = idx.filter((i) => auxWidthAt(shape.lanes[k]!, stations[i]!, L) > 0);
        if (nonZero.length >= 2) idx = nonZero;
        auxStations[k] = idx;
      }
      pts = idx.map((i) => {
        const s = stations[i]!;
        return point(i, (edge(e, 'left', s) + edge(e, 'right', s)) / 2);
      });
    }
    if (l.direction === 'backward') pts.reverse();
    return {
      laneIndex: l.laneIndex,
      direction: l.direction,
      use: l.use,
      width: l.width,
      offset: l.offset,
      path: polyline3(pts),
    };
  });

  // 附加车道的出入口标线分段、变道窗口、车道尽头（路段弧长）
  const auxLayouts = (auxLanes ?? []).map((a, k) => {
    // 接开口的一端按 link 画出入口标线（粗实线 + 三角地带，GB 51038-2015 第 12.11.2 条），变道窗口随之收在粗虚线里
    const startKind = auxEndKind(a, 'start', startCap.auxLink);
    const endKind = auxEndKind(a, 'end', endCap.auxLink);
    const basic = k === 0 ? (input.auxBasic ?? undefined) : undefined;
    const reverse = profile!.lanes[profile!.firstAuxLane + k]!.direction === 'backward';
    const layout = auxLayoutOnSegment({ aux: a, length: L, s0, s1, startKind, endKind, startGoreLength: input.startGoreLength, partGoreLength: input.partGoreLength, outer: k > 0, basic, sideOpening: input.sideOpeningEnd, reverse });
    return { startKind, endKind, layout };
  });
  const aux: AuxLaneGeometry[] = auxLayouts.map(({ startKind, endKind, layout }, k) => {
    const lane = lanes[profile!.firstAuxLane + k]!;
    // 反向车道的路径从终点往起点排：先按路段方向重排各点的弧长算出换算值，再用总长减去，得到沿行驶路径的弧长
    const total = lane.path.lengths[lane.path.lengths.length - 1]!;
    const along = lane.direction === 'forward' ? lane.path : { ...lane.path, lengths: lane.path.lengths.map((_, j) => total - lane.path.lengths[lane.path.lengths.length - 1 - j]!) };
    const at = (s: number) => (lane.direction === 'forward' ? pathLengthAt(stations, auxStations[k]!, along, s) : total - pathLengthAt(stations, auxStations[k]!, along, s));
    return {
      laneIndex: lane.laneIndex,
      role: input.auxRoles?.[k] ?? localAuxRole(startKind, endKind),
      changeFrom: at(layout.changeFrom),
      changeTo: at(layout.changeTo),
      endStop: layout.endStop === null ? null : at(layout.endStop),
    };
  });

  // 变速车道里的导向箭头：箭头沿行驶路径，左右按行驶方向算；反向车道（主辅路反向一侧）的路径从终点往起点排
  const speedKmh = input.speedLimitKmh ?? cs.speedLimitKmh;
  const reverseAux = auxLanes && profile ? profile.lanes[profile.firstAuxLane]!.direction === 'backward' : false;
  const rampArrows =
    auxLanes && profile
      ? buildRampArrows({
          lanes: aux.flatMap((a, k) => {
            const lane = lanes[a.laneIndex]!;
            if (!auxStations[k]) return [];
            const idx = auxStations[k]!;
            const auxLane = auxLanes[k]!;
            const total = lane.path.lengths[lane.path.lengths.length - 1]!;
            const widthAt = (f: number) => auxWidthAt(auxLane, stationAtPath(stations, idx, lane.path, lane.direction === 'forward' ? f : total - f, lane.direction === 'forward'), L);
            return [{ laneIndex: a.laneIndex, role: a.role, path: lane.path, changeFrom: a.changeFrom, changeTo: a.changeTo, widthAt }];
          }),
          main: mainArrowLane(lanes, profile.firstAuxLane, aux[0]?.role === 'decel' && auxTaperAt(auxLanes[0]!, reverseAux ? 'end' : 'start') > 0, auxLanes[0]!.left === true, reverseAux),
          left: (auxLanes[0]!.left === true) !== reverseAux,
          speedKmh,
        })
      : [];

  const transitionLanes: TransitionLaneGeometry[] = [];
  const tapers: TaperGeometry[] = [];
  for (const [end, t] of [
    ['start', tStart],
    ['end', tEnd],
  ] as [SegmentEnd, TransitionCap | null][]) {
    if (!t || !taper) continue;
    const fromNode = (d: number) => (end === 'start' ? d : L - d);
    const drops = new Set<'forward' | 'backward'>();
    for (const tl of t.lanes) {
      const lane = lanes[tl.laneIndex]!;
      const tp = taperPaths.get(tl.laneIndex)!;
      // 路段弧长换算成沿行驶路径的弧长：backward 车道的路径与路段方向相反
      const along = (s: number) => {
        const f = pathLengthAt(stations, tp.idx, tp.path, s);
        return lane.direction === 'forward' ? f : tp.path.lengths[tp.path.lengths.length - 1]! - f;
      };
      if (tl.kind === 'drop') {
        if (isMotorUse(lane.use)) drops.add(lane.direction);
        // 车道尽头与加速车道同一规则：渐变段起点（满宽一端）+ END_STOP_FRACTION × 渐变段长
        const stop = Math.max(s0, Math.min(s1, fromNode((1 - END_STOP_FRACTION) * t.taper)));
        transitionLanes.push({ laneIndex: tl.laneIndex, end, kind: 'drop', toward: tl.toward, changeFrom: 0, endStop: along(stop) });
      } else {
        // 新增的车道与减速车道同一规则：宽度到一半（DECEL_ENTRY_FROM）之前不许换入
        const from = Math.max(s0, Math.min(s1, fromNode(DECEL_ENTRY_FROM * t.taper)));
        transitionLanes.push({ laneIndex: tl.laneIndex, end, kind: 'add', toward: tl.toward, changeFrom: along(from), endStop: null });
      }
    }
    const sign = drops.size && !signUpstream(input.chains?.[end]) ? Math.max(s0, Math.min(s1, fromNode(t.changeLineFrom))) : null;
    tapers.push({ end, length: t.taper, required: t.required, dropDirections: [...drops].sort(), signStation: sign });
  }
  for (const [end, a, cap] of [
    ['start', approachStart, startCap],
    ['end', approachEnd, endCap],
  ] as const) {
    if (!a) continue;
    const fromNode = (d: number) => Math.max(s0, Math.min(s1, end === 'start' ? d : L - d));
    const along = (laneIndex: number, s: number) => {
      const tp = taperPaths.get(laneIndex)!;
      const f = pathLengthAt(stations, tp.idx, tp.path, s);
      return lanes[laneIndex]!.direction === 'forward' ? f : tp.path.lengths[tp.path.lengths.length - 1]! - f;
    };
    const hold = cap.cutback + a.widening.length;
    // 新车道与减速车道同一规则：宽度到一半之前不许换入；中线偏移时渐变段是导流线，到展宽段才能换入。换入的是它右边（行驶方向）的车道
    const entry = a.layout.method === 'shift' ? hold : hold + (1 - DECEL_ENTRY_FROM) * a.widening.taper;
    for (const l of a.newLanes) transitionLanes.push({ laneIndex: l, end, kind: 'approach', toward: 'right', changeFrom: along(l, fromNode(entry)), endStop: null });
    // 出口道展宽的车道离开路口后在渐变段里收掉，车道尽头与变宽点收掉的车道同一规则
    for (const l of a.exitLanes) {
      transitionLanes.push({ laneIndex: l, end, kind: 'exit', toward: 'right', changeFrom: 0, endStop: along(l, fromNode(hold + END_STOP_FRACTION * a.widening.taper)) });
    }
    if (a.droppedLane >= 0) {
      // 减掉的出口车道离开路口后在渐变段里长出来，与变宽点新增的车道相同
      transitionLanes.push({ laneIndex: a.droppedLane, end, kind: 'add', toward: 'right', changeFrom: along(a.droppedLane, fromNode(hold + DECEL_ENTRY_FROM * a.widening.taper)), endStop: null });
    }
  }
  transitionLanes.sort((a, b) => a.laneIndex - b.laneIndex);

  // 进口道展宽：新车道从渐变段起点（中线偏移时从展宽段起点）到端口有分界线，减掉的出口车道在展宽段以外有
  const laneRanges = new Map<number, Range>();
  const diversions: { element: number; range: Range; outline: 'left' | 'right' }[] = [];
  for (const [end, a, cap] of [
    ['start', approachStart, startCap],
    ['end', approachEnd, endCap],
  ] as const) {
    if (!a) continue;
    const hold = cap.cutback + a.widening.length;
    const far = hold + a.widening.taper;
    const near = (d: number): Range => (end === 'start' ? [s0, Math.min(s1, d)] : [Math.max(s0, L - d), s1]);
    const away = (d: number): Range => (end === 'start' ? [Math.max(s0, d), s1] : [s0, Math.min(s1, L - d)]);
    const e = profile!.lanes[a.newLanes[0]!]!.elementIndex;
    const shifted = a.layout.method === 'shift';
    for (const l of [...a.newLanes, ...a.exitLanes]) laneRanges.set(profile!.lanes[l]!.elementIndex, near(shifted ? hold : far));
    // 轮廓画在新车道远离中线的一边：终点一端的新车道左边是中线，起点一端的右边是
    if (shifted) {
      diversions.push({ element: e, range: end === 'start' ? [Math.max(s0, hold), Math.min(s1, far)] : [Math.max(s0, L - far), Math.min(s1, L - hold)], outline: end === 'end' ? 'right' : 'left' });
    }
    if (a.droppedLane >= 0) laneRanges.set(profile!.lanes[a.droppedLane]!.elementIndex, away(hold));
  }
  const chainLines = chainChangeLines(input.chains, spans, s0, s1);
  const ctx: MarkCtx = { curve, stations, frames, zs, point, zAt, s0, s1 };
  const tunnelPart = terrain ? {} : tunnelOf(stations, centerline.points, surfaces, surfaceFrom, input.ground ?? FLAT_GROUND, isMainRoadSection(cs), speedKmh, input.cover ?? null);
  const portalSolids = portalSolidRanges(tunnelPart.tunnel, L);
  const markings = buildMarkings(ctx, cs, spans, input, {
    portalSolids,
    edge,
    clipSide,
    startClip: startClip ?? s0,
    endClip: endClip ?? s1,
    rampDividerAt: shape ? (shape.left ? shape.insertAt + shape.lanes.length - 1 : shape.insertAt - 1) : -1,
    rampStrip: shape ? rampStripOf(spans, shape) : -1,
    auxInsertAt: shape ? shape.insertAt : -1,
    auxCount: shape ? shape.lanes.length : 0,
    rampDivider: auxLayouts[0]?.layout ?? null,
    changeLines: chainLines.size ? new Map([...chainLines, ...changeLineRanges(spans, tStart, tEnd, L, s0, s1, profile ? profile.lanes : laneInfos(cs))]) : changeLineRanges(spans, tStart, tEnd, L, s0, s1, profile ? profile.lanes : laneInfos(cs)),
    laneRanges,
    diversions,
  });
  for (const { idx, closeStart, closeEnd } of paintedGores) {
    const l = idx.map((i) => point(i, edge(shape!.medianAt!, 'left', stations[i]!)));
    const r = idx.map((i) => point(i, edge(shape!.medianAt!, 'right', stations[i]!)));
    const line = (points: Vec3[]): Marking => ({ kind: 'gore-outline', color: 'white', width: GORE_OUTLINE_WIDTH, points });
    markings.push(line(l), line(r));
    if (closeStart) markings.push(line([l[0]!, r[0]!]));
    if (closeEnd) markings.push(line([l[l.length - 1]!, r[r.length - 1]!]));
    // 车流方向取附加车道的方向
    const aux = spans[shape!.insertAt]!.element;
    markings.push(...stripChevrons(l, r, idx.map((i) => stations[i]!), aux.kind !== 'lane' || aux.direction === 'forward'));
  }
  const piers = terrain ? { piers: [], span: null } : idealSegmentPiers(curve, s0, s1, zAt, totalWidth(cs), input.ground ?? FLAT_GROUND);
  const opened = openedMedianStrips(spans, surfaces);
  const uturnZones: SegmentUturnZone[] = zoneEnds.map((z) => {
    const far = stationIndex(stations, z.far);
    // 每条车道路径上 far 采样点的序号：渐变段里的车道跳过了宽度为 0 的采样点，按它实际用到的采样点找
    const laneSplit = lanes.map((l) => {
      const idx = taperPaths.get(l.laneIndex)?.idx;
      const k = idx ? idx.indexOf(far) : far;
      const n = l.path.points.length;
      return l.direction === 'backward' ? n - 1 - k : k;
    });
    return { end: z.end, far, near: stationIndex(stations, z.near), openedStrips: opened, laneSplit };
  });

  return {
    segmentId: input.segmentId,
    crossSectionId: cs.id,
    length: curve.length,
    startCutback: startCap.cutback,
    endCutback: endCap.cutback,
    startKind: startCap.kind,
    endKind: endCap.kind,
    centerline,
    stations,
    lanes,
    surfaces,
    markings,
    piers: piers.piers,
    pierSpan: piers.span,
    aux,
    tapers,
    transitionLanes,
    laneArrows: (input.ring ? () => [] : buildLaneArrows)({
      curve,
      crossSection: cs,
      s0,
      s1,
      zAt,
      startCap,
      endCap,
      approachSolidLength: input.approachSolidLength,
      speedKmh,
      chains: input.chains,
      ...(approachStart || approachEnd
        ? {
            approaches: {
              start: approachStart && { lanes: laneTable(endLanes(profile!, input, 'start')), length: approachStart.widening.length },
              end: approachEnd && { lanes: laneTable(endLanes(profile!, input, 'end')), length: approachEnd.widening.length },
            },
          }
        : {}),
    }).concat(rampArrows),
    ...chainExtras(input.chains, s0, s1),
    uturnZones,
    stripEnds: buildStripEnds(endPlans, curve, stations, surfaces, edge, zAt),
    ...tunnelPart,
    ...(terrain ? { onGround: true as const } : {}),
    ...(portalSolids.length > 0 ? { portalSolids } : {}),
  };
}

/**
 * 路段有隧道部分时的 { tunnel }，否则空对象（没有隧道的路段几何与以前逐位相同）。外缘按采样点取最外侧的条带：
 * 附加车道（变速车道）只在一段采样点上有条带，匝道在敞开段里分合流时挡墙要贴着它的外缘。
 * 主路横断面（mainOnly，主辅路里单独出来的主幅）的路段下穿时槽只容主路机动车道和中央分隔带：外缘取最外侧机动车道
 * 边缘往外侧向净宽（`laneClearance`），横断面外侧的半条绿化带留在地面，另外给出 tunnelEdges 给渲染画槽。
 */
function tunnelOf(
  stations: readonly number[],
  center: readonly Vec3[],
  surfaces: readonly SurfaceStrip[],
  from: readonly number[],
  ground: Ground,
  mainOnly: boolean,
  speedKmh: number,
  cover: readonly (readonly [number, number])[] | null,
): { tunnel?: SegmentTunnel; tunnelEdges?: { left: readonly Vec3[]; right: readonly Vec3[] } } {
  if (!center.some((q) => q.z - ground.heightAt(q.x, q.y) < -BELOW_GROUND_EPS)) return {};
  const left: (Vec3 | null)[] = [];
  const right: (Vec3 | null)[] = [];
  for (let i = 0; i < stations.length; i++) {
    let l: { e: number; p: Vec3 } | null = null;
    let r: { e: number; p: Vec3 } | null = null;
    surfaces.forEach((strip, k) => {
      const j = i - from[k]!;
      if (j < 0 || j >= strip.left.length) return;
      if (l === null || strip.elementIndex < l.e) l = { e: strip.elementIndex, p: strip.left[j]! };
      if (r === null || strip.elementIndex > r.e) r = { e: strip.elementIndex, p: strip.right[j]! };
    });
    left.push(l === null ? null : (l as { p: Vec3 }).p);
    right.push(r === null ? null : (r as { p: Vec3 }).p);
  }
  // 条带都被三角区截掉的采样点（路段两端）沿用相邻采样点的外缘
  const fill = (a: (Vec3 | null)[]): Vec3[] | null => {
    const first = a.findIndex((q) => q !== null);
    if (first < 0) return null;
    let prev = a[first]!;
    return a.map((q) => (prev = q ?? prev));
  };
  const lf = fill(left);
  const rf = fill(right);
  if (lf === null || rf === null) return {};
  // 主路下穿：槽内缘取最外侧机动车道边缘，再往外让侧向净宽
  let edges: { left: Vec3[]; right: Vec3[] } | null = null;
  if (mainOnly) {
    let first = -1;
    let last = -1;
    surfaces.forEach((strip, k) => {
      const e = strip.element;
      if (e.kind !== 'lane' || !isMotorUse(e.use)) return;
      if (first < 0 || strip.elementIndex < surfaces[first]!.elementIndex) first = k;
      if (last < 0 || strip.elementIndex > surfaces[last]!.elementIndex) last = k;
    });
    // 左缘取最左那条机动车道带、右缘取最右那条：两条都写会互相覆盖，单向多车道时左缘会落到最右车道的内侧
    const laneEdge = (which: 'left' | 'right'): (Vec3 | null)[] => {
      const k = which === 'left' ? first : last;
      const strip = surfaces[k];
      const out: (Vec3 | null)[] = stations.map(() => null);
      if (!strip) return out;
      for (let i = 0; i < stations.length; i++) {
        const j = i - from[k]!;
        if (j < 0 || j >= strip[which].length) continue;
        out[i] = strip[which][j]!;
      }
      return out;
    };
    const ll = fill(laneEdge('left'));
    const rr = fill(laneEdge('right'));
    if (ll && rr) edges = widenEdges(ll, rr, laneClearance(speedKmh));
  }
  const tunnel = segmentTunnel(stations, center, edges?.left ?? lf, edges?.right ?? rf, ground, cover);
  return tunnel ? { tunnel, ...(edges ? { tunnelEdges: edges } : {}) } : {};
}

/** 主路横断面：单幅是主路横断面，几幅合成时每一幅都是（主辅路里单独出来的主幅，外侧是半条绿化带）。 */
function isMainRoadSection(cs: CrossSection): boolean {
  const parsed = parseCombinedSectionId(cs.id);
  return parsed ? parsed.parts.every((p) => isMainSection(p.crossSectionId)) : isMainSection(cs.id);
}

/** 导流线斜纹的间距（GB 5768.3-2025 第 6.3 条：间隔 1 m）和线宽（40 cm）。 */
const DIVERSION_SPACING = 1;
const DIVERSION_WIDTH = 0.4;

/**
 * 导流线的 45° 斜纹：在 (弧长, 横向偏移) 平面里是一族 q − x = c 的直线，c 按垂直间距 DIVERSION_SPACING 取，
 * 裁剪到 [a, b] 内 xl(q) ≤ x ≤ xr(q) 的范围（渐变段里两条边缘都随弧长线性变化，用两端的值算交点）。
 */
function diversionStripes(ctx: MarkCtx, a: number, b: number, xl: (q: number) => number, xr: (q: number) => number): Marking[] {
  const out: Marking[] = [];
  const lerp = (f: (q: number) => number) => {
    const fa = f(a);
    const k = (f(b) - fa) / (b - a);
    return { fa, k };
  };
  const L = lerp(xl);
  const R = lerp(xr);
  const step = DIVERSION_SPACING * Math.SQRT2;
  const cMin = a - Math.max(L.fa, R.fa, L.fa + L.k * (b - a), R.fa + R.k * (b - a));
  const cMax = b - Math.min(L.fa, R.fa, L.fa + L.k * (b - a), R.fa + R.k * (b - a));
  for (let c = Math.ceil(cMin / step) * step; c <= cMax; c += step) {
    // x = q − c 在 [xl(q), xr(q)] 里：(1 − kL)(q − a) ≥ L.fa − (a − c)，(1 − kR)(q − a) ≤ R.fa − (a − c)
    let lo = a;
    let hi = b;
    const bound = (fa: number, k: number, lower: boolean) => {
      const coef = 1 - k;
      const rhs = fa - (a - c);
      if (Math.abs(coef) < 1e-9) {
        if (lower ? rhs > 0 : rhs < 0) hi = lo - 1;
        return;
      }
      const q = a + rhs / coef;
      if ((coef > 0) === lower) lo = Math.max(lo, q);
      else hi = Math.min(hi, q);
    };
    bound(L.fa, L.k, true);
    bound(R.fa, R.k, false);
    if (hi - lo < 0.05) continue;
    out.push({ kind: 'diversion-line', color: 'yellow', width: DIVERSION_WIDTH, points: offsetRange(ctx, lo, hi, (q) => q - c) });
  }
  return out;
}

/** 按 laneIndex 查车道的表（稀疏数组）。 */
function laneTable(lanes: readonly LaneInfo[]): LaneInfo[] {
  const out: LaneInfo[] = [];
  for (const l of lanes) out[l.laneIndex] = l;
  return out;
}

/**
 * 变宽点节点处的元素边缘（按基本横断面的元素）换成有效横断面的元素：进口道展宽插入的新车道在节点处宽度为 0，
 * 位置取它右边元素的左边缘。有效横断面里沿用基本横断面的元素对象，插入的是新对象。
 */
function profileNodeEdges(cs: CrossSection, p: SegmentProfile, edges: readonly (readonly [number, number])[]): (readonly [number, number])[] {
  const out: (readonly [number, number])[] = [];
  let j = 0;
  for (const e of p.elements) {
    if (e === cs.elements[j]) {
      out.push(edges[j++]!);
      continue;
    }
    const x = j < edges.length ? edges[j]![0] : edges[j - 1]![1];
    out.push([x, x]);
  }
  return out;
}

/** 这一端掉头段上游端离端口的距离。 */
function zoneFar(cap: SegmentEndCap): number {
  return UTURN_ZONE_NEAR + (cap.uturnZoneLength ?? UTURN_ZONE_LENGTH);
}

/** 两端掉头段的上游端、下游端（路段弧长）。离端口的距离是 UTURN_ZONE_NEAR + 掉头段长度、UTURN_ZONE_NEAR；路段比两段掉头段还短时（规划不会产生）截到中点。 */
function uturnZoneStations(startCap: SegmentEndCap, endCap: SegmentEndCap, s0: number, s1: number): { end: SegmentEnd; far: number; near: number }[] {
  const mid = (s0 + s1) / 2;
  const out: { end: SegmentEnd; far: number; near: number }[] = [];
  if (startCap.uturnZone) out.push({ end: 'start', far: Math.min(mid, s0 + zoneFar(startCap)), near: Math.min(mid, s0 + UTURN_ZONE_NEAR) });
  if (endCap.uturnZone) out.push({ end: 'end', far: Math.max(mid, s1 - zoneFar(endCap)), near: Math.max(mid, s1 - UTURN_ZONE_NEAR) });
  return out;
}

/** 对向机动车道之间的实体分隔带（绿化带、护栏）在 surfaces 里的序号：掉头段里换成路面（与掉头开口 bend.ts 的 openingElements 相同的判断）。 */
function openedMedianStrips(spans: readonly ElementSpan[], surfaces: readonly SurfaceStrip[]): number[] {
  const laneAt = (from: number, step: number) => {
    for (let k = from; k >= 0 && k < spans.length; k += step) {
      const e = spans[k]!.element;
      if (e.kind === 'lane') return e;
      if (e.kind !== 'median') return null;
    }
    return null;
  };
  const out: number[] = [];
  surfaces.forEach((strip, i) => {
    const e = strip.element;
    if (e.kind !== 'median' || e.style === 'paint') return;
    const l = laneAt(strip.elementIndex - 1, -1);
    const r = laneAt(strip.elementIndex + 1, 1);
    if (l && r && isMotorUse(l.use) && isMotorUse(r.use) && l.direction !== r.direction) out.push(i);
  });
  return out;
}

/** 渐变段链：标志超出较宽路段（链的第 0 段）、上游还有路段接着时，标志立在上游路段上。 */
function signUpstream(ref: ChainRef | undefined): boolean {
  if (!ref || ref.chain.kind !== 'taper' || ref.index !== 0) return false;
  return ref.chain.signDistance > ref.chain.parts[0]!.length;
}

/** 链上第 index 段（index ≥ 1）里离节点 d 的位置对应的路段弧长；d 不在这一段里时为 null（链的最后一段截到上游端口）。 */
function chainStation(chain: TaperChain, index: number, d: number, s0: number, s1: number): number | null {
  const part = chain.parts[index]!;
  const last = index === chain.parts.length - 1 && Number.isFinite(chain.end);
  const dl = d - part.from;
  if (dl <= 0 || (dl > part.length && !last)) return null;
  const x = Math.min(dl, part.length);
  return part.toward === 'end' ? Math.max(s0, s1 - x) : Math.min(s1, s0 + x);
}

/** 链给路段几何加的输出：经延续节点通向的路口进口道（车道图的实线区用）、下游变宽点立在这里的标志。没有时不加字段。 */
function chainExtras(
  chains: SegmentChains | undefined,
  s0: number,
  s1: number,
): { approachLinks?: { start?: ApproachLink; end?: ApproachLink }; laneReductionSigns?: LaneReductionSign[] } {
  if (!chains) return {};
  const links: { start?: ApproachLink; end?: ApproachLink } = {};
  const signs: LaneReductionSign[] = [];
  for (const end of ['start', 'end'] as const) {
    const ref = chains[end];
    if (!ref || ref.index === 0) continue;
    const { chain, index } = ref;
    const part = chain.parts[index]!;
    if (chain.kind === 'approach') {
      // 实线够不着这条路段时不加（车道图按没有实线区处理，结果相同）
      if (linkedSolid(ref) !== null) links[end] = { node: chain.node, portDistance: part.from, solidLength: chain.solidLength };
      continue;
    }
    const station = chainStation(chain, index, chain.signDistance, s0, s1);
    if (station === null) continue;
    // 收掉的车道向左并入，就是右侧的车道没了（与 laneReductionSigns.ts 一致，取车道号最小的一条）
    signs.push({ station, direction: part.toward === 'end' ? 'forward' : 'backward', side: chain.drops[0]!.toward === 'right' ? 'left' : 'right' });
  }
  const out: { approachLinks?: { start?: ApproachLink; end?: ApproachLink }; laneReductionSigns?: LaneReductionSign[] } = {};
  if (links.start || links.end) out.approachLinks = links;
  if (signs.length) out.laneReductionSigns = signs;
  return out;
}

/**
 * 渐变段链上游各段的换道线：收掉的机动车道与它并入的相邻车道之间，从标志位置画到这一段的下游端口；
 * 虚线相位接着较宽路段的排（从节点起按 线-间隔 循环），跨过接缝不断档。键与 changeLineRanges 相同。
 */
function chainChangeLines(
  chains: SegmentChains | undefined,
  spans: readonly ElementSpan[],
  s0: number,
  s1: number,
): Map<number, { range: Range; phase: number }> {
  const out = new Map<number, { range: Range; phase: number }>();
  if (!chains) return out;
  const period = CHANGE_LINE_DASH.length + CHANGE_LINE_DASH.gap;
  for (const end of ['start', 'end'] as const) {
    const ref = chains[end];
    if (!ref || ref.index === 0 || ref.chain.kind !== 'taper') continue;
    const { chain, index } = ref;
    const part = chain.parts[index]!;
    if (chain.signDistance <= part.from) continue;
    const reach = Math.min(chain.signDistance - part.from, part.length);
    const toEnd = part.toward === 'end';
    const r: Range = toEnd ? [Math.max(s0, s1 - reach), s1] : [s0, Math.min(s1, s0 + reach)];
    if (r[1] - r[0] <= 1e-6) continue;
    // 离节点 d 处的虚线段是 [nP, nP + 线长]；本段弧长 s 与 d 的关系：toEnd 时 s = s1 − (d − from)，否则 s = s0 + (d − from)
    const base = toEnd ? s1 + part.from - CHANGE_LINE_DASH.length : s0 - part.from;
    const phase = base - Math.ceil((base - r[0]) / period) * period;
    const lanes = inboundLanes(chain.crossSection, part.toward, false);
    for (const drop of chain.drops) {
      if (!drop.motor) continue;
      const lane = lanes[drop.rank];
      if (!lane) continue;
      // 行驶方向的左侧：toEnd（forward 车道）是横断面里的左边（e − 1），否则相反
      const leftInSegment = (drop.toward === 'left') === toEnd;
      const k = leftInSegment ? lane.elementIndex - 1 : lane.elementIndex;
      if (k < 0 || k + 1 >= spans.length) continue;
      out.set(k, { range: r, phase });
    }
  }
  return out;
}

/** 路肩加宽 w 在离节点 d 米处的加宽量。 */
export function shoulderWidth(w: ShoulderWidening, d: number): number {
  if (d <= w.hold) return w.width;
  if (d >= w.hold + w.taper) return 0;
  return w.width * (1 - (d - w.hold) / w.taper);
}

/**
 * 两侧加宽的路肩元素：车行道外侧、从外往里第一个不是护栏的元素（护栏贴在它外面）。
 * 车行道外侧只有护栏或什么都没有时为 null，这一侧不加宽。
 */
export function shoulderElements(spans: readonly ElementSpan[]): { left: number | null; right: number | null } {
  const lanes = spans.flatMap((sp, e) => (sp.element.kind === 'lane' ? [e] : []));
  if (lanes.length === 0) return { left: null, right: null };
  const isBarrier = (e: number) => spans[e]!.element.kind === 'median' && spans[e]!.element.style === 'barrier';
  let r = spans.length - 1;
  while (r > lanes[lanes.length - 1]! && isBarrier(r)) r--;
  let l = 0;
  while (l < lanes[0]! && isBarrier(l)) l++;
  return { left: l < lanes[0]! ? l : null, right: r > lanes[lanes.length - 1]! ? r : null };
}

/** [a, b] 内的整数。 */
function range(a: number, b: number): number[] {
  const out: number[] = [];
  for (let i = a; i <= b; i++) out.push(i);
  return out;
}

function stationAtPath(stations: readonly number[], idx: readonly number[], path: Polyline3, f: number, forward = true): number {
  const n = idx.length;
  // 反向车道的路径从终点往起点排，各点的弧长按路段方向重排后再查；f 已换成沿路段方向的弧长（总长 − 行驶弧长）
  const total = path.lengths[n - 1]!;
  const lengths = forward ? path.lengths : path.lengths.map((_, j) => total - path.lengths[n - 1 - j]!);
  if (f <= 0) return stations[idx[0]!]!;
  if (f >= lengths[n - 1]!) return stations[idx[n - 1]!]!;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (lengths[m]! <= f) lo = m;
    else hi = m;
  }
  const a = lengths[lo]!;
  const b = lengths[hi]!;
  const u = b > a ? (f - a) / (b - a) : 0;
  return stations[idx[lo]!]! + (stations[idx[hi]!]! - stations[idx[lo]!]!) * u;
}

/**
 * 减速车道渐变段起点画主线箭头的车道：附加车道一侧最外的正向机动车道（基本车道，右侧时最右、左侧时最左）；
 * 起点不在这条路段上时 taperStart 为 null。
 */
function mainArrowLane(lanes: readonly LaneGeometry[], firstAux: number, taperHere: boolean, left: boolean, reverse: boolean): MainArrowLane | null {
  let best: LaneGeometry | null = null;
  const outer = (l: LaneGeometry) => (left ? -l.offset : l.offset);
  for (const l of lanes.slice(0, firstAux)) {
    if (l.direction === (reverse ? 'backward' : 'forward') && isMotorUse(l.use) && (!best || outer(l) > outer(best))) best = l;
  }
  return best ? { laneIndex: best.laneIndex, width: best.width, path: best.path, taperStart: taperHere ? 0 : null } : null;
}

/**
 * 路段弧长 s 换算成车道路径上的弧长（从路径起点量）。idx 是路径各点对应的采样点序号（升序，路径与路段同向），
 * 两个采样点之间按路段弧长线性插值；路径以外的 s 截到路径两端。
 */
function pathLengthAt(stations: readonly number[], idx: readonly number[], path: Polyline3, s: number): number {
  const n = idx.length;
  if (s <= stations[idx[0]!]!) return 0;
  if (s >= stations[idx[n - 1]!]!) return path.lengths[n - 1]!;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (stations[idx[m]!]! <= s) lo = m;
    else hi = m;
  }
  const a = stations[idx[lo]!]!;
  const b = stations[idx[hi]!]!;
  const u = b > a ? (s - a) / (b - a) : 0;
  return path.lengths[lo]! + (path.lengths[hi]! - path.lengths[lo]!) * u;
}

interface MarkCtx {
  readonly curve: SampledCurve;
  readonly stations: readonly number[];
  readonly frames: readonly CurveFrame[];
  readonly zs: readonly number[];
  readonly point: (i: number, offset: number) => Vec3;
  readonly zAt: (s: number) => number;
  readonly s0: number;
  readonly s1: number;
}

/** 弧长区间 [a, b] 上、横向偏移 offset(s) 处的折线。端点恰好是采样点时沿用采样点（含斜接）。 */
function offsetRange(ctx: MarkCtx, a: number, b: number, offset: (s: number) => number): Vec3[] {
  const { stations } = ctx;
  const out: Vec3[] = [];
  const at = (s: number): Vec3 => {
    const idx = stations.indexOf(s);
    if (idx >= 0) return ctx.point(idx, offset(s));
    return withZ(lateralPoint(frameAt(ctx.curve, s), offset(s), null), ctx.zAt(s));
  };
  out.push(at(a));
  for (let i = 0; i < stations.length; i++) {
    const s = stations[i]!;
    if (s > a && s < b) out.push(ctx.point(i, offset(s)));
  }
  out.push(at(b));
  return out;
}

type Range = [number, number];

/** 虚线区间（从 from 开始按 线-间隔 循环），被 [lo, hi] 裁剪。 */
function dashRanges(dash: DashPattern, from: number, lo: number, hi: number): Range[] {
  const out: Range[] = [];
  const period = dash.length + dash.gap;
  for (let a = from; a < hi; a += period) {
    const x = Math.max(a, lo);
    const y = Math.min(a + dash.length, hi);
    if (y - x > 0.5) out.push([x, y]);
  }
  return out;
}

/** rs 去掉 cuts 覆盖的部分。 */
function subtractRanges(rs: readonly Range[], cuts: readonly Range[]): Range[] {
  let out: Range[] = rs.map(([a, b]) => [a, b]);
  for (const [c0, c1] of cuts) {
    const next: Range[] = [];
    for (const [a, b] of out) {
      if (c1 <= a || c0 >= b) {
        next.push([a, b]);
        continue;
      }
      if (c0 > a) next.push([a, c0]);
      if (c1 < b) next.push([c1, b]);
    }
    out = next;
  }
  return out;
}

function mergeRanges(rs: Range[]): Range[] {
  const sorted = [...rs].sort((p, q) => p[0] - q[0]);
  const out: Range[] = [];
  for (const r of sorted) {
    const prev = out[out.length - 1];
    if (prev && r[0] <= prev[1] + 1e-9) prev[1] = Math.max(prev[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

/** 路段一端画停止线或让行线的路口：横线中心的弧长 at，进口方向的纵向标线截到 cut（横线的上游边）。 */
interface StopPlace {
  readonly at: number;
  readonly cut: number;
}

/** 附加车道和三角区裁剪带来的标线信息。没有附加车道、没有裁剪时 edge 返回 spans 的常数位置。 */
interface MarkAux {
  /** 洞口前后的实线范围（路段弧长）。 */
  readonly portalSolids: readonly Range[];
  readonly edge: (e: number, side: 'left' | 'right', s: number) => number;
  /** 元素在车行道左侧以外、右侧以外，或在车行道内（null）。 */
  readonly clipSide: (e: number) => 'left' | 'right' | null;
  /** 三角区裁剪点（路段弧长）；没有裁剪时是 s0、s1。 */
  readonly startClip: number;
  readonly endClip: number;
  /** 出入口纵向标线所在的分界 k（元素 k 与 k + 1 之间：主线最右车道与右侧附加车道，或左侧附加车道与主线最左车道）；没有附加车道时为 -1。 */
  readonly rampDividerAt: number;
  /**
   * 主线车道与占用分隔带的变速车道之间的 0.5 m 路缘带（元素序号）：出入口纵向标线画在它的中线上，路缘带两侧不画边缘线（CJJ 129-2009 图 7.3.1-2、GB 5768.3-2025 图 C.5）；
   * 变速车道紧贴主线车道（没有路缘带）时为 -1，标线仍画在两条车道的分界上。
   */
  readonly rampStrip: number;
  /** 附加车道这一块在 spans 里的第一个序号；没有附加车道时为 -1。 */
  readonly auxInsertAt: number;
  readonly auxCount: number;
  /** 第一条附加车道与主线车道之间的出入口纵向标线。 */
  readonly rampDivider: AuxLayoutOnSegment | null;
  /** 变宽点收掉的车道与相邻车道之间画换道线的范围和虚线相位：键是分界（元素 k 与 k + 1 之间）。 */
  readonly changeLines: ReadonlyMap<number, { readonly range: Range; readonly phase: number }>;
  /** 进口道展宽的新车道、减掉的出口车道（元素序号）：与同向相邻车道之间的分界线只画在这个范围（路段弧长）。 */
  readonly laneRanges: ReadonlyMap<number, Range>;
  /** 中线偏移的进口道展宽：渐变段里新车道的范围画黄色导流线（元素序号、路段弧长范围）。 */
  readonly diversions: readonly { readonly element: number; readonly range: Range; readonly outline: 'left' | 'right' }[];
}

function buildMarkings(ctx: MarkCtx, cs: CrossSection, spans: readonly ElementSpan[], input: SegmentGeometryInput, mx: MarkAux): Marking[] {
  const { s0, s1 } = ctx;
  const { startCap, endCap } = input;
  const solidLength = input.approachSolidLength ?? SOLID_APPROACH_LENGTH;
  const out: Marking[] = [];
  const add = (kind: MarkingKind, color: MarkingColor, width: number, ranges: readonly Range[], offset: (s: number) => number) => {
    for (const [a, b] of ranges) {
      if (b - a <= 1e-6) continue;
      out.push({ kind, color, width, points: offsetRange(ctx, a, b, offset) });
    }
  };
  const motorLanes = laneInfos(cs).filter((l) => isMotorUse(l.use)).length;

  // 停止线（让行线）的位置。forward 车道的进口在 end 端，backward 在 start 端
  const mid = (s0 + s1) / 2;
  const endStop: StopPlace | null = hasStopLine(endCap)
    ? stopPlace(Math.max(mid, s1 - STOP_LINE_SETBACK), -stopMarkingHalfDepth(stopKind(endCap)))
    : null;
  const startStop: StopPlace | null = hasStopLine(startCap)
    ? stopPlace(Math.min(mid, s0 + STOP_LINE_SETBACK), stopMarkingHalfDepth(stopKind(startCap)))
    : null;
  // 进口方向的纵向标线截到停止线上游边（GB 5768.3-2025 第 6.4.3 条、图 75），出口方向画到端口
  const lo = (inbound: boolean) => (inbound && startStop ? startStop.cut : s0);
  const hi = (inbound: boolean) => (inbound && endStop ? endStop.cut : s1);
  /** 进口道实线：从停止线（没有停止线时从端口）往上游 solidLength。 */
  const approachSolid = (dir: 'forward' | 'backward', a: number, b: number): Range | null => {
    if (input.ring) return null;
    const linked = linkedSolid(input.chains?.[dir === 'forward' ? 'end' : 'start']);
    if (linked !== null) return dir === 'forward' ? [Math.max(a, b - linked), b] : [a, Math.min(b, a + linked)];
    if (solidLength <= 0) return null;
    if (dir === 'forward') return isIntersection(endCap) && !endCap.sideJoinPass ? [Math.max(a, b - solidLength), b] : null;
    return isIntersection(startCap) && !startCap.sideJoinPass ? [a, Math.min(b, a + solidLength)] : null;
  };

  // 掉头段里的中心线：黄色虚实线，虚线靠进口车道一侧（GB 51038-2015 第 13.2.4 条第 3 款）。
  // end 端的进口是 forward 车道（中心线右侧），start 端是 backward 车道（左侧）
  const zones: { range: Range; dashRight: boolean }[] = [];
  if (endCap.uturnZone) zones.push({ range: [Math.max(mid, s1 - zoneFar(endCap)), hi(true)], dashRight: true });
  if (startCap.uturnZone) zones.push({ range: [lo(true), Math.min(mid, s0 + zoneFar(startCap))], dashRight: false });
  const outsideZones = (rs: Range[]): Range[] => subtractRanges(rs, zones.map((z) => z.range));
  const runs = openedMedianRuns(spans.map((sp) => sp.element));
  /** 中央分隔带与车道之间的分界序号 k（元素 k 与 k + 1 之间）。 */
  const runEdges = new Set(runs.flatMap((r) => [r.first - 1, r.last]));
  // 掉头段到端口之间整段没有分隔带，驶出一侧的边缘线不画到停止线下游
  const zonesToPort = zones.map((z): Range => (z.dashRight ? [z.range[0], s1] : [s0, z.range[1]]));

  for (let k = 0; k + 1 < spans.length; k++) {
    const ea = spans[k]!.element;
    const eb = spans[k + 1]!.element;
    const noChange = input.noLaneChange === true || (input.noLaneChangeElements?.has(ea) === true && input.noLaneChangeElements.has(eb));
    const boundary = (s: number) => mx.edge(k, 'right', s);
    if (mx.rampStrip >= 0 && (k + 1 === mx.rampStrip || k === mx.rampStrip)) {
      // 主线车道与变速车道之间的路缘带：出入口标线画在它的中线上（两条边界都不画边缘线），只画一次
      if (k + 1 === mx.rampStrip && mx.rampDivider) {
        const strip = mx.rampStrip;
        const center = (s: number) => (mx.edge(strip, 'left', s) + mx.edge(strip, 'right', s)) / 2;
        add('ramp-divider', 'white', RAMP_DIVIDER_WIDTH, mx.rampDivider.solids, center);
        add('ramp-divider', 'white', RAMP_DIVIDER_WIDTH, mx.rampDivider.dashes, center);
      }
      continue;
    }
    if (isEdgePair(ea, eb) || isEdgePair(eb, ea)) {
      const lane = ea.kind === 'lane' ? ea : eb;
      const dir = lane.kind === 'lane' ? lane.direction : 'forward';
      // 三角区一侧的边缘线从裁剪点画起：三角区内是节点画的三角区边缘线
      const side = mx.clipSide(ea.kind === 'lane' ? k + 1 : k);
      let a = lo(dir === 'backward');
      let b = hi(dir === 'forward');
      if (side !== null && input.startCap.goreClip?.side === side) a = Math.max(a, mx.startClip);
      if (side !== null && input.endCap.goreClip?.side === side) b = Math.min(b, mx.endClip);
      // 中央分隔带旁的边缘线在掉头段里由下面的黄色虚实线代替
      const ranges = runEdges.has(k) ? subtractRanges([[a, b]], zonesToPort) : [[a, b] as Range];
      add('edge-line', edgeColor(dir, ea.kind === 'lane' ? 'right' : 'left'), MARKING_WIDTH, ranges, boundary);
      continue;
    }
    if (ea.kind !== 'lane' || eb.kind !== 'lane') continue;
    if (k === mx.rampDividerAt && mx.rampDivider) {
      // 主线车道与附加车道之间：出入口纵向标线（粗实线、粗虚线），以及辅路新增车道的普通白实线
      add('ramp-divider', 'white', RAMP_DIVIDER_WIDTH, mx.rampDivider.solids, boundary);
      add('ramp-divider', 'white', RAMP_DIVIDER_WIDTH, mx.rampDivider.dashes, boundary);
      add('lane-divider', 'white', MARKING_WIDTH, mx.rampDivider.plainSolid, boundary);
      // 主线车道数增减：其余部分是同向车行道分界线
      add('lane-divider', 'white', MARKING_WIDTH, mx.rampDivider.plain.flatMap(([x, y]) => dashRanges(laneDash(cs.speedLimitKmh), s0, x, y)), boundary);
      continue;
    }
    if (mx.auxInsertAt >= 0 && k + 1 > mx.auxInsertAt && k + 1 < mx.auxInsertAt + mx.auxCount) {
      // 附加车道之间：同向车道分界虚线
      add('lane-divider', 'white', MARKING_WIDTH, dashRanges(laneDash(cs.speedLimitKmh), s0, s0, s1), boundary);
      continue;
    }
    // 中心线两侧在两端各有一侧是进口车道：两端都截到停止线
    const a = lo(true);
    const b = hi(true);
    if (ea.direction !== eb.direction) {
      // 对向车道之间（无分隔带）
      if (motorLanes <= 2) {
        // 双向两车道：路口前进口实线长度以内改单黄实线并与停止线相接（GB 51038-2015 第 13.2.2 条第 2 款、第 13.2.6 条）
        const ranges = dashRanges(CENTER_DASH, s0, a, b);
        for (const dir of ['forward', 'backward'] as const) {
          const r = approachSolid(dir, a, b);
          if (r) ranges.push(r);
        }
        add('center-line', 'yellow', MARKING_WIDTH, outsideZones(mergeRanges(ranges)), boundary);
      } else {
        add('center-line', 'yellow', MARKING_WIDTH, outsideZones([[a, b]]), (s) => boundary(s) - DOUBLE_LINE_HALF_SPACING);
        add('center-line', 'yellow', MARKING_WIDTH, outsideZones([[a, b]]), (s) => boundary(s) + DOUBLE_LINE_HALF_SPACING);
      }
      for (const z of zones) {
        const [x, y] = z.range;
        const dashed = (sgn: number) => (q: number) => boundary(q) + sgn * DOUBLE_LINE_HALF_SPACING;
        // 虚线从停止线一端起排（end 端的停止线在 y，start 端在 x），停止线前不留空当
        const period = CENTER_DASH.length + CENTER_DASH.gap;
        const from = z.dashRight ? y - CENTER_DASH.length - Math.ceil((y - CENTER_DASH.length - x) / period) * period : x;
        add('center-line', 'yellow', MARKING_WIDTH, dashRanges(CENTER_DASH, from, x, y), dashed(z.dashRight ? 1 : -1));
        add('center-line', 'yellow', MARKING_WIDTH, [[x, y]], dashed(z.dashRight ? -1 : 1));
      }
      continue;
    }
    const dir = ea.direction;
    let la = lo(dir === 'backward');
    let lb = hi(dir === 'forward');
    // 两侧车道都只在一段范围里存在时（起点一端的新车道挨着终点一端减掉的出口车道）取交集
    let clipped = false;
    for (const only of [mx.laneRanges.get(k), mx.laneRanges.get(k + 1)]) {
      if (!only) continue;
      la = Math.max(la, only[0]);
      lb = Math.min(lb, only[1]);
      clipped = true;
    }
    if (clipped && lb <= la) continue;
    if (isMotorUse(ea.use) !== isMotorUse(eb.use)) {
      add('bike-divider', 'white', MARKING_WIDTH, [[la, lb]], boundary);
      continue;
    }
    const change = mx.changeLines.get(k);
    if (change) {
      // 变宽点收掉的车道：换道线（1-1 虚线）画到渐变段终点，不受整段禁止变道影响（收掉的车道必须并过去，车道图与画面一致）；
      // 换道线以外照常是同向分界线
      const [c0, c1] = change.range;
      add('change-line', 'white', MARKING_WIDTH, dashRanges(CHANGE_LINE_DASH, change.phase, c0, c1), boundary);
      const rest: Range[] = [];
      if (c0 > la) rest.push([la, Math.min(lb, c0)]);
      if (c1 < lb) rest.push([Math.max(la, c1), lb]);
      const out = noChange ? rest : rest.flatMap(([x, y]) => dashRanges(laneDash(cs.speedLimitKmh), s0, x, y));
      add('lane-divider', 'white', MARKING_WIDTH, out, boundary);
      continue;
    }
    // 同向车道：虚线；进口道实线长度以内改实线，整段禁止变道时全程实线。
    if (noChange) {
      add('lane-divider', 'white', MARKING_WIDTH, [[la, lb]], boundary);
      continue;
    }
    const ranges = dashRanges(laneDash(cs.speedLimitKmh), s0, la, lb);
    const r = approachSolid(dir, la, lb);
    if (r) ranges.push(r);
    for (const [x, y] of mx.portalSolids) if (Math.min(y, lb) > Math.max(x, la)) ranges.push([Math.max(x, la), Math.min(y, lb)]);
    add('lane-divider', 'white', MARKING_WIDTH, mergeRanges(ranges), boundary);
  }

  // 掉头段里实体分隔带换成了路面，对向车道之间没有路缘：两侧各画一条黄色左侧车行道边缘线（GB 5768.3-2025 第 5.4.3 条），
  // 进口一侧是虚线（可以越线掉头，GB 51038-2015 第 13.2.4 条第 3 款），驶出一侧是实线，都画到停止线（第 13.2.6 条）
  for (const run of runs) {
    for (const z of zones) {
      const [x, y] = z.range;
      const period = CENTER_DASH.length + CENTER_DASH.gap;
      const from = z.dashRight ? y - CENTER_DASH.length - Math.ceil((y - CENTER_DASH.length - x) / period) * period : x;
      const dashes = dashRanges(CENTER_DASH, from, x, y);
      const leftLine = (s: number) => mx.edge(run.first, 'left', s);
      const rightLine = (s: number) => mx.edge(run.last, 'right', s);
      add('center-line', 'yellow', MARKING_WIDTH, z.dashRight ? [[x, y]] : dashes, leftLine);
      add('center-line', 'yellow', MARKING_WIDTH, z.dashRight ? dashes : [[x, y]], rightLine);
    }
  }

  // 中线偏移的进口道展宽：渐变段里新车道的三角形范围是黄色导流线（GB 5768.3-2025 第 6.3 条，CJJ 152-2010 第 4.7.8 条），
  // 靠中线一边是中心线（上面已画），另一边画黄色实线轮廓，内部 45° 斜纹
  for (const d of mx.diversions) {
    const [a, b] = d.range;
    if (b - a <= 1e-6) continue;
    const xl = (q: number) => mx.edge(d.element, 'left', q);
    const xr = (q: number) => mx.edge(d.element, 'right', q);
    add('diversion-line', 'yellow', MARKING_WIDTH, [[a, b]], d.outline === 'right' ? xr : xl);
    out.push(...diversionStripes(ctx, a, b, xl, xr));
  }

  // 变宽点缩减侧的机动车道外缘：那条边界上没有标线（机动车道挨着人行道、绿化带或路面外缘）时补一条白实线，
  // 较宽一条画满渐变段，较窄一条从节点画 D（GB 5768.3-2025 第 7.1.2 条"渐变段终点标线应延长"）
  for (const [end, cap] of [
    ['start', startCap.transition],
    ['end', endCap.transition],
  ] as [SegmentEnd, TransitionCap | undefined][]) {
    if (!cap) continue;
    const range: Range = end === 'start' ? [s0, Math.min(s1, s0 + cap.edgeLength)] : [Math.max(s0, s1 - cap.edgeLength), s1];
    for (const side of cap.edgeSides) {
      const b = motorEdgeBoundary(spans, side);
      if (b === null || b.hasLine) continue;
      const lane = spans[b.element]!.element as Extract<CrossSectionElement, { kind: 'lane' }>;
      add('edge-line', edgeColor(lane.direction, side), MARKING_WIDTH, [range], (s) => mx.edge(b.element, side, s));
    }
  }

  // 停止线：路口进口处横跨每一组相邻的进口车道；设了让行标志的进口道画让行线
  const stop = (dir: 'forward' | 'backward', s: number, cap: SegmentEndCap) => {
    const at = (offset: number, ds: number): Vec3 => {
      const t = Math.min(s1, Math.max(s0, s + ds));
      return withZ(lateralPoint(frameAt(ctx.curve, t), offset, null), ctx.zAt(t));
    };
    const up = dir === 'forward' ? -1 : 1;
    const room = up < 0 ? s - s0 : s1 - s;
    const rightYield = new Set(cap.rightYieldLanes ?? []);
    // 每条车道的画法：设了让行标志的进口整组画让行线；信号路口右转让行的车道画减速让行线，其余画停止线
    const kinds = spans.map((sp, k) => {
      const e = sp.element;
      if (e.kind !== 'lane' || e.direction !== dir) return null;
      return cap.sign ?? (rightYield.has(k) ? 'yield' : 'line');
    });
    let runStart = -1;
    for (let k = 0; k <= spans.length; k++) {
      const kind = kinds[k] ?? null;
      if (runStart >= 0 && kind === kinds[runStart]) continue;
      if (runStart >= 0) {
        // 进口道展宽一端的车道位置随弧长变化，按停止线处的元素边缘取
        const left = mx.edge(runStart, 'left', s);
        const right = mx.edge(k - 1, 'right', s);
        const runKind = kinds[runStart]!;
        if (runKind === 'line') {
          out.push({ kind: 'stop-line', color: 'white', width: STOP_LINE_WIDTH, points: [at(left, 0), at(right, 0)] });
        } else {
          const lanes: [number, number][] = [];
          for (let j = runStart; j < k; j++) {
            const lane = spans[j]!.element as Extract<CrossSectionElement, { kind: 'lane' }>;
            if (isMotorUse(lane.use)) lanes.push([mx.edge(j, 'left', s), mx.edge(j, 'right', s)]);
          }
          out.push(...giveWayMarkings(runKind, at, left, right, { lanes, up, room }));
        }
      }
      runStart = kind === null ? -1 : k;
    }
  };
  if (endStop) stop('forward', endStop.at, endCap);
  if (startStop) stop('backward', startStop.at, startCap);

  // 无信号灯的路段横道：上游每条进口车道画人行横道预告标识线（GB 5768.3-2025 第 8.5.6 条，GB 51038-2015 第 13.5.3 条第 5 款）
  const warn = (dir: 'forward' | 'backward', cap: SegmentEndCap) => {
    if (cap.crossingEnd !== 'zebra') return;
    const up = dir === 'forward' ? -1 : 1;
    const port = dir === 'forward' ? s1 : s0;
    const room = s1 - s0;
    for (const d of CROSSWALK_WARNING_DISTANCES) {
      // 菱形远端离横道不超过设置范围，再留出 5 m 不压到路段另一头的标线
      if (d + CROSSWALK_WARNING_LENGTH / 2 + 5 > room) break;
      const t = port + up * d;
      spans.forEach((sp, k) => {
        const e = sp.element;
        if (e.kind !== 'lane' || e.direction !== dir || !isMotorUse(e.use)) return;
        const c = (mx.edge(k, 'left', t) + mx.edge(k, 'right', t)) / 2;
        const half = CROSSWALK_WARNING_WIDTH / 2;
        const tFar = t + up * (CROSSWALK_WARNING_LENGTH / 2);
        const tNear = t - up * (CROSSWALK_WARNING_LENGTH / 2);
        const pt = (u: number, along: number): Vec3 => withZ(lateralPoint(frameAt(ctx.curve, along), u, null), ctx.zAt(along));
        out.push({
          kind: 'crosswalk-warning',
          color: 'white',
          width: CROSSWALK_WARNING_LINE_WIDTH,
          points: [pt(c, tFar), pt(c + half, t), pt(c, tNear), pt(c - half, t), pt(c, tFar)],
        });
      });
    }
  };
  warn('forward', endCap);
  warn('backward', startCap);
  return out;
}

/**
 * 这一端经延续节点通向路口进口道（链上第 index ≥ 1 段）时，实线在本路段里从这一端往回画多长：
 * 停止线上游边 + 设定长度，减去这一端离路口端口的距离；够不着时为 null。
 */
function linkedSolid(ref: ChainRef | undefined): number | null {
  if (!ref || ref.index === 0 || ref.chain.kind !== 'approach') return null;
  const c = ref.chain;
  if (c.solidLength <= 0) return null;
  const rest = c.stopCut + c.solidLength - c.parts[ref.index]!.from;
  return rest > 0 ? rest : null;
}

/** 停止线位置上横线的种类：按最宽的一种截纵向标线（有右转减速让行的车道时按让行线）。 */
function stopKind(cap: SegmentEndCap): ApproachSignKind | undefined {
  return cap.sign ?? (hasYieldTriangles(cap) ? 'yield' : undefined);
}

/** 路口这一端画停止线或让行线：无信号路口里的优先进口道（noStopLine）不画（GB 51038-2015 第 13.5.1 条只在需要停车的位置设停止线）。 */
function hasStopLine(cap: SegmentEndCap): boolean {
  return (isIntersection(cap) && !cap.noStopLine) || cap.crossingEnd !== undefined;
}

/** 横线中心在 at，上游边在 at + upstream（end 端为负、start 端为正）。 */
function stopPlace(at: number, upstream: number): StopPlace {
  return { at, cut: at + upstream };
}

/**
 * 车行道边缘线的颜色：车道在行车方向左侧的边缘线黄色，右侧白色（GB 5768.3-2025 第 5.4.3 条）。
 * side 是边缘线在车道的哪一侧，按元素顺序（面向 start → end）。
 */
export function edgeColor(direction: LaneDirection, side: 'left' | 'right'): MarkingColor {
  return (direction === 'forward') === (side === 'left') ? 'yellow' : 'white';
}

/** 主线车道与第一条附加车道之间的路缘带（paint 分隔带）的元素序号；两者紧贴时为 -1。 */
function rampStripOf(spans: readonly ElementSpan[], shape: AuxShape): number {
  const strip = shape.left ? shape.insertAt + shape.lanes.length : shape.insertAt - 1;
  const e = spans[strip]?.element;
  return e && e.kind === 'median' && e.style === 'paint' ? strip : -1;
}

/** 机动车道紧挨着路肩 / 路缘带。 */
function isEdgePair(a: CrossSectionElement, b: CrossSectionElement): boolean {
  return a.kind === 'lane' && isMotorUse(a.use) && b.kind === 'median' && b.style === 'paint';
}

/** 机动车道在这一侧的外缘：最外一条机动车道（元素序号），以及那条边界上本来有没有标线（与 buildMarkings 的规则一致）。 */
function motorEdgeBoundary(spans: readonly ElementSpan[], side: 'left' | 'right'): { element: number; hasLine: boolean } | null {
  const motor = spans.filter((sp) => sp.element.kind === 'lane' && isMotorUse(sp.element.use)).map((sp) => sp.elementIndex);
  if (motor.length === 0) return null;
  const e = side === 'left' ? motor[0]! : motor[motor.length - 1]!;
  const other = spans[side === 'left' ? e - 1 : e + 1]?.element;
  if (!other) return { element: e, hasLine: false };
  return { element: e, hasLine: isEdgePair(spans[e]!.element, other) || other.kind === 'lane' };
}

/**
 * 变宽点收掉的机动车道与它并入的相邻车道之间画换道线的范围（路段弧长）：从注意车道数变少标志（渐变段起点再往上游 M）画到节点。
 * 键是分界序号 k（元素 k 与 k + 1 之间）。
 */
function changeLineRanges(
  spans: readonly ElementSpan[],
  tStart: TransitionCap | null,
  tEnd: TransitionCap | null,
  L: number,
  s0: number,
  s1: number,
  infos: readonly LaneInfo[],
): Map<number, { range: Range; phase: number }> {
  const out = new Map<number, { range: Range; phase: number }>();
  for (const [end, t] of [
    ['start', tStart],
    ['end', tEnd],
  ] as [SegmentEnd, TransitionCap | null][]) {
    if (!t) continue;
    for (const tl of t.lanes) {
      if (tl.kind !== 'drop') continue;
      const e = infos[tl.laneIndex]!.elementIndex;
      const el = spans[e]!.element;
      if (el.kind !== 'lane' || !isMotorUse(el.use)) continue;
      // 行驶方向的左侧：forward 车道是横断面里的左边（e − 1），backward 相反
      const leftInSegment = (tl.toward === 'left') === (el.direction === 'forward');
      const k = leftInSegment ? e - 1 : e;
      if (k < 0 || k + 1 >= spans.length) continue;
      const r: Range = end === 'start' ? [s0, Math.min(s1, t.changeLineFrom)] : [Math.max(s0, L - t.changeLineFrom), s1];
      if (r[1] - r[0] <= 1e-6) continue;
      // 虚线从节点（渐变段终点）一侧排起：节点处恰好是一段线的端点
      const period = CHANGE_LINE_DASH.length + CHANGE_LINE_DASH.gap;
      const phase = end === 'start' ? r[0] : r[1] - CHANGE_LINE_DASH.length - Math.ceil((r[1] - CHANGE_LINE_DASH.length - r[0]) / period) * period;
      out.set(k, { range: r, phase });
    }
  }
  return out;
}
