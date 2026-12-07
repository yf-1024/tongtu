import { isMotorUse } from './crossSections';
import type { ApproachWidening, CrossSectionElement, WideningMethod } from './types';

// 进口道展宽的做法和端部布置（docs/modules/approach-widening.md）。
// 规格：CJJ 152-2010 第 4.2.9 条（进口车道宜 3.25 m、困难 3.0 m）、第 4.2.11 条（压缩后的中央分隔带 ≥ 2 m）、
// 第 4.2.14 条（条件受限时出口道可减少一条）、第 4.2.15 条（出口车道受限时 ≥ 3.25 m）。

/** 压缩中央分隔带、中线偏移时进口车道的最小宽度（第 4.2.9 条"宜为 3.25 m"）。 */
export const APPROACH_LANE_MIN = 3.25;
/** 缩窄进口车道时的最小宽度（第 4.2.9 条"困难情况下最小宽度可取 3.0 m"）。 */
export const APPROACH_LANE_HARD_MIN = 3.0;
/** 中线偏移后出口车道的最小宽度（第 4.2.15 条，条件受限的改建交叉口）。 */
export const EXIT_LANE_MIN = 3.25;
/** 压缩后中央分隔带的最小宽度（第 4.2.11 条第 2 款，新建交叉口），含两侧路缘带。 */
export const MEDIAN_MIN = 2.0;

const EPS = 1e-9;

export type { WideningMethod };

export const WIDENING_METHOD_NAMES: Readonly<Record<WideningMethod, string>> = {
  median: '压缩中央分隔带',
  shift: '中线偏移',
  narrow: '缩窄进口车道',
};

/** 一端的进口道布置。 */
export interface WideningLayout {
  readonly method: WideningMethod;
  /** 新车道宽；常规布置时进口车道都与它同宽，给定了固定宽度时原有车道不变。 */
  readonly laneWidth: number;
  /** 进口道满宽处每个元素的宽度，与输入的元素一一对应；新车道是 laneWidth，减掉的出口车道是 0。 */
  readonly widths: readonly number[];
  /** 出口道（这一端驶离路口的机动车道）展宽前、后的条数。 */
  readonly exitBefore: number;
  readonly exitAfter: number;
  /** 减掉的出口车道在输入元素里的序号（中线偏移时靠中线的一条）；没有为 -1。 */
  readonly droppedExit: number;
  /** 压缩后中央分隔带的宽度（米）；不是压缩中央分隔带时为 null。 */
  readonly medianWidth: number | null;
}

export type WideningChoice = { readonly ok: true; readonly layout: WideningLayout } | { readonly ok: false; readonly reasons: readonly string[] };

/** 新车道、出口道展宽的固定宽度：只压中分带，原有车道宽不变（主路下穿处按槽宽加的车道）。 */
export interface FixedLaneWidths {
  readonly newLane: number;
  readonly exitLane: number;
}

/** 从展宽设置取固定宽度；没有 `newLaneWidth` 时按常规布置（undefined）。 */
export function fixedLaneWidths(w: Pick<ApproachWidening, 'newLaneWidth' | 'exitLaneWidth'>): FixedLaneWidths | undefined {
  if (w.newLaneWidth === undefined) return undefined;
  return { newLane: w.newLaneWidth, exitLane: w.exitLaneWidth ?? w.newLaneWidth };
}

const fmt = (x: number): string => String(Math.round(x * 100) / 100);

/**
 * 按"终点一端"的方向算布置：elements 是路段中段的元素（从左到右，宽度为 0 的元素当作不存在），
 * newLanes 是新车道（宽度为 0 的 forward 机动车道）在 elements 里的序号，连在一起紧挨在最左一条 forward 机动车道左侧；
 * exitLanes 是出口道展宽的车道（宽度为 0 的 backward 机动车道），连在一起紧挨在最右一条 backward 机动车道右侧。
 * 起点一端由调用方把元素镜像（mirroredElements）后调用，结果再倒过来。
 * 三种做法按顺序取第一种放得下的；都放不下时给出每种的原因。新车道多于一条或有出口道展宽时只能压缩中央分隔带。
 * method 指定做法（玩家选的）时只试这一种，放不下给出这一种的原因。
 * fixed 给定时压中分带只给新车道、出口道这个宽度，原有车道宽不变（主路下穿处，issue #290）。
 */
export function chooseWidening(elements: readonly CrossSectionElement[], newLanes: readonly number[], method?: WideningMethod, exitLanes: readonly number[] = [], fixed?: FixedLaneWidths): WideningChoice {
  const want = (m: WideningMethod) => method === undefined || method === m;
  const widths = elements.map((e) => e.width);
  const added = new Set([...newLanes, ...exitLanes]);
  const newLane = newLanes[0]!;
  const k = newLanes.length;
  const isMotor = (i: number, dir: 'forward' | 'backward') => {
    const e = elements[i]!;
    return !added.has(i) && e.kind === 'lane' && isMotorUse(e.use) && e.direction === dir && e.width > EPS;
  };
  const inbound: number[] = [];
  const exits: number[] = [];
  elements.forEach((_, i) => {
    if (isMotor(i, 'forward')) inbound.push(i);
    if (isMotor(i, 'backward')) exits.push(i);
  });
  const n = inbound.length;
  if (n === 0) return { ok: false, reasons: ['这一端没有驶入路口的机动车道'] };
  let W = 0;
  for (const i of inbound) W += widths[i]!;
  const roadLane = W / n;
  // 出口车道与新车道之间的元素：中央分隔带或中心线（没有元素）
  const lastExit = exits.length > 0 ? exits[exits.length - 1]! : -1;
  const center: number[] = [];
  if (lastExit >= 0) for (let i = lastExit + 1; i < newLane; i++) if (widths[i]! > EPS && !added.has(i)) center.push(i);

  const reasons: string[] = [];
  const withInbound = (w: number, base: number[]): number[] => {
    const out = [...base];
    for (const i of newLanes) out[i] = w;
    for (const i of inbound) out[i] = w;
    return out;
  };
  // 出口道展宽的车道取出口车道的平均宽度
  let X = 0;
  for (const i of exits) X += widths[i]!;
  const exitWidth = exits.length > 0 ? X / exits.length : 0;
  const e = exitLanes.length;
  if (e > 0 && exits.length === 0) return { ok: false, reasons: ['单行道没有出口道，不能出口道展宽'] };
  const onlyMedian = k > 1 || e > 0;

  // 压缩中央分隔带：只压实体部分（绿化带、护栏），路缘带不动
  const solid = center.filter((i) => {
    const e = elements[i]!;
    return e.kind === 'median' && e.style !== 'paint';
  });
  if (!want('median')) {
    // 玩家指定了别的做法
  } else if (lastExit < 0 || solid.length === 0) {
    reasons.push('没有中央分隔带');
  } else if (fixed) {
    // 下穿处加车道：新车道取给定宽度，原有车道不压窄
    let M = 0;
    for (const i of center) M += widths[i]!;
    const need = k * fixed.newLane + e * fixed.exitLane;
    if (M <= MEDIAN_MIN + EPS) {
      reasons.push(`中央分隔带只有 ${fmt(M)} m，压缩后不能小于 ${fmt(MEDIAN_MIN)} m`);
    } else if (M - need < MEDIAN_MIN - EPS) {
      reasons.push(`中央分隔带压到 ${fmt(MEDIAN_MIN)} m 后放不下新增车道（要 ${fmt(need)} m，只有 ${fmt(M - MEDIAN_MIN)} m）`);
    } else {
      const out = [...widths];
      for (const i of newLanes) out[i] = fixed.newLane;
      for (const i of exitLanes) out[i] = fixed.exitLane;
      let solidTotal = 0;
      for (const i of solid) solidTotal += widths[i]!;
      for (const i of solid) out[i] = widths[i]! - (need * widths[i]!) / solidTotal;
      return {
        ok: true,
        layout: { method: 'median', laneWidth: fixed.newLane, widths: out, exitBefore: exits.length, exitAfter: exits.length, droppedExit: -1, medianWidth: M - need },
      };
    }
  } else {
    let M = 0;
    for (const i of center) M += widths[i]!;
    const w = Math.min(roadLane, (W + M - MEDIAN_MIN - e * exitWidth) / (n + k));
    if (M <= MEDIAN_MIN + EPS) {
      reasons.push(`中央分隔带只有 ${fmt(M)} m，压缩后不能小于 ${fmt(MEDIAN_MIN)} m`);
    } else if (w < APPROACH_LANE_MIN - EPS) {
      reasons.push(`中央分隔带压到 ${fmt(MEDIAN_MIN)} m 后进口车道每条只有 ${fmt(w)} m，低于 ${fmt(APPROACH_LANE_MIN)} m`);
    } else {
      const need = (n + k) * w - W + e * exitWidth;
      let solidTotal = 0;
      for (const i of solid) solidTotal += widths[i]!;
      const out = withInbound(w, widths);
      for (const i of exitLanes) out[i] = exitWidth;
      for (const i of solid) out[i] = widths[i]! - (need * widths[i]!) / solidTotal;
      return {
        ok: true,
        layout: { method: 'median', laneWidth: w, widths: out, exitBefore: exits.length, exitAfter: exits.length, droppedExit: -1, medianWidth: M - need },
      };
    }
  }

  // 中线偏移：从对向出口道让出宽度，中央分隔带或中心线整体平移
  const m = exits.length;
  const median = '多条新车道和出口道展宽只能压缩中央分隔带';
  if (!want('shift')) {
    // 玩家指定了别的做法
  } else if (onlyMedian) {
    reasons.push(median);
  } else if (m === 0) {
    reasons.push('单行道没有对向车道，不能中线偏移');
  } else {
    const T = X + W;
    const tryKeep = (keep: number): number => Math.min(roadLane, (T - keep * EXIT_LANE_MIN) / (n + 1));
    let keep = m;
    let w = tryKeep(m);
    if (w < APPROACH_LANE_MIN - EPS && m >= 2) {
      keep = m - 1;
      w = tryKeep(keep);
    }
    if (w >= APPROACH_LANE_MIN - EPS) {
      const x = (T - (n + 1) * w) / keep;
      const out = withInbound(w, widths);
      // 减掉的是靠中线的一条（终点一端的出口车道是 backward，从左到右排，最右一条靠中线）
      const dropped = keep < m ? lastExit : -1;
      for (const i of exits) out[i] = i === dropped ? 0 : x;
      return { ok: true, layout: { method: 'shift', laneWidth: w, widths: out, exitBefore: m, exitAfter: keep, droppedExit: dropped, medianWidth: null } };
    }
    reasons.push(
      m === 1
        ? `出口道只有 1 条车道，缩到 ${fmt(EXIT_LANE_MIN)} m 后进口车道每条只有 ${fmt(w)} m，低于 ${fmt(APPROACH_LANE_MIN)} m`
        : `出口道减少一条后进口车道每条只有 ${fmt(w)} m，低于 ${fmt(APPROACH_LANE_MIN)} m`,
    );
  }

  // 缩窄进口车道：只在原来的进口车道宽度里多分一条
  if (!want('narrow')) return { ok: false, reasons };
  if (onlyMedian) {
    if (!reasons.includes(median)) reasons.push(median);
    return { ok: false, reasons };
  }
  const w = W / (n + 1);
  if (w >= APPROACH_LANE_HARD_MIN - EPS) {
    return { ok: true, layout: { method: 'narrow', laneWidth: w, widths: withInbound(w, widths), exitBefore: m, exitAfter: m, droppedExit: -1, medianWidth: null } };
  }
  reasons.push(`缩窄后进口车道每条只有 ${fmt(w)} m，低于 ${fmt(APPROACH_LANE_HARD_MIN)} m`);
  return { ok: false, reasons };
}
