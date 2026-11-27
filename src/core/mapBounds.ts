import { type CubicBezier, bezierPoint, subBezier } from './math/bezier';
import type { Vec2 } from './math/types';
import { CELL_SIZE } from './units';

// 地图范围（docs/design/traffic.md"对外出入口"）：以原点为中心、边长 8 km 的正方形，路不能修出这个范围。
// 落在边界上的断头节点是对外出入口。

/** 地图半边长（米）：x、y 都在 [-MAP_HALF_SIZE, MAP_HALF_SIZE] 内。 */
export const MAP_HALF_SIZE = 4000;
/** 地图边长（米）。 */
export const MAP_SIZE = MAP_HALF_SIZE * 2;
/** 判定"落在边界上"和"超出边界"的容差：半格。 */
export const MAP_EDGE_TOLERANCE = CELL_SIZE / 2;

/** 地图的四条边，按 core 坐标：y 向北、x 向东。 */
export type MapSide = 'north' | 'east' | 'south' | 'west';
/** 车道图里用的边编号（LaneGraph.borderSide）。 */
export const MAP_SIDES: readonly MapSide[] = ['north', 'east', 'south', 'west'];

export const MAP_SIDE_TEXT: Readonly<Record<MapSide, string>> = { north: '往北', east: '往东', south: '往南', west: '往西' };

/** 点是否在地图范围内（含容差）。 */
export function insideMap(p: Vec2): boolean {
  const lim = MAP_HALF_SIZE + MAP_EDGE_TOLERANCE;
  return Math.abs(p.x) <= lim && Math.abs(p.y) <= lim;
}

/** 点落在哪条边界上（离边界不超过容差）；不在边界上、或在地图外时为 null。两条边都挨着（角上）时取离得近的。 */
export function mapSideAt(p: Vec2): MapSide | null {
  if (!insideMap(p)) return null;
  const dx = MAP_HALF_SIZE - Math.abs(p.x);
  const dy = MAP_HALF_SIZE - Math.abs(p.y);
  if (Math.min(dx, dy) > MAP_EDGE_TOLERANCE) return null;
  if (dy <= dx) return p.y > 0 ? 'north' : 'south';
  return p.x > 0 ? 'east' : 'west';
}

function strictlyInside(p: Vec2): boolean {
  return Math.abs(p.x) <= MAP_HALF_SIZE && Math.abs(p.y) <= MAP_HALF_SIZE;
}

/** 把点挪到最近的边界上（只改超出的坐标），消掉二分求交点留下的误差。 */
function onEdge(p: Vec2): Vec2 {
  const clamp = (v: number) => Math.max(-MAP_HALF_SIZE, Math.min(MAP_HALF_SIZE, v));
  const x = clamp(p.x);
  const y = clamp(p.y);
  const dx = MAP_HALF_SIZE - Math.abs(x);
  const dy = MAP_HALF_SIZE - Math.abs(y);
  if (dx <= dy) return { x: Math.sign(x || 1) * MAP_HALF_SIZE, y };
  return { x, y: Math.sign(y || 1) * MAP_HALF_SIZE };
}

/** 采样步数：8 km 内的修路曲线，每步不超过几十米，不会漏掉一次穿出又穿回。 */
const CLIP_SAMPLES = 256;

/**
 * 把曲线截在地图边界上：keep 端在图内，从这一端出发第一次穿出边界处切开，返回留在图内的一段（keep 端不变）。
 * 整条都在图内时返回原曲线；keep 端在图外时返回 null。
 */
export function clipBezierToMap(c: CubicBezier, keep: 'start' | 'end'): CubicBezier | null {
  const at = (u: number) => bezierPoint(c, keep === 'start' ? u : 1 - u);
  if (!strictlyInside(at(0))) return null;
  let inside = 0;
  let outside = -1;
  for (let i = 1; i <= CLIP_SAMPLES; i++) {
    const u = i / CLIP_SAMPLES;
    if (strictlyInside(at(u))) inside = u;
    else {
      outside = u;
      break;
    }
  }
  if (outside < 0) return c;
  for (let k = 0; k < 50; k++) {
    const mid = (inside + outside) / 2;
    if (strictlyInside(at(mid))) inside = mid;
    else outside = mid;
  }
  const cut = keep === 'start' ? subBezier(c, 0, inside) : subBezier(c, 1 - inside, 1);
  return keep === 'start' ? { ...cut, p3: onEdge(cut.p3) } : { ...cut, p0: onEdge(cut.p0) };
}
