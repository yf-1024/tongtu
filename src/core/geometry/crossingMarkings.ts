import type { Vec3 } from '../math/types';
import { CROSSING_MIN_LINE_LENGTH, CROSSWALK_LINE_GAP, CROSSWALK_LINE_WIDTH } from './constants';
import { type Frame, type Range, clipSegment, point, rangeAt, spanInside } from './crossingShape';
import type { Marking } from './types';

// 人行横道线的画法（docs/modules/junction-markings.md"横道线"）。

/** 人行横道线逐条裁剪时的采样间距。 */
const STRIPE_STEP = 0.1;

const at3 = (f: Frame, t: number, u: number, z: number): Vec3 => {
  const p = point(f, t, u);
  return { x: p.x, y: p.y, z };
};

/**
 * 人行横道线：平行于行车方向的粗实线，在人行横道全宽内最宽处的横向范围里居中排列（两端不足一条线宽的不画）。
 * skips 是不画线的横向范围（画线安全岛），每个 [from, to]。转角处车行道边界往外弯，靠边的线按边界裁短（线的两侧都在车行道里），
 * 裁剩不到一条线宽的不画。
 */
export function crosswalkStripes(f: Frame, near: number, far: number, z: number, skips: readonly (readonly [number, number])[] = []): Marking[] {
  const steps = Math.max(1, Math.ceil((far - near) / STRIPE_STEP));
  const ts: number[] = [];
  const rs: Range[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i === steps ? far : near + ((far - near) * i) / steps;
    ts.push(t);
    rs.push(rangeAt(f, t)!);
  }
  const lo = Math.min(...rs.map((r) => r.lo));
  const hi = Math.max(...rs.map((r) => r.hi));
  const w = CROSSWALK_LINE_WIDTH;
  const pitch = w + CROSSWALK_LINE_GAP;
  const count = Math.floor((hi - lo + CROSSWALK_LINE_GAP) / pitch);
  const start = (lo + hi) / 2 - (count * pitch - CROSSWALK_LINE_GAP) / 2;
  const out: Marking[] = [];
  // 跨方框的两条线之间至少留出方框宽加一个线间距，线中心离方框边不足半个线间距的也跳过
  const half = CROSSWALK_LINE_GAP / 2;
  for (let k = 0; k < count; k++) {
    const a = start + k * pitch;
    const b = a + w;
    const c = (a + b) / 2;
    if (skips.some((s) => c > s[0] - half && c < s[1] + half)) continue;
    const slack = ts.map((t) => (spanInside(f, t, a, b) ? 0 : -1));
    // 最长的一段连续可画的采样
    let best: [number, number] | null = null;
    for (let i = 0; i < slack.length; ) {
      if (slack[i]! < 0) {
        i++;
        continue;
      }
      let j = i;
      while (j + 1 < slack.length && slack[j + 1]! >= 0) j++;
      if (!best || j - i > best[1] - best[0]) best = [i, j];
      i = j + 1;
    }
    if (!best) continue;
    const [i0, i1] = best;
    // 不可画的采样 i 到可画的采样 j 之间二分找边界，结果取可画的一侧（线的边缘不出车行道）
    const cut = (i: number, j: number) => {
      let bad = ts[i]!;
      let good = ts[j]!;
      for (let k = 0; k < 12; k++) {
        const mid = (bad + good) / 2;
        if (spanInside(f, mid, a, b)) good = mid;
        else bad = mid;
      }
      return good;
    };
    const t0 = i0 > 0 ? cut(i0 - 1, i0) : ts[i0]!;
    const t1 = i1 < slack.length - 1 ? cut(i1 + 1, i1) : ts[i1]!;
    const u = (a + b) / 2;
    // 再按两侧转角的分界线截断，裁剩不到 CROSSING_MIN_LINE_LENGTH 的不画
    const p0 = point(f, t0, u);
    const p1 = point(f, t1, u);
    const kept = clipSegment(p0, p1, w, f.cuts);
    if (!kept || (kept[1] - kept[0]) * (t1 - t0) < Math.max(w, CROSSING_MIN_LINE_LENGTH)) continue;
    const ta = t0 + (t1 - t0) * kept[0];
    const tb = t0 + (t1 - t0) * kept[1];
    out.push({ kind: 'crosswalk', color: 'white', width: w, points: [at3(f, ta, u, z), at3(f, tb, u, z)] });
  }
  return out;
}

/** 画线安全岛的方框线宽（米）。 */
export const REFUGE_LINE_WIDTH = 0.2;

/**
 * 画线安全岛：横向 [lo, hi]（相对 f.origin，面向路口里看向左为正）、深度 near..far 的白色方框，四条边各一条线，
 * 线的外缘与方框重合（线宽向内收）。
 */
export function refugeBox(f: Frame, near: number, far: number, lo: number, hi: number, z: number): Marking[] {
  const h = REFUGE_LINE_WIDTH / 2;
  const line = (t0: number, u0: number, t1: number, u1: number): Marking => ({
    kind: 'crosswalk-refuge',
    color: 'white',
    width: REFUGE_LINE_WIDTH,
    points: [at3(f, t0, u0, z), at3(f, t1, u1, z)],
  });
  return [
    line(near + h, lo, near + h, hi),
    line(far - h, lo, far - h, hi),
    line(near, lo + h, far, lo + h),
    line(near, hi - h, far, hi - h),
  ];
}
