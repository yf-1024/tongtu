import { BufferGeometry, Color, DoubleSide, FrontSide, Group, Mesh, MeshLambertMaterial, NotEqualStencilFunc, Object3D, PlaneGeometry, Vector3 } from 'three';
import { FLAT_GROUND, type Ground as GroundHeight } from '../core/ground';
import { MAP_SIZE } from '../core/mapBounds';
import { CELL_SIZE } from '../core/units';
import { TERRAIN_CELL, TERRAIN_ORIGIN } from '../core/terrain/heightmap';
import { elevationToThreeY, layFlat, toThreeXY } from './coords';
import { CHUNK_CELLS, CHUNK_COUNT, terrainGeometry, terrainHeights } from './terrainMesh';
import { XrayView, patchXray } from './xray';


/** 挖开地面的模板值：草地在模板缓冲等于它的像素不画（隧道敞开段，RoadRenderer 的挖开层写入）。 */
export const GROUND_CUTOUT_STENCIL = 1;

const GRASS_COLOR = 0x8fb86a;
/** 调色开启时的草地色：色调映射保留饱和度，原色会偏荧光，这里压低饱和度。 */
const GRADED_GRASS_COLOR = 0x86a868;
const GRID_COLOR = 0x4f7038;
/** 起伏地面按高度着色：最低处、中间、最高处的草地色。 */
const LOW_COLOR = 0x5f8f4d;
const MID_COLOR = 0x93b369;
const HIGH_COLOR = 0xd2c690;
const CONTOUR_COLOR = 0x4a3a20;
/** 起伏地面光照用的法线，水平分量放大这么多倍：真实坡度只有几个百分点，不放大就看不出明暗。 */
const RELIEF_NORMAL_SCALE = 4;
/**
 * 草地网格比地面高度低这么多（米）。地面道路的路面就在地面高度上：下移 5 cm 让两者不共面，不必只靠 polygonOffset 分胜负。
 * 只影响渲染，拾取用的是 Ground 本身。
 */
const GROUND_RENDER_OFFSET = -0.05;
/** 起伏地面分块的精度：到相机的距离（米）不超过 LOD_DISTANCES[k] 的块，网格格子含 2^k 个高度图格子（16 m × 2^k）。 */
const LOD_DISTANCES = [600, 1200, 2400, 4800, Infinity];

interface Chunk {
  readonly mesh: Mesh;
  /** 块中心（Three.js 坐标，y 取中心点的地面高度）。 */
  readonly center: Vector3;
  /** 各精度的网格，用到时才建。 */
  readonly geometries: (BufferGeometry | null)[];
  lod: number;
}

/**
 * 草地平面 + 着色器网格线：细线每格（CELL_SIZE），粗线每 10 格。
 * 网格线画在地面材质里而不是另起一层透明平面：以后道路盖在地面上时不会和网格线抢深度。
 */
export class Ground {
  /** 草地的根节点：平地是一块平面，起伏地面是一组分块网格。 */
  readonly root: Object3D;
  private chunks: Chunk[] = [];
  private heights: Float32Array | null = null;
  private readonly cameraPosition = new Vector3(0, 1000, 0);
  private readonly material: MeshLambertMaterial;
  private readonly uniforms = {
    uCameraDistance: { value: 400 },
    uGridColor: { value: new Color(GRID_COLOR) },
    /** 起伏地面为 1：按高度着色、画等高线、放大坡度明暗；平地为 0，画面不变。 */
    uRelief: { value: 0 },
    uHeightMin: { value: 0 },
    uHeightMax: { value: 1 },
    /** 细等高线的高差（米）；粗线每 5 条细线一条。 */
    uContourStep: { value: 5 },
    uLowColor: { value: new Color(LOW_COLOR) },
    uMidColor: { value: new Color(MID_COLOR) },
    uHighColor: { value: new Color(HIGH_COLOR) },
    uContourColor: { value: new Color(CONTOUR_COLOR) },
  };

  constructor(ground: GroundHeight = FLAT_GROUND, graded = false, xray: XrayView = new XrayView()) {
    // 隧道敞开段挖开的地方不画草地：道路网格的挖开层先往模板缓冲写了 GROUND_CUTOUT_STENCIL（RoadRenderer）。
    // stencilWrite 在 three 里同时打开模板测试；写掩码为 0，草地自己不改模板
    const material = new MeshLambertMaterial({
      color: graded ? GRADED_GRASS_COLOR : GRASS_COLOR,
      stencilWrite: true,
      stencilWriteMask: 0,
      stencilRef: GROUND_CUTOUT_STENCIL,
      stencilFunc: NotEqualStencilFunc,
    });
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uCameraDistance = this.uniforms.uCameraDistance;
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vGridPos;\nuniform float uRelief;')
        .replace(
          '#include <beginnormal_vertex>',
          `#include <beginnormal_vertex>\nobjectNormal = normalize(mix(objectNormal, vec3(objectNormal.x * ${RELIEF_NORMAL_SCALE.toFixed(1)}, objectNormal.y, objectNormal.z * ${RELIEF_NORMAL_SCALE.toFixed(1)}), uRelief));`,
        )
        .replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvGridPos = (modelMatrix * vec4(transformed, 1.0)).xyz;',
        );
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${GRID_FRAGMENT_DECL}`)
        .replace('#include <color_fragment>', `#include <color_fragment>\n${GRID_FRAGMENT_APPLY}`);
    };
    material.customProgramCacheKey = () => 'tongtu-ground-grid';
    // 草地本身永远在地面上：透视范围里整块丢掉（含裙边）
    patchXray(material, xray, true);
    this.material = material;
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

  /** 网格线的整体淡出取决于镜头距离；起伏地面按相机位置（Three.js 坐标）给每块选精度。 */
  syncToCamera(position: Vector3, distance: number): void {
    this.uniforms.uCameraDistance.value = distance;
    this.cameraPosition.copy(position);
    this.updateLod();
  }

  private updateLod(): void {
    for (const c of this.chunks) {
      const d = this.cameraPosition.distanceTo(c.center);
      const lod = LOD_DISTANCES.findIndex((limit) => d <= limit);
      if (lod === c.lod) continue;
      c.lod = lod;
      c.mesh.geometry = c.geometries[lod] ?? (c.geometries[lod] = this.chunkGeometry(c, lod));
    }
  }

  dispose(): void {
    this.clear();
    this.material.dispose();
  }

  private build(ground: GroundHeight): void {
    // 分块网格的裙边朝向不定，起伏地面两面都画；平地保持单面
    this.material.side = ground.flat ? FrontSide : DoubleSide;
    this.uniforms.uRelief.value = 0;
    if (ground.flat) {
      this.heights = null;
      // 平地：一块覆盖地图的平面，高度取地面高度（抬高的平地也可能 flat）
      const geometry = layFlat(new PlaneGeometry(MAP_SIZE, MAP_SIZE, 1, 1));
      geometry.translate(0, elevationToThreeY(ground.heightAt(0, 0)), 0);
      const mesh = new Mesh(geometry, this.material);
      mesh.receiveShadow = true;
      this.root.add(mesh);
      return;
    }
    const heights = terrainHeights(ground);
    this.heights = heights;
    let low = Infinity;
    let high = -Infinity;
    for (const h of heights) {
      if (h < low) low = h;
      if (h > high) high = h;
    }
    this.uniforms.uRelief.value = 1;
    this.uniforms.uHeightMin.value = low;
    this.uniforms.uHeightMax.value = Math.max(high, low + 1);
    this.uniforms.uContourStep.value = contourStep(high - low);
    for (let cj = 0; cj < CHUNK_COUNT; cj++) {
      for (let ci = 0; ci < CHUNK_COUNT; ci++) {
        const x = TERRAIN_ORIGIN + (ci + 0.5) * CHUNK_CELLS * TERRAIN_CELL;
        const y = TERRAIN_ORIGIN + (cj + 0.5) * CHUNK_CELLS * TERRAIN_CELL;
        const chunk: Chunk = {
          mesh: new Mesh(undefined, this.material),
          center: new Vector3(x, ground.heightAt(x, y), -y),
          geometries: [],
          lod: -1,
        };
        chunk.mesh.receiveShadow = true;
        chunk.mesh.userData.chunk = [ci, cj];
        this.root.add(chunk.mesh);
        this.chunks.push(chunk);
      }
    }
    this.updateLod();
  }

  private chunkGeometry(c: Chunk, lod: number): BufferGeometry {
    const [ci, cj] = c.mesh.userData.chunk as [number, number];
    return terrainGeometry(this.heights!, {
      i0: ci * CHUNK_CELLS,
      j0: cj * CHUNK_CELLS,
      cells: CHUNK_CELLS,
      stride: 2 ** lod,
      skirt: true,
      normals: true,
    });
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

/** 细等高线的高差：整个高度范围画出约 12～25 条线。 */
export function contourStep(range: number): number {
  for (const step of [1, 2, 5, 10, 20, 50]) if (range / step <= 25) return step;
  return 100;
}

const GRID_FRAGMENT_DECL = /* glsl */ `
varying vec3 vGridPos;
uniform float uCameraDistance;
uniform vec3 uGridColor;
uniform float uRelief;
uniform float uHeightMin;
uniform float uHeightMax;
uniform float uContourStep;
uniform vec3 uLowColor;
uniform vec3 uMidColor;
uniform vec3 uHighColor;
uniform vec3 uContourColor;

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

const GRID_FRAGMENT_APPLY = /* glsl */ `
{
  float fineFade = 1.0 - smoothstep(250.0, 700.0, uCameraDistance);
  // 粗线（10 格）在最远处仍保留一点，给大尺度一个参照
  float coarseFade = 1.0 - 0.6 * smoothstep(1500.0, 3000.0, uCameraDistance);
  float fine = tongtuGridLine(vGridPos.xz, ${CELL_SIZE.toFixed(1)}, 1.0) * 0.22 * fineFade;
  float coarse = tongtuGridLine(vGridPos.xz, ${(CELL_SIZE * 10).toFixed(1)}, 2.0) * 0.4 * coarseFade;
  if (uRelief > 0.5) {
    float t = clamp((vGridPos.y - uHeightMin) / (uHeightMax - uHeightMin), 0.0, 1.0);
    diffuseColor.rgb = t < 0.5 ? mix(uLowColor, uMidColor, t * 2.0) : mix(uMidColor, uHighColor, t * 2.0 - 1.0);
    // 等高线：按像素宽度画，间距小于几个像素时淡出（同网格线）；细线在近处淡一些，粗线每 5 条一条
    float h = vGridPos.y / uContourStep;
    float fwh = max(fwidth(h), 1e-6);
    float minor = 1.0 - clamp(abs(fract(h - 0.5) - 0.5) / fwh - 0.25, 0.0, 1.0);
    float h5 = h / 5.0;
    float fw5 = max(fwidth(h5), 1e-6);
    float major = 1.0 - clamp(abs(fract(h5 - 0.5) - 0.5) / fw5 - 0.5, 0.0, 1.0);
    minor *= 1.0 - smoothstep(0.1, 0.4, fwh);
    major *= 1.0 - smoothstep(0.1, 0.4, fw5);
    float contourFade = 1.0 - 0.5 * smoothstep(1500.0, 4000.0, uCameraDistance);
    float contour = max(minor * 0.2, major * 0.45) * contourFade;
    diffuseColor.rgb = mix(diffuseColor.rgb, uContourColor, contour);
  }
  diffuseColor.rgb = mix(diffuseColor.rgb, uGridColor, max(fine, coarse));
}
`;
