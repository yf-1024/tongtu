import { BackSide, BufferAttribute, Color, Mesh, MeshBasicMaterial, SphereGeometry, type Vector3 } from 'three';

/**
 * 天空：一个跟着相机移动的球，顶点色按仰角从地平线渐变到天顶。
 * 不用雾：远景的层次只来自这里的地平线渐变、草地的低频明暗和网格线的远处淡出。
 *
 * 俯视镜头的可见天空只有地平线以上几度（最小俯仰角 15°、竖直视场角 45°，最多看到仰角 7.5°），
 * 所以渐变集中在地平线上方 10° 内，再往上到天顶只是缓慢加深。
 */

/** 天空球半径（米）：比地图、树木都远，又在相机远裁剪面（30000）内。 */
const SKY_RADIUS = 20000;
/** 经线分段：渐变只和仰角有关，经线方向不需要密。 */
const SKY_WIDTH_SEGMENTS = 32;
/** 纬线分段：仰角约 2° 一条，低仰角处的渐变才不会被顶点插值拉直；再多只是浪费三角形。 */
const SKY_HEIGHT_SEGMENTS = 96;

/** 地平线颜色，也是场景背景色：天空球没盖到的像素不会露出另一种底。 */
export const HORIZON_COLOR = 0xdfeaf5;
/** 仰角 10° 附近的颜色：可见天空里的主要变化发生在这一段。 */
const LOW_SKY_COLOR = 0xa5c8e7;
/** 天顶颜色。 */
const ZENITH_COLOR = 0x7fb0e1;

/** 平滑过渡：x 在 [edge0, edge1] 外取 0 或 1，不依赖 three 的 MathUtils。 */
function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

const HORIZON = new Color(HORIZON_COLOR);
const LOW = new Color(LOW_SKY_COLOR);
const ZENITH = new Color(ZENITH_COLOR);

/**
 * 单位球上方向 y（等于 sin 仰角）对应的天空颜色。
 * 地平线以下与地平线同色：从地图边界外面看到的是同一条淡色带，不会在地平线处横着切一道接缝。
 */
function skyColor(y: number, out: Color): Color {
  // 地平线以下与地平线同色：地图边界外面看到的是同一条淡色带，地平线处不会横着切一道接缝
  if (y <= 0) return out.copy(HORIZON);
  // 0°~10° 到低空色，10°~44° 到天顶色
  return out.copy(HORIZON)
    .lerp(LOW, smoothstep(0, 0.17, y))
    .lerp(ZENITH, smoothstep(0.17, 0.7, y));
}

export class Sky {
  readonly root: Mesh;
  private readonly material: MeshBasicMaterial;

  constructor() {
    const geometry = new SphereGeometry(1, SKY_WIDTH_SEGMENTS, SKY_HEIGHT_SEGMENTS);
    const positions = geometry.getAttribute('position');
    const colors = new Float32Array(positions.count * 3);
    const color = new Color();
    for (let i = 0; i < positions.count; i++) {
      skyColor(positions.getY(i), color);
      colors[i * 3] = color.r;
      colors[i * 3 + 1] = color.g;
      colors[i * 3 + 2] = color.b;
    }
    geometry.setAttribute('color', new BufferAttribute(colors, 3));

    this.material = new MeshBasicMaterial({
      vertexColors: true,
      side: BackSide,
      // 天空在最里面：不写深度，其他物体照常遮住它
      depthWrite: false,
      // 颜色就是最终显示色，不再经过色调映射：换曝光、换调色都不会让天空跟着变
      toneMapped: false,
    });
    this.root = new Mesh(geometry, this.material);
    this.root.name = 'sky';
    this.root.scale.setScalar(SKY_RADIUS);
    this.root.renderOrder = -1;
    // 球心永远在相机上，包围球和视锥的关系不稳定，不参与剔除
    this.root.frustumCulled = false;
  }

  /** 天空球跟着相机走：任意位置、任意视角看出去都是"无限远"的天。 */
  syncToCamera(position: Vector3): void {
    this.root.position.copy(position);
  }

  dispose(): void {
    this.root.geometry.dispose();
    this.material.dispose();
  }
}
