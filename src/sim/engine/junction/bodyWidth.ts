import { VEHICLE_BIKE, VEHICLE_CAR, VEHICLE_SPECS, VEHICLE_TYPE_COUNT } from '../../../core/vehicleTypes';
import { pointAt } from '../../graph/query';
import { CONFLICT_CROSSING, type LaneGraph } from '../../graph/types';
import type { SimConfig } from '../config';
import { PathMemo } from './pathMemo';

// 按车身宽度加宽交叉冲突点的占用范围（docs/modules/junction-yield.md"车身宽度"）。
// 两条路径以夹角 θ 相交，本车车宽 ws、对方车宽 wo。本车车头离冲突点 d 时，车头两角离对方路径中心线的距离是
// d sin θ ± (ws/2) cos θ；车身与对方车身扫过的条带相交的条件是 d ≤ (wo/2 + (ws/2)|cos θ|) / sin θ，冲突点前后各加这么多
// （两车同宽 w 时是 (w/2)(1 + |cos θ|) / sin θ）。每条路径的加宽量按"这条路径上的车型、另一条路径上的车型"分别算。
// 只加 wo / (2 sin θ) 时只算了对方车身的半宽，没有算本车车头两角在斜交时伸出的部分，
// 30° 左右斜交时少约 1.5 m，skew 里左转车和对向直行车的车身仍会相交。θ 越小这段越长，sin θ 取下限避免无限放大。
// 这个公式把两条路径在冲突点附近当直线。转弯路径过了冲突点继续弯向本车（相邻进口的两条左转：对方驶向与本车进口相邻的出口车道），
// 车身又是车头、车尾两点的连线，在弯道上向内侧凸出，公式算出的范围不够：许可左转的车停在等待点，横向左转清尾的车擦过它的车头
// （corridor 信号灯每分钟 300，相交深度约 0.2 m）。所以再按车身矩形逐位置检查，取两者中较大的，不超过 sin θ 取下限时的值。
// 冲突点后（离开）所有路口都检查：车因出口排队停在刚驶过的冲突点后，车尾已过公式给出的终点，车身仍斜着压着对方路径。
// 冲突点前（进入）只检查启用的信号路口里的冲突（车停在路口里的等待点时才相交）；无信号路口的进入一侧也加宽会让先到先走互等变多
// （示例城市关灯每分钟 300，种子 11～30 的停止线前兜底从 1 次变为 19 次）。
// 两条路径、冲突点前后分开算：多出来的部分一般只在一条路径的冲突点前和另一条的冲突点后，四处都取最大会让时间窗口无谓地变长。
// 冲突数据（src/sim/graph/）只有冲突点的弧长，夹角在引擎载入车道图时由冲突点两侧的路径点算出。

/** 求冲突点方向时，在冲突点前后各取多远（米）的路径点。 */
const DIRECTION_SPAN = 0.5;
/** 按车身矩形检查时本车位置的步长、对方位置的步长（米）。 */
const SCAN_STEP = 0.1;
const OTHER_STEP = 0.4;
/** 按车身矩形检查时，对方车头位置只看冲突点前后这么远（米）以内：再远的车身与这个冲突无关。 */
const OTHER_WINDOW = 10;

/**
 * 冲突范围按车身尺寸分类：车型的车宽、车长都与编号更小的车型相同时归到它（大货车与大客车同尺寸）；自行车按小客车算
 * （自行车的冲突在自行车边之间，范围沿用小客车的值）。
 */
const BODY_CLASS: readonly number[] = Array.from({ length: VEHICLE_TYPE_COUNT }, (_, t) => {
  if (t === VEHICLE_BIKE) return VEHICLE_CAR;
  const a = VEHICLE_SPECS[t]!;
  for (let u = 0; u < t; u++) if (VEHICLE_SPECS[u]!.width === a.width && VEHICLE_SPECS[u]!.length === a.length) return u;
  return t;
});

/** 边 e 上弧长 s 处的行驶方向（平面单位向量）。 */
function directionAt(g: LaneGraph, e: number, s: number): [number, number] {
  const p = pointAt(g, e, s - DIRECTION_SPAN);
  const q = pointAt(g, e, s + DIRECTION_SPAN);
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const d = Math.hypot(dx, dy);
  return d > 0 ? [dx / d, dy / d] : [1, 0];
}

/** 边 e 上弧长 s 处的平面点；s 超出边的两端时沿端点方向延长（车头已驶出、车尾还在进口车道上）。 */
function pointBeyond(g: LaneGraph, e: number, s: number): [number, number] {
  const len = g.edgeLength[e]!;
  const t = Math.min(Math.max(s, 0), len);
  const p = pointAt(g, e, t);
  if (t === s) return [p.x, p.y];
  const [dx, dy] = directionAt(g, e, s < 0 ? DIRECTION_SPAN : len - DIRECTION_SPAN);
  return [p.x + dx * (s - t), p.y + dy * (s - t)];
}

/** 边 e 的路径是不是一条直线（车道图去掉了共线点，直线只剩两个点）。 */
function straight(g: LaneGraph, e: number): boolean {
  return g.pointStart[e + 1]! - g.pointStart[e]! <= 2;
}

/** 车身矩形：中心、车头方向的单位向量、半长（车头、车尾连线的一半；junction/testing.ts 的 BodyOverlapCounter 取车长的一半，弯道上大约 0.05 m）。 */
interface Rect {
  cx: number;
  cy: number;
  ux: number;
  uy: number;
  half: number;
}

/** 车头在边 e 弧长 s 处、车长 length 的车身矩形：车头、车尾两点的连线。 */
function bodyAt(g: LaneGraph, e: number, s: number, length: number): Rect {
  const [fx, fy] = pointBeyond(g, e, s);
  const [rx, ry] = pointBeyond(g, e, s - length);
  return rectOf(fx, fy, rx, ry);
}

/** 宽 wa 的矩形 a 与宽 wb 的矩形 b 是否相交（分离轴判定）。 */
function rectsOverlap(a: Rect, b: Rect, wa: number, wb: number): boolean {
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  if (Math.hypot(dx, dy) > a.half + b.half + (wa + wb) / 2) return false;
  for (const [ax, ay] of [
    [a.ux, a.uy],
    [-a.uy, a.ux],
    [b.ux, b.uy],
    [-b.uy, b.ux],
  ] as const) {
    const ra = a.half * Math.abs(a.ux * ax + a.uy * ay) + (wa / 2) * Math.abs(-a.uy * ax + a.ux * ay);
    const rb = b.half * Math.abs(b.ux * ax + b.uy * ay) + (wb / 2) * Math.abs(-b.uy * ax + b.ux * ay);
    if (Math.abs(dx * ax + dy * ay) > ra + rb) return false;
  }
  return true;
}

/** 车头、车尾两点连成的车身矩形。 */
function rectOf(fx: number, fy: number, rx: number, ry: number): Rect {
  const dx = fx - rx;
  const dy = fy - ry;
  const d = Math.hypot(dx, dy) || 1;
  return { cx: (fx + rx) / 2, cy: (fy + ry) / 2, ux: dx / d, uy: dy / d, half: d / 2 };
}

/**
 * 边 o 上车长 length 的车，车头在冲突点 po 前后 OTHER_WINDOW 以内、每隔 OTHER_STEP 的车身矩形。
 * 沿路径顺序取点（不逐个调 pointAt 从头找），车尾取 length / OTHER_STEP 个点之前的点。
 */
function bodiesNear(g: LaneGraph, o: number, po: number, length: number): Rect[] {
  const len = g.edgeLength[o]!;
  const lo = Math.max(0, po - OTHER_WINDOW);
  const hi = Math.min(len + length, po + length + OTHER_WINDOW);
  const back = Math.round(length / OTHER_STEP);
  const [sx, sy] = directionAt(g, o, DIRECTION_SPAN);
  const [ex, ey] = directionAt(g, o, len - DIRECTION_SPAN);
  const p0 = g.pointStart[o]!;
  const p1 = g.pointStart[o + 1]! - 1;
  const pts = g.points;
  const xs: number[] = [];
  const ys: number[] = [];
  let k = p0;
  for (let j = 0; ; j++) {
    const q = lo - back * OTHER_STEP + j * OTHER_STEP;
    if (q > hi + 1e-9) break;
    if (q <= 0 || q >= len || p1 <= p0) {
      // 超出边的两端：沿端点方向延长
      const end = q <= 0 || p1 <= p0 ? p0 : p1;
      const [dx, dy] = q <= 0 ? [sx, sy] : [ex, ey];
      const d = q <= 0 ? q : q - len;
      xs.push(pts[end * 3]! + dx * d);
      ys.push(pts[end * 3 + 1]! + dy * d);
      continue;
    }
    while (k < p1 - 1 && g.pointS[k + 1]! < q) k++;
    const s0 = g.pointS[k]!;
    const s1 = g.pointS[k + 1]!;
    const t = s1 > s0 ? Math.min(1, Math.max(0, (q - s0) / (s1 - s0))) : 0;
    xs.push(pts[k * 3]! + (pts[(k + 1) * 3]! - pts[k * 3]!) * t);
    ys.push(pts[k * 3 + 1]! + (pts[(k + 1) * 3 + 1]! - pts[k * 3 + 1]!) * t);
  }
  const out: Rect[] = [];
  for (let j = back; j < xs.length; j++) out.push(rectOf(xs[j]!, ys[j]!, xs[j - back]!, ys[j - back]!));
  return out;
}

/** 一种车身尺寸：车宽、车长（米）。 */
interface Body {
  readonly width: number;
  readonly length: number;
}

/** 边 e 上车头在 s 处的车身（尺寸 mine）是否与 others 里任一车身（车宽 otherWidth）相交。 */
function touches(g: LaneGraph, e: number, s: number, others: readonly Rect[], mine: Body, otherWidth: number): boolean {
  const body = bodyAt(g, e, s, mine.length);
  for (const b of others) if (rectsOverlap(body, b, mine.width, otherWidth)) return true;
  return false;
}

/** 第 k 个冲突在 A（isA）或 B 一侧的加宽量下标。 */
export function reachSide(k: number, isA: boolean): number {
  return isA ? 2 * k : 2 * k + 1;
}

/** 边 e 上冲突点 pe 前的加宽量：从按公式加宽的 r 处起，车头在 pe − r 之前仍与对方车身（others）相交的连续一段也算进去。 */
function scannedBefore(g: LaneGraph, e: number, pe: number, others: readonly Rect[], r: number, mine: Body, otherWidth: number): number {
  let s = pe - r;
  while (s - SCAN_STEP >= 0 && touches(g, e, s - SCAN_STEP, others, mine, otherWidth)) s -= SCAN_STEP;
  return pe - s;
}

/** 边 e 上冲突点 pe 后的加宽量：从按公式加宽的 r 处起，车尾在 pe + r 之后仍与对方车身（others）相交的连续一段也算进去。 */
function scannedAfter(g: LaneGraph, e: number, pe: number, others: readonly Rect[], r: number, mine: Body, otherWidth: number): number {
  let u = pe + r;
  while (u + SCAN_STEP <= g.edgeLength[e]! && touches(g, e, u + SCAN_STEP + mine.length, others, mine, otherWidth)) u += SCAN_STEP;
  return u - pe;
}

/** 每个冲突一组结果的个数：A 侧进入、B 侧进入、A 侧离开、B 侧离开、A 侧进入（不封顶）、B 侧进入（不封顶）。 */
const FIELDS = 6;

/**
 * 每个交叉冲突的占用范围在冲突点前、后各加宽多少（米），按冲突两条路径上的车型分别算
 * （docs/modules/junction-yield.md"车身宽度"）。车头到冲突点前 before 处算进入，车尾过了冲突点后 after 处算离开。
 * 合流冲突为 0（合流冲突点已按 2.5 m 的接近距离取）。
 *
 * 小客车对小客车的值载入车道图时全部算好，存在 before、after、beforeRaw（第 k 个冲突在 A 上的是下标 2k，在 B 上的是 2k + 1，reachSide）；
 * 其余车型组合第一次用到时才算。路径、冲突点、车型相同时结果相同。
 * 车型按尺寸分类（BODY_CLASS）：自行车按小客车，大货车和大客车同尺寸。
 */
export class ConflictReach {
  /** 小客车对小客车的加宽量（米），按 reachSide 取下标。 */
  readonly before: Float64Array;
  readonly after: Float64Array;
  /**
   * 小客车对小客车、冲突点前按车身矩形逐位置检查得到的连续一段（未按 sin θ 取下限封顶）：浅角相交（两条路径接近平行）时真正会碰到对方车身的范围
   * 比公式算出的长得多，封顶后只用来判断冲突区，用来定许可左转的等待点会让停车位置正好在对方直行车的车道里。
   * 许可左转的等待点（holds.ts）是连接边上的固定位置，不分车型，按小客车。
   */
  readonly beforeRaw: Float64Array;
  /** 其余车型组合：A 一侧的尺寸类 × 4 + B 一侧的尺寸类 → 每个冲突 FIELDS 个值，没算过的是 NaN。 */
  private readonly others = new Map<number, Float64Array>();

  constructor(
    private readonly g: LaneGraph,
    private readonly c: SimConfig,
    private readonly atSignal: Uint8Array,
    memo: PathMemo,
  ) {
    memo.begin(g);
    this.before = new Float64Array(2 * g.conflictCount);
    this.after = new Float64Array(2 * g.conflictCount);
    this.beforeRaw = new Float64Array(2 * g.conflictCount);
    for (let k = 0; k < g.conflictCount; k++) {
      if (g.conflictKind[k] !== CONFLICT_CROSSING) continue;
      const a = g.conflictA[k]!;
      const b = g.conflictB[k]!;
      const sa = g.conflictSA[k]!;
      const sb = g.conflictSB[k]!;
      const signal = atSignal[k] === 1;
      // 结果只取决于两条路径、两个冲突点、是否在信号路口里（config 在一次模拟里不变），换图时路径没变的直接沿用
      const v = memo.get('reach', a, b, [sa, sb, signal ? 1 : 0], () => this.compute(k, VEHICLE_CAR, VEHICLE_CAR));
      const ia = reachSide(k, true);
      const ib = reachSide(k, false);
      this.before[ia] = v[0]!;
      this.before[ib] = v[1]!;
      this.after[ia] = v[2]!;
      this.after[ib] = v[3]!;
      this.beforeRaw[ia] = v[4]!;
      this.beforeRaw[ib] = v[5]!;
    }
  }

  /** 冲突 k 上，本车（车型 self）在 A（isA）或 B 一侧、对方是车型 other 时，冲突点前的加宽量。 */
  enter(k: number, isA: boolean, self: number, other: number): number {
    return this.value(k, isA, self, other, isA ? 0 : 1, this.before);
  }

  /** 同上，车尾离开冲突点后的加宽量。 */
  leave(k: number, isA: boolean, self: number, other: number): number {
    return this.value(k, isA, self, other, isA ? 2 : 3, this.after);
  }

  /** 同上，冲突点前按车身矩形检查、不按 sin θ 封顶的加宽量。 */
  enterRaw(k: number, isA: boolean, self: number, other: number): number {
    return this.value(k, isA, self, other, isA ? 4 : 5, this.beforeRaw);
  }

  private value(k: number, isA: boolean, self: number, other: number, field: number, carCar: Float64Array): number {
    const cs = BODY_CLASS[self]!;
    const co = BODY_CLASS[other]!;
    if (cs === VEHICLE_CAR && co === VEHICLE_CAR) return carCar[reachSide(k, isA)]!;
    const ta = isA ? cs : co;
    const tb = isA ? co : cs;
    const key = ta * VEHICLE_TYPE_COUNT + tb;
    let table = this.others.get(key);
    if (table === undefined) {
      table = new Float64Array(FIELDS * this.g.conflictCount).fill(NaN);
      this.others.set(key, table);
    }
    const at = k * FIELDS;
    if (Number.isNaN(table[at]!)) {
      if (this.g.conflictKind[k] !== CONFLICT_CROSSING) table.fill(0, at, at + FIELDS);
      else table.set(this.compute(k, ta, tb), at);
    }
    return table[at + field]!;
  }

  /** 冲突 k 在 A 上车型 ta、B 上车型 tb 时的六个值（FIELDS 的顺序）。 */
  private compute(k: number, ta: number, tb: number): number[] {
    const { g, c } = this;
    const a = g.conflictA[k]!;
    const b = g.conflictB[k]!;
    const sa = g.conflictSA[k]!;
    const sb = g.conflictSB[k]!;
    const signal = this.atSignal[k] === 1;
    const bodyA: Body = VEHICLE_SPECS[ta]!;
    const bodyB: Body = VEHICLE_SPECS[tb]!;
    const wa = bodyA.width;
    const wb = bodyB.width;
    const [ax, ay] = directionAt(g, a, sa);
    const [bx, by] = directionAt(g, b, sb);
    // 两个单位向量的叉积可能因舍入略大于 1，不截到 1 时 sqrt(1 − sin²) 是 NaN
    const sin = Math.min(1, Math.max(Math.abs(ax * by - ay * bx), c.junctionMinSin));
    const cos = Math.sqrt(1 - sin * sin);
    // A 一侧：对方是 B 的车身；B 一侧反过来
    const rA = ((wb / 2) * (1 + (wa / wb) * cos)) / sin;
    const rB = ((wa / 2) * (1 + (wb / wa) * cos)) / sin;
    // 两条路径都是直线时公式是准确的
    if (straight(g, a) && straight(g, b)) return [rA, rB, rA, rB, rA, rB];
    const ms = c.junctionMinSin;
    const msCos = Math.sqrt(1 - ms * ms);
    const limitA = Math.max(rA, ((wb / 2) * (1 + (wa / wb) * msCos)) / ms);
    const limitB = Math.max(rB, ((wa / 2) * (1 + (wb / wa) * msCos)) / ms);
    const nearA = bodiesNear(g, a, sa, bodyA.length);
    const nearB = bodiesNear(g, b, sb, bodyB.length);
    // 进入一侧的扫描结果不封顶也留一份（beforeRaw）：许可左转的等待点按它往回退
    const rawBeforeA = signal ? scannedBefore(g, a, sa, nearB, rA, bodyA, wb) : rA;
    const rawBeforeB = signal ? scannedBefore(g, b, sb, nearA, rB, bodyB, wa) : rB;
    return [
      Math.min(rawBeforeA, limitA),
      Math.min(rawBeforeB, limitB),
      Math.min(scannedAfter(g, a, sa, nearB, rA, bodyA, wb), limitA),
      Math.min(scannedAfter(g, b, sb, nearA, rB, bodyB, wa), limitB),
      rawBeforeA,
      rawBeforeB,
    ];
  }
}

/** 每个冲突在两条路径上、各车型组合下的加宽量（ConflictReach）。 */
export function conflictReach(g: LaneGraph, c: SimConfig, atSignal: Uint8Array, memo = new PathMemo()): ConflictReach {
  return new ConflictReach(g, c, atSignal, memo);
}
