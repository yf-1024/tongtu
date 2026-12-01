import { MIN_SEGMENT_LENGTH, STANDARD_CLEARANCE } from './rules';

// 交叉方式（下穿 / 上跨）的纵断面：给定笔线两端高程（基准线）和每个交点的约束区间，求变坡点。
// 约束区间内路面必须低于（下穿）或高于（上跨）被交路一个净高；区间两侧按坡度 g 升起（下穿）或降下（上跨），
// 与基准线一起取包络，几个交点靠得近时包络自然连成一段。设计依据见决策记录"隧道建造与地下视图"。

/** 下穿 / 上跨路面与被交路路面的高差（米）：规范净空 STANDARD_CLEARANCE。 */
export const CROSSING_CLEARANCE = STANDARD_CLEARANCE;
/** 两个变坡点之间至少隔这么远（米），否则生成的路段短于 MIN_SEGMENT_LENGTH；比它多留一点避免取整误差。 */
const MIN_POINT_GAP = MIN_SEGMENT_LENGTH + 0.5;

export type CrossingKind = 'under' | 'over';

/** 一个交点的约束区间。 */
export interface CrossingConstraint {
  /** 交点在笔线上的弧长。 */
  readonly s: number;
  /** 被交路路面在笔线上的投影半长（含挡墙外缘等余量），区间是 [s − half, s + half]。 */
  readonly half: number;
  /** 被交路在交点的路面高程（绝对高度）。 */
  readonly elevation: number;
}

export interface ProfileInput {
  readonly kind: CrossingKind;
  /** 笔线长度和两端高程（绝对高度）：基准线是两端的连线。 */
  readonly length: number;
  readonly startElevation: number;
  readonly endElevation: number;
  /** 纵坡（小数，正数）：区间两侧按它升起或降下。 */
  readonly grade: number;
  /** 竖曲线切线长：区间两头各外扩这么远，竖曲线不会把区间里的路面拉到约束之外。 */
  readonly tangent: number;
  /** 路面与被交路路面的高差（米），默认 CROSSING_CLEARANCE；下穿要让洞口离坡底够远时调大。 */
  readonly clearance?: number;
  readonly constraints: readonly CrossingConstraint[];
}

export interface ProfilePoint {
  readonly s: number;
  readonly z: number;
}

export type ProfileResult =
  | { readonly ok: true; readonly points: ProfilePoint[]; readonly at: (s: number) => number }
  | {
      readonly ok: false;
      /** 回不到端点高程的那一端。 */
      readonly end: 'start' | 'end';
      /** 造成它的交点（输入 constraints 的下标）：并成一段的几个交点里取离这一端最近的。 */
      readonly constraint: number;
      /** 端点处包络比端点高程低（下穿）或高（上跨）多少米。 */
      readonly deficit: number;
      /** 按当前坡度，笔线在这一端至少还要延长多少米。 */
      readonly extraLength: number;
    };

interface Line {
  /** z = a + b·s */
  readonly a: number;
  readonly b: number;
}

/**
 * 求包络纵断面。变坡点按弧长升序，首尾是笔线两端（高程等于端点高程）；其余是包络折线的拐点，
 * 凹点（包络取小，两条斜线相交的峰）离邻点太近时去掉，保证路段不短于最小长度。
 * 内部统一按"下穿"算：上跨把高程取负。
 */
export function crossingProfile(input: ProfileInput): ProfileResult {
  const sign = input.kind === 'under' ? 1 : -1;
  const L = input.length;
  const g = input.grade;
  const clearance = input.clearance ?? CROSSING_CLEARANCE;
  const b0 = sign * input.startElevation;
  const b1 = sign * input.endElevation;
  const base: Line = { a: b0, b: (b1 - b0) / L };
  // 两个区间之间的空隙放不下两个变坡点时并成一个，取较低的一个高程（下穿更深、上跨更高，不违反约束）
  const wells: { zc: number; A: number; B: number; ids: number[] }[] = [];
  const sorted = input.constraints
    .map((c, id) => ({ zc: sign * c.elevation - clearance, A: c.s - c.half - input.tangent, B: c.s + c.half + input.tangent, ids: [id] }))
    .sort((a, b) => a.A - b.A);
  for (const w of sorted) {
    const prev = wells[wells.length - 1];
    if (prev && w.A - prev.B < 2 * MIN_POINT_GAP) {
      prev.zc = Math.min(prev.zc, w.zc);
      prev.B = Math.max(prev.B, w.B);
      prev.ids.push(...w.ids);
    } else wells.push({ ...w });
  }
  const envelope = (s: number): number => {
    let z = base.a + base.b * s;
    for (const w of wells) z = Math.min(z, w.zc + g * Math.max(0, w.A - s, s - w.B));
    return z;
  };
  // 包络是基准线和各井的下包络，拐点只可能在这些直线的两两交点和区间端点上
  const lines: Line[] = [base];
  for (const w of wells) lines.push({ a: w.zc, b: 0 }, { a: w.zc + g * w.A, b: -g }, { a: w.zc - g * w.B, b: g });
  const candidates = [0, L];
  for (const w of wells) candidates.push(w.A, w.B);
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const p = lines[i]!;
      const q = lines[j]!;
      if (Math.abs(p.b - q.b) < 1e-12) continue;
      candidates.push((q.a - p.a) / (p.b - q.b));
    }
  }
  const xs: number[] = [];
  for (const x of candidates.filter((x) => x >= 0 && x <= L).sort((a, b) => a - b)) if (xs.length === 0 || x - xs[xs.length - 1]! > 1e-6) xs.push(x);
  let pts: ProfilePoint[] = xs.map((s) => ({ s, z: envelope(s) }));
  // 去掉共线点
  pts = pts.filter((p, i) => {
    if (i === 0 || i === pts.length - 1) return true;
    const a = pts[i - 1]!;
    const c = pts[i + 1]!;
    const s1 = (p.z - a.z) / (p.s - a.s);
    const s2 = (c.z - p.z) / (c.s - p.s);
    return Math.abs(s1 - s2) > 1e-9;
  });
  // 端点回不到端点高程：包络在端点比端点高程更低
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  const tol = 1e-6;
  for (const [end, p, z, s] of [
    ['start', first, b0, 0],
    ['end', last, b1, L],
  ] as const) {
    if (p.z < z - tol) {
      let bound = wells[0]!;
      let best = Infinity;
      for (const w of wells) {
        const v = w.zc + g * Math.max(0, w.A - s, s - w.B);
        if (v < best) {
          best = v;
          bound = w;
        }
      }
      const byDistance = [...bound.ids].sort((a, b) => Math.abs(input.constraints[a]!.s - s) - Math.abs(input.constraints[b]!.s - s));
      const constraint = byDistance[0]!;
      const deficit = z - p.z;
      return { ok: false, end, constraint, deficit, extraLength: deficit / g };
    }
  }
  pts[0] = { s: 0, z: b0 };
  pts[pts.length - 1] = { s: L, z: b1 };
  // 凹点离邻点太近时去掉：折线在凹点处取小，去掉后连线只会更低（下穿），不违反约束
  for (let again = true; again; ) {
    again = false;
    for (let i = 1; i < pts.length - 1; i++) {
      const a = pts[i - 1]!;
      const p = pts[i]!;
      const c = pts[i + 1]!;
      const concave = (c.z - p.z) / (c.s - p.s) < (p.z - a.z) / (p.s - a.s);
      if (concave && (p.s - a.s < MIN_POINT_GAP || c.s - p.s < MIN_POINT_GAP)) {
        pts.splice(i, 1);
        again = true;
        break;
      }
    }
  }
  const out = pts.map((p) => ({ s: p.s, z: sign * p.z }));
  const at = (s: number): number => {
    for (let i = 0; i + 1 < out.length; i++) {
      const a = out[i]!;
      const c = out[i + 1]!;
      if (s <= c.s) return a.z + ((c.z - a.z) * (s - a.s)) / (c.s - a.s);
    }
    return out[out.length - 1]!.z;
  };
  return { ok: true, points: out, at };
}
