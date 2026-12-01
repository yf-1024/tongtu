import { describe, expect, it } from 'vitest';
import { type EditSelection, clickSelection, selectedSegments, selectionAfterCancel } from './roadSelection';

// 路 A = 段 1、2、3；路 B = 段 4。
const chains: Record<number, readonly number[]> = { 1: [1, 2, 3], 2: [1, 2, 3], 3: [1, 2, 3], 4: [4] };
const chainOf = (id: number) => chains[id]!;

describe('点选编辑的选中转移', () => {
  it('没选时点一段，选中整条路', () => {
    expect(clickSelection(null, 2, false, chainOf)).toEqual({ level: 'road', seeds: [2] });
    expect(selectedSegments({ level: 'road', seeds: [2] }, chainOf)).toEqual([1, 2, 3]);
  });

  it('再点同一条路里的段缩到那一段，再点同一条路的别的段选那一段，点别的路选那条路', () => {
    const road: EditSelection = { level: 'road', seeds: [2] };
    const seg = clickSelection(road, 2, false, chainOf);
    expect(seg).toEqual({ level: 'segment', seeds: [2] });
    expect(clickSelection(seg, 3, false, chainOf)).toEqual({ level: 'segment', seeds: [3] });
    expect(clickSelection(seg, 4, false, chainOf)).toEqual({ level: 'road', seeds: [4] });
  });

  it('Shift 点没选的路加进来，点已选的路减掉；减到空时保留点中的整条路', () => {
    const one: EditSelection = { level: 'road', seeds: [1] };
    const two = clickSelection(one, 4, true, chainOf);
    expect(two).toEqual({ level: 'road', seeds: [4, 1] });
    expect(selectedSegments(two, chainOf)).toEqual([4, 1, 2, 3]);
    expect(clickSelection(two, 2, true, chainOf)).toEqual({ level: 'road', seeds: [4] });
    expect(clickSelection(one, 3, true, chainOf)).toEqual({ level: 'road', seeds: [3] });
  });

  it('多选后不带 Shift 点，重新选整条路', () => {
    expect(clickSelection({ level: 'road', seeds: [4, 1] }, 1, false, chainOf)).toEqual({ level: 'road', seeds: [1] });
  });

  it('右键 / Esc：一段回整条路，整条路和多选取消', () => {
    expect(selectionAfterCancel({ level: 'segment', seeds: [2] })).toEqual({ level: 'road', seeds: [2] });
    expect(selectionAfterCancel({ level: 'road', seeds: [2] })).toBeNull();
    expect(selectionAfterCancel({ level: 'road', seeds: [4, 1] })).toBeNull();
  });
});
