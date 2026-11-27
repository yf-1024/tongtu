import type { Bounds } from '../math/curve';

// 均匀网格空间索引：每个对象按包围盒登记到覆盖的所有格子里。
// 地图只有 8 km 见方，均匀网格足够，而且实现简单、结果确定。

const OFFSET = 32768;

function key(ix: number, iy: number): number {
  return (ix + OFFSET) * 65536 + (iy + OFFSET);
}

export class SpatialGrid {
  private readonly cells = new Map<number, Set<number>>();
  private readonly itemCells = new Map<number, number[]>();

  constructor(private readonly cellSize = 64) {}

  insert(id: number, b: Bounds): void {
    this.remove(id);
    const keys: number[] = [];
    const x0 = Math.floor(b.minX / this.cellSize);
    const x1 = Math.floor(b.maxX / this.cellSize);
    const y0 = Math.floor(b.minY / this.cellSize);
    const y1 = Math.floor(b.maxY / this.cellSize);
    for (let ix = x0; ix <= x1; ix++) {
      for (let iy = y0; iy <= y1; iy++) {
        const k = key(ix, iy);
        let cell = this.cells.get(k);
        if (!cell) {
          cell = new Set();
          this.cells.set(k, cell);
        }
        cell.add(id);
        keys.push(k);
      }
    }
    this.itemCells.set(id, keys);
  }

  remove(id: number): void {
    const keys = this.itemCells.get(id);
    if (!keys) return;
    for (const k of keys) {
      const cell = this.cells.get(k);
      if (!cell) continue;
      cell.delete(id);
      if (cell.size === 0) this.cells.delete(k);
    }
    this.itemCells.delete(id);
  }

  /** 包围盒与 b 所在格子有交集的对象 id（升序、去重）。是候选集，调用方需要再精确判断。 */
  query(b: Bounds): number[] {
    const found = new Set<number>();
    const x0 = Math.floor(b.minX / this.cellSize);
    const x1 = Math.floor(b.maxX / this.cellSize);
    const y0 = Math.floor(b.minY / this.cellSize);
    const y1 = Math.floor(b.maxY / this.cellSize);
    for (let ix = x0; ix <= x1; ix++) {
      for (let iy = y0; iy <= y1; iy++) {
        const cell = this.cells.get(key(ix, iy));
        if (cell) for (const id of cell) found.add(id);
      }
    }
    return [...found].sort((a, b2) => a - b2);
  }

  clear(): void {
    this.cells.clear();
    this.itemCells.clear();
  }
}
