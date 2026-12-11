import { describe, expect, it } from 'vitest';
import { ITEM_H, radialRing } from './radialLayout';

/** 每个按钮相对圆心的矩形。 */
function boxes(count: number, centerW: number, centerH: number, viewW: number, viewH: number) {
  const { itemW, radius } = radialRing(count, centerW, centerH, viewW, viewH);
  return Array.from({ length: count }, (_, i) => {
    const a = (i / count) * 2 * Math.PI - Math.PI / 2;
    const x = Math.cos(a) * radius;
    const y = Math.sin(a) * radius;
    return { l: x - itemW / 2, r: x + itemW / 2, t: y - ITEM_H / 2, b: y + ITEM_H / 2 };
  });
}

const VIEWS = [
  [1440, 900],
  [375, 812],
] as const;
const CENTERS = [
  [96, 60],
  [200, 88],
  [232, 80],
] as const;

describe('编辑圆盘排布', () => {
  // #549：分组多时下方按钮重叠、窄窗口下按钮出屏
  it('11～16 个分组在桌面和 375 宽窗口下按钮互不重叠、不出屏', () => {
    for (const [viewW, viewH] of VIEWS) {
      for (const [centerW, centerH] of CENTERS) {
        for (let count = 11; count <= 16; count++) {
          const list = boxes(count, centerW, centerH, viewW, viewH);
          for (let i = 0; i < list.length; i++) {
            const a = list[i]!;
            expect(a.l).toBeGreaterThanOrEqual(-viewW / 2 - 0.01);
            expect(a.r).toBeLessThanOrEqual(viewW / 2 + 0.01);
            expect(a.t).toBeGreaterThanOrEqual(-viewH / 2 - 0.01);
            expect(a.b).toBeLessThanOrEqual(viewH / 2 + 0.01);
            for (let j = i + 1; j < list.length; j++) {
              const b = list[j]!;
              const overlap = Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0.01 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0.01;
              expect(overlap, `${viewW}×${viewH} 中心 ${centerW}×${centerH} ${count} 个分组：第 ${i}、${j} 个按钮重叠`).toBe(false);
            }
          }
        }
      }
    }
  });
});
