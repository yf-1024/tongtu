import {
  BufferAttribute,
  BufferGeometry,
  CustomBlending,
  MeshBasicMaterial,
  OneFactor,
  OneMinusSrcAlphaFactor,
  SrcAlphaFactor,
  ZeroFactor,
} from 'three';

// 车辆贴地的软阴影（决策记录"车辆贴地阴影"）：车下一块半透明暗色圆角矩形，中间不透明度不变，往外淡到 0。
// 模型坐标与车身相同：原点在车底中心，车头朝 +x，+y 向上；阴影在 y = 0 的平面上，和车身共用实例矩阵。

/**
 * 不透明部分（圆角矩形）比车身每边宽出的距离。车身底部离地 0.3 m，斜着看时阴影大半被车身挡住，
 * 不透明部分要伸出车身轮廓，露出来的一圈才看得出是阴影。
 */
const CORE_MARGIN = 0.15;
/** 从不透明部分往外淡到 0 的距离；阴影外沿比车身每边宽出 CORE_MARGIN + FEATHER。 */
const FEATHER = 0.15;
/** 不透明部分的圆角半径。 */
const CORE_RADIUS = 0.35;
/** 每个圆角分几段。 */
const CORNER_SEGMENTS = 3;
/** 中间的不透明度。 */
export const SHADOW_OPACITY = 0.6;
/**
 * 淡出的分段：[离不透明部分轮廓的距离占 FEATHER 的比例, 不透明度占 SHADOW_OPACITY 的比例]。
 * 顶点之间是线性插值，中间加一圈让边缘先缓后快地变淡，比一段直线淡出更像模糊的阴影。
 */
const FALLOFF: readonly (readonly [number, number])[] = [
  [0, 1],
  [0.35, 0.6],
  [1, 0],
];

/** 车长 length、车宽 width 的车的阴影外沿的半长、半宽（米），测试和决策记录核对尺寸用。 */
export function shadowHalfSize(length: number, width: number): { readonly length: number; readonly width: number } {
  return { length: length / 2 + CORE_MARGIN + FEATHER, width: width / 2 + CORE_MARGIN + FEATHER };
}

/**
 * 阴影网格：中心点 + 几圈圆角矩形轮廓（不透明部分的轮廓往外按 FALLOFF 偏移），颜色属性是 RGBA，
 * 透明度按顶点插值出模糊的边缘，不用贴图。
 */
export function createShadowGeometry(length: number, width: number): BufferGeometry {
  const hx = length / 2 + CORE_MARGIN - CORE_RADIUS;
  const hz = width / 2 + CORE_MARGIN - CORE_RADIUS;
  // 四个圆角的圆心和起始角；角度从 +x 转向 +z，从 +y 往下看是顺时针
  const corners: [number, number, number][] = [
    [hx, hz, 0],
    [-hx, hz, Math.PI / 2],
    [-hx, -hz, Math.PI],
    [hx, -hz, (3 * Math.PI) / 2],
  ];
  const ring = 4 * (CORNER_SEGMENTS + 1);
  const rings = FALLOFF.length;
  const positions = new Float32Array((1 + rings * ring) * 3);
  const colors = new Float32Array((1 + rings * ring) * 4);
  // 中心点
  colors[3] = SHADOW_OPACITY;
  let v = 0;
  for (const [cx, cz, a0] of corners) {
    for (let i = 0; i <= CORNER_SEGMENTS; i++, v++) {
      const a = a0 + (i / CORNER_SEGMENTS) * (Math.PI / 2);
      const dx = Math.cos(a);
      const dz = Math.sin(a);
      FALLOFF.forEach(([offset, alpha], r) => {
        const k = 1 + r * ring + v;
        const radius = CORE_RADIUS + offset * FEATHER;
        positions.set([cx + dx * radius, 0, cz + dz * radius], k * 3);
        colors[k * 4 + 3] = alpha * SHADOW_OPACITY;
      });
    }
  }
  const index: number[] = [];
  for (let i = 0; i < ring; i++) {
    const a = 1 + i;
    const b = 1 + ((i + 1) % ring);
    // 轮廓从 +y 往下看是顺时针，三角形写成 0、b、a 才朝上（正面）
    index.push(0, b, a);
    for (let r = 0; r + 1 < rings; r++) {
      const ia = a + r * ring;
      const ib = b + r * ring;
      index.push(ia, ib, ib + ring, ia, ib + ring, ia + ring);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(positions, 3));
  g.setAttribute('color', new BufferAttribute(colors, 4));
  g.setIndex(index);
  return g;
}

/**
 * 不受光照的黑色、按顶点透明度混合。故意不放进透明队列（transparent 为 false、混合方式自定义）：
 * 不透明队列按 renderOrder 排序，阴影排在路面、标线之后、车身之前画，车身随后照常覆盖阴影。
 */
export function createShadowMaterial(): MeshBasicMaterial {
  const m = new MeshBasicMaterial({
    color: 0x000000,
    vertexColors: true,
    depthWrite: false,
    blending: CustomBlending,
    blendSrc: SrcAlphaFactor,
    blendDst: OneMinusSrcAlphaFactor,
    // 画布的透明度通道保持不变：画布按预乘透明度合成到网页上，阴影把它压低时，压暗的颜色会被网页背景抵消，看不出阴影
    blendSrcAlpha: ZeroFactor,
    blendDstAlpha: OneFactor,
  });
  m.onBeforeCompile = (shader) => {
    // 沿视线把顶点往相机挪 bias 米：屏幕位置不变，只改深度。阴影是水平的，坡道上（最大坡度 12%）两端会偏离路面
    // 0.3 m，单靠贴地抬高或 polygonOffset 盖不住；挪 0.4 m 以上就不会被路面挡住，又远小于桥下净空，桥面照样挡住桥下的阴影。
    // 远处深度精度变差（near 0.5 m），bias 随距离加大，封顶 3 m。
    shader.vertexShader = shader.vertexShader.replace(
      '#include <project_vertex>',
      `#include <project_vertex>
      {
        float d = length(mvPosition.xyz);
        float bias = min(0.45 + 0.001 * d, 3.0);
        mvPosition.xyz *= max(1.0 - bias / d, 0.0);
        gl_Position = projectionMatrix * mvPosition;
      }`,
    );
  };
  m.customProgramCacheKey = () => 'vehicle-shadow';
  return m;
}
