import {
  BufferAttribute,
  BufferGeometry,
  CustomBlending,
  MeshBasicMaterial,
  OneFactor,
  OneMinusSrcAlphaFactor,
  SrcAlphaFactor,
  Vector3,
  ZeroFactor,
} from 'three';
import { SUN_DIRECTION } from './sunShadow';

// 接触阴影（决策记录"接触阴影"）：物体落地处一块贴地的软椭圆，朝太阳反方向偏出、拉长。
// 太阳阴影图的 normalBias 把阴影从物体根部推开，根部留一条亮缝，物体看上去浮在地面上；这层专门补根部。

/**
 * 阴影在地面上朝的方向（Three.js 坐标，水平单位向量）：太阳水平方向的相反数。
 * 方向烘进几何：实例矩阵只平移、按树的缩放放大，不旋转，所以每个物体的阴影都朝同一侧。
 */
export const CONTACT_SHADOW_DIR = new Vector3(-SUN_DIRECTION.x, 0, -SUN_DIRECTION.z).normalize();

/** 垂直于 CONTACT_SHADOW_DIR 的水平单位向量（阴影的横向）。 */
const ACROSS = new Vector3(-CONTACT_SHADOW_DIR.z, 0, CONTACT_SHADOW_DIR.x);

/** 中心的不透明度（黑色乘这个值）。 */
export const CONTACT_SHADOW_OPACITY = 0.5;
/** 每圈轮廓的分段数。 */
const SEGMENTS = 12;
/**
 * 从中心往外几圈轮廓：[椭圆半轴占外沿的比例, 中心朝太阳反方向偏出的距离占半长的比例, 不透明度占中心的比例]。
 * 顶点之间线性插值，中间加一圈让边缘先缓后快地淡出，比一段直线淡出更像模糊的阴影。
 */
const RINGS: readonly (readonly [number, number, number])[] = [
  [0.5, 0.12, 1],
  [0.8, 0.22, 0.3],
  [1, 0.28, 0],
];

/**
 * 灯杆、标志杆、行人灯杆这类小物体的阴影偏出倍数：阴影只有几十厘米，按树的同比例偏出只有几厘米，
 * 在画面上不到一个像素、看上去就在正下方；这些物体的阴影按这个倍数朝太阳反方向偏出，外沿前伸 1.84、后伸 0.16 倍半长。
 * 树的阴影不用它（树大，同比例偏出就看得出来）。
 */
export const SMALL_OBJECT_SHADOW_LEAN = 3;

/** 到相机这个距离（米）以内不淡出。 */
const FADE_START = 140;
/** 到相机超过这个距离（米）完全透明；整块的阴影都在这个距离以外时干脆不画。 */
export const CONTACT_SHADOW_FADE_END = 260;

/** 调色关闭（?look=off）时是否画接触阴影：SceneRenderer 构造时按 ?look 设置。 */
let enabled = true;

/** 调色关闭时不画接触阴影，画面与改动前一致。 */
export function setContactShadowsOn(on: boolean): void {
  enabled = on;
}

export function contactShadowsOn(): boolean {
  return enabled;
}

/** 不透明队列里的绘制顺序：接触阴影排在路面、标线（0）之后，有阴影的物体之前。 */
export const CONTACT_SHADOW_RENDER_ORDER = 1;
/** 有接触阴影的物体：画在阴影之后，物体底部的形状照常盖住阴影。 */
export const SHADOWED_BODY_RENDER_ORDER = 2;

/**
 * 一块接触阴影的网格：中心点加几圈椭圆轮廓，顶点颜色是 RGBA（黑，透明度按圈递减、外沿为 0）。
 * 椭圆的长轴沿 CONTACT_SHADOW_DIR，中心逐圈朝该方向偏出；长度、宽度是外沿的半径（米），
 * lean 是中心偏出距离的倍数（1 与树相同，小物体用 SMALL_OBJECT_SHADOW_LEAN）。
 */
export function createContactShadowGeometry(length: number, width: number, lean = 1): BufferGeometry {
  const centerOffset = CONTACT_SHADOW_DIR.clone().multiplyScalar(RINGS[0]![1] * lean * length);
  const positions = new Float32Array((1 + RINGS.length * SEGMENTS) * 3);
  const colors = new Float32Array((1 + RINGS.length * SEGMENTS) * 4);
  positions.set([centerOffset.x, 0, centerOffset.z], 0);
  colors[3] = CONTACT_SHADOW_OPACITY;
  RINGS.forEach(([scale, offset, alpha], r) => {
    for (let i = 0; i < SEGMENTS; i++) {
      const a = (i / SEGMENTS) * Math.PI * 2;
      const k = 1 + r * SEGMENTS + i;
      const along = offset * lean * length + Math.cos(a) * scale * length;
      const across = Math.sin(a) * scale * width;
      positions[k * 3] = CONTACT_SHADOW_DIR.x * along + ACROSS.x * across;
      positions[k * 3 + 2] = CONTACT_SHADOW_DIR.z * along + ACROSS.z * across;
      colors[k * 4 + 3] = alpha * CONTACT_SHADOW_OPACITY;
    }
  });
  // 轮廓从 +y 往下看是顺时针，三角形写成 中心、下一个、当前 才朝上（正面）
  const index: number[] = [];
  for (let i = 0; i < SEGMENTS; i++) {
    const a = 1 + i;
    const b = 1 + ((i + 1) % SEGMENTS);
    index.push(0, b, a);
    for (let r = 0; r + 1 < RINGS.length; r++) {
      const ia = a + r * SEGMENTS;
      const ib = b + r * SEGMENTS;
      index.push(ia, ib, ib + SEGMENTS, ia, ib + SEGMENTS, ia + SEGMENTS);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(positions, 3));
  g.setAttribute('color', new BufferAttribute(colors, 4));
  g.setIndex(index);
  return g;
}

/**
 * 不受光照的黑色、按顶点透明度混合；到相机 FADE_START～FADE_END 米之间淡到 0。
 * 和车辆贴地阴影一样放在不透明队列里（transparent 为 false、混合方式自定义），按 renderOrder 排在路面之后、
 * 物体之前；透明度通道保持不变，画布按预乘透明度合成时压暗的颜色被网页背景抵消。
 */
export function createContactShadowMaterial(): MeshBasicMaterial {
  const m = new MeshBasicMaterial({
    color: 0x000000,
    vertexColors: true,
    depthWrite: false,
    blending: CustomBlending,
    blendSrc: SrcAlphaFactor,
    blendDst: OneMinusSrcAlphaFactor,
    blendSrcAlpha: ZeroFactor,
    blendDstAlpha: OneFactor,
  });
  m.onBeforeCompile = (shader) => {
    // 顶点里带出视线空间的坐标，片元里算到相机的距离：远处淡出（按片元算，长条形的阴影也不受顶点疏密影响）。
    // 深度沿视线向相机挪 0.45 m：水平的一块盖在坡道、路面的 polygonOffset 上，不挪就会被路面挡住。
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vContactView;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
      {
        vContactView = mvPosition.xyz;
        float d = length(mvPosition.xyz);
        float bias = min(0.45 + 0.001 * d, 3.0);
        mvPosition.xyz *= max(1.0 - bias / d, 0.0);
        gl_Position = projectionMatrix * mvPosition;
      }`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vContactView;')
      .replace(
        '#include <opaque_fragment>',
        `#include <opaque_fragment>
      gl_FragColor.a *= 1.0 - smoothstep(${FADE_START.toFixed(1)}, ${CONTACT_SHADOW_FADE_END.toFixed(1)}, length(vContactView));`,
      );
  };
  m.customProgramCacheKey = () => 'contact-shadow';
  return m;
}
