import { DataTexture, FloatType, type Material, NearestFilter, RedFormat, type Texture, type WebGLProgramParametersWithUniforms, Vector4 } from 'three';
import type { Ground } from '../core/ground';
import type { SegmentTunnel } from '../core/geometry/tunnel';
import type { Vec3 } from '../core/math/types';
import { TERRAIN_CELL, TERRAIN_CELLS, TERRAIN_ORIGIN, TERRAIN_SIZE } from '../core/terrain/heightmap';
import { terrainHeights } from './terrainMesh';

// 地下视图（决策记录"隧道建造与地下视图"）：透视范围里离地 XRAY_ABOVE 以上的东西改成稀疏网点，露出下面的隧道。
// 着色器按片元的世界坐标判断，各材质共用 patchXray 这一段补丁；绘制仍是不透明的，深度正确，块之间不用排序。

/** 离地高度高于它的片元才会被丢掉（米）；隧道敞开段、暗埋段的路面都比它低。 */
export const XRAY_ABOVE = -0.5;
/** 透视核心区里保留的像素比例；其余丢掉。 */
export const XRAY_KEEP = 0.25;
/** 沿线范围最多的线段数（uniform 数组长度）。 */
export const MAX_CAPSULES = 48;
/** 沿线范围：路面外缘再往外多少米完全透视，再往外这么多米渐变到不透。 */
const CORRIDOR_FADE = 6;
/** 光标圆：核心区半径占整个半径的比例。 */
const CIRCLE_CORE = 0.6;

/** 沿线范围：一串线段（Three.js 坐标 x、z），点到线段的距离不超过 half 时才有透视。 */
export interface Corridor {
  /** 每条线段 4 个数：x1, z1, x2, z2。 */
  readonly capsules: readonly number[];
  readonly half: number;
}

export interface XrayUniforms {
  /** x, z（Three.js 坐标）、半径、是否开启（0 / 1）。 */
  readonly circle: { value: Vector4 };
  /** 整个画面透视（手动打开）、总开关。x = 总开关，y = 整片。 */
  readonly flags: { value: Vector4 };
  /** x = 线段数，y = 范围半宽。 */
  readonly corridorInfo: { value: Vector4 };
  readonly corridor: { value: Vector4[] };
  /** 高度图纹理（R32F，每个高度值一个像素）；平地时是 1 × 1 的占位。 */
  readonly heights: { value: Texture };
  /** x = 地面是否起伏（0 / 1），y = 高度图西南角坐标，z = 格距，w = 每边格数；平地时全 0，地面高度取 0。 */
  readonly groundInfo: { value: Vector4 };
}

function placeholderTexture(): DataTexture {
  const texture = new DataTexture(new Float32Array(1), 1, 1, RedFormat, FloatType);
  texture.needsUpdate = true;
  return texture;
}

const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** 透视状态：着色器的 uniform，以及与着色器同一套算法的 JS 版本（拾取用）。 */
export class XrayView {
  readonly uniforms: XrayUniforms = {
    circle: { value: new Vector4(0, 0, 1, 0) },
    flags: { value: new Vector4(0, 0, 0, 0) },
    corridorInfo: { value: new Vector4(0, 0, 0, 0) },
    corridor: { value: Array.from({ length: MAX_CAPSULES }, () => new Vector4()) },
    heights: { value: placeholderTexture() },
    groundInfo: { value: new Vector4(0, 0, 0, 0) },
  };
  private corridorCapsules: readonly number[] = [];

  /** 换路网时调用：着色器按新地面取离地高度。 */
  setGround(ground: Ground): void {
    const old = this.uniforms.heights.value;
    if (ground.flat) {
      this.uniforms.groundInfo.value.set(0, 0, 0, 0);
      this.uniforms.heights.value = placeholderTexture();
    } else {
      const texture = new DataTexture(terrainHeights(ground), TERRAIN_SIZE, TERRAIN_SIZE, RedFormat, FloatType);
      texture.minFilter = NearestFilter;
      texture.magFilter = NearestFilter;
      texture.needsUpdate = true;
      this.uniforms.heights.value = texture;
      this.uniforms.groundInfo.value.set(1, TERRAIN_ORIGIN, TERRAIN_CELL, TERRAIN_CELLS);
    }
    old.dispose();
  }

  dispose(): void {
    this.uniforms.heights.value.dispose();
  }

  get active(): boolean {
    return this.uniforms.flags.value.x > 0.5;
  }

  /** all：整片透视；circle：光标圆；corridor：沿线；三者都没有时关闭。 */
  configure(all: boolean, circle: boolean, corridor: Corridor | null): void {
    const on = all || circle || corridor !== null;
    this.uniforms.flags.value.set(on ? 1 : 0, all ? 1 : 0, 0, 0);
    this.uniforms.circle.value.w = circle ? 1 : 0;
    this.corridorCapsules = corridor?.capsules ?? [];
    const n = Math.min(MAX_CAPSULES, this.corridorCapsules.length / 4);
    this.uniforms.corridorInfo.value.set(n, corridor?.half ?? 0, 0, 0);
    for (let i = 0; i < n; i++) {
      const c = this.corridorCapsules;
      this.uniforms.corridor.value[i]!.set(c[4 * i]!, c[4 * i + 1]!, c[4 * i + 2]!, c[4 * i + 3]!);
    }
  }

  /** 光标圆的位置（core 坐标）和半径（米）。 */
  setCircle(x: number, y: number, radius: number): void {
    this.uniforms.circle.value.set(x, -y, radius, this.uniforms.circle.value.w);
  }

  /** 点（core 坐标）上的透视强度：0 不透，1 核心区。与着色器 xrayMask 同一套算法。 */
  maskAt(x: number, y: number): number {
    if (!this.active) return 0;
    if (this.uniforms.flags.value.y > 0.5) return 1;
    const tz = -y;
    let m = 0;
    const c = this.uniforms.circle.value;
    if (c.w > 0.5) m = 1 - smoothstep(c.z * CIRCLE_CORE, c.z, Math.hypot(x - c.x, tz - c.y));
    const info = this.uniforms.corridorInfo.value;
    let best = Infinity;
    for (let i = 0; i < info.x; i++) {
      const s = this.uniforms.corridor.value[i]!;
      best = Math.min(best, segmentDistance(x, tz, s.x, s.y, s.z, s.w));
    }
    if (info.x > 0) m = Math.max(m, 1 - smoothstep(Math.max(0, info.y - CORRIDOR_FADE), info.y, best));
    return m;
  }
}

function segmentDistance(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  const t = len2 < 1e-9 ? 0 : Math.min(1, Math.max(0, ((px - ax) * dx + (pz - az) * dz) / len2));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

/**
 * 路段隧道部分的沿线范围：每段敞开段、暗埋段取左右外缘的中点连成中心线，
 * 线段数超过 MAX_CAPSULES 时均匀抽稀（透视范围边缘本来就是渐变的，抽稀不影响观感）。没有隧道部分时为 null。
 */
export function corridorOf(tunnels: readonly SegmentTunnel[]): Corridor | null {
  const lines: { x: number; z: number }[][] = [];
  let halfWidth = 0;
  for (const t of tunnels) {
    for (const p of t.pieces) {
      const n = Math.min(p.left.length, p.right.length);
      if (n < 2) continue;
      const line: { x: number; z: number }[] = [];
      for (let i = 0; i < n; i++) {
        const l = p.left[i]!;
        const r = p.right[i]!;
        halfWidth = Math.max(halfWidth, Math.hypot(l.x - r.x, l.y - r.y) / 2);
        line.push(mid(l, r));
      }
      lines.push(line);
    }
  }
  if (lines.length === 0) return null;
  // 每条线至少 1 段；抽稀步长逐步加大，直到总段数不超过 MAX_CAPSULES（线数本身超过时按线数，后面的线被丢）
  const indicesOf = (n: number, step: number): number[] => {
    const idx: number[] = [];
    for (let i = 0; i < n - 1; i += step) idx.push(i);
    idx.push(n - 1);
    return idx;
  };
  let step = 1;
  const count = (): number => lines.reduce((s, l) => s + indicesOf(l.length, step).length - 1, 0);
  while (count() > MAX_CAPSULES && step < 1024) step *= 2;
  const capsules: number[] = [];
  for (const line of lines) {
    const idx = indicesOf(line.length, step);
    for (let j = 0; j + 1 < idx.length; j++) {
      const p = line[idx[j]!]!;
      const q = line[idx[j + 1]!]!;
      capsules.push(p.x, p.z, q.x, q.z);
    }
  }
  return { capsules: capsules.slice(0, MAX_CAPSULES * 4), half: halfWidth + CORRIDOR_FADE * 2 };
}

/** 外缘点的中点，转成 Three.js 的 (x, z)。 */
function mid(a: Vec3, b: Vec3): { x: number; z: number } {
  return { x: (a.x + b.x) / 2, z: -(a.y + b.y) / 2 };
}

const vertexDecl = (allHeights: boolean): string => `varying vec3 vXrayPos;${allHeights ? '\nattribute float aSkirt;\nvarying float vSkirt;' : ''}`;
const vertexApply = (allHeights: boolean): string => `vXrayPos = (modelMatrix * vec4(transformed, 1.0)).xyz;${allHeights ? '\nvSkirt = aSkirt;' : ''}`;

const fragmentDecl = (allHeights: boolean): string => /* glsl */ `
varying vec3 vXrayPos;
${allHeights ? 'varying float vSkirt;' : ''}
uniform sampler2D uXrayHeights;
uniform vec4 uXrayGround;

// 与 HeightmapGround.heightAt 同一套三角形插值：格子沿左下—右上对角线分成两个三角形
float xrayGroundHeight(vec2 p) {
  if (uXrayGround.x < 0.5) return 0.0;
  // Three.js 的 z 是 core 的 −y
  vec2 g = clamp((vec2(p.x, -p.y) - uXrayGround.y) / uXrayGround.z, vec2(0.0), vec2(uXrayGround.w));
  ivec2 ij = ivec2(min(floor(g), vec2(uXrayGround.w - 1.0)));
  vec2 f = g - vec2(ij);
  float h00 = texelFetch(uXrayHeights, ij, 0).r;
  float h10 = texelFetch(uXrayHeights, ij + ivec2(1, 0), 0).r;
  float h01 = texelFetch(uXrayHeights, ij + ivec2(0, 1), 0).r;
  float h11 = texelFetch(uXrayHeights, ij + ivec2(1, 1), 0).r;
  return f.x >= f.y ? h00 + f.x * (h10 - h00) + f.y * (h11 - h10) : h00 + f.x * (h11 - h01) + f.y * (h01 - h00);
}

uniform vec4 uXrayCircle;
uniform vec4 uXrayFlags;
uniform vec4 uXrayCorridorInfo;
uniform vec4 uXrayCorridor[${MAX_CAPSULES}];

float xraySegmentDistance(vec2 p, vec2 a, vec2 b) {
  vec2 d = b - a;
  float len2 = dot(d, d);
  float t = len2 < 1e-9 ? 0.0 : clamp(dot(p - a, d) / len2, 0.0, 1.0);
  return length(p - (a + t * d));
}

float xrayMask(vec2 p) {
  if (uXrayFlags.y > 0.5) return 1.0;
  float m = 0.0;
  if (uXrayCircle.w > 0.5) m = 1.0 - smoothstep(uXrayCircle.z * ${CIRCLE_CORE.toFixed(2)}, uXrayCircle.z, distance(p, uXrayCircle.xy));
  int n = int(uXrayCorridorInfo.x);
  if (n > 0) {
    float best = 1e9;
    for (int i = 0; i < ${MAX_CAPSULES}; i++) {
      if (i >= n) break;
      vec4 s = uXrayCorridor[i];
      best = min(best, xraySegmentDistance(p, s.xy, s.zw));
    }
    m = max(m, 1.0 - smoothstep(max(0.0, uXrayCorridorInfo.y - ${CORRIDOR_FADE.toFixed(1)}), uXrayCorridorInfo.y, best));
  }
  return m;
}

const float xrayBayer[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);

void xrayDiscard() {
  if (uXrayFlags.x < 0.5) return;
  ${allHeights ? '' : `if (vXrayPos.y - xrayGroundHeight(vXrayPos.xz) < ${XRAY_ABOVE.toFixed(2)}) return;`}
  float m = xrayMask(vXrayPos.xz);
  if (m <= 0.0) return;
  ivec2 q = ivec2(mod(gl_FragCoord.xy, 4.0));
  float threshold = (xrayBayer[q.x + q.y * 4] + 0.5) / 16.0;
  ${allHeights ? 'if (vSkirt > 0.5) discard;' : ''}
  if (threshold >= 1.0 - (1.0 - ${XRAY_KEEP.toFixed(2)}) * m) discard;
}
`;

/**
 * 给材质接上网点透视：片元离地高于 XRAY_ABOVE 且在透视范围里时按网点丢掉。
 * 材质原有的 onBeforeCompile、customProgramCacheKey 保留。离地高度 = 片元世界高程 − 该处地面高度（取自高度图纹理）。
 * allHeights 为真时不比较高度，范围内的片元一律丢掉：草地本身用它（裙边在地面以下，也要丢）。
 */
export function patchXray(material: Material, view: XrayView, allHeights = false): void {
  const previous = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey.bind(material);
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms, renderer) => {
    previous.call(material, shader, renderer);
    shader.uniforms.uXrayCircle = view.uniforms.circle;
    shader.uniforms.uXrayFlags = view.uniforms.flags;
    shader.uniforms.uXrayCorridorInfo = view.uniforms.corridorInfo;
    shader.uniforms.uXrayCorridor = view.uniforms.corridor;
    shader.uniforms.uXrayHeights = view.uniforms.heights;
    shader.uniforms.uXrayGround = view.uniforms.groundInfo;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${vertexDecl(allHeights)}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${vertexApply(allHeights)}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${fragmentDecl(allHeights)}`)
      .replace('void main() {', 'void main() {\n  xrayDiscard();');
  };
  material.customProgramCacheKey = () => `${previousKey()}+tongtu-xray${allHeights ? '-all' : ''}`;
}
