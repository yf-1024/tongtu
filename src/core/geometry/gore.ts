import type { Vec2, Vec3 } from '../math/types';
import { type CurveFrame, type SampledCurve, frameAt } from '../math/curve';
import { isSelfIntersecting, signedArea } from '../math/polygon';
import { dot, rightNormal, rotate, sub, withZ } from '../math/vec';
import { type ElementSpan, elementSpans } from '../network/crossSections';
import {
  GORE_CHEVRON_ANGLE,
  GORE_CHEVRON_SPACING,
  GORE_CHEVRON_WIDTH,
  GORE_OUTLINE_WIDTH,
  NOSE_OFFSET,
  NOSE_OFFSET_WIDENING,
  type NoseKind,
  shoulderTransitionLength,
} from '../network/rampConstants';
import { auxTaperAt } from '../network/rampRules';
import { nearestOnCurve } from '../network/seamMerge';
import type { ReadonlyRoadNode } from '../network/view';
import { GORE_EDGE_MIN_GAP, GORE_END_MARGIN, GORE_MONOTONE_TOLERANCE, GORE_SAMPLE_SPACING } from './constants';
import { endStation, lateralPoint } from './frames';
import type { ArmContext } from './junctionArms';
import { sampleStations, shoulderElements } from './segment';
import { type AuxShape, auxSpanEdge } from './segmentAux';
import type { ForkRoles, RampRoles } from './laneConnections';
import type { Marking, Miter, SegmentEndCap, ShoulderWidening } from './types';

// 分合流节点的三角区（docs/modules/ramp-geometry.md"分合流节点和分幅点"）：鼻端、三角区多边形、路肩加宽、导流线。
// 三角区夹在主线车行道右缘与匝道车行道左缘之间（车行道 = 车道元素，不含路肩、护栏）；
// 节点到鼻端之间两侧的路肩、护栏被裁掉（SegmentEndCap.goreClip），由三角区代替。
// 匝道分岔节点用同一套算法：右分支当匝道，左分支当三角区一侧的主线臂，主干当带附加车道的主线臂（forkGoreRoles）。

/** 求鼻端时的二分次数：区间是一个采样间距（0.5 m），40 次后误差远小于浮点精度。 */
const NOSE_BISECTION_STEPS = 40;
/**
 * V 形线中线离边缘线中线的最小距离：边缘线半宽 + 两线净距 3 cm（GB 5768.3-2025 图 94）+ V 形线与边缘线斜交时
 * 线端外角伸出的距离（半宽 × cos 45°）。
 */
const CHEVRON_EDGE_CLEARANCE = GORE_OUTLINE_WIDTH / 2 + 0.03 + (GORE_CHEVRON_WIDTH / 2) * Math.cos(GORE_CHEVRON_ANGLE);
/** 短于此值的 V 形线段不画（三角区尖端附近太窄）。 */
const CHEVRON_MIN_LENGTH = 0.3;
/** 裁剪 V 形线时沿线前进的步长（米）。 */
const CHEVRON_MARCH_STEP = 0.05;

export interface GoreInput {
  readonly node: ReadonlyRoadNode;
  readonly arms: readonly ArmContext[];
  readonly roles: RampRoles;
  readonly miters: readonly (Miter | null)[];
  /** 三角区一侧主线臂沿离开节点方向的坡度。 */
  readonly mainGrade: number;
  /** 匝道分岔节点：主干与两条分支的外缘左右两侧都可能错开，两侧都加宽外侧路肩。 */
  readonly fork?: boolean;
  /** 左侧出入口（匝道偏移为负）：三角区在主线左侧、匝道右侧。 */
  readonly left?: boolean;
}

/**
 * 匝道分岔节点按分合流节点求三角区时各臂的角色：右分支是匝道，左分支是三角区一侧的主线臂，主干是带附加车道的主线臂
 * （分岔时在上游，汇合时在下游）。
 */
export function forkGoreRoles(f: ForkRoles): RampRoles {
  return f.kind === 'diverge'
    ? { kind: 'diverge', ramp: f.right, up: f.trunk, down: f.left, aux: f.trunk, gore: f.left }
    : { kind: 'merge', ramp: f.right, up: f.left, down: f.trunk, aux: f.trunk, gore: f.left };
}

/** arms 里第 arm 条臂在节点一端的路肩加宽。 */
export interface ArmShoulder {
  readonly arm: number;
  readonly widening: ShoulderWidening;
}

/** 三角区布局：junctionLayout.ts 的 JunctionLayout 持有，几何结果、路段端口、标线都从这里取。 */
export interface GoreLayout {
  readonly kind: 'merge' | 'diverge';
  readonly mainArm: number;
  readonly rampArm: number;
  readonly mainClip: number;
  readonly rampClip: number;
  readonly mainGrade: number;
  readonly rampGrade: number;
  /** 逆时针、简单；z = 两侧路面高程。 */
  readonly polygon: readonly Vec3[];
  readonly nose: Vec3;
  /** 鼻端处主线臂、匝道臂靠三角区一侧的外缘点（路肩、护栏从这里开始，含鼻端偏置的路肩加宽）。 */
  readonly mainOuter: Vec3;
  readonly rampOuter: Vec3;
  /** 主线车行道右缘、匝道车行道左缘，从节点到三角区末端。 */
  readonly mainEdge: readonly Vec3[];
  readonly rampEdge: readonly Vec3[];
  /** 各臂的路肩加宽：外侧（三角区对面）较窄一条保持较宽者到鼻端再过渡；分流时三角区一侧按鼻端偏置加宽。 */
  readonly shoulders: readonly ArmShoulder[];
  /** 左侧出入口：三角区在主线臂的左侧、匝道臂的右侧（没有值时主线臂右侧、匝道臂左侧）。 */
  readonly left?: boolean;
  /** 画 V 形线用：主线臂的曲线、端、车行道右缘偏移，以及 d(u) 的采样（u 为离节点的主线弧长，升序）。 */
  readonly frame: GoreFrame;
}

interface GoreFrame {
  readonly curve: SampledCurve;
  readonly end: 'start' | 'end';
  readonly edge: number;
  readonly z: number;
  readonly grade: number;
  readonly u: readonly number[];
  readonly d: readonly number[];
}

export type GoreResult = { readonly gore: GoreLayout; readonly problem: null } | { readonly gore: null; readonly problem: string };

const fail = (problem: string): GoreResult => ({ gore: null, problem });

/** 三角区一侧的主线臂到下一个节点为止放不下三角区。 */
export const GORE_MAIN_TOO_SHORT = '主线太短，放不下三角区';
/** 匝道臂到下一个节点为止离主线不够远（贴着主线走或这一段太短），放不下三角区。 */
export const GORE_RAMP_TOO_CLOSE = '匝道到第一个节点为止离主线不够远，放不下三角区';

/** 最右（side = 'right'）或最左车道元素的外边缘偏移（路段坐标，向右为正）；没有车道时取外缘。 */
function laneEdge(spans: readonly ElementSpan[], side: 'left' | 'right'): number {
  if (side === 'right') {
    for (let i = spans.length - 1; i >= 0; i--) if (spans[i]!.element.kind === 'lane') return spans[i]!.right;
    return spans[spans.length - 1]!.right;
  }
  for (const sp of spans) if (sp.element.kind === 'lane') return sp.left;
  return spans[0]!.left;
}

/** 从节点量起 dist 米处的曲线弧长（与路段几何的 endStation 一致）。 */
function stationAt(arm: ArmContext, dist: number): number {
  return endStation(arm.curve, arm.end, dist);
}

/**
 * 从节点到离节点 dist 米处的采样弧长（路段弧长，从节点一端起排列），与 segment.ts 的分段采样相同：
 * near 是这一端的分界点（离节点的距离：三角区裁剪点、平坡段端点），再加上路段附加车道渐变段的端点。
 * 三角区边缘沿路段的点因此与路段条带的采样点重合，弯道上两边的弦不会错开。
 * 路段另一端节点的分界点这里不知道，落在这段范围内时对不上。
 */
function nearStations(arm: ArmContext, dist: number, near: readonly number[]): number[] {
  const L = arm.curve.length;
  const atStart = arm.end === 'start';
  const breaks = near.map((d) => (atStart ? d : L - d));
  for (const a of arm.segment.auxLanes ?? []) {
    if (auxTaperAt(a, 'start') > 0) breaks.push(auxTaperAt(a, 'start'));
    if (auxTaperAt(a, 'end') > 0) breaks.push(L - auxTaperAt(a, 'end'));
  }
  return atStart ? sampleStations(arm.curve, 0, dist, breaks) : sampleStations(arm.curve, L - dist, L, breaks).reverse();
}

/** 路段弧长 s 离 arm 所在节点的距离。 */
function fromNode(arm: ArmContext, s: number): number {
  return arm.end === 'start' ? s : arm.curve.length - s;
}

function pushDistinct(out: Vec3[], p: Vec3): void {
  const last = out[out.length - 1];
  if (last && Math.abs(last.x - p.x) < 1e-9 && Math.abs(last.y - p.y) < 1e-9) return;
  out.push(p);
}

const xy = (p: Vec3): Vec2 => ({ x: p.x, y: p.y });

/**
 * 求三角区：沿匝道车行道左缘（到离匝道另一端 GORE_END_MARGIN 为止）每 GORE_SAMPLE_SPACING 采样，投影到三角区一侧的主线臂上，
 * d = 离主线车行道右缘的横向距离；鼻端是 d 第一次达到"主线右侧路肩加护栏宽 + 匝道左侧路肩加护栏宽 + 两侧鼻端偏置加宽"的点
 * （两侧外缘正好相接）。d 在鼻端之前回落或为负是匝道与主线交叉；鼻端离主线臂另一端不到 GORE_END_MARGIN 是主线太短，
 * 匝道臂采样到离另一端 GORE_END_MARGIN 还没达到鼻端是匝道离主线不够远。
 */
export function computeGore(input: GoreInput): GoreResult {
  const extra = noseExtras(input);
  if (!input.left) return computeRightGore(input, false, extra);
  // 左侧出入口：与匝道分岔节点同样的做法，把三角区一侧的主线臂当"匝道"、匝道当"主线臂"求，三角区就在匝道右侧、主线左侧；
  // 结果再换回真实的主线臂、匝道臂。坡度：真实主线臂保持自己的坡度，匝道按鼻端处的弧长比跟随
  const r = input.roles;
  const res = computeRightGore({ ...input, roles: { ...r, ramp: r.gore, gore: r.ramp } }, true, { main: extra.ramp, ramp: extra.main });
  if (!res.gore) return res;
  const g = res.gore;
  return {
    gore: {
      ...g,
      mainArm: g.rampArm,
      rampArm: g.mainArm,
      mainClip: g.rampClip,
      rampClip: g.mainClip,
      mainGrade: g.rampGrade,
      rampGrade: g.mainGrade,
      mainOuter: g.rampOuter,
      rampOuter: g.mainOuter,
      mainEdge: g.rampEdge,
      rampEdge: g.mainEdge,
      left: true,
    },
    problem: null,
  };
}

/** 路段 side 一侧车行道边缘到路肩外边缘（护栏内边缘）的宽度：鼻端偏置量的就是这段路面。 */
function shoulderWidthOf(spans: readonly ElementSpan[], side: 'left' | 'right'): number {
  const e = shoulderElements(spans)[side];
  if (e === null) return 0;
  return side === 'right' ? spans[e]!.right - laneEdge(spans, 'right') : laneEdge(spans, 'left') - spans[e]!.left;
}

/**
 * 分流鼻端两侧的路肩加宽量（JTG/T D21 第 10.9.1 条、表 10.9.1-1），按真实的主线臂（三角区一侧）、匝道臂：
 * 主线臂是匝道（集散车道、匝道分岔的左分支）时按匝道相互分流，匝道臂也是快速路时按主线相互分流，其余按减速车道分流。
 * 偏置值 C1 一侧路肩不够 C1 时补足；偏置加宽值 C2 一侧加 C2（主线相互分流两侧都按 C1）。合流鼻端不设偏置（第 10.9.4 条）。
 */
function noseExtras(input: GoreInput): { main: number; ramp: number } {
  if (input.roles.kind !== 'diverge') return { main: 0, ramp: 0 };
  const M = input.arms[input.roles.gore]!;
  const R = input.arms[input.roles.ramp]!;
  const kind: NoseKind = M.crossSection.roadClass === 'ramp' ? 'ramp' : R.crossSection.roadClass === 'ramp' ? 'decel' : 'mainline';
  const c1 = NOSE_OFFSET[kind];
  // 三角区在真实主线臂的右侧、匝道臂的左侧；左侧出入口相反
  const mainSide = input.left ? 'left' : 'right';
  const rampSide = input.left ? 'right' : 'left';
  const main = Math.max(0, c1 - shoulderWidthOf(M.spans, mainSide));
  const ramp = kind === 'mainline' ? Math.max(0, c1 - shoulderWidthOf(R.spans, rampSide)) : NOSE_OFFSET_WIDENING;
  return { main, ramp };
}

/** 臂的设计速度：路段限速，没有时取横断面预设（决策记录"匝道设计速度"）。 */
function armSpeed(arm: ArmContext): number {
  return arm.segment.speedLimitKmh ?? arm.crossSection.speedLimitKmh;
}

/**
 * 三角区在 roles.gore 臂右侧、roles.ramp 臂左侧时的求法。swapped 为真时是左侧出入口换过角色的输入：roles.ramp 是真实主线臂，
 * 它的坡度固定为 input.mainGrade，roles.gore（真实匝道）的坡度按弧长比反算；外侧路肩左右两侧都查。
 * extra 是 roles.gore 臂（main）、roles.ramp 臂（ramp）三角区一侧的鼻端偏置加宽量。
 */
function computeRightGore(input: GoreInput, swapped: boolean, extra: { main: number; ramp: number }): GoreResult {
  const { node, arms, roles, miters } = input;
  const R = arms[roles.ramp]!;
  const M = arms[roles.gore]!;
  if (swapped ? !(M.shift! < 0) : !(R.shift! > 0)) return fail(input.fork ? '匝道分岔节点的右分支偏移必须为正' : '匝道偏移与三角区的一侧不符');
  const LR = R.curve.length;
  const LM = M.curve.length;
  // 匝道左缘、主线右缘（路段坐标）；三角区在主线路段右侧、匝道路段左侧
  const rampEdgeOff = laneEdge(R.spans, 'left');
  const rampOuterOff = R.spans[0]!.left;
  const mainEdgeOff = laneEdge(M.spans, 'right');
  const mainOuterOff = M.spans[M.spans.length - 1]!.right;
  const need = mainOuterOff - mainEdgeOff + extra.main + (rampEdgeOff - rampOuterOff) + extra.ramp;

  /** 点 q 到主线右车行道边缘的横向距离（向三角区为正）和投影点的主线弧长。 */
  const gap = (q: Vec2) => {
    const near = nearestOnCurve(M.curve, q);
    const f = frameAt(M.curve, near.s);
    return { s: near.s, d: dot(sub(q, f.point), rightNormal(f.tangent)) - mainEdgeOff };
  };
  const probe = (t: number) => {
    const g = gap(lateralPoint(frameAt(R.curve, stationAt(R, t)), rampEdgeOff, null));
    return { t, u: M.end === 'start' ? g.s : LM - g.s, d: g.d };
  };

  // 交换过角色时 R 是真实的主线臂、M 是真实的匝道臂
  const rampShort = swapped ? GORE_MAIN_TOO_SHORT : GORE_RAMP_TOO_CLOSE;
  const mainShort = swapped ? GORE_RAMP_TOO_CLOSE : GORE_MAIN_TOO_SHORT;
  const crossing = '匝道与主线交叉';
  const us: number[] = [];
  const ds: number[] = [];
  /** 匝道左缘采样点离节点的匝道弧长 t 与投影点离节点的主线弧长 u，定匝道平坡的坡度用。 */
  const pairs: { t: number; u: number }[] = [];
  let prev = probe(0);
  if (prev.d < -GORE_MONOTONE_TOLERANCE) return fail(crossing);
  us.push(prev.u);
  ds.push(prev.d);
  const last = LR - GORE_END_MARGIN;
  let cur = prev;
  for (let k = 1; ; k++) {
    const t = Math.min(k * GORE_SAMPLE_SPACING, last);
    cur = probe(t);
    if (cur.d < prev.d - GORE_MONOTONE_TOLERANCE || cur.d < -GORE_MONOTONE_TOLERANCE) return fail(crossing);
    if (cur.d >= need) break;
    pairs.push({ t: cur.t, u: cur.u });
    if (cur.u > LM - GORE_END_MARGIN) return fail(mainShort);
    if (t >= last) return fail(rampShort);
    if (cur.u > us[us.length - 1]!) {
      us.push(cur.u);
      ds.push(cur.d);
    }
    prev = cur;
  }
  // 在 [prev.t, cur.t] 内二分，保持 nose 满足 d ≥ need
  let lo = prev.t;
  let nose = cur;
  for (let i = 0; i < NOSE_BISECTION_STEPS; i++) {
    const m = probe((lo + nose.t) / 2);
    if (m.d >= need) nose = m;
    else lo = m.t;
  }
  const rampClip = nose.t;
  const mainClip = nose.u;
  if (mainClip > LM - GORE_END_MARGIN) return fail(mainShort);
  if (rampClip > LR - GORE_END_MARGIN || !(mainClip > 0)) return fail(rampShort);
  if (nose.u > us[us.length - 1]!) {
    us.push(nose.u);
    ds.push(nose.d);
  }

  const z = node.elevation;
  pairs.push({ t: nose.t, u: nose.u });
  const ratio = rampGradeRatio(pairs);
  const mainGrade = swapped && ratio > 0 ? input.mainGrade / ratio : input.mainGrade;
  const rampGrade = swapped ? input.mainGrade : mainGrade * ratio;
  const mainZ = (dist: number) => z + mainGrade * dist;
  const rampZ = (dist: number) => z + rampGrade * dist;

  // 两条边缘：节点一端用端口的斜接（与路段端点逐位相同），其余按各自的法向
  const edge = (arm: ArmContext, miter: Miter | null, off: number, stations: readonly number[], zAt: (d: number) => number): Vec3[] =>
    stations.map((s, k) => {
      const f = frameAt(arm.curve, s);
      return withZ(lateralPoint(f, off, k === 0 ? miter : null), zAt(fromNode(arm, s)));
    });
  // 交换过角色时 R 是真实的主线臂，斜接跟着真实主线臂走
  const rampEdge = edge(R, swapped ? miters[roles.ramp]! : null, rampEdgeOff, nearStations(R, rampClip, [rampClip]), rampZ);
  // 匝道边缘贴着主线边缘的一段（节点之后、离主线边缘不到 GORE_EDGE_MIN_GAP 的点），主线边缘改在这些点的投影处取顶点
  const close: number[] = [];
  for (let k = 1; k < rampEdge.length - 1; k++) {
    const g = gap(rampEdge[k]!);
    if (g.d >= GORE_EDGE_MIN_GAP) break;
    close.push(g.s);
  }
  const mainStations = nearStations(M, mainClip, [mainClip]);
  const limit = close.length ? fromNode(M, close[close.length - 1]!) : 0;
  const mainEdge = edge(
    M,
    swapped ? null : miters[roles.gore]!,
    mainEdgeOff,
    close.length ? [mainStations[0]!, ...close, ...mainStations.filter((s) => fromNode(M, s) > limit + 1e-6)] : mainStations,
    mainZ,
  );
  const fm = frameAt(M.curve, stationAt(M, mainClip));
  const fr = frameAt(R.curve, stationAt(R, rampClip));
  const mainOuter = withZ(lateralPoint(fm, mainOuterOff + extra.main, null), mainZ(mainClip));
  const rampOuter = withZ(lateralPoint(fr, rampOuterOff - extra.ramp, null), rampZ(rampClip));
  const noseP = rampEdge[rampEdge.length - 1]!;

  const ring: Vec3[] = [];
  for (const p of mainEdge) pushDistinct(ring, p);
  pushDistinct(ring, mainOuter);
  pushDistinct(ring, rampOuter);
  for (let k = rampEdge.length - 1; k >= 0; k--) pushDistinct(ring, rampEdge[k]!);
  while (ring.length > 1) {
    const a = ring[0]!;
    const b = ring[ring.length - 1]!;
    if (Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9) ring.pop();
    else break;
  }
  const flat = ring.map(xy);
  const area = signedArea(flat);
  if (ring.length < 3 || Math.abs(area) <= 1e-9 || isSelfIntersecting(flat)) return fail('三角区形状无法生成（匝道与主线的走向不合适）');
  if (area < 0) ring.reverse();

  // 外侧路肩在匝道外侧：右侧出入口在右，左侧出入口（交换过角色）在左；匝道分岔节点两侧都有
  const clipOf = (arm: number) => (arm === roles.ramp ? rampClip : arm === roles.gore ? mainClip : 0);
  const shoulders = (input.fork ? (['right', 'left'] as const) : swapped ? (['left'] as const) : (['right'] as const))
    .map((side) => outerShoulder(input, side, clipOf))
    .filter((w): w is ArmShoulder => w !== null);
  // 鼻端偏置：三角区一侧路肩在鼻端加宽，鼻端后过渡回断面（第 10.9.1 条第 5 款）
  const noseOffset = (arm: number, side: 'left' | 'right', width: number, hold: number): void => {
    if (width <= 0) return;
    shoulders.push({ arm, widening: { side, width, hold, taper: fitTaper(arms[arm]!, hold, shoulderTransitionLength(width, armSpeed(arms[arm]!))) } });
  };
  noseOffset(roles.gore, 'right', extra.main, mainClip);
  noseOffset(roles.ramp, 'left', extra.ramp, rampClip);
  return {
    gore: {
      kind: roles.kind,
      mainArm: roles.gore,
      rampArm: roles.ramp,
      mainClip,
      rampClip,
      mainGrade,
      rampGrade,
      polygon: ring,
      nose: noseP,
      mainOuter,
      rampOuter,
      mainEdge,
      rampEdge,
      shoulders,
      frame: { curve: M.curve, end: M.end, edge: mainEdgeOff, z, grade: mainGrade, u: us, d: ds },
    },
    problem: null,
  };
}

/**
 * 匝道平坡的坡度 = 主线坡度 × c：三角区边界（匝道车行道左缘）上匝道路面高程 g·c·t 与主线投影点高程 g·u 之差的最大值最小。
 * u/t 沿匝道不是常数（匝道斜着离开主线、弯道上两边弧长不同），只取鼻端处的比值 u/t 时，坡道上弯道主线的最大高差
 * 在 1 cm 左右；取最小最大值约减半。差值 t·|c − u/t| 对 c 是凸函数，三分法求最小。
 */
function rampGradeRatio(pairs: readonly { t: number; u: number }[]): number {
  const ok = pairs.filter((p) => p.t > 0);
  if (ok.length === 0) return 1;
  const cost = (c: number) => ok.reduce((m, p) => Math.max(m, Math.abs(c * p.t - p.u)), 0);
  let lo = Math.min(...ok.map((p) => p.u / p.t));
  let hi = Math.max(...ok.map((p) => p.u / p.t));
  for (let i = 0; i < 100 && hi - lo > 1e-12; i++) {
    const a = lo + (hi - lo) / 3;
    const b = hi - (hi - lo) / 3;
    if (cost(a) <= cost(b)) hi = b;
    else lo = a;
  }
  return (lo + hi) / 2;
}

/** 过渡段长度不超过路段在保持段之后剩下的长度（离另一端留 GORE_END_MARGIN）。 */
function fitTaper(arm: ArmContext, hold: number, taper: number): number {
  return Math.max(0, Math.min(taper, arm.curve.length - GORE_END_MARGIN - hold));
}

/**
 * 外侧路肩：三角区对面，节点处带附加车道的主线臂（匝道分岔节点是主干）的外缘与匝道（分支）的外缘沿端口线错开 Δ 时，
 * 较窄一条的外侧路肩在节点处加宽 Δ，两条外缘在端口上重合。变速车道外侧硬路肩取主线与匝道中较宽者（JTG/T D21 第 10.2.2 条第 3 款），
 * 变速车道到鼻端为止，所以较窄一条是匝道（分支）时加宽保持到鼻端（这条臂的三角区裁剪长度 clipOf），之后按表 10.9.1-2 的渐变率过渡；
 * 较窄一条是带附加车道的主线臂（主干）时没有保持段。
 * 附加车道与匝道车道在端口线上重合（rampMiters），所以 Δ 只来自两边外侧路肩、护栏的宽度差。外缘对齐时为 null。
 * 分合流节点只在匝道外侧（右侧出入口在右、左侧在左）；匝道分岔节点右侧比主干与右分支，左侧比主干与左分支。
 */
function outerShoulder(input: GoreInput, side: 'left' | 'right', clipOf: (arm: number) => number): ArmShoulder | null {
  const { arms, roles, miters } = input;
  const A = arms[roles.aux]!;
  const bi = side === 'right' ? roles.ramp : roles.gore;
  const B = arms[bi]!;
  const R = arms[roles.ramp]!;
  // 外侧在几条臂的路段坐标里是同一侧（同向）
  const outer = (arm: ArmContext) => outerEdgeAt(arm, side)(stationAt(arm, 0));
  const aOuter = lateralPoint(frameAt(A.curve, stationAt(A, 0)), outer(A), miters[roles.aux]!);
  const bOuter = lateralPoint(frameAt(B.curve, stationAt(B, 0)), outer(B), miters[bi]!);
  // 沿端口线（匝道右法向）的错开量：> 0 时主线（主干）外缘更靠外，加宽匝道（分支）
  const n = rightNormal(R.end === 'start' ? R.outward : { x: -R.outward.x, y: -R.outward.y });
  const delta = (side === 'right' ? 1 : -1) * dot(sub(aOuter, bOuter), n);
  if (Math.abs(delta) < 1e-6) return null;
  const arm = delta > 0 ? bi : roles.aux;
  const along = arms[arm]!;
  const width = Math.abs(delta);
  const hold = clipOf(arm);
  return { arm, widening: { side, width, hold, taper: fitTaper(along, hold, shoulderTransitionLength(width, armSpeed(along))) } };
}

/**
 * 臂所在路段最外元素（side 一侧）的外缘偏移随弧长 s 的变化，与 segment.ts 的条带算法相同
 * （附加车道渐变时外缘跟着移动；左侧附加车道把左侧元素往左推）。
 */
export function outerEdgeAt(arm: ArmContext, side: 'left' | 'right'): (s: number) => number {
  const p = arm.profile;
  const lanes = arm.segment.auxLanes;
  const e = side === 'right' ? p.spans.length - 1 : 0;
  const span = p.spans[e]!;
  if (!lanes || lanes.length === 0 || p.firstAuxLane >= p.lanes.length) return () => (side === 'right' ? span.right : span.left);
  const left = lanes[0]!.left === true;
  const shape: AuxShape = {
    lanes,
    length: arm.curve.length,
    insertAt: p.lanes[p.firstAuxLane + (left ? lanes.length - 1 : 0)]!.elementIndex,
    left,
    spans: p.spans,
    baseSpans: elementSpans(arm.crossSection),
  };
  return (s) => auxSpanEdge(shape, e, side, s);
}

/**
 * 三角区在两端路段上的裁剪、平坡、附加车道相连的标记和路肩加宽（SegmentEndCap 的 goreClip、flat、auxLink、shoulders）。
 * auxLink 只在分合流节点上标（匝道分岔节点的主干没有附加车道）。
 */
export function goreEndCap(
  roles: RampRoles | null,
  gore: GoreLayout | null,
  armIndex: number,
  auxLink: boolean,
): Pick<SegmentEndCap, 'goreClip' | 'flat' | 'auxLink' | 'shoulders'> {
  if (!roles) return {};
  const out: { goreClip?: SegmentEndCap['goreClip']; flat?: SegmentEndCap['flat']; auxLink?: boolean; shoulders?: SegmentEndCap['shoulders'] } = {};
  if (auxLink && armIndex === roles.aux) out.auxLink = true;
  if (!gore) return out;
  const shoulders = gore.shoulders.filter((x) => x.arm === armIndex).map((x) => x.widening);
  if (shoulders.length) out.shoulders = shoulders;
  if (armIndex === gore.mainArm) {
    out.goreClip = { side: gore.left ? 'left' : 'right', length: gore.mainClip };
    out.flat = { length: gore.mainClip, grade: gore.mainGrade };
  } else if (armIndex === gore.rampArm) {
    out.goreClip = { side: gore.left ? 'right' : 'left', length: gore.rampClip };
    out.flat = { length: gore.rampClip, grade: gore.rampGrade };
  }
  return out;
}

// ---------- 标线 ----------

/**
 * 三角区标线（GB 5768.3-2025 第 6.12 条、图 94）：边缘线沿主线车行道右缘、匝道车行道左缘，并在末端封口；
 * V 形线宽 45 cm，与边缘线夹 45°，尖端迎向来车（指向上游），相邻两条之间的垂直净距 GORE_CHEVRON_SPACING。
 */
export function goreMarkings(g: GoreLayout): Marking[] {
  const out: Marking[] = [];
  const outline = (points: Vec3[]) => out.push({ kind: 'gore-outline', color: 'white', width: GORE_OUTLINE_WIDTH, points });
  outline([...g.mainEdge]);
  outline([...g.rampEdge]);
  const closing: Vec3[] = [];
  for (const p of [g.mainEdge[g.mainEdge.length - 1]!, g.mainOuter, g.rampOuter, g.nose]) pushDistinct(closing, p);
  if (closing.length >= 2) outline(closing);
  out.push(...chevrons(g));
  return out;
}

/** d(u) 的线性插值；u 超出采样范围时取端点值。 */
function widthAt(u: readonly number[], d: readonly number[], x: number): number {
  const last = u.length - 1;
  if (x <= u[0]!) return d[0]!;
  if (x >= u[last]!) return d[last]!;
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (u[m]! <= x) lo = m;
    else hi = m;
  }
  const k = (x - u[lo]!) / (u[hi]! - u[lo]!);
  return d[lo]! + (d[hi]! - d[lo]!) * k;
}

/** 三角区坐标 (u, v)（u 离节点的主线弧长，v 离主线车行道右缘向匝道一侧的距离）到路面点。 */
function toWorld(f: GoreFrame, u: number, v: number): Vec3 {
  const fr: CurveFrame = frameAt(f.curve, endStation(f.curve, f.end, u));
  return withZ(lateralPoint(fr, f.edge + v, null), f.z + f.grade * u);
}

/**
 * 画 V 形线的三角区：u 升序（沿车流方向），宽度为 d(u) 处的三角区宽度，toWorld 给出 (u, v) 的路面点。
 * 分流（diverge）的尖端在上游、合流（merge）的尖端在下游，由 kind 定 V 的朝向。
 */
export interface ChevronShape {
  readonly kind: 'merge' | 'diverge';
  readonly u: readonly number[];
  readonly d: readonly number[];
  readonly toWorld: (u: number, v: number) => Vec3;
}

/**
 * V 形线：在 (u, v) 坐标里，三角区是 0 ≤ u ≤ U、0 ≤ v ≤ d(u)。顶点在中线 v = d/2 上，沿 u 每隔一个周期一个；
 * 两条边从顶点向下游（分流 u 增大，合流 u 减小）各与一侧边缘成 45°，裁到离边缘、封口线 CHEVRON_EDGE_CLEARANCE 以内。
 * 从封口线往回排，三角区尖端附近太窄画不下的不画。
 */
export function goreChevrons(g: ChevronShape): Marking[] {
  const U = g.u[g.u.length - 1]!;
  const dMax = Math.max(...g.d);
  const sigma = g.kind === 'diverge' ? 1 : -1;
  const angle = GORE_CHEVRON_ANGLE;
  const period = (GORE_CHEVRON_WIDTH + GORE_CHEVRON_SPACING) / Math.sin(angle);
  const c = CHEVRON_EDGE_CLEARANCE;
  // 可画区域：离两侧边缘、封口线都至少 c
  const inside = (u: number, v: number) => Math.min(v - c, widthAt(g.u, g.d, u) - c - v, U - c - u, u);
  const out: Marking[] = [];
  const kMax = Math.ceil((U + dMax) / period);
  for (let k = -Math.ceil(dMax / period); k <= kMax; k++) {
    const u0 = U - k * period;
    const v0 = widthAt(g.u, g.d, u0) / 2;
    const slope = (widthAt(g.u, g.d, u0 + 0.5) - widthAt(g.u, g.d, u0 - 0.5)) / 1;
    // 主线一侧：边缘方向 (σ, 0) 转向 −v；匝道一侧：边缘方向 (σ, σ·d') 转向 +v
    const toMain = rotate({ x: sigma, y: 0 }, -sigma * angle);
    const e = { x: sigma, y: sigma * slope };
    const el = Math.hypot(e.x, e.y);
    const toRamp = rotate({ x: e.x / el, y: e.y / el }, sigma * angle);
    const armMain = clipArm(u0, v0, toMain, inside, 2 * dMax + period);
    const armRamp = clipArm(u0, v0, toRamp, inside, 2 * dMax + period);
    const at = (tau: number, dir: Vec2) => g.toWorld(u0 + dir.x * tau, v0 + dir.y * tau);
    const pts = (r: [number, number], dir: Vec2) => [at(r[0], dir), at((r[0] + r[1]) / 2, dir), at(r[1], dir)];
    // 两边都从顶点开始时画成一条折线（尖端是一个角），否则各画各的
    if (armMain && armRamp && armMain[0] === 0 && armRamp[0] === 0) {
      out.push(chevron([...pts(armMain, toMain).reverse(), ...pts(armRamp, toRamp).slice(1)]));
      continue;
    }
    if (armMain) out.push(chevron(pts(armMain, toMain)));
    if (armRamp) out.push(chevron(pts(armRamp, toRamp)));
  }
  return out;
}

function chevrons(g: GoreLayout): Marking[] {
  const f = g.frame;
  return goreChevrons({ kind: g.kind, u: f.u, d: f.d, toWorld: (u, v) => toWorld(f, u, v) });
}

function chevron(points: Vec3[]): Marking {
  return { kind: 'gore-chevron', color: 'white', width: GORE_CHEVRON_WIDTH, points };
}

/**
 * 从 (u0, v0) 沿 dir 的射线落在可画区域里的第一段 [τa, τb]（inside ≥ 0 的范围）；短于 CHEVRON_MIN_LENGTH 时为 null。
 * 先按固定步长前进找到进出点，再二分精化。
 */
function clipArm(
  u0: number,
  v0: number,
  dir: Vec2,
  inside: (u: number, v: number) => number,
  maxTau: number,
): [number, number] | null {
  const g = (tau: number) => inside(u0 + dir.x * tau, v0 + dir.y * tau);
  const refine = (a: number, b: number, inA: boolean) => {
    // a、b 两侧一内一外，返回边界
    for (let i = 0; i < 30; i++) {
      const m = (a + b) / 2;
      if ((g(m) >= 0) === inA) a = m;
      else b = m;
    }
    return inA ? a : b;
  };
  let start: number | null = g(0) >= 0 ? 0 : null;
  let tau = 0;
  if (start === null) {
    while (tau < maxTau) {
      const next = tau + CHEVRON_MARCH_STEP;
      if (g(next) >= 0) {
        start = refine(tau, next, false);
        tau = next;
        break;
      }
      tau = next;
    }
    if (start === null) return null;
  }
  let end = maxTau;
  while (tau < maxTau) {
    const next = tau + CHEVRON_MARCH_STEP;
    if (g(next) < 0) {
      end = refine(tau, next, true);
      break;
    }
    tau = next;
  }
  return end - start >= CHEVRON_MIN_LENGTH ? [start, end] : null;
}
