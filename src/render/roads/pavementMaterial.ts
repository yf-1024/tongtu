import { type Material, Vector3, type WebGLProgramParametersWithUniforms } from 'three';
import { COLORS } from './palette';

// 程序生成的路面材质（决策记录"渲染美化技术方向"）：沥青的深浅斑块、细颗粒、车道轮迹和修补块，人行道的砖缝和砖间色差，
// 标线的漆面磨损。全在着色器里按世界坐标和路面坐标算，不用贴图、不加绘制调用、不加三角形。
//
// 细节按屏幕像素足迹淡出（fwidth）：一个细节周期小于约 2–5 个像素时整层消失，远处不会出现噪点、摩尔纹和闪烁。
// 车行道的细节用几何层给的路面坐标（横向归一化位置、纵向米数），横向按车道宽度的比例取，不用知道条带的实际宽度。

/** 值噪声和淡出，路面、标线两段补丁共用。 */
const NOISE_GLSL = /* glsl */ `
// 值的哈希（Dave Hoskins 的写法）：负坐标也稳定，不用三角函数
float pavementHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

// 格子四角哈希的双线性插值：几个尺度叠加成斑块和颗粒
float pavementNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = pavementHash(i);
  float b = pavementHash(i + vec2(1.0, 0.0));
  float c = pavementHash(i + vec2(0.0, 1.0));
  float d = pavementHash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// coord 的一个单位是细节的一个周期；一个周期只占几个像素时细节淡出
float pavementFade(vec2 coord) {
  vec2 w = fwidth(coord);
  return 1.0 - smoothstep(0.2, 0.5, max(w.x, w.y));
}

// 车道横向坐标 u（0–1）上以 center 为中心、半宽约 0.12 车道宽的带
float pavementBand(float u, float center) {
  return 1.0 - smoothstep(0.05, 0.13, abs(u - center));
}
`;

const SURFACE_VERTEX_DECL = /* glsl */ `
attribute vec3 aRoad;
varying vec3 vPavementPos;
varying vec3 vPavementRoad;
`;

const SURFACE_VERTEX_APPLY = /* glsl */ `
vPavementPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
vPavementRoad = aRoad;
`;

const SURFACE_FRAGMENT_DECL = /* glsl */ `
varying vec3 vPavementPos;
varying vec3 vPavementRoad;
uniform vec3 uPavementAsphalt;
${NOISE_GLSL}
`;

const SURFACE_FRAGMENT_APPLY = /* glsl */ `
{
  int pavementKind = int(vPavementRoad.z + 0.5);
  vec2 pavementWorld = vPavementPos.xz;
  // 导数要在分支外算：同一三角形里 kind 相同，但一个 2×2 像素块可能跨两个三角形
  float fadeBroad = pavementFade(pavementWorld / 13.0);
  float fadeMedium = pavementFade(pavementWorld / 3.4);
  float fadeFine = pavementFade(pavementWorld / 0.9);
  float fadeGrain = pavementFade(pavementWorld / 0.45);
  float fadeSpeckle = pavementFade(pavementWorld / 0.12);
  // 人行道砖 0.6 m 长、0.3 m 宽（沿路 × 横向），砖长方向错缝
  vec2 tileCoord = vec2(pavementWorld.x / 0.3, pavementWorld.y / 0.6);
  vec2 tileFootprint = fwidth(tileCoord);
  float fadeTile = 1.0 - smoothstep(0.08, 0.3, max(tileFootprint.x, tileFootprint.y));
  float fadeTileTone = pavementFade(tileCoord);
  // 车道横向坐标（0–1），没有车道坐标的表面是 −1；按横向坐标画的细节只在这类表面上出现
  float laneU = vPavementRoad.x;
  float laneV = vPavementRoad.y;
  float framed = step(0.0, laneU);
  float fadeLane = pavementFade(vec2(max(laneU, 0.0) * 5.0, laneV * 0.05));
  // 顺着路的磨损条纹：横向高频、纵向低频，像铺装时拉出的细纹
  float fadeStreak = pavementFade(vec2(max(laneU, 0.0) * 8.75, laneV * 0.2));
  float laneFootprint = fwidth(laneU);
  if (pavementKind != 0) {
    float tone = 1.0;
    // 所有路面都有：大尺度的铺装色差（补铺过的一块、日晒深浅）
    tone += (pavementNoise(pavementWorld / 13.0) - 0.5) * 0.13 * fadeBroad;
    if (pavementKind == 1 || pavementKind == 2 || pavementKind == 3) {
      tone += (pavementNoise(pavementWorld / 3.4) - 0.5) * 0.05 * fadeMedium;
      tone += (pavementNoise(pavementWorld / 0.9) - 0.5) * 0.04 * fadeFine;
      tone += (pavementNoise(pavementWorld / 0.45) - 0.5) * 0.16 * fadeGrain;
      // 骨料颗粒：一格一个随机值，近看是麻点，很远时整层淡出
      tone += (pavementHash(floor(pavementWorld / 0.12)) - 0.5) * 0.14 * fadeSpeckle;
      // 补过的一块、积过水的洼地：中尺度噪声的高值区压暗，边缘不规则，不像横平竖直的色块
      tone -= smoothstep(0.56, 0.8, pavementNoise(pavementWorld / 2.2)) * 0.06 * fadeMedium;
    }
    if (pavementKind == 2 || pavementKind == 3) {
      // 轮迹：每条车道上两条被车轮压实的带；车道中间不被压，积灰略浅
      float track = max(pavementBand(laneU, 0.3), pavementBand(laneU, 0.7)) * framed * fadeLane;
      tone -= track * 0.07;
      tone += (1.0 - smoothstep(0.05, 0.22, abs(laneU - 0.5))) * framed * fadeLane * 0.02;
      // 顺着路的磨损条纹
      tone += (pavementNoise(vec2(laneU * 8.75, laneV * 0.2)) - 0.5) * 0.05 * fadeStreak * framed;
      // 车道之间的纵缝：宽度按屏幕像素定，车道窄到几个像素时淡出
      float seamPx = min(laneU, 1.0 - laneU) / max(laneFootprint, 1e-6);
      float seam = (1.0 - smoothstep(0.7, 1.7, seamPx)) * framed * (1.0 - smoothstep(0.04, 0.14, laneFootprint));
      tone -= seam * 0.18;
      if (pavementKind == 3) {
        // 非机动车道：红漆被磨掉的地方露出下面的沥青
        float wear = smoothstep(0.52, 0.78, pavementNoise(pavementWorld / 2.6)) * fadeMedium;
        diffuseColor.rgb = mix(diffuseColor.rgb, uPavementAsphalt, wear * 0.3);
      }
    }
    if (pavementKind == 4) {
      // 人行道：铺装砖。砖缝按像素宽度画、砖小到几个像素时淡出；每块砖的深浅差另按足迹淡出。
      // 错缝：每两行砖横向错开半块，和真实的错缝铺装（通铺）一样
      vec2 brick = tileCoord + vec2(mod(floor(tileCoord.y), 2.0) * 0.5, 0.0);
      vec2 d = abs(fract(brick - 0.5) - 0.5) / max(tileFootprint, vec2(1e-6));
      float joint = 1.0 - clamp(min(d.x, d.y) - 0.1, 0.0, 1.0);
      tone -= joint * fadeTile * 0.22;
      tone += (pavementHash(floor(brick)) - 0.5) * 0.1 * fadeTileTone;
      tone += (pavementNoise(pavementWorld / 0.45) - 0.5) * 0.06 * fadeGrain;
    }
    diffuseColor.rgb *= tone;
  }
}
`;

const PAINT_VERTEX_DECL = /* glsl */ `
varying vec3 vPavementPos;
`;

const PAINT_VERTEX_APPLY = /* glsl */ `
vPavementPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
`;

const PAINT_FRAGMENT_DECL = /* glsl */ `
varying vec3 vPavementPos;
uniform vec3 uPavementAsphalt;
${NOISE_GLSL}
`;

// 标线只有 10–45 cm 宽，磨损不能按 1.8 m 的大斑块铺：那样一条标线上只碰到一两块，看不出磨损，远看整条忽明忽暗。
// 改成两个尺度：漆面整体发旧（颜色不均匀）、磨掉的小坑，都按标线自己的足迹淡出。
const PAINT_FRAGMENT_APPLY = /* glsl */ `
{
  vec2 paintWorld = vPavementPos.xz;
  float fadeWorn = pavementFade(paintWorld / 0.55);
  float fadeGrain = pavementFade(paintWorld / 0.18);
  float fadeFleck = pavementFade(paintWorld / 0.06);
  // 漆面发旧：整条颜色不均匀，压暗一点
  float aged = pavementNoise(paintWorld / 0.55) * fadeWorn;
  // 磨掉的地方露出沥青：小坑，边缘柔和不冒出硬点
  float chipped = smoothstep(0.58, 0.82, pavementNoise(paintWorld / 0.18)) * fadeWorn;
  // 骨料顶穿漆面：细麻点
  float fleck = (pavementHash(floor(paintWorld / 0.06)) - 0.5) * fadeFleck;
  float worn = clamp(aged * 0.22 + chipped * 0.35 + fleck * 0.18, 0.0, 1.0);
  diffuseColor.rgb = mix(diffuseColor.rgb, uPavementAsphalt, worn * 0.8);
  diffuseColor.rgb *= 1.0 + (pavementNoise(paintWorld / 0.18) - 0.5) * 0.12 * fadeGrain;
}
`;

/**
 * 给路面材质加程序生成的细节。顶点带 aRoad（见 MeshBuilder 的 MeshData.road）时按路面类型画细节，
 * 不带时三个分量都是 0，按纯色画。
 */
export function patchPavementMaterial(material: Material): void {
  patch(material, 'pavement', SURFACE_VERTEX_DECL, SURFACE_VERTEX_APPLY, SURFACE_FRAGMENT_DECL, SURFACE_FRAGMENT_APPLY);
}

/** 给标线材质加漆面磨损：蹭掉的地方混向沥青色。 */
export function patchPaintMaterial(material: Material): void {
  patch(material, 'paint', PAINT_VERTEX_DECL, PAINT_VERTEX_APPLY, PAINT_FRAGMENT_DECL, PAINT_FRAGMENT_APPLY);
}

/** 接上细节补丁；材质原有的 onBeforeCompile、customProgramCacheKey 保留（地下视图的补丁也经这里串联）。 */
function patch(material: Material, key: string, vertexDecl: string, vertexApply: string, fragmentDecl: string, fragmentApply: string): void {
  const previous = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey.bind(material);
  const asphalt = { value: new Vector3(...COLORS.asphalt) };
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms, renderer) => {
    previous.call(material, shader, renderer);
    shader.uniforms.uPavementAsphalt = asphalt;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${vertexDecl}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${vertexApply}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${fragmentDecl}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${fragmentApply}`);
  };
  material.customProgramCacheKey = () => `${previousKey()}+tongtu-${key}`;
}
