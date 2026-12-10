import type { Vec2, Vec3 } from '../math/types';
import { type CubicBezier, bezierCurvature, reverseBezier, splitBezier, tAtLength } from '../math/bezier';
import { buildSampledCurve } from '../math/curve';
import { arcBeziers } from '../math/tangentPath';
import { type CurveLimit, type LimitLevel, limitLevel, RADIUS_TOLERANCE } from './alignment';
import { addScaled, cross, distance, dot, leftNormal, rotate, sub } from '../math/vec';

// 匝道的笔（M5-P66，docs/modules/ramp-data.md"匝道操作"）：匝道按绘制顺序（从分合流点往远端）由一串笔组成，
// 每一笔与上一笔末端相切。曲线笔是二次曲线（升阶为三次），圆弧笔按每段不大于 45° 拆成几段三次贝塞尔。
// 这里只做几何，不碰路网；规划（rampPlan.ts 的 planOnce）和匝道工具的预览、取整共用。

/** 一笔的形状：曲线（二次曲线，控制点在上一笔末端切线上）、圆弧（与上一笔相切、过终点），或直接给出的线形（path）。 */
export type RampStrokeType = 'curve' | 'arc' | 'path';

export interface RampPoint {
  readonly position: Vec2;
  /** 高程（米，绝对高度）。 */
  readonly elevation: number;
}

export interface RampStroke {
  readonly type: RampStrokeType;
  /** 曲线笔的控制点：投影到上一笔末端的切线上使用；不给时取终点投影距离的一半。其他笔忽略。 */
  readonly control?: Vec2 | null;
  /** 这一笔的终点（中间点）。最后一笔不填，终点是匝道远端。 */
  readonly end?: RampPoint;
  /**
   * 'path' 笔：直接给出这一笔的贝塞尔分段（绘制顺序，首段起点是上一笔末端，末段终点是这一笔终点，相邻段首尾相接）。
   * 修路笔用两端相切的线形求解（tangentCandidates）的结果，不再按上面的笔形状生成。
   */
  readonly beziers?: readonly CubicBezier[];
}

/** 按绘制顺序的一段：每段是一条匝道路段。 */
export interface RampPathPiece {
  readonly bezier: CubicBezier;
  /** 绘制起点、终点的高程。 */
  readonly z0: number;
  readonly z1: number;
  /** 属于第几笔（从 0 起）。 */
  readonly stroke: number;
}

export interface RampPathInput {
  /** 第一笔的起点和行进方向（单位向量，绘制方向：出口沿主线方向，入口逆主线方向）。 */
  readonly start: Vec2;
  readonly direction: Vec2;
  readonly elevation: number;
  /** 至少一笔；除最后一笔外都带终点。 */
  readonly strokes: readonly RampStroke[];
  readonly far: RampPoint;
  /** 到达远端后接着走的方向（单位向量，绘制方向）：最后一笔是曲线时终点切向与它一致；null 不对齐。 */
  readonly farDirection: Vec2 | null;
  /** 第一笔曲线起点一侧控制柄（长度 handle）的端点：规划用节点和偏移反算，保证一笔匝道与旧版逐位相同。 */
  readonly firstHandle?: (handle: number) => Vec2;
  /** 错误文字用：出口（远端是终点）还是入口（远端是起点）。 */
  readonly exit: boolean;
}

export type RampPathResult = { readonly ok: true; readonly pieces: RampPathPiece[] } | { readonly ok: false; readonly error: string };

/** 路径各段换成行车顺序：出口与绘制方向相同；入口整体反向，za、zb 是路段起终点的高程。 */
export function drivingPieces(pieces: readonly RampPathPiece[], exit: boolean): { bez: CubicBezier; za: number; zb: number }[] {
  return (exit ? pieces : [...pieces].reverse()).map((p) => ({
    bez: exit ? p.bezier : reverseBezier(p.bezier),
    za: exit ? p.z0 : p.z1,
    zb: exit ? p.z1 : p.z0,
  }));
}

/** 连接匝道切成两半时，短的一半至少占总长的比例（splitMiddle）。 */
const SPLIT_MIN_SHARE = 1 / 3;

/** 'path' 笔首段起点与上一笔末端、末段终点与这一笔终点之间允许的偏差（米）。 */
export const PATH_END_TOLERANCE = 0.5;

/** 圆心角近似为 0（终点在切线正前方）的判定：叉积与弦长平方之比。 */
const STRAIGHT_EPS = 1e-9;

/** 过 p、在 p 处切向为 d、过 q 的圆弧。 */
export interface ArcInfo {
  /** 半径（米）；终点在切线正前方时是 Infinity。 */
  readonly radius: number;
  /** 圆心角（弧度，0 ≤ angle < 2π）。 */
  readonly angle: number;
  /** 转向：1 左转（逆时针），−1 右转。 */
  readonly turn: 1 | -1;
  /** 弧长（米）。 */
  readonly length: number;
}

/** 从 p 出发、切向 d（单位向量）、过 q 的圆弧；q 与 p 重合或在切线正后方时没有这样的圆弧。 */
export function arcThrough(p: Vec2, d: Vec2, q: Vec2): ArcInfo | null {
  const v = sub(q, p);
  const vv = dot(v, v);
  if (vv < 1e-12) return null;
  const c = cross(d, v);
  const along = dot(d, v);
  if (Math.abs(c) <= STRAIGHT_EPS * vv) {
    if (along <= 0) return null;
    return { radius: Infinity, angle: 0, turn: 1, length: Math.sqrt(vv) };
  }
  const radius = vv / (2 * Math.abs(c));
  const angle = 2 * Math.atan2(Math.abs(c), along);
  return { radius, angle, turn: c > 0 ? 1 : -1, length: radius * angle };
}

/** 从 p 出发、切向 d、半径 radius、转向 turn、圆心角 angle 的圆弧终点。 */
export function arcEnd(p: Vec2, d: Vec2, radius: number, angle: number, turn: 1 | -1): Vec2 {
  const center = addScaled(p, leftNormal(d), turn * radius);
  return addScaled(center, rotate(sub(p, center), turn * angle), 1);
}

/** 三次贝塞尔终点处的单位切向。 */
function endDirection(b: CubicBezier): Vec2 {
  let v = sub(b.p3, b.p2);
  if (dot(v, v) < 1e-18) v = sub(b.p3, b.p1);
  if (dot(v, v) < 1e-18) v = sub(b.p3, b.p0);
  const l = Math.hypot(v.x, v.y);
  return { x: v.x / l, y: v.y / l };
}

/** 两条射线 p + d·s、q − e·r（s、r > 0）的交点参数；平行或不在前方时 null。 */
function rayMeet(p: Vec2, d: Vec2, q: Vec2, e: Vec2): { s: number; r: number } | null {
  const den = cross(d, e);
  if (Math.abs(den) < 1e-9) return null;
  const w = sub(q, p);
  const s = cross(w, e) / den;
  const r = cross(w, d) / den;
  return s > 1e-6 && r > 1e-6 ? { s, r } : null;
}

/**
 * 按笔生成匝道中心线（绘制顺序）。曲线笔与旧版一笔匝道的算法相同：控制点 q 在切线上离起点 h 处，
 * 起点控制柄 2h/3，终点控制点 F + (q − F)·2/3；终点要对齐时终点控制柄沿 farDirection 反向。
 */
export function rampPath(input: RampPathInput): RampPathResult {
  const { strokes, exit } = input;
  if (strokes.length === 0) return { ok: false, error: '匝道至少要有一笔' };
  const pieces: RampPathPiece[] = [];
  let P = input.start;
  let d = input.direction;
  let z = input.elevation;
  for (let k = 0; k < strokes.length; k++) {
    const st = strokes[k]!;
    const last = k === strokes.length - 1;
    const endPt = last ? input.far : st.end;
    if (!endPt) return { ok: false, error: `第 ${k + 1} 笔没有终点` };
    const F = endPt.position;
    const first = k === 0;
    const beziers: CubicBezier[] = [];
    if (st.type === 'arc') {
      const a = arcThrough(P, d, F);
      if (!a) return { ok: false, error: first ? (exit ? '匝道终点不能在分流点正后方' : '匝道起点不能在合流点正前方') : `第 ${k + 1} 笔圆弧的终点不能在上一笔末端的正后方` };
      if (a.angle === 0) beziers.push({ p0: P, p1: addScaled(P, d, a.length / 3), p2: addScaled(F, d, -a.length / 3), p3: F });
      else beziers.push(...arcBeziers(P, d, a.radius, a.angle, a.turn, F));
    } else if (st.type === 'path') {
      if (!st.beziers || st.beziers.length === 0) return { ok: false, error: `第 ${k + 1} 笔没有线形` };
      // 线形是工具按自己算的起终点求的：起点与分合流处（或上一笔末端）对不上时直接接会折一下，报错让工具改用实际位置
      const gap0 = distance(st.beziers[0]!.p0, P);
      const gap1 = distance(st.beziers[st.beziers.length - 1]!.p3, F);
      if (gap0 > PATH_END_TOLERANCE) {
        return { ok: false, error: first ? `匝道线形的起点离${exit ? '分流' : '合流'}处 ${gap0.toFixed(1)} m，接不上` : `第 ${k + 1} 笔的起点离上一笔末端 ${gap0.toFixed(1)} m，接不上` };
      }
      // 远端可能换成 3 m 以内的已有节点（resolveFar），只检查中间点
      if (!last && gap1 > PATH_END_TOLERANCE) return { ok: false, error: `第 ${k + 1} 笔的终点离中间点 ${gap1.toFixed(1)} m，接不上` };
      beziers.push(...st.beziers);
    } else {
      // 控制点投影到切线上：出口在 D 前方，入口在 M 后方（绘制方向）
      const along = (q: Vec2) => dot(sub(q, P), d);
      const aligned = last && input.farDirection ? input.farDirection : null;
      // 两条切线交点离起点不到 1 m 时当作没有交点，退回弦长 1/3 的手柄
      const hit = aligned ? rayMeet(P, d, F, aligned) : null;
      const meet = hit && hit.s > 1 ? hit : null;
      const chord = distance(P, F);
      const h = st.control ? along(st.control) : aligned ? (meet ? meet.s : chord / 2) : along(F) / 2;
      if (!(along(F) > 0)) {
        return { ok: false, error: first ? (exit ? '匝道终点必须在分流点前方' : '匝道起点必须在合流点后方') : `第 ${k + 1} 笔的终点必须在上一笔末端的前方` };
      }
      if (!(h > 1)) {
        return { ok: false, error: first ? (exit ? '形状控制点必须在分流点前方' : '形状控制点必须在合流点后方') : `第 ${k + 1} 笔的控制点必须在上一笔末端的前方` };
      }
      const handle = (2 / 3) * h;
      const p1 = first && input.firstHandle ? input.firstHandle(handle) : addScaled(P, d, handle);
      let p2: Vec2;
      if (aligned) p2 = addScaled(F, aligned, -(meet ? (2 / 3) * meet.r : chord / 3));
      else {
        const q = addScaled(P, d, h);
        p2 = addScaled(F, sub(q, F), 2 / 3);
      }
      beziers.push({ p0: P, p1, p2, p3: F });
    }
    // 高程按弧长线性插值；圆弧各段等长，path 笔各段长短不一，按各段弧长分
    const z1 = endPt.elevation;
    const lens = st.type === 'path' ? beziers.map((b) => buildSampledCurve(b).length) : beziers.map(() => 1);
    const total = lens.reduce((x, y) => x + y, 0);
    let acc = 0;
    beziers.forEach((b, i) => {
      const za = z + ((z1 - z) * acc) / total;
      acc += lens[i]!;
      pieces.push({ bezier: b, z0: za, z1: i === beziers.length - 1 ? z1 : z + ((z1 - z) * acc) / total, stroke: k });
    });
    P = F;
    d = endDirection(beziers[beziers.length - 1]!);
    z = z1;
  }
  return { ok: true, pieces };
}

/** 已放下的笔（每一笔都带终点）末端的位置和方向，供测试场景（`testing/scenarios.ts`）和测试用。 */
export function rampPathEnd(
  start: Vec2,
  direction: Vec2,
  elevation: number,
  strokes: readonly RampStroke[],
): { position: Vec2; direction: Vec2 } | null {
  if (strokes.length === 0) return { position: start, direction };
  const last = strokes[strokes.length - 1]!.end;
  if (!last) return null;
  const r = rampPath({ start, direction, elevation, strokes, far: last, farDirection: null, exit: true });
  if (!r.ok) return null;
  const b = r.pieces[r.pieces.length - 1]!.bezier;
  return { position: b.p3, direction: endDirection(b) };
}

/** 匝道上半径低于规范值的一段（M5-P67）：匝道工具在预览上沿中心线画成条带，琥珀色是低于一般值、红色是低于极限值。 */
export interface RampRadiusSpan {
  readonly level: Exclude<LimitLevel, 'ok'>;
  /** 中心线上的点（高程按各段两端线性插值），至少两个。 */
  readonly points: readonly Vec3[];
}

/**
 * 按各段贝塞尔的曲率找半径低于 limits 的区段：相邻采样点之间的一小段按两端和中点处最小的半径分档，同档相连的合成一段，
 * 跨段（上一段终点就是下一段起点）也接着连。采样点就是路段几何用的采样（弯道处加密），所以区段边界的误差不超过一个采样间距。
 */
export function rampRadiusSpans(
  pieces: readonly { readonly bezier: CubicBezier; readonly z0: number; readonly z1: number }[],
  limits: Pick<CurveLimit, 'general' | 'limit'>,
): RampRadiusSpan[] {
  const out: { level: Exclude<LimitLevel, 'ok'>; points: Vec3[] }[] = [];
  let open: { level: Exclude<LimitLevel, 'ok'>; points: Vec3[] } | null = null;
  for (const piece of pieces) {
    const curve = buildSampledCurve(piece.bezier);
    const len = Math.max(curve.length, 1e-9);
    const at = (i: number): Vec3 => {
      const p = curve.points[i]!;
      return { x: p.x, y: p.y, z: piece.z0 + ((piece.z1 - piece.z0) * curve.stations[i]!) / len };
    };
    for (let i = 0; i + 1 < curve.stations.length; i++) {
      // 取区间两端和中点的最大曲率（与 buildSampledCurve 的 maxCurvature 同一取法），窄的曲率峰也不漏标
      const t0 = tAtLength(curve.table, curve.stations[i]!);
      const t1 = tAtLength(curve.table, curve.stations[i + 1]!);
      const k = Math.max(
        Math.abs(bezierCurvature(piece.bezier, t0)),
        Math.abs(bezierCurvature(piece.bezier, (t0 + t1) / 2)),
        Math.abs(bezierCurvature(piece.bezier, t1)),
      );
      // 与状态栏的最小半径对照用同一容差，正好取限值的圆弧不标低一档
      const level = k > 1e-12 ? limitLevel(1 / k, limits, RADIUS_TOLERANCE) : 'ok';
      if (level === 'ok') {
        open = null;
        continue;
      }
      if (open && open.level === level) {
        open.points.push(at(i + 1));
        continue;
      }
      open = { level, points: [at(i), at(i + 1)] };
      out.push(open);
    }
  }
  return out;
}

/**
 * 连接匝道在中间切成出口、入口两半：取最接近一半长度的分段接点；那个接点使短的一半不到总长的 SPLIT_MIN_SHARE 时
 * （例如长圆弧接短直线），改在含一半长度的那段内部按弧长切开，免得一侧太短放不下变速车道、三角区或车道数过渡。
 * ratio 是前一半占总长的比例，at 是切点的弧长。 */
export function splitMiddle(pieces: readonly CubicBezier[]): { first: CubicBezier[]; second: CubicBezier[]; ratio: number; at: number } {
  const curves = pieces.map((b) => buildSampledCurve(b));
  const lens = curves.map((c) => c.length);
  const total = lens.reduce((x, y) => x + y, 0);
  let acc = 0;
  let k = 0;
  let best = Infinity;
  for (let i = 0; i < pieces.length - 1; i++) {
    acc += lens[i]!;
    const d = Math.abs(acc - total / 2);
    if (d < best) {
      best = d;
      k = i + 1;
    }
  }
  if (k > 0) {
    const used = lens.slice(0, k).reduce((x, y) => x + y, 0);
    const ratio = used / total;
    if (Math.min(ratio, 1 - ratio) >= SPLIT_MIN_SHARE) return { first: pieces.slice(0, k), second: pieces.slice(k), ratio, at: used };
  }
  // 在含一半长度的那段内部切开
  let before = 0;
  let i = 0;
  while (i < pieces.length - 1 && before + lens[i]! < total / 2) before += lens[i++]!;
  const t = tAtLength(curves[i]!.table, total / 2 - before);
  const [a, b] = splitBezier(pieces[i]!, t);
  return { first: [...pieces.slice(0, i), a], second: [b, ...pieces.slice(i + 1)], ratio: 0.5, at: total / 2 };
}
