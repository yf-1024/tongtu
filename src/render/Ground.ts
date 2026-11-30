import { Color, Mesh, MeshLambertMaterial, NotEqualStencilFunc, PlaneGeometry, Vector3 } from 'three';
import { FLAT_GROUND, type Ground as GroundHeight } from '../core/ground';
import { MAP_SIZE } from '../core/mapBounds';
import { CELL_SIZE } from '../core/units';
import { elevationToThreeY, fromThreeXY, layFlat, toThreeXY } from './coords';
import { XrayView, patchXray } from './xray';


/** 挖开地面的模板值：草地在模板缓冲等于它的像素不画（隧道敞开段，RoadRenderer 的挖开层写入）。 */
export const GROUND_CUTOUT_STENCIL = 1;

const GRASS_COLOR = 0x8fb86a;
/** 调色开启时的草地色：色调映射保留饱和度，原色会偏荧光，这里压低饱和度。 */
const GRADED_GRASS_COLOR = 0x86a868;
const GRID_COLOR = 0x4f7038;
/**
 * 草地网格比地面高度低这么多（米）。地面道路的路面就在地面高度上：下移 5 cm 让两者不共面，不必只靠 polygonOffset 分胜负。
 * 只影响渲染，拾取用的是 Ground 本身。
 */
const GROUND_RENDER_OFFSET = -0.05;
/** 起伏地面的网格分段数（每边）：8 km / 200 = 40 m 一格。平地只用一格。 */
const HILLY_SEGMENTS = 200;

/**
 * 草地平面 + 着色器网格线：细线每格（CELL_SIZE），粗线每 10 格。
 * 网格线画在地面材质里而不是另起一层透明平面：以后道路盖在地面上时不会和网格线抢深度。
 */
export class Ground {
  readonly mesh: Mesh;
  private readonly uniforms = {
    uCameraDistance: { value: 400 },
    uGridColor: { value: new Color(GRID_COLOR) },
  };

  constructor(ground: GroundHeight = FLAT_GROUND, graded = false, xray: XrayView = new XrayView()) {
    const geometry = groundGeometry(ground);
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
      shader.uniforms.uGridColor = this.uniforms.uGridColor;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vGridPos;')
        .replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvGridPos = (modelMatrix * vec4(transformed, 1.0)).xz;',
        );
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${GRID_FRAGMENT_DECL}`)
        .replace('#include <color_fragment>', `#include <color_fragment>\n${GRID_FRAGMENT_APPLY}`);
    };
    material.customProgramCacheKey = () => 'tongtu-ground-grid';
    patchXray(material, xray);
    this.mesh = new Mesh(geometry, material);
    toThreeXY({ x: 0, y: 0 }, GROUND_RENDER_OFFSET, this.mesh.position);
    this.mesh.receiveShadow = true;
    this.mesh.name = 'ground';
  }

  /** 换路网时调用：草地网格的高度取新的地面。 */
  setGround(ground: GroundHeight): void {
    this.mesh.geometry.dispose();
    this.mesh.geometry = groundGeometry(ground);
  }

  /** 网格线的整体淡出取决于镜头距离。 */
  setCameraDistance(distance: number): void {
    this.uniforms.uCameraDistance.value = distance;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as MeshLambertMaterial).dispose();
  }
}

/** 地图范围的草地网格，顶点高度取地面高度。 */
function groundGeometry(ground: GroundHeight): PlaneGeometry {
  const n = ground.flat ? 1 : HILLY_SEGMENTS;
  const geometry = layFlat(new PlaneGeometry(MAP_SIZE, MAP_SIZE, n, n));
  const pos = geometry.getAttribute('position');
  const v = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    const p = fromThreeXY(v.fromBufferAttribute(pos, i));
    pos.setY(i, elevationToThreeY(ground.heightAt(p.x, p.y)));
  }
  pos.needsUpdate = true;
  if (!ground.flat) geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

const GRID_FRAGMENT_DECL = /* glsl */ `
varying vec2 vGridPos;
uniform float uCameraDistance;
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

const GRID_FRAGMENT_APPLY = /* glsl */ `
{
  float fineFade = 1.0 - smoothstep(250.0, 700.0, uCameraDistance);
  // 粗线（10 格）在最远处仍保留一点，给大尺度一个参照
  float coarseFade = 1.0 - 0.6 * smoothstep(1500.0, 3000.0, uCameraDistance);
  float fine = tongtuGridLine(vGridPos, ${CELL_SIZE.toFixed(1)}, 1.0) * 0.22 * fineFade;
  float coarse = tongtuGridLine(vGridPos, ${(CELL_SIZE * 10).toFixed(1)}, 2.0) * 0.4 * coarseFade;
  diffuseColor.rgb = mix(diffuseColor.rgb, uGridColor, max(fine, coarse));
}
`;
