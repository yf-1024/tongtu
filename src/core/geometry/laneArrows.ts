import type { Vec2, Vec3 } from '../math/types';
import { type SampledCurve, frameAt } from '../math/curve';
import { signedArea, triangulate } from '../math/polygon';
import { type LaneInfo, isMotorUse, laneInfos } from '../network/crossSections';
import type { CrossSection, SegmentId } from '../network/types';
import { firstArrowGap, hasYieldTriangles } from './controlMarkings';
import { type ApproachChain, type SegmentChains, inboundLanes } from './approachChain';
import { MARKING_WIDTH, SOLID_APPROACH_LENGTH, STOP_LINE_SETBACK } from './constants';
import { lateralPoint } from './frames';
import type { JunctionGeometry, LaneArrow, LaneArrowShape, LaneTurns, SegmentEnd, SegmentEndCap, TurnType } from './types';

// 路口进口道的导向箭头（docs/modules/junction-markings.md"导向箭头"）。形状、尺寸、位置按 GB 5768.3-2025 第 5.13 节；
// 箭头种类由车道的实际车道连接推导，理由见决策记录"路口导向箭头"。

// ---------- 形状 ----------

/**
 * 箭头轮廓，单位厘米，取 GB 5768.3-2025 图 42（设计速度 ≤ 40 km/h，PDF 第 37 页）的标注尺寸；
 * 图 43、图 44 是它的 2 倍、3 倍（全长 600、900 cm）。x 向右（面向行驶方向），y 向前，尾端 y = 0，全长 300。
 * 图上没有标注的几个尺寸（掉头组合里掉头部分的箭头底边高度、圆弧半径）按图形比例量取。
 */
type Pt = readonly [number, number];

const STRAIGHT: Pt[] = [
  [-7.5, 0],
  [7.5, 0],
  [7.5, 180],
  [22.5, 180],
  [0, 300],
  [-22.5, 180],
  [-7.5, 180],
];

/** 直行加左转：左转分支从箭杆左缘 y = 20 ~ 80 处以 45° 伸出，箭头宽 20、离箭杆 40（图 42 第二个）。 */
const STRAIGHT_LEFT: Pt[] = [
  ...STRAIGHT,
  [-7.5, 80],
  [-47.5, 120],
  [-47.5, 170],
  [-67.5, 90],
  [-47.5, 15],
  [-47.5, 60],
  [-7.5, 20],
];

/** 左转：箭杆右缘直到 y = 195，两条 45° 斜边在箭杆处竖直相距 60（图 42 第四个）。 */
const LEFT: Pt[] = [
  [60, 0],
  [75, 0],
  [75, 195],
  [20, 250],
  [20, 300],
  [0, 220],
  [20, 145],
  [20, 190],
  [60, 150],
];

/** 左右转：两侧箭头尺寸同左转，45° 斜边在中线 y = 202.5 处相交（图 42 最后一个）。 */
const LEFT_RIGHT: Pt[] = [
  [-7.5, 0],
  [7.5, 0],
  [7.5, 150],
  [47.5, 190],
  [47.5, 145],
  [67.5, 220],
  [47.5, 300],
  [47.5, 250],
  [0, 202.5],
  [-47.5, 250],
  [-47.5, 300],
  [-67.5, 220],
  [-47.5, 145],
  [-47.5, 190],
  [-7.5, 150],
];

function arc(cx: number, cy: number, r: number, from: number, to: number, n: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 1; i <= n; i++) {
    const a = from + ((to - from) * i) / n;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
}

/** 掉头：箭杆宽 20、总宽 90，顶部外弧半径 45、内弧半径 25（顶部比两腿厚），箭头底边离顶 100、高 120（图 42 第六个）。 */
const UTURN: Pt[] = [
  [70, 0],
  [90, 0],
  [90, 255],
  ...arc(45, 255, 45, 0, Math.PI, 12),
  [0, 200],
  [-20, 200],
  [10, 80],
  [40, 200],
  [20, 200],
  [20, 230],
  ...arc(45, 230, 25, Math.PI, 0, 8),
];

/**
 * 组合箭头里的掉头部分，接在 x = xs 的箭杆左缘上：总高 147，腿宽 15，箭头两翼各 15，
 * 箭头左翼离箭杆 60（图 42 第二排第三、四个）。从箭杆上外弧的交点开始，到内弧落回箭杆为止。
 */
function uturnBranch(xs: number): Pt[] {
  const r = 27;
  const cx = xs - 18;
  const cy = 120;
  const meet = Math.acos((xs - cx) / r);
  return [
    [xs, cy + r * Math.sin(meet)],
    ...arc(cx, cy, r, meet, Math.PI / 2, 3),
    ...arc(cx, cy, r, Math.PI / 2, Math.PI, 5),
    [xs - 45, 88],
    [xs - 60, 88],
    [xs - 37.5, 0],
    [xs - 15, 88],
    [xs - 30, 88],
    [xs - 30, 105],
    ...arc(xs - 15, 105, 15, Math.PI, 0, 6),
  ];
}

const mirror = (pts: readonly Pt[]): Pt[] => pts.map(([x, y]): Pt => [-x, y]).reverse();

const OUTLINES: Record<LaneArrowShape, readonly Pt[]> = {
  straight: STRAIGHT,
  left: LEFT,
  right: mirror(LEFT),
  'straight-left': STRAIGHT_LEFT,
  'straight-right': mirror(STRAIGHT_LEFT),
  uturn: UTURN,
  'straight-uturn': [...STRAIGHT, ...uturnBranch(-7.5)],
  'left-uturn': [...LEFT, ...uturnBranch(60)],
  'left-right': LEFT_RIGHT,
};

/** 箭头全长（厘米，图 42）。 */
const BASE_LENGTH = 300;

/** 一种形状在图 42 尺寸下的模板：轮廓按包围盒横向居中，单位米。 */
export interface ArrowTemplate {
  readonly outline: readonly Vec2[];
  readonly triangles: readonly number[];
  /** 包围盒宽度（米）。 */
  readonly width: number;
  readonly length: number;
}

const templates = new Map<LaneArrowShape, ArrowTemplate>();

export function arrowTemplate(shape: LaneArrowShape): ArrowTemplate {
  const cached = templates.get(shape);
  if (cached) return cached;
  const pts = OUTLINES[shape];
  let minX = Infinity;
  let maxX = -Infinity;
  for (const [x] of pts) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
  }
  const mid = (minX + maxX) / 2;
  const outline: Vec2[] = pts.map(([x, y]) => ({ x: (x - mid) / 100, y: y / 100 }));
  if (signedArea(outline) <= 0) throw new Error(`导向箭头 ${shape} 的轮廓不是逆时针`);
  const index = new Map(outline.map((p, i) => [p, i]));
  const triangles = triangulate(outline).flatMap((t) => t.map((p) => index.get(p)!));
  const t: ArrowTemplate = { outline, triangles, width: (maxX - minX) / 100, length: BASE_LENGTH / 100 };
  templates.set(shape, t);
  return t;
}

// ---------- 种类 ----------

const TURN_ORDER: readonly TurnType[] = ['uturn', 'left', 'straight', 'right'];
const TURN_LETTER: Record<TurnType, string> = { uturn: 'U', left: 'L', straight: 'S', right: 'R' };

/** 表 1 里的组合，键是转向字母按 掉头、左转、直行、右转 排列。 */
const SHAPE_OF: Readonly<Record<string, LaneArrowShape>> = {
  S: 'straight',
  L: 'left',
  R: 'right',
  U: 'uturn',
  LS: 'straight-left',
  SR: 'straight-right',
  US: 'straight-uturn',
  UL: 'left-uturn',
  LR: 'left-right',
};

/**
 * 车道转向对应的箭头形状。表 1 没有的组合：同时有左转和掉头时去掉掉头再查
 * （实施条例第四十九条：没有禁止掉头或禁止左转标志、标线的地点可以掉头，左转箭头本身就允许掉头）；
 * 仍然没有的（直左右三个方向、右转加掉头等）返回 null，不画。
 */
export function arrowShape(turns: readonly TurnType[]): LaneArrowShape | null {
  const has = new Set(turns);
  const key = (skipUturn: boolean) =>
    TURN_ORDER.filter((t) => has.has(t) && !(skipUturn && t === 'uturn'))
      .map((t) => TURN_LETTER[t])
      .join('');
  const exact = SHAPE_OF[key(false)];
  if (exact) return exact;
  if (has.has('uturn') && has.has('left')) return SHAPE_OF[key(true)] ?? null;
  return null;
}

/** 第 5.13.4 条：设计速度（取路段限速）≤ 40 km/h 用图 42，40～100 用图 43，≥ 100 用图 44。返回相对图 42 的倍数。 */
export function arrowScaleForSpeed(speedKmh: number): number {
  if (speedKmh <= 40) return 1;
  if (speedKmh < 100) return 2;
  return 3;
}

/**
 * 路口车道连接里，从这条路段这一端驶入的每条机动车道的转向（按 laneIndex 升序）。
 * laneList 是这一端的车道：基本横断面的车道，有进口道展宽时是端部布置的车道（含新车道）。
 */
export function approachLaneTurns(j: JunctionGeometry, laneList: readonly LaneInfo[], segmentId: SegmentId, end: SegmentEnd): LaneTurns[] {
  const direction = end === 'end' ? 'forward' : 'backward';
  const lanes = laneList.filter((l) => l.direction === direction && isMotorUse(l.use)).sort((a, b) => a.laneIndex - b.laneIndex);
  return lanes.map((l) => {
    const set = new Set<TurnType>();
    for (const c of j.connections) {
      if (c.from.segment === segmentId && c.from.laneIndex === l.laneIndex) set.add(c.turn);
    }
    return { laneIndex: l.laneIndex, turns: TURN_ORDER.filter((t) => set.has(t)) };
  });
}

// ---------- 位置 ----------

/** 第一组箭头尖端离停止线中心的距离（第 5.13.6 条：1 m～5 m）；有减速让行的倒三角时放到倒三角上游（controlMarkings.ts 的 firstArrowGap）。 */
export const FIRST_GROUP_GAP = 3;
/** 第三组（预告）与第二组的间距（第 5.13.6 条：30 m～50 m），量的是两组箭头尾端之间。 */
export const PREVIEW_SPACING = 30;
/** 相邻两组箭头之间至少留的空隙；第二组按导向车道起点放会与第一组挤在一起时不画第二组。 */
export const GROUP_MIN_GAP = 2;
/** 箭头离路段另一端端口（另一个路口或延续节点的接缝）至少这么远。 */
export const END_CLEARANCE = 1;
/** 箭头外缘离车道线内缘至少留这么宽。 */
export const SIDE_CLEARANCE = 0.05;

export interface LaneArrowInput {
  readonly curve: SampledCurve;
  readonly crossSection: CrossSection;
  /** 裁剪后路段表面的弧长区间。 */
  readonly s0: number;
  readonly s1: number;
  /** 路面高程。 */
  readonly zAt: (s: number) => number;
  readonly startCap: SegmentEndCap;
  readonly endCap: SegmentEndCap;
  /** 进口道实线长度（米）；没有值时 SOLID_APPROACH_LENGTH。 */
  readonly approachSolidLength?: number;
  /** 路段限速（km/h），作为设计速度选箭头尺寸。 */
  readonly speedKmh: number;
  /** 两端所在的进口道链（approachChain.ts）：有时这一端的箭头按整条链排，可以落在上游路段上。 */
  readonly chains?: SegmentChains;
  /** 两端的进口道展宽：箭头按端部布置的车道位置放（lanes 按 laneIndex 查），只放在展宽段（离端口 length）以内。 */
  readonly approaches?: { readonly start: ArrowApproach | null; readonly end: ArrowApproach | null };
}

export interface ArrowApproach {
  readonly lanes: readonly LaneInfo[];
  readonly length: number;
}

/**
 * 路段两端进口道的导向箭头。只在 ≥ 3 条臂的路口进口道（有停止线或让行线）生成，每条机动车道最多三组：
 * 第一组尖端离停止线 FIRST_GROUP_GAP；第二组尾端与导向车道线（进口道实线）起点平齐；
 * 第三组在第二组上游 PREVIEW_SPACING。放不下的组不画。
 *
 * 箭头是刚性的模板（和实际喷涂一样不随弯道弯曲），中点放在车道中线上、方向取中点的切向；
 * 弯道上两端偏离车道中线的距离算进横向是否放得下。
 *
 * 进口道跨过延续节点时按离停止线的距离沿整条链排（chainArrowPlan），每条路段只画落在自己身上的组。
 */
export function buildLaneArrows(input: LaneArrowInput): LaneArrow[] {
  const out: LaneArrow[] = [];
  addApproach(input, 'end', out);
  addApproach(input, 'start', out);
  return out;
}

function addApproach(input: LaneArrowInput, end: SegmentEnd, out: LaneArrow[]): void {
  const ref = end === 'end' ? input.chains?.end : input.chains?.start;
  if (ref?.chain.kind === 'approach') {
    addChainApproach(input, ref.chain, ref.index, out);
    return;
  }
  const { curve, crossSection: cs, s0, s1 } = input;
  const cap = end === 'end' ? input.endCap : input.startCap;
  if (cap.kind !== 'junction' || cap.armCount < 3 || !cap.laneTurns) return;
  const len = s1 - s0;
  if (len <= 0) return;
  // 与 segment.ts 的停止线位置一致：离端口 STOP_LINE_SETBACK，路段很短时退到中点
  const stop = Math.min(STOP_LINE_SETBACK, len / 2);
  const ap = input.approaches?.[end] ?? null;
  // 展宽段以外车道在横移，不放箭头
  const farLimit = ap ? Math.min(len - END_CLEARANCE, ap.length) : len - END_CLEARANCE;
  const solidSetting = input.approachSolidLength ?? SOLID_APPROACH_LENGTH;
  const lanes = ap ? ap.lanes : laneInfos(cs);
  const baseScale = arrowScaleForSpeed(input.speedKmh);
  // 离端口距离 d → 弧长
  const stationOf = (d: number) => (end === 'end' ? s1 - d : s0 + d);
  const sign = end === 'end' ? 1 : -1;
  const firstGap = firstArrowGap(hasYieldTriangles(cap), FIRST_GROUP_GAP);

  for (const lt of cap.laneTurns) {
    const shape = arrowShape(lt.turns);
    const lane = lanes[lt.laneIndex];
    if (!shape || !lane) continue;
    const tpl = arrowTemplate(shape);
    const k = fittingScale(tpl, baseScale, lane.width, curve.maxCurvature);
    if (k === 0) continue;
    const L = tpl.length * k;

    // 每组箭头的 [尖端, 尾端]，离端口的距离
    const groups: [number, number][] = [];
    const tip1 = stop + firstGap;
    if (tip1 + L > farLimit) continue;
    groups.push([tip1, tip1 + L]);
    if (solidSetting > 0) {
      const tail2 = Math.min(solidSetting, farLimit);
      if (tail2 - L >= tip1 + L + GROUP_MIN_GAP) {
        groups.push([tail2 - L, tail2]);
        const tail3 = tail2 + PREVIEW_SPACING;
        if (tail3 <= farLimit) groups.push([tail3 - L, tail3]);
      }
    }

    groups.forEach(([tipD, tailD], group) => {
      out.push(placeArrow(input, lt.laneIndex, lane.offset, shape, k, group, stationOf(tailD), stationOf(tipD), sign));
    });
  }
}

/** 一个箭头：尾端、尖端在路段弧长 sTail、sTip 处；sign 为 1 时沿路段方向行驶（end 端的进口道），−1 相反。 */
function placeArrow(
  input: LaneArrowInput,
  laneIndex: number,
  offset: number,
  shape: LaneArrowShape,
  k: number,
  group: number,
  sTail: number,
  sTip: number,
  sign: number,
): LaneArrow {
  const tpl = arrowTemplate(shape);
  const L = tpl.length * k;
  const sMid = (sTail + sTip) / 2;
  const f = frameAt(input.curve, sMid);
  const center = lateralPoint(f, offset, null);
  // 行驶方向：end 端驶入的车道沿路段方向，start 端相反
  const dir = { x: f.tangent.x * sign, y: f.tangent.y * sign };
  const right = { x: dir.y, y: -dir.x };
  const points: Vec3[] = tpl.outline.map((p) => {
    const u = p.x * k;
    const v = p.y * k - L / 2;
    return {
      x: center.x + dir.x * v + right.x * u,
      y: center.y + dir.y * v + right.y * u,
      z: input.zAt(sMid + sign * v),
    };
  });
  return { laneIndex, shape, group, tailStation: sTail, tipStation: sTip, points, triangles: tpl.triangles };
}

/** 沿链排好的一组箭头：尖端、尾端离路口端口的距离。 */
export interface PlannedGroup {
  readonly group: number;
  readonly tip: number;
  readonly tail: number;
}

/** 链上一条驶入机动车道（按行驶方向从左到右的序号 rank）的箭头。 */
export interface LanePlan {
  readonly rank: number;
  readonly shape: LaneArrowShape;
  readonly k: number;
  readonly groups: readonly PlannedGroup[];
}

/** 两个位置离得比这更近时算重合：接缝恰好在箭头端点上不算压着接缝。 */
const SEAM_EPS = 1e-6;

const chainPlans = new WeakMap<ApproachChain, LanePlan[]>();

/**
 * 沿整条进口道链排箭头组，规则与单段时相同（第一组尖端离停止线 FIRST_GROUP_GAP，第二组尾端在实线设定长度处，第三组再往上游
 * PREVIEW_SPACING，离链的上游尽头至少 END_CLEARANCE），另外箭头不压在接缝（延续节点）上：一个箭头只属于一条路段，
 * 接缝两侧的路面可能按不同坡度变化，刚性箭头跨过去会一头悬空或埋进路面。压着接缝时先往停止线一侧挪到尾端与接缝平齐，
 * 挪了会挤到前一组（间隙 < GROUP_MIN_GAP，第一组则是越过原位）就往上游挪到尖端与接缝平齐；放不下就不画这一组和它上游的组。
 * 尺寸按链上各段的最大曲率判断横向是否放得下，整条链用同一种尺寸。
 */
export function chainArrowPlan(chain: ApproachChain): readonly LanePlan[] {
  const cached = chainPlans.get(chain);
  if (cached) return cached;
  const parts = chain.parts;
  const stop = Math.min(STOP_LINE_SETBACK, parts[0]!.length / 2);
  const farLimit = chain.end - END_CLEARANCE;
  const seams = parts.slice(1).map((p) => p.from);
  const curvature = Math.max(...parts.map((p) => p.maxCurvature));
  const baseScale = arrowScaleForSpeed(chain.speedKmh);
  const lanes = inboundLanes(chain.crossSection, parts[0]!.toward, true);
  const out: LanePlan[] = [];
  chain.turns.forEach((turns, rank) => {
    const shape = arrowShape(turns);
    const lane = lanes[rank];
    if (!shape || !lane) return;
    const tpl = arrowTemplate(shape);
    const k = fittingScale(tpl, baseScale, lane.width, curvature);
    if (k === 0) return;
    const L = tpl.length * k;
    /** 尖端在 tip 时压着的第一个接缝。 */
    const straddled = (tip: number) => seams.find((n) => n > tip + SEAM_EPS && n < tip + L - SEAM_EPS);
    /** 尖端尽量放在 tip，往停止线一侧挪时不早于 minTip；放不下时为 null。 */
    const fit = (tip: number, minTip: number): number | null => {
      const n = straddled(tip);
      if (n === undefined) return tip + L <= farLimit ? tip : null;
      if (n - L >= minTip - SEAM_EPS && straddled(n - L) === undefined) return n - L;
      let t = n;
      for (let m = straddled(t); m !== undefined; m = straddled(t)) t = m;
      return t + L <= farLimit ? t : null;
    };
    const groups: PlannedGroup[] = [];
    const tip1 = stop + chain.firstArrowGap;
    const g1 = fit(tip1, tip1);
    if (g1 === null) return;
    groups.push({ group: 0, tip: g1, tail: g1 + L });
    const solidSetting = chain.solidLength;
    if (solidSetting > 0) {
      const tail2 = Math.min(solidSetting, farLimit);
      const min2 = g1 + L + GROUP_MIN_GAP;
      const g2 = tail2 - L >= min2 ? fit(tail2 - L, min2) : null;
      if (g2 !== null) {
        groups.push({ group: 1, tip: g2, tail: g2 + L });
        const tail3 = tail2 + PREVIEW_SPACING;
        const g3 = tail3 <= farLimit ? fit(tail3 - L, g2 + L + GROUP_MIN_GAP) : null;
        if (g3 !== null) groups.push({ group: 2, tip: g3, tail: g3 + L });
      }
    }
    out.push({ rank, shape, k, groups });
  });
  chainPlans.set(chain, out);
  return out;
}

/** 链上第 index 段（就是这条路段）画落在自己身上的箭头组。 */
function addChainApproach(input: LaneArrowInput, chain: ApproachChain, index: number, out: LaneArrow[]): void {
  const part = chain.parts[index]!;
  const lanes = inboundLanes(input.crossSection, part.toward, true);
  const sign = part.toward === 'end' ? 1 : -1;
  // 离路口端口的距离 d → 本路段弧长
  const stationOf = (d: number) => (part.toward === 'end' ? input.s1 - (d - part.from) : input.s0 + (d - part.from));
  const placed: LaneArrow[] = [];
  for (const plan of chainArrowPlan(chain)) {
    const lane = lanes[plan.rank];
    if (!lane) continue;
    for (const g of plan.groups) {
      const mid = (g.tip + g.tail) / 2;
      if (mid < part.from || mid >= part.from + part.length) continue;
      placed.push(placeArrow(input, lane.laneIndex, lane.offset, plan.shape, plan.k, g.group, stationOf(g.tail), stationOf(g.tip), sign));
    }
  }
  // 与单段时的顺序一致：按车道号、组号
  placed.sort((a, b) => a.laneIndex - b.laneIndex || a.group - b.group);
  out.push(...placed);
}

/**
 * 横向放得下的最大倍数（从按速度选的图往小的图退），一个都放不下时为 0。
 * 可用宽度 = 车道宽 − 车道线宽（两侧各占一半）− 两侧余量；弯道上刚性箭头两端偏出车道中线 L² × 曲率 / 8。
 */
function fittingScale(tpl: ArrowTemplate, base: number, laneWidth: number, curvature: number): number {
  const available = laneWidth - MARKING_WIDTH - 2 * SIDE_CLEARANCE;
  for (let k = base; k >= 1; k--) {
    const L = tpl.length * k;
    const bow = (L * L * curvature) / 8;
    if (tpl.width * k + 2 * bow <= available) return k;
  }
  return 0;
}
