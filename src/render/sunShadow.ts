import { MathUtils, MeshDepthMaterial, RGBADepthPacking, Vector3 } from 'three';
import { toThree } from './coords';

/** 太阳方向（core 坐标：从西南偏南高处照下来），从目标点指向太阳，只用于决定方向光位置。 */
export const SUN_DIRECTION = toThree({ x: -0.45, y: -0.6, z: 0.5 }).normalize();
export const SUN_DISTANCE = 1500;

/** 阴影相机覆盖的半边长（米）：跟随相机目标点，按相机距离缩放。 */
const HALF_PER_DISTANCE = 0.9;
const HALF_MIN = 40;
const HALF_MAX = 1200;

/** 调色开启时的 PCF 采样半径基准（纹素），按距离反缩放后限制在这个区间。 */
const RADIUS_BASE = 4;
const RADIUS_MIN = 1;
const RADIUS_MAX = 6;

/**
 * 太阳阴影的参数。调色开启时用高分辨率、光源空间纹素对齐的一组；
 * 关闭调色（?look=off）时用旧的一组，画面与改动前一致。
 */
export interface SunShadowSettings {
  /** 阴影图边长（像素）。 */
  readonly mapSize: number;
  readonly bias: number;
  readonly normalBias: number;
  /** 目标点是否按光源相机的纹素网格对齐（见 `snapSunTarget`）。 */
  readonly snapToLight: boolean;
}

/** 调色开启时：4096 阴影图，按距离缩放的 PCF 采样半径，半影在屏幕上约 3～5 像素宽。 */
export const GRADED_SUN_SHADOW: SunShadowSettings = {
  mapSize: 4096,
  bias: -0.0005,
  normalBias: 0.05,
  snapToLight: true,
};

/** 关闭调色时（?look=off）：PCFShadowMap 默认参数，与低多边形画面定案时一致。 */
export const LEGACY_SUN_SHADOW: SunShadowSettings = {
  mapSize: 2048,
  bias: -0.0005,
  normalBias: 0.05,
  snapToLight: false,
};

/** 阴影相机覆盖的半边长（米）：相机越远覆盖越大，上下限保证近距离够细、全城时盖住视野。 */
export function shadowHalf(distance: number): number {
  return MathUtils.clamp(distance * HALF_PER_DISTANCE, HALF_MIN, HALF_MAX);
}

/**
 * PCF 采样半径（纹素）。中距离时间距和覆盖范围同步变大，纹素在屏幕上约半个像素，用固定半径；
 * 覆盖范围被上下限截住时（很近、很远）一个纹素在屏幕上的大小变了，半径按 相机距离 / 覆盖半宽
 * 反向缩放，半影在屏幕上保持两三像素宽，近处不糊、拉远不硬。关闭调色时用旧值 1。
 */
export function shadowRadius(distance: number, graded: boolean): number {
  if (!graded) return 1;
  const radius = (RADIUS_BASE * HALF_PER_DISTANCE * distance) / shadowHalf(distance);
  return MathUtils.clamp(radius, RADIUS_MIN, RADIUS_MAX);
}

// 光源相机的右、上轴（世界坐标，长度 1）。方向光方向固定，这两个轴也固定：
// three.js 的 lookAt 用世界 +Y 作 up，相机 z 轴 = 目标到光源方向，x = up × z，y = z × x。
export const LIGHT_RIGHT = new Vector3().crossVectors(new Vector3(0, 1, 0), SUN_DIRECTION).normalize();
export const LIGHT_UP = new Vector3().crossVectors(SUN_DIRECTION, LIGHT_RIGHT).normalize();

/**
 * 阴影相机的目标点：沿光源相机的右、上轴把目标点对齐到纹素网格（覆盖宽度 2 × half，分成 mapSize 个纹素）。
 * 目标点平移整数个纹素时，光源相机也平移整数个纹素，阴影图的内容整体平移，每个像素的采样结果不变——
 * 平移相机时阴影不闪。按世界 x/z 轴取整做不到这一点：世界轴和光源相机的轴一般不平行，移动一段世界距离
 * 在阴影图里是小数个纹素。
 */
export function snapSunTarget(target: Vector3, half: number, mapSize: number, out: Vector3): Vector3 {
  const texel = (2 * half) / mapSize;
  const u = target.dot(LIGHT_RIGHT);
  const v = target.dot(LIGHT_UP);
  return out
    .copy(target)
    .addScaledVector(LIGHT_RIGHT, Math.round(u / texel) * texel - u)
    .addScaledVector(LIGHT_UP, Math.round(v / texel) * texel - v);
}

/** 旧的目标点对齐（?look=off）：按世界 x/z 轴取整，y 保持目标点高度。 */
export function snapSunTargetWorld(target: Vector3, half: number, mapSize: number, out: Vector3): Vector3 {
  const texel = (2 * half) / mapSize;
  return out.set(Math.round(target.x / texel) * texel, target.y, Math.round(target.z / texel) * texel);
}

/** URL 参数 ?curbshadow=off 关闭路缘、分隔带、人行道侧面等墙面的太阳阴影；默认开启。 */
export function parseCurbShadow(search: string): boolean {
  return new URLSearchParams(search).get('curbshadow') !== 'off';
}

/** URL 参数 ?carshadow=off 关闭车辆的太阳阴影（贴地阴影照旧）；默认开启。 */
export function parseCarShadow(search: string): boolean {
  return new URLSearchParams(search).get('carshadow') !== 'off';
}

/**
 * 近光源方向多推的深度余量（0..1 的深度单位，约 6 cm）。要小于墙面与墙顶面沿光线的深度差（15 cm 墙约 27 cm），
 * 否则邻近的顶面被判为在阴影里；又要大于阴影图纹素内的深度起伏。
 */
const CASTER_PUSH_MARGIN = 0.00002;

/**
 * 低矮投影体（路缘墙面）用的阴影深度材质。全局 bias 是负数，会把受光面往光源方向推（约 1.5 m），
 * 比路缘高得多，路缘的影子被整个吃掉；这里把投影体的深度同样往光源方向推，推的量只作用在这些物体上，
 * 不改全局 bias，树和高架的阴影不变。推动沿光线方向，影子在光源空间的位置不变。
 */
export function createLowCasterDepthMaterial(bias: number): MeshDepthMaterial {
  const material = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
  // 阴影相机是正交的，gl_Position.z 的范围 −1..1，对应深度 0..1，所以乘 2
  const push = (2 * (Math.max(0, -bias) + CASTER_PUSH_MARGIN)).toFixed(6);
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      '#include <project_vertex>',
      `#include <project_vertex>\n  gl_Position.z -= ${push};`,
    );
  };
  return material;
}
