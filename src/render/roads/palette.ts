import { Color } from 'three';
import type { CrossSectionElement } from '../../core/network/types';

// 道路外观：颜色和各元素高出路面的高度。低多边形、柔和的配色，靠顶点颜色区分材质。

/** 线性空间的 rgb（顶点颜色属性要求线性值）。 */
export type Rgb = readonly [number, number, number];

/** 调色板颜色的 CSS 写法（sRGB），给界面上的横断面示意条用，保证与画面上的道路同色。 */
export function cssColor(c: Rgb): string {
  return `#${new Color().setRGB(c[0], c[1], c[2]).getHexString()}`;
}

function rgb(hex: number): Rgb {
  const c = new Color(hex);
  return [c.r, c.g, c.b];
}

export const COLORS = {
  asphalt: rgb(0x55595f),
  bike: rgb(0x9c5f4f),
  sidewalk: rgb(0xcdc9c0),
  curb: rgb(0xb3afa6),
  green: rgb(0x7fae5a),
  barrier: rgb(0xc9c6be),
  fence: rgb(0xdcdfe2),
  fencePicket: rgb(0xeceef0),
  deckSide: rgb(0xb5b0a5),
  deckBottom: rgb(0x8f8b83),
  pier: rgb(0xbdb8ad),
  white: rgb(0xf4f4ef),
  yellow: rgb(0xe9b52f),
  tunnelWall: rgb(0xb9b4a8),
  tunnelCeiling: rgb(0x77736b),
  tunnelOutline: rgb(0xeee8d0),
} as const;

/** 标线高出路面的距离（另有 polygonOffset）。 */
export const MARKING_LIFT = 0.02;
/** 路面离地高度超过此值的部分算桥面：补侧面和底面，并放进投射阴影的结构网格。 */
export const ELEVATED_MIN_HEIGHT = 0.5;
export const DECK_THICKNESS = 1;
export const SIDEWALK_HEIGHT = 0.15;
/** 护栏分隔带底座的高度。 */
export const BARRIER_BASE_HEIGHT = 0.12;

export interface ElementLook {
  readonly color: Rgb;
  /** 顶面高出路面的高度；> 0 时两侧有立面。 */
  readonly height: number;
}

export function elementLook(e: CrossSectionElement): ElementLook {
  switch (e.kind) {
    case 'lane':
      return { color: e.use === 'bike' ? COLORS.bike : COLORS.asphalt, height: 0 };
    case 'sidewalk':
      return { color: COLORS.sidewalk, height: SIDEWALK_HEIGHT };
    case 'median':
      if (e.style === 'green') return { color: COLORS.green, height: 0.2 };
      // 只是护栏的底座，护栏本体另画（barriers.ts）
      if (e.style === 'barrier') return { color: COLORS.barrier, height: BARRIER_BASE_HEIGHT };
      return { color: COLORS.asphalt, height: 0 };
  }
}
