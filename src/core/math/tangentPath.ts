import { type CubicBezier, bezierPoint, straightBezier } from './bezier';
import type { Vec2 } from './types';
import { addScaled, cross, dot, leftNormal, neg, normalize, normalizeAngle, rotate, scale, signedAngle, sub } from './vec';

// 两端相切连接（M5-P140）：已知起点位置和方向、终点位置和方向，求由圆弧和直线组成、两端都相切的平曲线。
// 修路工具的"相切连接"、匝道的"反向曲线"笔都用它；结果同时给出三次贝塞尔的分段（圆弧按每段不大于 45° 拆），直接修成路段。
// 形状只用圆弧和直线（不用回旋线），理由见 M5 第三部分提案"曾考虑的替代方案"。

/**
 * 圆弧每段的最大圆心角。三次贝塞尔近似圆弧时曲率半径的偏差：90° 一段约 0.8%（60 m 的圆弧显示 59.5 m），
 * 45° 一段约 0.05%。
 */
export const MAX_ARC_PIECE = Math.PI / 4;

/**
 * 从 p 出发、切向 d、半径 radius、转向 turn（1 左转，−1 右转）、圆心角 angle 的圆弧，拆成每段不大于 MAX_ARC_PIECE 的
 * 三次贝塞尔（n 段等分）；最后一段终点直接取 end（调用方算好的圆弧终点），免得浮点误差让接缝错开。
 */
export function arcBeziers(
  p: Vec2,
  d: Vec2,
  radius: number,
  angle: number,
  turn: 1 | -1,
  end: Vec2,
  n = Math.max(1, Math.ceil(angle / MAX_ARC_PIECE - 1e-9)),
): CubicBezier[] {
  const phi = angle / n;
  const handle = (4 / 3) * Math.tan(phi / 4) * radius;
  const center = addScaled(p, leftNormal(d), turn * radius);
  const r0 = sub(p, center);
  const out: CubicBezier[] = [];
  let from = p;
  let dir = d;
  for (let i = 1; i <= n; i++) {
    const to = i === n ? end : addScaled(center, rotate(r0, turn * phi * i), 1);
    const dirTo = rotate(d, turn * phi * i);
    out.push({ p0: from, p1: addScaled(from, dir, handle), p2: addScaled(to, dirTo, -handle), p3: to });
    from = to;
    dir = dirTo;
  }
  return out;
}

/** 线形的一个元素：直线或圆弧，按行进顺序。 */
export type TangentElement =
  | { readonly kind: 'line'; readonly start: Vec2; readonly direction: Vec2; readonly length: number }
  | {
      readonly kind: 'arc';
      readonly start: Vec2;
      readonly direction: Vec2;
      readonly radius: number;
      /** 圆心角（弧度，> 0）。 */
      readonly angle: number;
      /** 1 左转（逆时针），−1 右转。 */
      readonly turn: 1 | -1;
    };

/**
 * 线形的种类：直线；单圆弧（两端切线交于前方，前后可带直线）；同向（两段同向圆弧，中间可带直线）；
 * 反向（两段反向圆弧，S 形，中间可带直线）；环形（总转角不超过 360°、朝同一方向连续转过 180° 以上，如苜蓿叶的
 * 270° 环形匝道；"连续"不计中间的直线）；绕圈（总转角超过 360°）；绕行（三段同半径的圆弧绕过给定的障碍，
 * 首尾两段同向、中间一段可反向，见 bypassCandidate）。环形、绕圈、绕行只在 tangentCandidates 里出现。
 */
export type TangentShape = 'line' | 'arc' | 'same' | 'reverse' | 'loop' | 'circle' | 'bypass';

export const TANGENT_SHAPE_NAMES: Readonly<Record<TangentShape, string>> = {
  line: '直线',
  arc: '单圆弧',
  same: '同向圆弧',
  reverse: '反向曲线',
  loop: '环形',
  circle: '绕圈',
  bypass: '绕行',
};

export interface TangentPathInput {
  readonly start: Vec2;
  /** 起点处的行进方向（单位向量）。 */
  readonly startDirection: Vec2;
  readonly end: Vec2;
  /** 到达终点时的行进方向（单位向量）。 */
  readonly endDirection: Vec2;
  /** 规范要求的最小半径（米）：优先选不低于它的形状，都达不到时取半径最大的一种并标明 belowMin。 */
  readonly minRadius: number;
  /** 几何上能修的最小半径（米，如半路宽 + 2 m）：比它还小就是求不出。 */
  readonly floorRadius: number;
  /** 给定时所有圆弧都用这个半径；不给时每种形状取能放下的最大半径。 */
  readonly radius?: number;
  /** 每段圆弧的最大圆心角（弧度），默认 π：不绕圈。 */
  readonly maxArcAngle?: number;
  /**
   * 贝塞尔分段的最短长度（米），默认 0：路段有最短长度，比它短的直线、圆弧并进相邻的一段（端点和两端切向不变），
   * 圆弧也少分几段（每段最多 90°）。
   */
  readonly minPieceLength?: number;
}

export type TangentPathResult =
  | {
      readonly ok: true;
      readonly shape: TangentShape;
      readonly elements: readonly TangentElement[];
      /** 三次贝塞尔分段，首尾就是起点、终点。 */
      readonly pieces: readonly CubicBezier[];
      /** 圆弧半径（米）；直线为 Infinity。 */
      readonly radius: number;
      /** 半径低于 minRadius。 */
      readonly belowMin: boolean;
      /** 总转角（弧度，各段圆弧圆心角之和）。 */
      readonly turnAngle: number;
      readonly length: number;
    }
  | { readonly ok: false; readonly error: string };

/** 方向平行、终点在起点切线上的判定（弧度、米）。 */
const STRAIGHT_ANGLE_EPS = 1e-9;
const STRAIGHT_OFFSET_EPS = 1e-6;
/** 圆心角小于它时当作 0。 */
const ZERO_ANGLE = 1e-9;
const ZERO_LENGTH = 1e-6;
/** 直线、圆弧长度小于它（米）时不生成这一段：求最大半径时二分到边界，会剩下浮点误差量级的一小段。 */
const MIN_ELEMENT = 1e-3;
/** 圆弧少分几段时每段的最大圆心角：90° 一段曲率半径偏差约 0.8%。 */
const MAX_ARC_PIECE_LOOSE = Math.PI / 2;
/** 求最大半径时的搜索上限（米）：再大就几乎是直线。 */
const SEARCH_MAX_RADIUS = 1e5;
/** 从上限往下找第一个能放下的半径时每步缩小的倍数。 */
const SEARCH_STEP = 1.1;
const BISECT_STEPS = 40;
/** 比较总转角时的容差（弧度）：差在它以内算一样，按半径取大。 */
const TURN_TIE = 1e-6;
/** 比较半径时的相对容差：差在它以内算一样，取排在前面的（形状简单的）。 */
const RADIUS_TIE = 1e-6;

interface Candidate {
  readonly shape: TangentShape;
  readonly elements: TangentElement[];
  readonly radius: number;
  readonly turnAngle: number;
}

/** 自动选半径时，求出的半径至少是 floorRadius 的这个倍数。 */
const FLOOR_MARGIN = 1.02;

/**
 * 求两端相切的平曲线。不给固定半径时：先在半径不小于 minRadius 的形状里取总转角最小的（同样转角取半径大的）；
 * 都达不到 minRadius 时取半径最大的一种（belowMin）。半径小于 floorRadius 时求不出，返回原因。
 */
export function tangentPath(input: TangentPathInput): TangentPathResult {
  const { start: p0, startDirection: d0, end: p1, endDirection: d1, minRadius, floorRadius, maxArcAngle = Math.PI } = input;
  const w = sub(p1, p0);
  const dist = Math.hypot(w.x, w.y);
  const turnDeg = (Math.abs(signedAngle(d0, d1)) * 180) / Math.PI;
  const why = `两端相距 ${dist.toFixed(1)} m、方向相差 ${turnDeg.toFixed(0)}°`;
  if (dist < ZERO_LENGTH) return { ok: false, error: '起点和终点重合' };
  if (Math.abs(signedAngle(d0, d1)) < STRAIGHT_ANGLE_EPS && Math.abs(cross(d0, w)) < STRAIGHT_OFFSET_EPS && dot(d0, w) > 0) {
    return finish({ shape: 'line', elements: [{ kind: 'line', start: p0, direction: d0, length: dot(d0, w) }], radius: Infinity, turnAngle: 0 }, input);
  }

  const families: readonly (readonly [1 | -1, 1 | -1])[] = [
    [1, 1],
    [-1, -1],
    [1, -1],
    [-1, 1],
  ];
  const build = (R: number, t0: 1 | -1, t1: 1 | -1) => csc(p0, d0, p1, d1, R, t0, t1, maxArcAngle);
  const candidates: Candidate[] = [];
  if (input.radius !== undefined) {
    const R = input.radius;
    const single = lineArcLine(p0, d0, p1, d1, R);
    if (single) candidates.push(single);
    for (const [t0, t1] of families) {
      const c = build(R, t0, t1);
      if (c) candidates.push(c);
    }
    if (candidates.length === 0) return { ok: false, error: `按半径 ${R.toFixed(0)} m 接不上（${why}）` };
    return finish(candidates.reduce((pick, c) => (c.turnAngle < pick.turnAngle - TURN_TIE ? c : pick)), input);
  }

  // 贝塞尔近似圆弧的曲率比名义半径略大，留出余量，免得规划按采样曲率判成"半径太小"
  const floor = floorRadius * FLOOR_MARGIN;
  const single = lineArcLine(p0, d0, p1, d1, null);
  if (single) candidates.push(single);
  for (const [t0, t1] of families) {
    const top = t0 === t1 ? SEARCH_MAX_RADIUS : Math.min(SEARCH_MAX_RADIUS, reverseMaxRadius(p0, d0, p1, d1, t0, t1));
    const R = largestRadius((r) => build(r, t0, t1) !== null, top, floor);
    if (R !== null) candidates.push(build(R, t0, t1)!);
  }
  const usable = candidates.filter((c) => c.radius >= floor);
  if (usable.length === 0) {
    const best = Math.max(0, ...candidates.map((c) => c.radius));
    const most = best > 0 ? `最大只能放下半径 ${best.toFixed(1)} m 的弯道，` : '';
    return { ok: false, error: `两端太近或方向相背，接不上：${most}至少要 ${floorRadius.toFixed(1)} m（${why}）` };
  }
  const larger = (a: Candidate, b: Candidate) => a.radius > b.radius * (1 + RADIUS_TIE);
  const better = (a: Candidate, b: Candidate) => (Math.abs(a.turnAngle - b.turnAngle) > TURN_TIE ? a.turnAngle < b.turnAngle : larger(a, b));
  const meets = usable.filter((c) => c.radius >= minRadius * (1 - RADIUS_TIE));
  const pool = meets.length > 0 ? meets : usable;
  const pick = pool.reduce((best, c) => ((meets.length > 0 ? better(c, best) : larger(c, best)) ? c : best));
  return finish(pick, input);
}

function finish(c: Candidate, input: Pick<TangentPathInput, 'end' | 'minRadius' | 'minPieceLength'>): Extract<TangentPathResult, { ok: true }> {
  const minPiece = input.minPieceLength ?? 0;
  const pieces: CubicBezier[] = [];
  const lengths: number[] = [];
  let length = 0;
  c.elements.forEach((e, i) => {
    const last = i === c.elements.length - 1;
    const to = last ? input.end : elementEnd(e);
    const len = elementLength(e);
    length += len;
    if (e.kind === 'line') {
      pieces.push(straightBezier(e.start, to));
      lengths.push(len);
      return;
    }
    const fine = Math.ceil(e.angle / MAX_ARC_PIECE - 1e-9);
    const coarse = Math.ceil(e.angle / MAX_ARC_PIECE_LOOSE - 1e-9);
    const n = Math.max(1, coarse, Math.min(fine, minPiece > 0 ? Math.floor(len / minPiece) : fine));
    pieces.push(...arcBeziers(e.start, e.direction, e.radius, e.angle, e.turn, to, n));
    for (let k = 0; k < n; k++) lengths.push(len / n);
  });
  mergeShortPieces(pieces, lengths, minPiece);
  return {
    ok: true,
    shape: c.shape,
    elements: c.elements,
    pieces,
    radius: c.radius,
    belowMin: c.radius < input.minRadius * (1 - RADIUS_TIE),
    turnAngle: c.turnAngle,
    length,
  };
}

/**
 * 比 minPiece 短的一段与相邻较短的一段合成一条三次贝塞尔：起点、终点和两端切向不变，两个控制柄的长度按两段原来的形状
 * 最小二乘拟合（在原曲线上按弧长取点）。短的一段很短，合并后的形状与原来几乎相同。
 */
function mergeShortPieces(pieces: CubicBezier[], lengths: number[], minPiece: number): void {
  for (;;) {
    if (pieces.length < 2) return;
    let i = -1;
    for (let k = 0; k < pieces.length; k++) if (lengths[k]! < minPiece && (i < 0 || lengths[k]! < lengths[i]!)) i = k;
    if (i < 0) return;
    const j = i === 0 ? 1 : i === pieces.length - 1 ? i - 1 : lengths[i - 1]! <= lengths[i + 1]! ? i - 1 : i + 1;
    const a = Math.min(i, j);
    pieces.splice(a, 2, fitTwo(pieces[a]!, lengths[a]!, pieces[a + 1]!, lengths[a + 1]!));
    lengths.splice(a, 2, lengths[a]! + lengths[a + 1]!);
  }
}

/** 拟合时每段取的点数。 */
const FIT_SAMPLES = 16;

/**
 * 首尾相接的两段 A、B 换成一条三次贝塞尔 p0 = A.p0、p3 = B.p3、p1 = p0 + h0·d0、p2 = p3 − h1·d1：
 * 原曲线上的点按弧长比例对应参数 t，h0、h1 取最小二乘解；解不合理（非正）时取合并长度的 1/3。
 */
function fitTwo(A: CubicBezier, lenA: number, B: CubicBezier, lenB: number): CubicBezier {
  const p0 = A.p0;
  const p3 = B.p3;
  const d0 = unit(sub(A.p1, A.p0));
  const d1 = unit(sub(B.p3, B.p2));
  const total = lenA + lenB;
  let s00 = 0;
  let s01 = 0;
  let s11 = 0;
  let r0 = 0;
  let r1 = 0;
  for (const [piece, from, len] of [
    [A, 0, lenA],
    [B, lenA, lenB],
  ] as const) {
    for (let k = 1; k <= FIT_SAMPLES; k++) {
      const u = k / FIT_SAMPLES;
      const t = (from + u * len) / total;
      if (t >= 1) continue;
      const q = bezierPoint(piece, u);
      const b0 = (1 - t) ** 3;
      const b1 = 3 * (1 - t) ** 2 * t;
      const b2 = 3 * (1 - t) * t * t;
      const b3 = t ** 3;
      // q − 不含未知量的部分 = h0·b1·d0 − h1·b2·d1
      const rest = { x: q.x - (b0 + b1) * p0.x - (b2 + b3) * p3.x, y: q.y - (b0 + b1) * p0.y - (b2 + b3) * p3.y };
      const g0 = { x: b1 * d0.x, y: b1 * d0.y };
      const g1 = { x: -b2 * d1.x, y: -b2 * d1.y };
      s00 += dot(g0, g0);
      s01 += dot(g0, g1);
      s11 += dot(g1, g1);
      r0 += dot(g0, rest);
      r1 += dot(g1, rest);
    }
  }
  const det = s00 * s11 - s01 * s01;
  let h0 = (r0 * s11 - r1 * s01) / det;
  let h1 = (s00 * r1 - s01 * r0) / det;
  if (!(h0 > 0 && h1 > 0)) h0 = h1 = total / 3;
  return { p0, p1: addScaled(p0, d0, h0), p2: addScaled(p3, d1, -h1), p3 };
}

function unit(a: Vec2): Vec2 {
  const l = Math.hypot(a.x, a.y);
  return { x: a.x / l, y: a.y / l };
}

function elementLength(e: TangentElement): number {
  return e.kind === 'line' ? e.length : e.radius * e.angle;
}

/** 元素的终点。 */
export function elementEnd(e: TangentElement): Vec2 {
  if (e.kind === 'line') return addScaled(e.start, e.direction, e.length);
  const center = addScaled(e.start, leftNormal(e.direction), e.turn * e.radius);
  return addScaled(center, rotate(sub(e.start, center), e.turn * e.angle), 1);
}

/**
 * 直线 + 圆弧 + 直线：两端切线 p0 + d0·s、p1 − d1·r 交于前方（s、r > 0）时，圆弧与两条切线都相切。
 * R 为 null 时取能放下的最大半径（切线长等于较短的一侧，那一侧没有直线）。
 */
function lineArcLine(p0: Vec2, d0: Vec2, p1: Vec2, d1: Vec2, R: number | null): Candidate | null {
  const den = cross(d0, d1);
  if (Math.abs(den) < STRAIGHT_ANGLE_EPS) return null;
  const v = sub(p1, p0);
  const s = cross(v, d1) / den;
  const r = cross(d0, v) / den;
  if (!(s > ZERO_LENGTH && r > ZERO_LENGTH)) return null;
  const theta = Math.abs(signedAngle(d0, d1));
  const half = Math.tan(theta / 2);
  const radius = R ?? Math.min(s, r) / half;
  const T = radius * half;
  if (T > s + ZERO_LENGTH || T > r + ZERO_LENGTH) return null;
  const turn: 1 | -1 = den > 0 ? 1 : -1;
  const elements = chain(p0, d0, [
    { kind: 'line', length: s - T },
    { kind: 'arc', radius, angle: theta, turn },
    { kind: 'line', length: r - T },
  ]);
  return { shape: 'arc', elements, radius, turnAngle: theta };
}

/**
 * 圆弧 + 直线 + 圆弧（两段半径相同），t0、t1 是两段的转向：相同为同向，不同为反向（S 形）。
 * 每段圆心角不超过 maxArc，放不下时返回 null。
 */
function csc(p0: Vec2, d0: Vec2, p1: Vec2, d1: Vec2, R: number, t0: 1 | -1, t1: 1 | -1, maxArc: number): Candidate | null {
  const c0 = addScaled(p0, leftNormal(d0), t0 * R);
  const c1 = addScaled(p1, leftNormal(d1), t1 * R);
  const v = sub(c1, c0);
  const D = Math.hypot(v.x, v.y);
  let u: Vec2;
  let L: number;
  if (t0 === t1) {
    if (D < ZERO_LENGTH) {
      // 两圆重合：一段圆弧直接从起点转到终点
      const angle = normalizeAngle(t0 * signedAngle(d0, d1));
      if (angle > maxArc + ZERO_ANGLE || angle < ZERO_ANGLE) return null;
      return { shape: 'same', elements: chain(p0, d0, [{ kind: 'arc', radius: R, angle, turn: t0 }]), radius: R, turnAngle: angle };
    }
    u = { x: v.x / D, y: v.y / D };
    L = D;
  } else {
    // 内公切线：v = L·u − 2·t0·R·left(u)
    if (D < 2 * R * (1 - 1e-12)) return null;
    L = Math.sqrt(Math.max(0, D * D - 4 * R * R));
    const e = { x: v.x / D, y: v.y / D };
    const n = leftNormal(e);
    u = { x: (L * e.x + 2 * t0 * R * n.x) / D, y: (L * e.y + 2 * t0 * R * n.y) / D };
  }
  const alpha = arcAngle(t0, d0, u);
  const beta = arcAngle(t1, u, d1);
  if (alpha > maxArc + ZERO_ANGLE || beta > maxArc + ZERO_ANGLE) return null;
  const elements = chain(p0, d0, [
    { kind: 'arc', radius: R, angle: alpha, turn: t0 },
    { kind: 'line', length: L },
    { kind: 'arc', radius: R, angle: beta, turn: t1 },
  ]);
  const arcs = elements.filter((e) => e.kind === 'arc');
  if (arcs.length === 0) return null;
  // 一段圆弧退化掉时，反向形状其实就是单圆弧加直线，同向形状同理
  const shape: TangentShape = arcs.length === 2 && t0 !== t1 ? 'reverse' : 'same';
  return { shape, elements, radius: R, turnAngle: alpha + beta };
}

type ElementStep = { readonly kind: 'line'; readonly length: number } | { readonly kind: 'arc'; readonly radius: number; readonly angle: number; readonly turn: 1 | -1 };

/** 从 p、方向 d 起依次接上各段（每段从上一段终点、按上一段终点切向出发），长度不到 MIN_ELEMENT 的段不生成。 */
function chain(p: Vec2, d: Vec2, steps: readonly ElementStep[]): TangentElement[] {
  const out: TangentElement[] = [];
  let at = p;
  let dir = d;
  for (const st of steps) {
    if (st.kind === 'line') {
      if (st.length < MIN_ELEMENT) continue;
      const e: TangentElement = { kind: 'line', start: at, direction: dir, length: st.length };
      out.push(e);
      at = elementEnd(e);
    } else {
      if (st.radius * st.angle < MIN_ELEMENT) continue;
      const e: TangentElement = { kind: 'arc', start: at, direction: dir, radius: st.radius, angle: st.angle, turn: st.turn };
      out.push(e);
      at = elementEnd(e);
      dir = rotate(dir, st.turn * st.angle);
    }
  }
  return out;
}

/** 沿 turn 方向从 a 转到 b 的角度，[0, 2π)；接近 2π 的浮点误差归 0。 */
function arcAngle(turn: 1 | -1, a: Vec2, b: Vec2): number {
  const x = normalizeAngle(turn * signedAngle(a, b));
  return x > 2 * Math.PI - ZERO_ANGLE ? 0 : x;
}

/**
 * 反向形状能放下的最大半径：两圆心距离 |w + R·m| 不小于 2R（m 是两圆心法向之差），
 * 即 (|m|² − 4)R² + 2(w·m)R + |w|² ≥ 0 的正根。
 */
function reverseMaxRadius(p0: Vec2, d0: Vec2, p1: Vec2, d1: Vec2, t0: 1 | -1, t1: 1 | -1): number {
  const w = sub(p1, p0);
  const n0 = leftNormal(d0);
  const n1 = leftNormal(d1);
  const m = { x: t1 * n1.x - t0 * n0.x, y: t1 * n1.y - t0 * n0.y };
  const a = dot(m, m) - 4;
  const b = 2 * dot(w, m);
  const c = dot(w, w);
  if (Math.abs(a) < 1e-12) return b < 0 ? -c / b : Infinity;
  return (-b - Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a);
}

/** 不大于 top、不小于 floor 的最大可行半径：从 top 往下按倍数找第一个可行的，再在它和上一个之间二分。 */
function largestRadius(ok: (r: number) => boolean, top: number, floor: number): number | null {
  if (!(top >= floor)) return null;
  if (ok(top)) return top;
  let hi = top;
  let lo = top / SEARCH_STEP;
  while (lo >= floor && !ok(lo)) {
    hi = lo;
    lo /= SEARCH_STEP;
  }
  if (lo < floor) {
    if (!ok(floor)) return null;
    lo = floor;
  }
  for (let i = 0; i < BISECT_STEPS; i++) {
    const mid = (lo + hi) / 2;
    if (ok(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

// ───────── 候选列表（M5-P148）：起点、终点方向可有可无，可锁定半径 ─────────

export interface TangentCandidatesInput {
  readonly start: Vec2;
  /** 起点的行进方向（单位向量）；不给时起点不要求相切。 */
  readonly startDirection?: Vec2;
  readonly end: Vec2;
  /** 到达终点时的行进方向（单位向量）；不给时终点不要求相切。 */
  readonly endDirection?: Vec2;
  /** 规范要求的最小半径（米），低于它的候选标 belowMin。 */
  readonly minRadius: number;
  /** 几何上能修的最小半径（米）：不锁定半径时，比它小的候选不返回。 */
  readonly floorRadius: number;
  /** 给定时所有圆弧都用这个半径。 */
  readonly radius?: number;
  /** 同 TangentPathInput.minPieceLength。 */
  readonly minPieceLength?: number;
  /**
   * 绕行候选要避开的圆（如已有匝道）。给定且两端都有方向时，列表末尾多一个绕行候选（求得出时），不参与默认候选的选择；
   * 不给时列表与没有这一项时相同。
   */
  readonly avoid?: readonly TangentAvoid[];
}

/** 绕行候选不能进入的圆：线形上每一点离 center 不小于 radius。 */
export interface TangentAvoid {
  readonly center: Vec2;
  readonly radius: number;
}

export type TangentCandidate = Extract<TangentPathResult, { ok: true }> & {
  /** 实际的起点、终点行进方向（没给方向的一端由线形算出）。 */
  readonly startDirection: Vec2;
  readonly endDirection: Vec2;
};

const FULL_TURN = 2 * Math.PI;

/**
 * 求候选线形，按总转角升序（转角相同取半径大的），已去重；求不出时返回空数组。
 * - 两端都有方向：直线、直线 + 圆弧 + 直线、同向和反向的"圆弧 + 直线 + 圆弧"，以及有一段圆弧超过 180° 的解。
 *   种类（含环形、绕圈）由 labelLoop 按转角标。
 *   不锁定半径时每种形状取能放下的最大半径（环形取有圆弧超过 180° 的最大半径）；锁定时全按该半径。
 * - 只有起向：单圆弧过终点；锁定半径时为"直线 + 圆弧"和"圆弧 + 直线"（终点在圆外时才有后者）。
 * - 只有终向：把路线反过来按只有起向求，再反转回来。
 * - 都没有：直线。
 * 给了 avoid 且两端都有方向时，排好序的列表末尾再加一个绕行候选（bypassCandidate）。
 */
export function tangentCandidates(input: TangentCandidatesInput): TangentCandidate[] {
  const { start, startDirection, end, endDirection } = input;
  const w = sub(end, start);
  if (Math.hypot(w.x, w.y) < ZERO_LENGTH) return [];
  const floor = input.floorRadius * FLOOR_MARGIN;
  let list: Candidate[];
  if (startDirection === undefined && endDirection !== undefined) {
    list = solveFromStart(end, neg(endDirection), start, undefined, input.radius, floor).map((c) => reverseCandidate(c, start));
  } else {
    list = solveFromStart(start, startDirection, end, endDirection, input.radius, floor);
  }
  list = list.map(labelLoop);
  list.sort((a, b) => (Math.abs(a.turnAngle - b.turnAngle) > TURN_TIE ? a.turnAngle - b.turnAngle : b.radius > a.radius * (1 + RADIUS_TIE) ? 1 : a.radius > b.radius * (1 + RADIUS_TIE) ? -1 : 0));
  const seen = new Set<string>();
  const out: TangentCandidate[] = [];
  for (const c of list) {
    const key = `${c.turnAngle.toFixed(5)}|${c.radius.toPrecision(5)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const result = finish(c, input);
    out.push({ ...result, startDirection: c.elements[0]!.direction, endDirection: elementsEndDirection(c.elements) });
  }
  if (input.avoid && startDirection && endDirection) {
    const c = bypassCandidate(start, startDirection, end, endDirection, input.radius ?? input.minRadius, input.avoid);
    if (c) out.push({ ...finish(c, input), startDirection, endDirection });
  }
  return out;
}

/**
 * 默认候选：不含绕行（只有它时才选）、环形、绕圈（只有它们时才选）；不低于规范的里取排在最前（转角最小）的，
 * 都低于规范时取半径最大的。
 */
export function pickTangentCandidate(list: readonly TangentCandidate[]): TangentCandidate | null {
  const ordinary = list.filter((c) => c.shape !== 'bypass');
  const plain = ordinary.filter((c) => c.shape !== 'loop' && c.shape !== 'circle');
  const pool = plain.length > 0 ? plain : ordinary.length > 0 ? ordinary : list;
  const ok = pool.find((c) => !c.belowMin);
  if (ok) return ok;
  return pool.reduce<TangentCandidate | null>((best, c) => (best === null || c.radius > best.radius ? c : best), null);
}

// ───────── 交点法圆弧（M5.7-P14a）：修路工具曲线模式的"自由"子模式 ─────────

export interface VertexArcInput {
  readonly start: Vec2;
  /** 两条切线的交点（道路设计里的交点 JD）：曲线沿 start → vertex 出发、沿 vertex → end 到达。 */
  readonly vertex: Vec2;
  readonly end: Vec2;
  /** 规范要求的最小半径（米），低于它的结果标 belowMin。 */
  readonly minRadius: number;
  /** 给定时圆弧用这个半径，切线不够长时求不出。 */
  readonly radius?: number;
  /** 同 TangentPathInput.minPieceLength。 */
  readonly minPieceLength?: number;
}

/**
 * 交点法圆弧：两条切线 start → vertex、vertex → end 中间一段与两者都相切的圆弧，前后可带直线（lineArcLine）。
 * 不给半径时取能放下的最大半径：较短的那条切线整条用作切线长，那一侧没有直线。三点共线、vertex 在两点之间时是直线。
 * 求不出（vertex 与端点重合、方向折返、锁定半径的切线长超过某一条切线）时返回 null。不按 floorRadius 过滤，由调用方判。
 */
export function vertexArc(input: VertexArcInput): TangentCandidate | null {
  const { start, vertex, end } = input;
  const a = sub(vertex, start);
  const b = sub(end, vertex);
  if (Math.hypot(a.x, a.y) < ZERO_LENGTH || Math.hypot(b.x, b.y) < ZERO_LENGTH) return null;
  const d0 = normalize(a);
  const d1 = normalize(b);
  let c: Candidate | null;
  if (Math.abs(signedAngle(d0, d1)) < STRAIGHT_ANGLE_EPS) {
    const w = sub(end, start);
    c = { shape: 'line', elements: [{ kind: 'line', start, direction: normalize(w), length: Math.hypot(w.x, w.y) }], radius: Infinity, turnAngle: 0 };
  } else {
    c = lineArcLine(start, d0, end, d1, input.radius ?? null);
  }
  if (!c) return null;
  return { ...finish(c, input), startDirection: c.elements[0]!.direction, endDirection: elementsEndDirection(c.elements) };
}

/** 起点必有位置，d0、d1 可缺；返回未排序、未去重的候选。 */
function solveFromStart(p0: Vec2, d0: Vec2 | undefined, p1: Vec2, d1: Vec2 | undefined, lock: number | undefined, floor: number): Candidate[] {
  const w = sub(p1, p0);
  const dist = Math.hypot(w.x, w.y);
  const straightLine = (dir: Vec2): Candidate => ({ shape: 'line', elements: [{ kind: 'line', start: p0, direction: dir, length: dist }], radius: Infinity, turnAngle: 0 });
  if (d0 === undefined) {
    // 没有起向：直线；终向由 solveFromStart 的调用方反转后处理，这里 d1 不会单独出现
    return [straightLine(normalize(w))];
  }
  if (d1 === undefined) {
    const ahead = Math.abs(cross(d0, w)) < STRAIGHT_OFFSET_EPS && dot(d0, w) > 0;
    if (ahead) return [{ shape: 'line', elements: [{ kind: 'line', start: p0, direction: d0, length: dot(d0, w) }], radius: Infinity, turnAngle: 0 }];
    if (lock === undefined) {
      const c = arcThrough(p0, d0, p1);
      return c && c.radius >= floor ? [c] : [];
    }
    return [...lineThenArc(p0, d0, p1, lock), ...arcThenLine(p0, d0, p1, lock)];
  }

  if (Math.abs(signedAngle(d0, d1)) < STRAIGHT_ANGLE_EPS && Math.abs(cross(d0, w)) < STRAIGHT_OFFSET_EPS && dot(d0, w) > 0) {
    return [{ shape: 'line', elements: [{ kind: 'line', start: p0, direction: d0, length: dot(d0, w) }], radius: Infinity, turnAngle: 0 }];
  }
  const families: readonly (readonly [1 | -1, 1 | -1])[] = [
    [1, 1],
    [-1, -1],
    [1, -1],
    [-1, 1],
  ];
  const out: Candidate[] = [];
  if (lock !== undefined) {
    const single = lineArcLine(p0, d0, p1, d1, lock);
    if (single) out.push(single);
    for (const [t0, t1] of families) {
      const c = csc(p0, d0, p1, d1, lock, t0, t1, FULL_TURN);
      if (c) out.push(c);
    }
    return out;
  }
  const single = lineArcLine(p0, d0, p1, d1, null);
  if (single && single.radius >= floor) out.push(single);
  for (const [t0, t1] of families) {
    const top = t0 === t1 ? SEARCH_MAX_RADIUS : Math.min(SEARCH_MAX_RADIUS, reverseMaxRadius(p0, d0, p1, d1, t0, t1));
    const normal = largestRadius((r) => csc(p0, d0, p1, d1, r, t0, t1, Math.PI) !== null, top, floor);
    if (normal !== null) out.push(csc(p0, d0, p1, d1, normal, t0, t1, Math.PI)!);
    const loopAt = (r: number) => {
      const c = csc(p0, d0, p1, d1, r, t0, t1, FULL_TURN);
      return c && hasLoop(c.elements) ? c : null;
    };
    // 环形的半径与两端距离同量级，再大就是绕一个巨大的圈
    const loop = largestRadius((r) => loopAt(r) !== null, Math.min(top, dist), floor);
    if (loop !== null) out.push(loopAt(loop)!);
  }
  return out;
}

function hasLoop(elements: readonly TangentElement[]): boolean {
  return elements.some((e) => e.kind === 'arc' && e.angle > Math.PI + ZERO_ANGLE);
}

/** 朝同一方向连续转过的最大角度：相邻的同向圆弧累加，中间的直线不打断，转向相反的圆弧重新计。 */
function longestSweep(elements: readonly TangentElement[]): number {
  let best = 0;
  let sum = 0;
  let turn = 0;
  for (const e of elements) {
    if (e.kind !== 'arc') continue;
    sum = e.turn === turn ? sum + e.angle : e.angle;
    turn = e.turn;
    best = Math.max(best, sum);
  }
  return best;
}

function labelLoop(c: Candidate): Candidate {
  if (c.shape === 'line') return c;
  if (c.turnAngle > FULL_TURN + ZERO_ANGLE) return { ...c, shape: 'circle' };
  return longestSweep(c.elements) > Math.PI + ZERO_ANGLE ? { ...c, shape: 'loop' } : c;
}

/** 路径终点的行进方向。 */
function elementsEndDirection(elements: readonly TangentElement[]): Vec2 {
  const last = elements[elements.length - 1]!;
  return last.kind === 'line' ? last.direction : rotate(last.direction, last.turn * last.angle);
}

/** 把从 q 出发到 p0 的候选反转成从 p0 出发的（顺序倒过来，圆弧转向相反）。 */
function reverseCandidate(c: Candidate, p0: Vec2): Candidate {
  const steps: ElementStep[] = [...c.elements].reverse().map((e) => (e.kind === 'line' ? { kind: 'line', length: e.length } : { kind: 'arc', radius: e.radius, angle: e.angle, turn: (-e.turn) as 1 | -1 }));
  return { ...c, elements: chain(p0, neg(elementsEndDirection(c.elements)), steps) };
}

/** 切于 p0 处 d0、过 p1 的单圆弧；终点在起点切线正后方（半径无限大）时没有。圆心角可超过 180°。 */
function arcThrough(p0: Vec2, d0: Vec2, p1: Vec2): Candidate | null {
  const w = sub(p1, p0);
  const a = dot(d0, w);
  const b = cross(d0, w);
  if (Math.abs(b) < STRAIGHT_OFFSET_EPS) return a > 0 ? { shape: 'line', elements: [{ kind: 'line', start: p0, direction: d0, length: a }], radius: Infinity, turnAngle: 0 } : null;
  const radius = (a * a + b * b) / (2 * Math.abs(b));
  if (radius > SEARCH_MAX_RADIUS) {
    if (a <= 0) return null;
    return { shape: 'line', elements: [{ kind: 'line', start: p0, direction: normalize(w), length: Math.hypot(w.x, w.y) }], radius: Infinity, turnAngle: 0 };
  }
  const turn: 1 | -1 = b > 0 ? 1 : -1;
  const angle = arcAngle(turn, d0, arcEndDirection(addScaled(p0, leftNormal(d0), turn * radius), p1, turn));
  const elements = chain(p0, d0, [{ kind: 'arc', radius, angle, turn }]);
  return { shape: 'arc', elements, radius, turnAngle: angle };
}

/** 圆周上 p 处沿 turn 方向的行进方向。 */
function arcEndDirection(center: Vec2, p: Vec2, turn: 1 | -1): Vec2 {
  return normalize(rotate(sub(p, center), (turn * Math.PI) / 2));
}

/** 锁定半径：从 p0 沿 d0 走一段直线再转半径 R 的圆弧到 p1（每侧最多两个解，圆弧圆心角不同）。 */
function lineThenArc(p0: Vec2, d0: Vec2, p1: Vec2, R: number): Candidate[] {
  const n0 = leftNormal(d0);
  const w = sub(p1, p0);
  const a = dot(w, d0);
  const b = dot(w, n0);
  const out: Candidate[] = [];
  for (const turn of [1, -1] as const) {
    const h = R * R - (b - turn * R) ** 2;
    if (h < -1e-9) continue;
    const root = Math.sqrt(Math.max(0, h));
    for (const s of root < 1e-9 ? [a] : [a - root, a + root]) {
      if (s < -ZERO_LENGTH) continue;
      const q = addScaled(p0, d0, Math.max(0, s));
      const angle = arcAngle(turn, d0, arcEndDirection(addScaled(q, n0, turn * R), p1, turn));
      if (angle < ZERO_ANGLE) continue;
      out.push({ shape: 'arc', elements: chain(p0, d0, [{ kind: 'line', length: s }, { kind: 'arc', radius: R, angle, turn }]), radius: R, turnAngle: angle });
    }
  }
  return out;
}

/** 锁定半径：先转半径 R 的圆弧，再沿切线直线到 p1（p1 要在圆外）。 */
function arcThenLine(p0: Vec2, d0: Vec2, p1: Vec2, R: number): Candidate[] {
  const out: Candidate[] = [];
  for (const turn of [1, -1] as const) {
    const center = addScaled(p0, leftNormal(d0), turn * R);
    const v = sub(p1, center);
    const D = Math.hypot(v.x, v.y);
    if (D <= R * (1 + 1e-9)) continue;
    const base = Math.atan2(v.y, v.x);
    const delta = Math.acos(R / D);
    for (const sign of [1, -1]) {
      const tangentPoint = addScaled(center, { x: Math.cos(base + sign * delta), y: Math.sin(base + sign * delta) }, R);
      const dir = arcEndDirection(center, tangentPoint, turn);
      const lineVec = sub(p1, tangentPoint);
      const len = Math.hypot(lineVec.x, lineVec.y);
      if (dot(dir, lineVec) < len * (1 - 1e-9)) continue;
      const angle = arcAngle(turn, d0, dir);
      out.push({ shape: 'arc', elements: chain(p0, d0, [{ kind: 'arc', radius: R, angle, turn }, { kind: 'line', length: len }]), radius: R, turnAngle: angle });
    }
  }
  return out;
}

// ───────── 绕行候选（M5-P187）：外侧匝道贴着已有匝道绕过去 ─────────

/** 两端方向相差小于它（弧度，约 5°）时不求绕行候选：没有可绕的拐角。 */
const BYPASS_MIN_TURN = (5 * Math.PI) / 180;
/** 中间圆弧圆心的初始网格每边的点数。 */
const BYPASS_GRID = 64;
/** 网格范围在两端和两端圆心的包围盒外再放出的距离，按半径的倍数。 */
const BYPASS_MARGIN = 2;
/** 局部细化的步长（米）缩到它以下时停止。 */
const BYPASS_STEP_END = 0.05;
/**
 * 首尾两段圆弧走完时至少离开两端切线这么远（米）：匝道在挨着分合流点的第一个路段里就离开主线，放得下三角区；
 * 首尾圆弧太小、后面接一条斜着贴近主线的长直线时，第一个路段很短，三角区放不下。
 */
const BYPASS_END_DEPART = 10;
/** 三段圆弧的圆心角之和与两端方向差的容差（弧度）：超过就是多绕了一圈。 */
const BYPASS_TURN_TOL = 1e-6;

/**
 * 绕行候选：从起点转半径 R 的圆弧、直线、绕中间圆（半径 R）的圆弧、直线、半径 R 的圆弧到终点。首尾两段圆弧按两端方向差
 * 的转向 t 转，圆心已定；中间一段可同向（障碍在弯道外侧，线形从它旁边切过）或反向（障碍在这一段弯道内侧，线形绕着它转，
 * 如外侧匝道绕过环形匝道），每段圆弧不超过 180°，转角代数和等于两端方向差；首尾圆弧不小于 BYPASS_END_DEPART 对应的角度。中间圆的圆心 m 在平面上找：在不进入 avoid
 * 的 m 里取线形最短的，所以线形贴着障碍走。
 * 求法：在包围盒里按网格算各 m 的长度，由短到长找第一个不进入障碍的，再在它附近逐步缩小步长细化。
 */
function bypassCandidate(p0: Vec2, d0: Vec2, p1: Vec2, d1: Vec2, R: number, avoid: readonly TangentAvoid[]): Candidate | null {
  const theta = signedAngle(d0, d1);
  if (Math.abs(theta) < BYPASS_MIN_TURN) return null;
  // 接近掉头时左转、右转都可能，各求一次取短的
  const turns: (1 | -1)[] = Math.abs(theta) > Math.PI - BYPASS_MIN_TURN ? [1, -1] : [theta > 0 ? 1 : -1];
  let best: Candidate | null = null;
  let bestLength = Infinity;
  for (const t of turns) {
    const c = bypassTurning(p0, d0, p1, d1, R, avoid, t, t * normalizeAngle(t * theta));
    if (c && c.length < bestLength) {
      best = c.candidate;
      bestLength = c.length;
    }
  }
  return best;
}

/** 首尾圆弧按 t 转、总转角（带符号）为 theta 时的绕行线形和长度。 */
function bypassTurning(p0: Vec2, d0: Vec2, p1: Vec2, d1: Vec2, R: number, avoid: readonly TangentAvoid[], t: 1 | -1, theta: number): { candidate: Candidate; length: number } | null {
  const c0 = addScaled(p0, leftNormal(d0), t * R);
  const c1 = addScaled(p1, leftNormal(d1), t * R);
  const endMin = Math.acos(Math.max(-1, 1 - BYPASS_END_DEPART / R));
  const margin = BYPASS_MARGIN * R;
  const xs = [p0.x, p1.x, c0.x, c1.x];
  const ys = [p0.y, p1.y, c0.y, c1.y];
  const lo = { x: Math.min(...xs) - margin, y: Math.min(...ys) - margin };
  const hi = { x: Math.max(...xs) + margin, y: Math.max(...ys) + margin };
  // 离网格范围太远、碰不到线形的圆不用查
  const reach = Math.max(hi.x - lo.x, hi.y - lo.y);
  const near = avoid.filter((a) => a.center.x > lo.x - reach && a.center.x < hi.x + reach && a.center.y > lo.y - reach && a.center.y < hi.y + reach);

  type Steps = { readonly steps: ElementStep[]; readonly length: number };
  /** 中间圆心 m、中间一段转向 tm 时的各段；接不上或转角不对时为 null。 */
  const layout = (m: Vec2, tm: 1 | -1): Steps | null => {
    const a = tangentBetween(c0, t, m, tm, R);
    const b = tangentBetween(m, tm, c1, t, R);
    if (!a || !b) return null;
    const a0 = arcAngle(t, d0, a.u);
    const a1 = arcAngle(tm, a.u, b.u);
    const a2 = arcAngle(t, b.u, d1);
    if (a0 > Math.PI || a1 > Math.PI || a2 > Math.PI || a0 < endMin || a2 < endMin) return null;
    if (Math.abs(t * a0 + tm * a1 + t * a2 - theta) > BYPASS_TURN_TOL) return null;
    return {
      steps: [
        { kind: 'arc', radius: R, angle: a0, turn: t },
        { kind: 'line', length: a.length },
        { kind: 'arc', radius: R, angle: a1, turn: tm },
        { kind: 'line', length: b.length },
        { kind: 'arc', radius: R, angle: a2, turn: t },
      ],
      length: R * (a0 + a1 + a2) + a.length + b.length,
    };
  };
  // 按长度排序后相邻的候选多半被同一个圆挡住：先查上次挡住的圆，"全部不进入"的判断与查的顺序无关
  let lastHit = 0;
  const clear = (x: Steps): boolean => {
    const elements = chain(p0, d0, x.steps);
    const hits = (a: TangentAvoid) => !elements.every((e) => elementDistance(e, a.center) >= a.radius);
    if (lastHit < near.length && hits(near[lastHit]!)) return false;
    for (let k = 0; k < near.length; k++) {
      if (k === lastHit || !hits(near[k]!)) continue;
      lastHit = k;
      return false;
    }
    return true;
  };

  let best: { m: Vec2; tm: 1 | -1; x: Steps } | null = null;
  for (const tm of [t, -t as 1 | -1]) {
    const grid: { m: Vec2; x: Steps }[] = [];
    for (let i = 0; i <= BYPASS_GRID; i++) {
      for (let j = 0; j <= BYPASS_GRID; j++) {
        const m = { x: lo.x + ((hi.x - lo.x) * i) / BYPASS_GRID, y: lo.y + ((hi.y - lo.y) * j) / BYPASS_GRID };
        const x = layout(m, tm);
        if (x) grid.push({ m, x });
      }
    }
    grid.sort((a, b) => a.x.length - b.x.length);
    const first = grid.find((g) => clear(g.x));
    if (!first) continue;
    let cur = first;
    for (let step = (hi.x - lo.x) / BYPASS_GRID; step > BYPASS_STEP_END; ) {
      let moved = false;
      for (let k = 0; k < 8; k++) {
        const ang = (k * Math.PI) / 4;
        const m = { x: cur.m.x + step * Math.cos(ang), y: cur.m.y + step * Math.sin(ang) };
        const x = layout(m, tm);
        if (x && x.length < cur.x.length - 1e-9 && clear(x)) {
          cur = { m, x };
          moved = true;
        }
      }
      if (!moved) step /= 2;
    }
    if (!best || cur.x.length < best.x.length) best = { m: cur.m, tm, x: cur.x };
  }
  if (!best) return null;
  const turnAngle = best.x.steps.reduce((s, e) => s + (e.kind === 'arc' ? e.angle : 0), 0);
  return { candidate: { shape: 'bypass', elements: chain(p0, d0, best.x.steps), radius: R, turnAngle }, length: best.x.length };
}

/**
 * 半径都为 R 的两圆之间的公切线：从圆心 ca（转向 ta）的圆走到圆心 cb（转向 tb）的圆，返回直线方向和长度。同向是外公切线，
 * 反向是内公切线（两圆心距离要大于 2R）。
 */
function tangentBetween(ca: Vec2, ta: 1 | -1, cb: Vec2, tb: 1 | -1, R: number): { u: Vec2; length: number } | null {
  const w = sub(cb, ca);
  const D = Math.hypot(w.x, w.y);
  if (D < ZERO_LENGTH) return null;
  if (ta === tb) return { u: scale(w, 1 / D), length: D };
  if (D <= 2 * R) return null;
  const L = Math.sqrt(D * D - 4 * R * R);
  return { u: rotate(scale(w, 1 / D), ta * Math.atan2(2 * R, L)), length: L };
}

/** 点 q 到线形元素（直线段或圆弧）的距离。 */
function elementDistance(e: TangentElement, q: Vec2): number {
  if (e.kind === 'line') {
    const s = Math.min(Math.max(dot(sub(q, e.start), e.direction), 0), e.length);
    const f = addScaled(e.start, e.direction, s);
    return Math.hypot(q.x - f.x, q.y - f.y);
  }
  const center = addScaled(e.start, leftNormal(e.direction), e.turn * e.radius);
  const r0 = sub(e.start, center);
  const rq = sub(q, center);
  const dq = Math.hypot(rq.x, rq.y);
  if (dq > ZERO_LENGTH && arcAngle(e.turn, r0, rq) <= e.angle) return Math.abs(dq - e.radius);
  const end = elementEnd(e);
  return Math.min(Math.hypot(q.x - e.start.x, q.y - e.start.y), Math.hypot(q.x - end.x, q.y - end.y));
}
