/** 圆盘按钮的宽、高（像素）；窄窗口排不下时换成窄按钮。中心块的宽高也由调用方按这里给的尺寸下发。 */
const ITEM_W = 68;
const ITEM_COMPACT_W = 58;
export const ITEM_H = 28;
/** 按钮圈离屏幕边的距离：至少这么多，宽窗口放宽到 46。 */
export const EDGE = 4;
export const EDGE_MAX = 46;

/**
 * 圆盘一圈按钮的半径（像素）。相邻两个按钮在圆的上、下两侧主要靠左右错开，在左右两侧靠上下错开：
 * 每对按钮沿圆周的距离（弦）要够横向让开按钮宽或纵向让开按钮高，所有相邻对里要求最大的一对决定弦长。
 * 半径还要让开中心那块（中心有幅选择、写原因时更宽更高）。分组越多弦越短，半径按分组数算。
 */
function ringRadius(count: number, itemW: number, centerW: number, centerH: number): number {
  const step = (Math.PI * 2) / count;
  let minChord = 0;
  for (let i = 0; i < count; i++) {
    const mid = -Math.PI / 2 + (i + 0.5) * step;
    minChord = Math.max(minChord, Math.min(itemW / Math.abs(Math.sin(mid)), ITEM_H / Math.abs(Math.cos(mid))));
  }
  return Math.ceil(
    Math.max(minChord / (2 * Math.sin(step / 2)), centerW / 2 + itemW / 2 + 2, centerH / 2 + ITEM_H / 2 + 2),
  );
}

export interface RadialRing {
  readonly itemW: number;
  /** 换成了窄按钮，按钮文字也要跟着小一点。 */
  readonly compact: boolean;
  readonly radius: number;
}

/** 按窗口大小选按钮宽度并算半径：先试正常宽度，排不下换成窄按钮。 */
export function radialRing(count: number, centerW: number, centerH: number, viewW: number, viewH: number): RadialRing {
  const fits = (radius: number, itemW: number) =>
    viewW / 2 - radius - itemW / 2 >= EDGE && viewH / 2 - radius - ITEM_H / 2 >= EDGE;
  const normal = ringRadius(count, ITEM_W, centerW, centerH);
  if (fits(normal, ITEM_W)) return { itemW: ITEM_W, compact: false, radius: normal };
  return { itemW: ITEM_COMPACT_W, compact: true, radius: ringRadius(count, ITEM_COMPACT_W, centerW, centerH) };
}
