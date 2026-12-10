import type { Vec2, Vec3 } from './math/types';

// 地面高度（docs/design/terrain.md）。
// 节点高程、路面高程都是绝对高度，与地面无关；离地高度 = 高程 − ground.heightAt(x, y)。
// 凡是"与地面比"的判断（高程下限、是不是地面道路、桥面和桥墩、相机目标点、光标拾取）都通过 Ground 取地面高度，
// 不得写死 0。"路与路比"的判断（同层、净空、吸附高差）直接比较高程，不经过 Ground。

export interface Ground {
  /** (x, y) 处的地面高程（米）。同样的参数必须返回同样的值：校验、规划和工具对同一点各算一次，结果要一致。 */
  heightAt(x: number, y: number): number;
  /** 处处等高。为 true 时拾取直接与水平面求交，不必沿射线逐步查找。 */
  readonly flat: boolean;
  /**
   * (x, y) 处的水面高程（米）；该点没有水（地面高于水面）时为 -Infinity。heightAt 始终是河床 / 湖底的高度，
   * 离地高度、桥墩、隧道深度都从它算；桥下净空从水面算。没有这个方法的地面（平地、测试替身）处处无水。
   */
  readonly waterLevelAt?: (x: number, y: number) => number;
  /**
   * (x, y) 到最近一条河中心线的距离和那条河的宽度；没有河（没有水系、只有湖）时为 null。湖没有中心线。
   * 没有这个方法的地面里的水都当大河、没有通航孔（见 water.ts）。
   */
  readonly riverAt?: (x: number, y: number) => RiverInfo | null;
}

export interface RiverInfo {
  /** 到中心线的水平距离（米）。 */
  readonly distance: number;
  /** 整条河的宽度（米）。 */
  readonly width: number;
}

/** 水深（米）：水面减河床，没有水为 0。 */
export function waterDepthAt(ground: Ground, x: number, y: number): number {
  const level = ground.waterLevelAt?.(x, y) ?? -Infinity;
  return level === -Infinity ? 0 : Math.max(0, level - ground.heightAt(x, y));
}

/** 平地：处处为 0。 */
export const FLAT_GROUND: Ground = Object.freeze({ heightAt: () => 0, flat: true });

/** 带地面的对象（NetworkView 和测试里的替身都满足）。 */
export interface HasGround {
  readonly ground: Ground;
}

/** 点 p 处高程 z 的离地高度。 */
export function heightAboveGround(view: HasGround, p: Vec2, z: number): number {
  return z - view.ground.heightAt(p.x, p.y);
}

/** 节点的离地高度。 */
export function nodeHeightAboveGround(view: HasGround, node: { readonly position: Vec2; readonly elevation: number }): number {
  return heightAboveGround(view, node.position, node.elevation);
}

/** 沿射线查找交点的最远距离（米）：地图 8 km 见方，相机最远 3 km。 */
const RAY_MAX_DISTANCE = 20000;
/** 查找步长：近处 0.5 m，往远处按距离的 0.5% 放大。地形起伏的尺度大于步长时不会漏掉交点。 */
const RAY_MIN_STEP = 0.5;
const RAY_STEP_RATIO = 0.005;
/** 找到跨过地面的一步后二分的次数：步长最大约 100 m，40 次后误差在 1e-10 m 以下。 */
const RAY_BISECT_STEPS = 40;

/**
 * 射线与"离地 height 的曲面"（z = ground.heightAt(x, y) + height）的第一个交点；没有交点时为 null。
 * direction 不必是单位向量。平地时与水平面求交（射线平行于水平面、或交点在起点之后时为 null）；
 * 起伏地面时从起点沿射线逐步查找第一次从曲面上方穿到下方的位置，起点已在曲面下方时为 null。
 */
export function rayGroundHit(origin: Vec3, direction: Vec3, ground: Ground, height = 0): Vec3 | null {
  const len = Math.hypot(direction.x, direction.y, direction.z);
  if (!(len > 0)) return null;
  const dx = direction.x / len;
  const dy = direction.y / len;
  const dz = direction.z / len;
  const at = (t: number): Vec3 => ({ x: origin.x + dx * t, y: origin.y + dy * t, z: origin.z + dz * t });
  if (ground.flat) {
    const z = ground.heightAt(origin.x, origin.y) + height;
    if (dz === 0) return null;
    const t = (z - origin.z) / dz;
    if (t < 0) return null;
    // 交点的 z 直接取曲面高度，不用 origin.z + dz·t 的舍入结果
    const p = at(t);
    return { x: p.x, y: p.y, z };
  }
  // 离地高度 0 的拾取：光标在水面上时取水面（看到的是水面，不是河床）；抬高的拾取（画桥面等）仍按河床算
  const surface = (x: number, y: number): number => {
    const bed = ground.heightAt(x, y);
    return height === 0 && ground.waterLevelAt ? Math.max(bed, ground.waterLevelAt(x, y)) : bed + height;
  };
  const gap = (t: number): number => {
    const p = at(t);
    return p.z - surface(p.x, p.y);
  };
  if (gap(0) <= 0) return null;
  let t0 = 0;
  while (t0 < RAY_MAX_DISTANCE) {
    const t1 = Math.min(RAY_MAX_DISTANCE, t0 + Math.max(RAY_MIN_STEP, t0 * RAY_STEP_RATIO));
    if (gap(t1) <= 0) {
      let lo = t0;
      let hi = t1;
      for (let i = 0; i < RAY_BISECT_STEPS; i++) {
        const mid = (lo + hi) / 2;
        if (gap(mid) > 0) lo = mid;
        else hi = mid;
      }
      const p = at(hi);
      return { x: p.x, y: p.y, z: surface(p.x, p.y) };
    }
    t0 = t1;
  }
  return null;
}
