import { MIN_SEGMENT_LENGTH, STANDARD_CLEARANCE } from './rules';

// 交叉方式（下穿 / 上跨）的纵断面：给定笔线两端高程（基准线）和每个交点的约束区间，求变坡点。
// 约束区间内路面必须低于（下穿）或高于（上跨）被交路一个净高；区间两侧按坡度 g 升起（下穿）或降下（上跨），
// 与基准线一起取包络，几个交点靠得近时包络自然连成一段。设计依据见决策记录"隧道建造与地下视图"。
// 基准线可以不是两端高程的连线：起伏地形上贴地修路时它是平顺地形（ProfileInput.base），变坡点按数值求。

/** 下穿 / 上跨路面与被交路路面的高差（米）：规范净空 STANDARD_CLEARANCE。 */
export const CROSSING_CLEARANCE = STANDARD_CLEARANCE;
/** 两个变坡点之间至少隔这么远（米），否则生成的路段短于 MIN_SEGMENT_LENGTH；比它多留一点避免取整误差。 */
const MIN_POINT_GAP = MIN_SEGMENT_LENGTH + 0.5;
/** 地形基准线与坡线求交时的采样间距（米）：找变号区间后二分。 */
const BASE_ROOT_STEP = 1;

export type CrossingKind = 'under' | 'over';

/** 一个交点的约束区间。 */
export interface CrossingConstraint {
  /** 交点在笔线上的弧长。 */
  readonly s: number;
  /** 被交路路面在笔线上的投影半长（含挡墙外缘等余量），区间是 [s − half, s + half]。 */
  readonly half: number;
  /** 被交路在交点的路面高程（绝对高度）。 */
  readonly elevation: number;
  /** 这个交点是下穿还是上跨；不给时按 ProfileInput.kind。 */
  readonly kind?: CrossingKind;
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
  /**
   * 给了就允许 V 形坡底：约束区间半长小于它时，井底不做平底、两端不外扩 tangent，改成交点处一个变坡点，
   * 深度加到坡底竖曲线（两侧坡度 ±grade，切线长取此值）不把区间里的路面抬进 CROSSING_CLEARANCE 以内。
   * 下穿用（#262）：平底两端各外扩一个切线长，暗埋段每侧多出几十米。
   */
  readonly vertexTangent?: number;
  readonly constraints: readonly CrossingConstraint[];
  /**
   * 基准线：给了就用它代替两端高程的连线（贴地路段用平顺后的地形）。要求 base(0)、base(length) 分别等于两端高程。
   * 基准线不是直线时，坡线与基准线的交点按数值求。
   */
  readonly base?: (s: number) => number;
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
      /** 上跨和下穿的坡道互相挤住、放不下时标出（这时 extraLength 为 0）。 */
      readonly conflict?: boolean;
    };

interface Line {
  /** z = a + b·s */
  readonly a: number;
  readonly b: number;
}

/** 并成一段以后的约束区间：井底 zc、两端 A、B，ids 是原 constraints 的下标。 */
interface Well {
  zc: number;
  A: number;
  B: number;
  ids: number[];
}

/**
 * 求包络纵断面。变坡点按弧长升序，首尾是笔线两端（高程等于端点高程）；其余是包络折线的拐点，
 * 凹点（包络取小，两条斜线相交的峰）离邻点太近时去掉，保证路段不短于最小长度。
 * 内部统一按"下穿"算：上跨把高程取负。
 */
export function crossingProfile(input: ProfileInput): ProfileResult {
  const kinds = new Set(input.constraints.map((c) => c.kind ?? input.kind));
  if (kinds.size > 1) return mixedProfile(input);
  // 所有约束同一种方向时走原来的单方向算法（结果与逐交点方向功能加入前完全一致）
  const only = [...kinds][0];
  const same = only === undefined || only === input.kind ? input : { ...input, kind: only };
  return same.base === undefined ? straightProfile(same) : terrainProfile(same);
}

/** 约束区间按坡度向两侧展开成井，空隙放不下两个变坡点时并成一段（取较低的一个高程）。 */
function wellsOf(input: ProfileInput, sign: number, g: number): Well[] {
  const wells: Well[] = [];
  const tv = input.vertexTangent;
  const sorted = input.constraints
    .map((c, id) => ({ zc: sign * c.elevation - CROSSING_CLEARANCE, A: c.s - c.half - input.tangent, B: c.s + c.half + input.tangent, ids: [id] }))
    .sort((a, b) => a.A - b.A);
  // 是否并成一段按平底的范围判断：几个交点靠得近时仍是一段平底，V 形只用于单独的一个交点，两侧坡线够长、放得下坡底竖曲线
  for (const w of sorted) {
    const prev = wells[wells.length - 1];
    if (prev && w.A - prev.B < 2 * MIN_POINT_GAP) {
      prev.zc = Math.min(prev.zc, w.zc);
      prev.B = Math.max(prev.B, w.B);
      prev.ids.push(...w.ids);
    } else wells.push({ ...w });
  }
  if (tv === undefined) return wells;
  return wells.map((w) => {
    const c = input.constraints[w.ids[0]!]!;
    if (w.ids.length > 1 || c.half >= tv) return w;
    // V 形：坡底竖曲线坡度差 2g，离变坡点 x 处路面比变坡点高 g·x + g·(T − x)² / (2T)（verticalCurve.ts 的 verticalOffset），
    // 区间端点 x = half 处最高。竖曲线因路段太短被截短时 T 变小，这个值只会更小
    const rise = g * c.half + (g * (tv - c.half) ** 2) / (2 * tv);
    return { zc: Math.min(w.zc, sign * c.elevation - CROSSING_CLEARANCE - rise), A: c.s, B: c.s, ids: w.ids };
  });
}

/** 井的两侧坡线和井底的直线。 */
function wellLines(wells: readonly Well[], g: number): Line[] {
  const lines: Line[] = [];
  for (const w of wells) lines.push({ a: w.zc, b: 0 }, { a: w.zc + g * w.A, b: -g }, { a: w.zc - g * w.B, b: g });
  return lines;
}

/** 直线两两交点（包络的拐点只可能在这些交点和区间端点上）。 */
function lineCrossings(lines: readonly Line[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const p = lines[i]!;
      const q = lines[j]!;
      if (Math.abs(p.b - q.b) < 1e-12) continue;
      out.push((q.a - p.a) / (p.b - q.b));
    }
  }
  return out;
}

/** 包络函数与一条直线在 [0, L] 内变号的点：按 BASE_ROOT_STEP 采样找变号区间，再二分。 */
function lineBaseCrossings(f: (s: number) => number, L: number): number[] {
  const out: number[] = [];
  const n = Math.max(1, Math.ceil(L / BASE_ROOT_STEP));
  let s0 = 0;
  let f0 = f(0);
  for (let k = 1; k <= n; k++) {
    const s1 = (L * k) / n;
    const f1 = f(s1);
    if (f0 < 0 !== f1 < 0) {
      let a = s0;
      let b = s1;
      let fa = f0;
      for (let i = 0; i < 60; i++) {
        const m = (a + b) / 2;
        const fm = f(m);
        if (fa < 0 !== fm < 0) b = m;
        else {
          a = m;
          fa = fm;
        }
      }
      out.push((a + b) / 2);
    }
    s0 = s1;
    f0 = f1;
  }
  return out;
}

/** 升序去重（相差小于 1e-6 的只留一个）。 */
function dedupeSorted(values: readonly number[], L: number): number[] {
  const out: number[] = [];
  for (const x of values.filter((x) => x >= 0 && x <= L).sort((a, b) => a - b)) if (out.length === 0 || x - out[out.length - 1]! > 1e-6) out.push(x);
  return out;
}

/** 去掉共线点。 */
function dropCollinear(pts: ProfilePoint[]): ProfilePoint[] {
  return pts.filter((p, i) => {
    if (i === 0 || i === pts.length - 1) return true;
    const a = pts[i - 1]!;
    const c = pts[i + 1]!;
    const s1 = (p.z - a.z) / (p.s - a.s);
    const s2 = (c.z - p.z) / (c.s - p.s);
    return Math.abs(s1 - s2) > 1e-9;
  });
}

/**
 * 凹点离邻点太近时去掉：折线在凹点处取小，去掉后连线只会更低（下穿），不违反约束。
 */
function dropCloseConcave(pts: ProfilePoint[]): ProfilePoint[] {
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
  return pts;
}

/**
 * 端点回不到端点高程：包络在端点比端点高程更低时，报哪一端、差多少、至少还要延长多少米。
 */
function endpointDeficit(
  pts: readonly ProfilePoint[],
  b0: number,
  b1: number,
  wells: readonly Well[],
  input: ProfileInput,
  g: number,
): Extract<ProfileResult, { ok: false }> | null {
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  const tol = 1e-6;
  for (const [end, p, z] of [
    ['start', first, b0],
    ['end', last, b1],
  ] as const) {
    if (p.z >= z - tol) continue;
    const s = end === 'start' ? 0 : input.length;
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
  return null;
}

/**
 * 端点高程盖回去、去掉太近的凹点，转回绝对高程。atOf 用处理后的点列给出取值函数
 * （直线基准线按折线插值；地形基准线直接用包络，凹点删除只影响切分段）。
 */
function finishProfile(
  pts: ProfilePoint[],
  b0: number,
  b1: number,
  sign: number,
  atOf: (out: readonly ProfilePoint[]) => (s: number) => number,
): Extract<ProfileResult, { ok: true }> {
  const last = pts[pts.length - 1]!;
  pts[0] = { s: 0, z: b0 };
  pts[pts.length - 1] = { s: last.s, z: b1 };
  const out = dropCloseConcave(pts).map((p) => ({ s: p.s, z: sign * p.z }));
  return { ok: true, points: out, at: atOf(out) };
}

/** 基准线是两端连线：包络是各条直线的下包络，拐点全在直线的两两交点和区间端点上。 */
function straightProfile(input: ProfileInput): ProfileResult {
  const sign = input.kind === 'under' ? 1 : -1;
  const L = input.length;
  const g = input.grade;
  const b0 = sign * input.startElevation;
  const b1 = sign * input.endElevation;
  const base: Line = { a: b0, b: (b1 - b0) / L };
  const wells = wellsOf(input, sign, g);
  const envelope = (s: number): number => {
    let z = base.a + base.b * s;
    for (const w of wells) z = Math.min(z, w.zc + g * Math.max(0, w.A - s, s - w.B));
    return z;
  };
  const lines: Line[] = [base, ...wellLines(wells, g)];
  const candidates = [0, L];
  for (const w of wells) candidates.push(w.A, w.B);
  candidates.push(...lineCrossings(lines));
  let pts: ProfilePoint[] = dedupeSorted(candidates, L).map((s) => ({ s, z: envelope(s) }));
  pts = dropCollinear(pts);
  const deficit = endpointDeficit(pts, b0, b1, wells, input, g);
  if (deficit) return deficit;
  return finishProfile(pts, b0, b1, sign, (out) => (s) => {
    for (let i = 0; i + 1 < out.length; i++) {
      const a = out[i]!;
      const c = out[i + 1]!;
      if (s <= c.s) return a.z + ((c.z - a.z) * (s - a.s)) / (c.s - a.s);
    }
    return out[out.length - 1]!.z;
  });
}

/**
 * 基准线是贴地路面（平顺地形）：坡线与基准线的交点按数值求；包络跟着基准线的区间在 planCrossingRoad
 * 里写成贴地路段，这里只给出拐点，拐点之间的基准线形状不展开成折线。
 */
function terrainProfile(input: ProfileInput): ProfileResult {
  const sign = input.kind === 'under' ? 1 : -1;
  const L = input.length;
  const g = input.grade;
  const base = input.base!;
  const b0 = sign * base(0);
  const b1 = sign * base(L);
  const wells = wellsOf(input, sign, g);
  const envelope = (s: number): number => {
    let z = sign * base(s);
    for (const w of wells) z = Math.min(z, w.zc + g * Math.max(0, w.A - s, s - w.B));
    return z;
  };
  const lines = wellLines(wells, g);
  const candidates = [0, L];
  for (const w of wells) candidates.push(w.A, w.B);
  candidates.push(...lineCrossings(lines));
  for (const line of lines) candidates.push(...lineBaseCrossings((s) => line.a + line.b * s - sign * base(s), L));
  let pts: ProfilePoint[] = dedupeSorted(candidates, L).map((s) => ({ s, z: envelope(s) }));
  pts = dropCollinear(pts);
  const deficit = endpointDeficit(pts, b0, b1, wells, input, g);
  if (deficit) return deficit;
  return finishProfile(pts, b0, b1, sign, () => (s) => sign * envelope(s));
}




/** 混合方向（同一笔里既有下穿又有上跨）的井：按实际高程求，下穿的井压在上限、上跨的井顶在下限。 */
interface ActualWell {
  /** 井底/井顶高程（下穿是路面高程减净空，上跨是加净空）。 */
  zc: number;
  A: number;
  B: number;
  ids: number[];
  kind: CrossingKind;
}

function actualWells(input: ProfileInput, kind: CrossingKind, g: number): ActualWell[] {
  const wells: ActualWell[] = [];
  const tv = kind === 'under' ? input.vertexTangent : undefined;
  const sorted = input.constraints
    .map((c, id) => ({ c, id }))
    .filter(({ c }) => (c.kind ?? input.kind) === kind)
    .map(({ c, id }) => ({
      zc: kind === 'under' ? c.elevation - CROSSING_CLEARANCE : c.elevation + CROSSING_CLEARANCE,
      A: c.s - c.half - input.tangent,
      B: c.s + c.half + input.tangent,
      ids: [id],
      kind,
    }))
    .sort((a, b) => a.A - b.A);
  for (const w of sorted) {
    const prev = wells[wells.length - 1];
    if (prev && w.A - prev.B < 2 * MIN_POINT_GAP) {
      // 下穿并成一段取最低，上跨并成一段取最高
      prev.zc = kind === 'under' ? Math.min(prev.zc, w.zc) : Math.max(prev.zc, w.zc);
      prev.B = Math.max(prev.B, w.B);
      prev.ids.push(...w.ids);
    } else wells.push({ ...w });
  }
  if (tv === undefined) return wells;
  return wells.map((w) => {
    const c = input.constraints[w.ids[0]!]!;
    if (w.ids.length > 1 || c.half >= tv) return w;
    const rise = g * c.half + (g * (tv - c.half) ** 2) / (2 * tv);
    return { ...w, zc: w.zc - rise, A: c.s, B: c.s };
  });
}

/** 井的函数：下穿是高出井底两侧坡向井底（取小是约束），上跨是低于井顶两侧坡向井顶（取大是约束）。 */
function wellBound(w: ActualWell, g: number, s: number): number {
  const d = g * Math.max(0, w.A - s, s - w.B);
  return w.kind === 'under' ? w.zc + d : w.zc - d;
}

/** 井的三条直线（上下界函数在各段的取值线），供求拐点用。 */
function boundLines(wells: readonly ActualWell[], g: number): Line[] {
  const out: Line[] = [];
  for (const w of wells) {
    if (w.kind === 'under') out.push({ a: w.zc + g * w.A, b: -g }, { a: w.zc, b: 0 }, { a: w.zc - g * w.B, b: g });
    else out.push({ a: w.zc - g * w.A, b: g }, { a: w.zc, b: 0 }, { a: w.zc + g * w.B, b: -g });
  }
  return out;
}

/**
 * 既有下穿又有上跨：上跨处取较低界（不超过它）、下穿处取较高界（不低于它），
 * 默认沿基准线走，上下界打架时报冲突，端点跟不上时报哪一端差多少。
 */
function mixedProfile(input: ProfileInput): ProfileResult {
  const L = input.length;
  const g = input.grade;
  const straight = input.base === undefined;
  const baseAt = input.base ?? ((s: number) => input.startElevation + ((input.endElevation - input.startElevation) * s) / L);
  const under = actualWells(input, 'under', g);
  const over = actualWells(input, 'over', g);
  const upper = (s: number): number => {
    let z = Infinity;
    for (const w of under) z = Math.min(z, wellBound(w, g, s));
    return z;
  };
  const lower = (s: number): number => {
    let z = -Infinity;
    for (const w of over) z = Math.max(z, wellBound(w, g, s));
    return z;
  };
  const at = (s: number): number => Math.max(lower(s), Math.min(baseAt(s), upper(s)));

  const bound = boundLines(under, g).concat(boundLines(over, g));
  const baseLine: Line | null = straight ? { a: input.startElevation, b: (input.endElevation - input.startElevation) / L } : null;
  const lines = baseLine ? [baseLine, ...bound] : bound;
  const candidates = [0, L];
  for (const w of under) candidates.push(w.A, w.B);
  for (const w of over) candidates.push(w.A, w.B);
  candidates.push(...lineCrossings(lines));
  if (!straight) for (const line of bound) candidates.push(...lineBaseCrossings((s) => line.a + line.b * s - baseAt(s), L));
  const sorted = dedupeSorted(candidates, L);
  // 上下界打架：找最严重的一处报冲突
  let conflict: { s: number; gap: number } | null = null;
  for (const s of sorted) {
    const span = upper(s) - lower(s);
    const gap = -span;
    if (gap > 1e-6 && (!conflict || gap > conflict.gap)) conflict = { s, gap };
  }
  if (conflict) {
    const near = [...input.constraints.keys()].sort(
      (a, b) => Math.abs(input.constraints[a]!.s - conflict!.s) - Math.abs(input.constraints[b]!.s - conflict!.s),
    )[0]!;
    return { ok: false, end: conflict.s < L / 2 ? 'start' : 'end', constraint: near, deficit: conflict.gap, extraLength: 0, conflict: true };
  }
  const pts = dropCollinear(sorted.map((s) => ({ s, z: at(s) })));
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  const tol = 1e-6;
  for (const [end, p, z] of [
    ['start', first, input.startElevation],
    ['end', last, input.endElevation],
  ] as const) {
    if (Math.abs(p.z - z) <= tol) continue;
    const s = end === 'start' ? 0 : L;
    const near = [...input.constraints.keys()].sort(
      (a, b) => Math.abs(input.constraints[a]!.s - s) - Math.abs(input.constraints[b]!.s - s),
    )[0]!;
    const deficit = Math.abs(p.z - z);
    return { ok: false, end, constraint: near, deficit, extraLength: deficit / g };
  }
  pts[0] = { s: 0, z: input.startElevation };
  pts[pts.length - 1] = { s: last.s, z: input.endElevation };
  // 上下界刚好在基准线附近相接时会切出相隔不到 MIN_POINT_GAP 的两个拐点，去掉一个仍守约束的点，避免切出过短路段
  const lineAt = (list: readonly ProfilePoint[], s: number): number => {
    for (let i = 0; i + 1 < list.length; i++) {
      const a = list[i]!;
      const c = list[i + 1]!;
      if (s <= c.s) return a.z + ((c.z - a.z) * (s - a.s)) / (c.s - a.s);
    }
    return list[list.length - 1]!.z;
  };
  const feasible = (list: readonly ProfilePoint[]): boolean =>
    sorted.every((s) => {
      const z = lineAt(list, s);
      return z <= upper(s) + 1e-6 && z >= lower(s) - 1e-6;
    });
  let clean = pts;
  for (let again = true; again; ) {
    again = false;
    for (let i = 1; i < clean.length - 1; i++) {
      if (clean[i]!.s - clean[i - 1]!.s >= MIN_POINT_GAP && clean[i + 1]!.s - clean[i]!.s >= MIN_POINT_GAP) continue;
      const trial = clean.filter((_, k) => k !== i);
      if (!feasible(trial)) continue;
      clean = trial;
      again = true;
      break;
    }
  }
  const out = dropCollinear(clean);
  if (straight) {
    return {
      ok: true,
      points: out,
      at: (s) => {
        for (let i = 0; i + 1 < out.length; i++) {
          const a = out[i]!;
          const c = out[i + 1]!;
          if (s <= c.s) return a.z + ((c.z - a.z) * (s - a.s)) / (c.s - a.s);
        }
        return out[out.length - 1]!.z;
      },
    };
  }
  return { ok: true, points: out, at };
}
