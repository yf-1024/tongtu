import { describe, expect, it } from 'vitest';
import { LABEL_GAP_PX, chooseLabelAnchor, labelRect } from './labelPlacement';

const SCREEN = { left: 0, top: 0, right: 1200, bottom: 800 };
/** 光标在 (600, 400)，浮动标签在右下方 180 × 130。 */
const FLOAT = { left: 600, top: 400, right: 618 + 180, bottom: 418 + 130 };
const W = 150;
const H = 20;

/** 竖直引导线 x = 600 上，y 从 0 到 800 每 10 像素一个点。 */
const vertical = Array.from({ length: 81 }, (_, i) => ({ x: 600, y: i * 10 }));

describe('引导线说明的摆放', () => {
  it('文字水平居中，在锚点上方', () => {
    expect(labelRect({ x: 100, y: 100 }, W, H)).toEqual({ left: 25, top: 74, right: 175, bottom: 94 });
  });

  it('首选位置没有被盖住时不动', () => {
    const p = { x: 600, y: 300 };
    expect(chooseLabelAnchor(p, vertical, W, H, [FLOAT], SCREEN)).toBe(p);
  });

  it('首选位置落在浮动标签里：沿线挪到最近的不被盖住的位置', () => {
    const p = { x: 600, y: 500 };
    const q = chooseLabelAnchor(p, vertical, W, H, [FLOAT], SCREEN);
    expect(q.x).toBe(600);
    const r = labelRect(q, W, H);
    // 落在浮动标签下方（比挪到光标上方近）
    expect(r.top).toBeGreaterThanOrEqual(FLOAT.bottom + LABEL_GAP_PX);
    expect(q.y).toBe(580);
  });

  it('线上找不到合适位置时仍用首选位置', () => {
    const p = { x: 600, y: 500 };
    const short = [
      { x: 600, y: 450 },
      { x: 600, y: 520 },
    ];
    expect(chooseLabelAnchor(p, short, W, H, [FLOAT], SCREEN)).toBe(p);
  });

  it('不挪到画面以外', () => {
    const p = { x: 600, y: 500 };
    const q = chooseLabelAnchor(p, vertical, W, H, [FLOAT], { ...SCREEN, bottom: 570 });
    expect(labelRect(q, W, H).bottom).toBeLessThanOrEqual(570);
    expect(labelRect(q, W, H).bottom).toBeLessThanOrEqual(FLOAT.top - LABEL_GAP_PX);
  });

  it('也避开先放好的另一条说明', () => {
    const first = labelRect({ x: 600, y: 300 }, W, H);
    const q = chooseLabelAnchor({ x: 600, y: 300 }, vertical, W, H, [FLOAT, first], SCREEN);
    expect(q.y === 300).toBe(false);
  });
});
