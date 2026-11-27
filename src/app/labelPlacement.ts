// 引导线说明文字在屏幕上的摆放：不落进光标和浮动标签占据的范围。纯函数，坐标都是页面 CSS 像素。

export interface ScreenPoint {
  readonly x: number;
  readonly y: number;
}

export interface ScreenRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** 说明文字与要避开的范围之间至少留出的间隙。 */
export const LABEL_GAP_PX = 6;

/**
 * 锚点为 (x, y)、宽 w 高 h 的说明文字占据的范围：水平居中，文字下边缘在锚点上方 0.3 个文字高度处。
 * 与 WorldLabels 的 CSS 变换 translate(-50%, -130%) 一致。
 */
export function labelRect(p: ScreenPoint, w: number, h: number): ScreenRect {
  return { left: p.x - w / 2, top: p.y - 1.3 * h, right: p.x + w / 2, bottom: p.y - 0.3 * h };
}

function overlaps(a: ScreenRect, b: ScreenRect, gap: number): boolean {
  return a.left < b.right + gap && b.left < a.right + gap && a.top < b.bottom + gap && b.top < a.bottom + gap;
}

function inside(a: ScreenRect, b: ScreenRect): boolean {
  return a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom;
}

/**
 * 选说明文字的锚点：preferred 处的文字不与 avoid 中任何范围相交时就用它；
 * 否则在 candidates（沿引导线取的点）里找文字不与 avoid 相交、且整个落在 bounds 里的、离 preferred 最近的点。
 * 一个都没有时仍用 preferred。
 */
export function chooseLabelAnchor(
  preferred: ScreenPoint,
  candidates: readonly ScreenPoint[],
  w: number,
  h: number,
  avoid: readonly ScreenRect[],
  bounds: ScreenRect,
): ScreenPoint {
  const free = (p: ScreenPoint) => {
    const r = labelRect(p, w, h);
    return avoid.every((a) => !overlaps(r, a, LABEL_GAP_PX));
  };
  if (free(preferred)) return preferred;
  let best: ScreenPoint | null = null;
  let bestD = Infinity;
  for (const c of candidates) {
    const d = Math.hypot(c.x - preferred.x, c.y - preferred.y);
    if (d >= bestD || !inside(labelRect(c, w, h), bounds) || !free(c)) continue;
    best = c;
    bestD = d;
  }
  return best ?? preferred;
}
