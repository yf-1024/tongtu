import type { SegmentId } from '../core/network/types';

// 点选编辑的选中状态转移（纯函数）：整条路（路链）和单段两级，Shift 多选。

export type SelectionLevel = 'road' | 'segment';

export interface EditSelection {
  /** road：每个 seed 代表它所在的整条路；segment：每个 seed 就是一段。 */
  readonly level: SelectionLevel;
  /** 选中项，至少一个；最后点的在最前。 */
  readonly seeds: readonly SegmentId[];
}

/** 路段 id 所在的整条路（路链）的全部路段。 */
export type ChainOf = (id: SegmentId) => readonly SegmentId[];

/** 选中项覆盖的路段，不重复，按选中项顺序、每条路沿路链方向。 */
export function selectedSegments(sel: EditSelection, chainOf: ChainOf): SegmentId[] {
  const out: SegmentId[] = [];
  for (const seed of sel.seeds) {
    for (const id of sel.level === 'road' ? chainOf(seed) : [seed]) if (!out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * 左键点中路段 picked 后的选中：
 * 没选中时选整条路；只选了一条路或一段时，再点同一条路里的段缩到那一段，点别处选那里的整条路；
 * Shift 点已选的减掉、没选的加上（保持当前级别）；多选时不带 Shift 点就重新选。
 */
export function clickSelection(sel: EditSelection | null, picked: SegmentId, shift: boolean, chainOf: ChainOf): EditSelection {
  if (!sel) return { level: 'road', seeds: [picked] };
  if (shift) {
    if (selectedSegments(sel, chainOf).includes(picked)) {
      const seeds = sel.seeds.filter((s) => !(sel.level === 'road' ? chainOf(s) : [s]).includes(picked));
      // 减到空：留下点中的整条路，免得 Shift 点一下什么都没了
      return seeds.length > 0 ? { level: sel.level, seeds } : { level: 'road', seeds: [picked] };
    }
    return { level: sel.level, seeds: [picked, ...sel.seeds] };
  }
  if (sel.seeds.length === 1 && chainOf(sel.seeds[0]!).includes(picked)) return { level: 'segment', seeds: [picked] };
  return { level: 'road', seeds: [picked] };
}

/** 右键 / Esc 退回一级：单段回到它所在的整条路，其余取消选中（null）。 */
export function selectionAfterCancel(sel: EditSelection): EditSelection | null {
  return sel.level === 'segment' && sel.seeds.length === 1 ? { level: 'road', seeds: sel.seeds } : null;
}
