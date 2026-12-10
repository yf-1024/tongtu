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
  busLane: rgb(0xb83c35),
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
  embankment: rgb(0x93a869),
  tunnelWall: rgb(0xb9b4a8),
  tunnelCeiling: rgb(0x77736b),
} as const;

/**
 * 路面材质细节的类型。材质在着色器里按类型选不同的细节（见 pavementMaterial.ts）：沥青的斑块和颗粒、车道的轮迹、
 * 人行道的砖缝。0 表示不加细节：路缘石、护栏、桥面侧面、草地这些不是路面的表面都留纯色。
 */
export const PAVEMENT = {
  plain: 0,
  /** 沥青路面，没有车道坐标（路口路面、掉头段路肩）：按世界坐标画斑块和颗粒。 */
  asphalt: 1,
  /** 沥青车行道，带车道坐标：加轮迹和修补块。 */
  lane: 2,
  /** 非机动车道、公交专用道（红色沥青）：带车道坐标，画磨损和褪色。 */
  bike: 3,
  /** 人行道铺装：画砖缝和砖间色差。 */
  sidewalk: 4,
} as const;

/** 标线高出路面的距离（另有 polygonOffset）。 */
export const MARKING_LIFT = 0.02;
/** 路面离地高度超过此值的部分算桥面：补侧面和底面，并放进投射阴影的结构网格。 */
export const ELEVATED_MIN_HEIGHT = 0.5;
/** 分隔带顶面立缘石的宽度（米），向分隔带内侧占宽（CJJ 37 没写宽度，取常用的 15 cm 宽石材）。 */
export const CURB_TOP_WIDTH = 0.15;
/** 窄于这个宽度的分隔带不画顶面立缘石：两边各占 0.15 m 后中间不足 0.2 m，整条几乎都是石边。 */
export const MIN_CURB_TOP_WIDTH = 0.5;
export const DECK_THICKNESS = 1;
export const SIDEWALK_HEIGHT = 0.15;
/** 护栏分隔带底座的高度。 */
export const BARRIER_BASE_HEIGHT = 0.12;

export interface ElementLook {
  readonly color: Rgb;
  /** 顶面高出路面的高度；> 0 时两侧有立面。 */
  readonly height: number;
  /** 路面材质细节的类型（PAVEMENT）。 */
  readonly detail: number;
  /** 分隔带顶面沿周边画立缘石（绿化分隔带、隧道里的实体分隔带，#292）。 */
  readonly curbTop?: true;
}

export function elementLook(e: CrossSectionElement): ElementLook {
  switch (e.kind) {
    case 'lane':
      if (e.use === 'bike') return { color: COLORS.bike, height: 0, detail: PAVEMENT.bike };
      // 公交专用道铺红色彩色路面，只改画面，是否限行由车道用途以外的规则决定
      if (e.use === 'bus') return { color: COLORS.busLane, height: 0, detail: PAVEMENT.bike };
      return { color: COLORS.asphalt, height: 0, detail: PAVEMENT.lane };
    case 'sidewalk':
      return { color: COLORS.sidewalk, height: SIDEWALK_HEIGHT, detail: PAVEMENT.sidewalk };
    case 'median':
      if (e.style === 'green') return { color: COLORS.green, height: 0.2, detail: PAVEMENT.plain, curbTop: true };
      // 只是护栏的底座，护栏本体另画（barriers.ts）
      if (e.style === 'barrier') return { color: COLORS.barrier, height: BARRIER_BASE_HEIGHT, detail: PAVEMENT.plain };
      return { color: COLORS.asphalt, height: 0, detail: PAVEMENT.asphalt };
  }
}

/**
 * 实体分隔带：绿化分隔带在下穿隧道的路面或暗埋段上方（没有土、不能绿化）时换成这个外观——同样的高度和路缘，
 * 顶面是混凝土色、不画草（CJJ 221 第 4.1.2 条：隧道横断面宜与相连地面道路一致，分隔带用实体）。
 */
export const SOLID_MEDIAN: ElementLook = { color: COLORS.barrier, height: 0.2, detail: PAVEMENT.plain, curbTop: true };
