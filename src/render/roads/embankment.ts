import type { Ground } from '../../core/ground';
import type { Vec2, Vec3 } from '../../core/math/types';
import type { MeshBuilder } from './MeshBuilder';
import { COLORS } from './palette';

// 路基边坡：贴地路段和地面路口的路面与原始地形之间的高差，画成 1 : 1.5 的斜坡（docs/design/terrain.md）。
// 不存数据，由路面外缘的折线和地形推出。

/** 边坡的水平距离与高差之比。 */
export const SLOPE_RATIO = 1.5;
/** 边坡水平宽度的上限（米）；地形陡于边坡时找不到交点，画到这里为止（路基高度上限 6 m 对应 9 m 宽）。 */
export const SLOPE_MAX_WIDTH = 12;
/** 路面外缘与地形的高差小于此值（米）不画边坡。 */
const MIN_DIFF = 0.02;
/** 沿外法向找交点的步长和二分次数。 */
const SEARCH_STEP = 1;
const BISECT_STEPS = 6;
/** 外缘折线重新取点的最大间距（米）：地形格距 16 m，边坡宽度随地形变化。 */
const SAMPLE_STEP = 4;

/**
 * 路面外缘上点 p（z 为路面高程）沿水平单位方向 n 的边坡宽度：边坡面（填方向下、挖方向上）与地形相交处到 p 的距离。
 * 高差小于 MIN_DIFF 时为 0。
 */
export function slopeWidth(ground: Ground, p: Vec3, n: Vec2): number {
  const diff = p.z - ground.heightAt(p.x, p.y);
  if (Math.abs(diff) < MIN_DIFF) return 0;
  // 填方（路面高于地形）边坡向下，挖方向上；slopeZ 与地形的差乘 sign 后从正变到 0 就是交点
  const sign = diff > 0 ? 1 : -1;
  const gap = (d: number): number => sign * (p.z - (sign * d) / SLOPE_RATIO - ground.heightAt(p.x + n.x * d, p.y + n.y * d));
  let near = 0;
  for (let d = SEARCH_STEP; d <= SLOPE_MAX_WIDTH; d += SEARCH_STEP) {
    if (gap(d) <= 0) {
      let far = d;
      for (let i = 0; i < BISECT_STEPS; i++) {
        const mid = (near + far) / 2;
        if (gap(mid) <= 0) far = mid;
        else near = mid;
      }
      return far;
    }
    near = d;
  }
  return SLOPE_MAX_WIDTH;
}

/** 折线按最大间距 SAMPLE_STEP 加密（保留原有的点）。 */
function densify(edge: readonly Vec3[]): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i < edge.length; i++) {
    const a = edge[i]!;
    out.push(a);
    const b = edge[i + 1];
    if (!b) break;
    const parts = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / SAMPLE_STEP);
    for (let k = 1; k < parts; k++) {
      const t = k / parts;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });
    }
  }
  return out;
}

/** 折线每点处的水平单位外法向：取相邻两段方向之和的垂线；side 为 1 取左侧（切向逆时针转 90°），-1 取右侧。 */
function normals(edge: readonly Vec3[], side: 1 | -1): Vec2[] {
  return edge.map((p, i) => {
    const a = edge[Math.max(0, i - 1)]!;
    const b = edge[Math.min(edge.length - 1, i + 1)]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: (-(b.y - a.y) / len) * side, y: ((b.x - a.x) / len) * side };
  });
}

/**
 * 沿路面外缘 edge 画边坡，并把边坡覆盖的范围写进挖开层。side 是外侧在前进方向的哪一边：1 左、-1 右。
 * 地面是平地、或外缘与地形没有高差时什么都不写。
 */
export function addEmbankment(edge: readonly Vec3[], side: 1 | -1, ground: Ground, surface: MeshBuilder, cutout: MeshBuilder): void {
  if (ground.flat || edge.length < 2) return;
  const pts = densify(edge);
  const ns = normals(pts, side);
  const widths = pts.map((p, i) => slopeWidth(ground, p, ns[i]!));
  const toe = (i: number): Vec3 => {
    const p = pts[i]!;
    const d = widths[i]!;
    const diff = p.z - ground.heightAt(p.x, p.y);
    return { x: p.x + ns[i]!.x * d, y: p.y + ns[i]!.y * d, z: p.z - (Math.sign(diff) * d) / SLOPE_RATIO };
  };
  for (let i = 0; i + 1 < pts.length; i++) {
    if (widths[i]! === 0 && widths[i + 1]! === 0) continue;
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const ta = toe(i);
    const tb = toe(i + 1);
    surface.quad(a, b, tb, ta, COLORS.embankment, { x: 0, y: 0, z: 1 });
    cutout.quadUp(a, b, tb, ta, COLORS.embankment);
  }
}
