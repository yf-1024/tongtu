import { overlapArea } from '../math/polygon';
import { CROSSWALK_NARROW_WIDTH } from './constants';
import type { Shape } from './crossingShape';

// 横道带相交时逐级让（docs/modules/junction-markings.md"相交时逐级让"）。

/** 两条横道带的重叠面积超过它才算相交（只在边界上接触不算）。 */
const OVERLAP_AREA = 1e-3;

/**
 * 横道带相交时逐级让：level 1 人行横道收窄到 3 m，2 去掉人行横道。每一级里，每对相交的臂中
 * 还能做这一级的、道路等级较低的让（等级相同时两条都让，同一条路的几条臂结果对称）；这一级没有可让的了才到下一级。
 * shapes、widths（每条臂的人行横道宽度，0 为不画）原地修改，reshape(i) 按 widths[i] 重算 shapes[i]。
 */
export function resolveConflicts(
  shapes: (Shape | null)[],
  widths: number[],
  rank: (i: number) => number,
  reshape: (i: number) => Shape | null,
): void {
  const can = (i: number, level: number) => (level === 1 ? widths[i]! > CROSSWALK_NARROW_WIDTH : widths[i]! > 0);
  const apply = (i: number, level: number) => {
    widths[i] = level === 1 ? CROSSWALK_NARROW_WIDTH : 0;
    shapes[i] = reshape(i);
  };
  const overlapMemo = new WeakMap<Shape, WeakMap<Shape, boolean>>();
  const overlaps = (a: Shape, b: Shape) => {
    let m = overlapMemo.get(a);
    if (!m) overlapMemo.set(a, (m = new WeakMap()));
    let r = m.get(b);
    if (r === undefined) m.set(b, (r = overlapArea(a.outline, b.outline) > OVERLAP_AREA));
    return r;
  };
  const full = [...widths];
  yieldAll(shapes, rank, can, apply, overlaps);
  // 回补：先收窄、后去掉别的臂的人行横道，去掉以后原来的宽度可能又放得下。按道路等级从高到低，同一等级的臂一起
  // 恢复原宽度（结果对称），恢复后有相交就退回
  const narrowed = widths.map((w, i) => (w === CROSSWALK_NARROW_WIDTH && full[i]! > w ? i : -1)).filter((i) => i >= 0);
  const ranks = [...new Set(narrowed.map(rank))].sort((a, b) => b - a);
  for (const r of ranks) {
    const group = narrowed.filter((i) => rank(i) === r);
    const before = group.map((i) => shapes[i]!);
    for (const i of group) {
      widths[i] = full[i]!;
      shapes[i] = reshape(i);
    }
    if (conflicts(shapes, overlaps).some((p) => group.includes(p[0]) || group.includes(p[1]))) {
      group.forEach((i, k) => {
        widths[i] = CROSSWALK_NARROW_WIDTH;
        shapes[i] = before[k]!;
      });
    }
  }
}

function yieldAll(
  shapes: (Shape | null)[],
  rank: (i: number) => number,
  can: (i: number, level: number) => boolean,
  apply: (i: number, level: number) => void,
  overlaps: (a: Shape, b: Shape) => boolean,
): void {
  for (let level = 1; level <= 2; level++) {
    for (;;) {
      const pairs = conflicts(shapes, overlaps);
      if (pairs.length === 0) return;
      const yielders = new Set<number>();
      for (const pair of pairs) {
        // 近边接不到路缘只有去掉人行横道才解决，收窄没用
        if (pair[2] === 'near' && level < 2) continue;
        const able = [...new Set([pair[0], pair[1]])].filter((i) => can(i, level));
        if (able.length === 0) continue;
        const low = Math.min(...able.map(rank));
        for (const i of able) if (rank(i) === low) yielders.add(i);
      }
      if (yielders.size === 0) break;
      for (const i of yielders) apply(i, level);
    }
  }
}

/** 一处相交：两条臂的序号（自身放不下时两个相同）；'near' 表示截断后人行横道近边接不到路缘。 */
type Conflict = [number, number] | [number, number, 'near'];

/**
 * 按转角分界线截断以后仍然放不下的情况：截断后的横道带互相重叠（臂的序号对）；横道带伸进不相邻的臂的路口、
 * 在某个深度上不在车行道里、人行横道近边接不到路缘，都是这条臂自己放不下。
 */
function conflicts(shapes: readonly (Shape | null)[], overlaps: (a: Shape, b: Shape) => boolean): Conflict[] {
  const out: Conflict[] = [];
  for (let i = 0; i < shapes.length; i++) {
    const s = shapes[i];
    if (!s) continue;
    if (s.invalid) out.push([i, i]);
    // 伸进不相邻的臂的路口、截断后近边接不到路缘：都是这条臂自己放不下，由它自己让
    else if (s.spill !== null) out.push([i, i]);
    else if (s.blocked !== null) out.push([i, i, 'near']);
  }
  for (let i = 0; i < shapes.length; i++) {
    for (let j = i + 1; j < shapes.length; j++) {
      const a = shapes[i];
      const b = shapes[j];
      if (a && b && !a.invalid && !b.invalid && overlaps(a, b)) out.push([i, j]);
    }
  }
  return out;
}
