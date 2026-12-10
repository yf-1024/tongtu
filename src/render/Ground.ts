import { BufferAttribute, BufferGeometry, Color, DoubleSide, FrontSide, Group, Mesh, MeshLambertMaterial, NotEqualStencilFunc, Object3D, PlaneGeometry, Vector3 } from 'three';
import { FLAT_GROUND, type Ground as GroundHeight } from '../core/ground';
import { MAP_SIZE } from '../core/mapBounds';
import { CELL_SIZE } from '../core/units';
import { TERRAIN_CELL, TERRAIN_ORIGIN } from '../core/terrain/heightmap';
import { elevationToThreeY, layFlat, toThreeXY } from './coords';
import { CHUNK_CELLS, CHUNK_COUNT, chunkHasWater, terrainGeometry, terrainHeights, terrainWater, waterGeometry } from './terrainMesh';
import { XrayView, patchXray } from './xray';


/** 挖开地面的模板值：草地在模板缓冲等于它的像素不画（隧道敞开段，RoadRenderer 的挖开层写入）。 */
export const GROUND_CUTOUT_STENCIL = 1;

/** 草地色：色调映射保留饱和度，原色会偏荧光，所以压低饱和度。 */
const GRASS_COLOR = 0x86a868;
const GRID_COLOR = 0x4f7038;
/**
 * 草地网格比地面高度低这么多（米）。地面道路的路面就在地面高度上：下移 5 cm 让两者不共面，不必只靠 polygonOffset 分胜负。
 * 只影响渲染，拾取用的是 Ground 本身。
 */
const GROUND_RENDER_OFFSET = -0.05;
/** 起伏地面分块的精度：到相机的距离（米）不超过 LOD_DISTANCES[k] 的块，网格格子含 2^k 个高度图格子（16 m × 2^k）。 */
const LOD_DISTANCES = [600, 1200, 2400, 4800, Infinity];
/** 含水的块精度上限（格子含 2^2 = 4 个高度图格子，64 m）：再粗的网格（取 3 × 3 点最小值）会把河谷和岸线抹掉。 */
const WATER_CHUNK_MAX_LOD = 2;
/** 河床（水下的地面）着色：水深 1.5 m 以上的顶点取这个色，渐变到草地色。 */
const BED_COLOR = 'vec3(0.36, 0.31, 0.2)';
const WATER_SHALLOW_COLOR = 0x6fb4cc;
const WATER_DEEP_COLOR = 0x1f5c8c;
/**
 * 平地的细分（每边格数）：草地明暗按顶点给，格距 8 km / 128 = 62.5 m，
 * 比明暗的波长短得多，插值看不出直线；2 个三角形的话顶点色没法表达低频变化。
 */
const FLAT_GRASS_SEGMENTS = 128;
/** 草地明暗的两个波长（米）：一粗一细叠在一起，才不像规则条纹。 */
const GRASS_TINT_PERIODS = [1700, 530] as const;

interface Chunk {
  readonly mesh: Mesh;
  /** 块中心（Three.js 坐标，y 取中心点的地面高度）。 */
  readonly center: Vector3;
  /** 块里有水：精度不超过 WATER_CHUNK_MAX_LOD。 */
  readonly hasWater: boolean;
  /** 各精度的网格，用到时才建。 */
  readonly geometries: (BufferGeometry | null)[];
  lod: number;
}

/**
 * 草地平面 + 着色器网格线：细线每格（CELL_SIZE），粗线每 10 格。
 * 网格线画在地面材质里而不是另起一层透明平面：以后道路盖在地面上时不会和网格线抢深度。
 * 网格默认隐藏，只在建造工具下显示（`setGridVisible`）。
 */
export class Ground {
  /** 草地的根节点：平地是一块平面，起伏地面是一组分块网格。 */
  readonly root: Object3D;
  private chunks: Chunk[] = [];
  private heights: Float32Array | null = null;
  private readonly cameraPosition = new Vector3(0, 1000, 0);
  private readonly material: MeshLambertMaterial;
  /** 水面材质：按水深从浅到深渐变并从透明到较实；水面网格是 root 的子节点（clear 时一起释放几何）。 */
  private readonly waterMaterial: MeshLambertMaterial;
  private water: Float32Array | null = null;
  private readonly uniforms = {
    uCameraDistance: { value: 400 },
    /** 相机位置（Three.js 坐标）：网格线和草地明暗按到它的水平距离淡出。 */
    uCameraPos: { value: new Vector3() },
    uGridColor: { value: new Color(GRID_COLOR) },
    /** 网格线的整体透明度：默认 0（不显示网格），建造工具下由 `setGridVisible` 设成 1。 */
    uGridOpacity: { value: 0 },
  };

  constructor(ground: GroundHeight = FLAT_GROUND, xray: XrayView = new XrayView()) {
    // 隧道敞开段挖开的地方不画草地：道路网格的挖开层先往模板缓冲写了 GROUND_CUTOUT_STENCIL（RoadRenderer）。
    // stencilWrite 在 three 里同时打开模板测试；写掩码为 0，草地自己不改模板
    const material = new MeshLambertMaterial({
      color: GRASS_COLOR,
      stencilWrite: true,
      stencilWriteMask: 0,
      stencilRef: GROUND_CUTOUT_STENCIL,
      stencilFunc: NotEqualStencilFunc,
    });
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${VERTEX_DECL}`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERTEX_APPLY}`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${FRAGMENT_DECL}`)
        .replace('#include <color_fragment>', `#include <color_fragment>\n${FRAGMENT_APPLY}`);
    };
    material.customProgramCacheKey = () => 'tongtu-ground-grid';
    // 草地本身永远在地面上：透视范围里整块丢掉（含裙边）
    patchXray(material, xray, true);
    this.material = material;
    const waterMaterial = new MeshLambertMaterial({ color: WATER_DEEP_COLOR, transparent: true, depthWrite: false });
    waterMaterial.onBeforeCompile = (shader) => {
      shader.uniforms.uWaterShallow = { value: new Color(WATER_SHALLOW_COLOR) };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aDepth;\nvarying float vDepth;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvDepth = aDepth;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 uWaterShallow;\nvarying float vDepth;')
        .replace(
          '#include <color_fragment>',
          '#include <color_fragment>\ndiffuseColor.rgb = mix(uWaterShallow, diffuseColor.rgb, smoothstep(0.0, 4.0, vDepth));\ndiffuseColor.a = mix(0.25, 0.85, smoothstep(0.0, 2.0, vDepth));',
        );
    };
    waterMaterial.customProgramCacheKey = () => 'tongtu-water';
    patchXray(waterMaterial, xray, true);
    this.waterMaterial = waterMaterial;
    this.root = new Group();
    this.root.name = 'ground';
    toThreeXY({ x: 0, y: 0 }, GROUND_RENDER_OFFSET, this.root.position);
    this.build(ground);
  }

  /** 换路网时调用：草地网格取新的地面。 */
  setGround(ground: GroundHeight): void {
    this.clear();
    this.build(ground);
  }

  /**
   * 建造工具下显示网格线，其余时候隐藏：只改 uniform，不触发材质重编译，切工具时不闪、也没有每帧开销。
   */
  setGridVisible(visible: boolean): void {
    this.uniforms.uGridOpacity.value = visible ? 1 : 0;
  }

  /** 网格线的整体淡出取决于镜头距离；起伏地面按相机位置（Three.js 坐标）给每块选精度。 */
  syncToCamera(position: Vector3, distance: number): void {
    this.uniforms.uCameraDistance.value = distance;
    this.uniforms.uCameraPos.value.copy(position);
    this.cameraPosition.copy(position);
    this.updateLod();
  }

  private updateLod(): void {
    for (const c of this.chunks) {
      const d = this.cameraPosition.distanceTo(c.center);
      const lod = Math.min(
        LOD_DISTANCES.findIndex((limit) => d <= limit),
        c.hasWater ? WATER_CHUNK_MAX_LOD : LOD_DISTANCES.length,
      );
      if (lod === c.lod) continue;
      c.lod = lod;
      c.mesh.geometry = c.geometries[lod] ?? (c.geometries[lod] = this.chunkGeometry(c, lod));
    }
  }

  dispose(): void {
    this.clear();
    this.material.dispose();
    this.waterMaterial.dispose();
  }

  private build(ground: GroundHeight): void {
    // 分块网格的裙边朝向不定，起伏地面两面都画；平地保持单面
    this.material.side = ground.flat ? FrontSide : DoubleSide;
    this.water = null;
    if (ground.flat) {
      this.heights = null;
      // 平地：一块覆盖地图的平面，高度取地面高度（抬高的平地也可能 flat）。
      // 细分后草地明暗才能按顶点给。
      const geometry = layFlat(new PlaneGeometry(MAP_SIZE, MAP_SIZE, FLAT_GRASS_SEGMENTS, FLAT_GRASS_SEGMENTS));
      geometry.translate(0, elevationToThreeY(ground.heightAt(0, 0)), 0);
      paintGrassTint(geometry);
      geometry.setAttribute('aWet', new BufferAttribute(new Float32Array(geometry.getAttribute('position').count), 1));
      const mesh = new Mesh(geometry, this.material);
      mesh.receiveShadow = true;
      this.root.add(mesh);
      return;
    }
    const heights = terrainHeights(ground);
    this.heights = heights;
    this.water = terrainWater(ground);
    for (let cj = 0; cj < CHUNK_COUNT; cj++) {
      for (let ci = 0; ci < CHUNK_COUNT; ci++) {
        const x = TERRAIN_ORIGIN + (ci + 0.5) * CHUNK_CELLS * TERRAIN_CELL;
        const y = TERRAIN_ORIGIN + (cj + 0.5) * CHUNK_CELLS * TERRAIN_CELL;
        const chunk: Chunk = {
          mesh: new Mesh(undefined, this.material),
          center: new Vector3(x, ground.heightAt(x, y), -y),
          hasWater: this.water !== null && chunkHasWater(heights, this.water, ci, cj),
          geometries: [],
          lod: -1,
        };
        chunk.mesh.receiveShadow = true;
        chunk.mesh.userData.chunk = [ci, cj];
        this.root.add(chunk.mesh);
        this.chunks.push(chunk);
        if (chunk.hasWater) {
          const water = new Mesh(waterGeometry(heights, this.water!, ci, cj), this.waterMaterial);
          water.renderOrder = 1;
          this.root.add(water);
        }
      }
    }
    this.updateLod();
  }

  private chunkGeometry(c: Chunk, lod: number): BufferGeometry {
    const [ci, cj] = c.mesh.userData.chunk as [number, number];
    const geometry = terrainGeometry(this.heights!, {
      i0: ci * CHUNK_CELLS,
      j0: cj * CHUNK_CELLS,
      cells: CHUNK_CELLS,
      stride: 2 ** lod,
      skirt: true,
      normals: true,
      water: this.water,
    });
    paintGrassTint(geometry);
    return geometry;
  }

  private clear(): void {
    for (const c of this.chunks) for (const g of c.geometries) g?.dispose();
    this.chunks = [];
    for (const child of [...this.root.children]) {
      (child as Mesh).geometry.dispose();
      this.root.remove(child);
    }
  }
}

const VERTEX_DECL = /* glsl */ `
varying vec3 vGridPos;
attribute vec3 aGrassTint;
varying vec3 vGrassTint;
attribute float aWet;
varying float vWet;
`;
const VERTEX_APPLY = /* glsl */ `
vGridPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
vGrassTint = aGrassTint;
vWet = aWet;
`;

const GRID_LINE_DECL = /* glsl */ `
varying vec3 vGridPos;
uniform float uCameraDistance;
uniform vec3 uCameraPos;
uniform vec3 uGridColor;

// 按像素宽度画线；线距在屏幕上小于几个像素时自动淡出，避免远处摩尔纹
float tongtuGridLine(vec2 p, float spacing, float widthPx) {
  vec2 coord = p / spacing;
  vec2 fw = fwidth(coord);
  vec2 d = abs(fract(coord - 0.5) - 0.5) / max(fw, vec2(1e-6));
  float line = 1.0 - clamp(min(d.x, d.y) - (widthPx - 1.0) * 0.5, 0.0, 1.0);
  float density = max(fw.x, fw.y);
  return line * (1.0 - smoothstep(0.08, 0.3, density));
}
`;

/**
 * 网格线按到相机的距离淡出（不再一直画到地平线），草地叠一层低频明暗。
 * 两者都用世界坐标里的同一段距离，镜头缩放和平移时过渡连续。
 */
const FRAGMENT_DECL = /* glsl */ `
${GRID_LINE_DECL}
uniform float uGridOpacity;
varying vec3 vGrassTint;
varying float vWet;
`;

const FRAGMENT_APPLY = /* glsl */ `
{
  float far = distance(vGridPos.xz, uCameraPos.xz);
  float fineFade = 1.0 - smoothstep(250.0, 700.0, uCameraDistance);
  // 粗线（10 格）最远留一点参照，但到地图边缘前就淡没：地平线附近不再糊成一片
  float coarseFade = (1.0 - 0.6 * smoothstep(1500.0, 3000.0, uCameraDistance)) * (1.0 - smoothstep(3000.0, 6000.0, far));
  float fine = tongtuGridLine(vGridPos.xz, ${CELL_SIZE.toFixed(1)}, 1.0) * 0.22 * fineFade;
  float coarse = tongtuGridLine(vGridPos.xz, ${(CELL_SIZE * 10).toFixed(1)}, 2.0) * 0.4 * coarseFade;
  diffuseColor.rgb = mix(diffuseColor.rgb, uGridColor, max(fine, coarse) * uGridOpacity);

  // 草地明暗：近处铺开，很远时收回成单色，避免地平线附近细小的明暗闪动
  float tintFade = 1.0 - smoothstep(4000.0, 7000.0, far);
  diffuseColor.rgb *= mix(vec3(1.0), vGrassTint, tintFade);

  // 水下的地面（河床、湖底）：偏沙土色，透过半透明的水面看到
  diffuseColor.rgb = mix(diffuseColor.rgb, ${BED_COLOR}, vWet * 0.85);
}
`;

/** 二维值噪声的格点值（0~1）：同一张地图每次加载的草地明暗相同，不用随机数。 */
function latticeValue(ix: number, iy: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 平滑插值的值噪声（0~1），格距 1。 */
function valueNoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = latticeValue(ix, iy);
  const b = latticeValue(ix + 1, iy);
  const c = latticeValue(ix, iy + 1);
  const d = latticeValue(ix + 1, iy + 1);
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
}

/**
 * 草地明暗系数（线性 RGB，乘在草地色上）：粗、细两个波长的值噪声叠加，
 * 暗处偏冷、亮处偏黄，幅度约 ±10%。只改草地的反照率，不动光照。
 */
function grassTint(x: number, y: number): readonly [number, number, number] {
  const coarse = valueNoise(x / GRASS_TINT_PERIODS[0], y / GRASS_TINT_PERIODS[0]);
  const fine = valueNoise(x / GRASS_TINT_PERIODS[1] + 31.7, y / GRASS_TINT_PERIODS[1] + 17.3);
  // 值噪声集中在 0.5 附近，拉开一点才有看得出的明暗块
  const t = Math.min(1, Math.max(0, (0.65 * coarse + 0.35 * fine - 0.3) / 0.4));
  const k = t * t * (3 - 2 * t);
  return [0.86 + 0.26 * k, 0.92 + 0.14 * k, 1.05 - 0.13 * k];
}

/** 给草地几何按顶点写 `aGrassTint`（着色器里的属性名）。 */
function paintGrassTint(geometry: BufferGeometry): void {
  const position = geometry.getAttribute('position');
  const tint = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) {
    const [r, g, b] = grassTint(position.getX(i), position.getZ(i));
    tint[i * 3] = r;
    tint[i * 3 + 1] = g;
    tint[i * 3 + 2] = b;
  }
  geometry.setAttribute('aGrassTint', new BufferAttribute(tint, 3));
}
