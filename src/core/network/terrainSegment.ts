import { type SmoothedTerrain, TERRAIN_END_BAND, TERRAIN_STEP, smoothedTerrain, terrainSurface, terrainWindow } from '../geometry/terrainProfile';
import { frameAt } from '../math/curve';
import { GROUND_BAND } from '../geometry/tunnel';
import { type Ground, nodeHeightAboveGround } from '../ground';
import type { Vec2 } from '../math/types';
import { speedOf } from './segmentSpeed';
import type { NetworkView, ReadonlyRoadNode, ReadonlyRoadSegment } from './view';

/**
 * 路段是不是贴地路段：profile 为 terrain、地面不是平地、两端节点离地高度绝对值不超过 TERRAIN_END_BAND。
 * 一端离地更高的路段（引桥、下穿坡道）按直线走，字段保留。
 */
export function isTerrainSegment(view: NetworkView, seg: ReadonlyRoadSegment): boolean {
  if (seg.profile !== 'terrain' || view.ground.flat) return false;
  const a = view.getNode(seg.start);
  const b = view.getNode(seg.end);
  if (!a || !b) return false;
  return Math.abs(nodeHeightAboveGround(view, a)) <= TERRAIN_END_BAND && Math.abs(nodeHeightAboveGround(view, b)) <= TERRAIN_END_BAND;
}

/** 节点连着贴地路段：节点高程是路面高程，可低于原始地形数米（路堑），不当作隧道，掉头开口、横道、平面路口按地面处理。 */
export function nodeOnTerrain(view: NetworkView, node: ReadonlyRoadNode): boolean {
  return node.segments.some((id) => {
    const seg = view.getSegment(id);
    return seg !== undefined && isTerrainSegment(view, seg);
  });
}

/** 贴地路段沿中心线的平顺地形；不是贴地路段时为 null。 */
export function terrainOf(view: NetworkView, seg: ReadonlyRoadSegment): SmoothedTerrain | null {
  if (!isTerrainSegment(view, seg)) return null;
  const curve = view.getCurve(seg.id);
  if (!curve) return null;
  return smoothedTerrain(curve, view.ground, terrainWindow(speedOf(view, seg)));
}

/** 贴地路段路面上相邻采样点（间距约 4 m）之间坡度绝对值最大的一处，沿 start → end 方向（上坡为正）；不是贴地路段时为 null。 */
export function terrainMaxGrade(view: NetworkView, seg: ReadonlyRoadSegment): number | null {
  const t = terrainOf(view, seg);
  if (!t) return null;
  const L = view.getCurve(seg.id)!.length;
  const z0 = view.getNode(seg.start)!.elevation;
  const z1 = view.getNode(seg.end)!.elevation;
  const n = t.samples.length - 1;
  let best = 0;
  let prev = terrainSurface(0, 0, L, z0, z1, t.at);
  for (let k = 1; k <= n; k++) {
    const z = terrainSurface(k * t.step, 0, L, z0, z1, t.at);
    const g = (z - prev) / t.step;
    if (Math.abs(g) > Math.abs(best)) best = g;
    prev = z;
  }
  return best;
}

/**
 * 贴地路段路面（含中心线和两侧路缘）高出或低于原始地形的最大值（米，取绝对值）；不是贴地路段时为 0。
 * 路缘按横断面总宽的一半从中心线向两侧取，用曲线采样点的法向。
 */
export function terrainCutFill(view: NetworkView, seg: ReadonlyRoadSegment, halfWidth: number): number {
  const t = terrainOf(view, seg);
  if (!t) return 0;
  const c = view.getCurve(seg.id)!;
  const z0 = view.getNode(seg.start)!.elevation;
  const z1 = view.getNode(seg.end)!.elevation;
  let worst = 0;
  const n = Math.max(1, Math.ceil(c.length / TERRAIN_STEP));
  for (let k = 0; k <= n; k++) {
    const s = (c.length * k) / n;
    const f = frameAt(c, s);
    const z = terrainSurface(s, 0, c.length, z0, z1, t.at);
    for (const side of [0, -1, 1]) {
      const x = f.point.x - f.tangent.y * halfWidth * side;
      const y = f.point.y + f.tangent.x * halfWidth * side;
      worst = Math.max(worst, Math.abs(z - view.ground.heightAt(x, y)));
    }
  }
  return worst;
}

/** 一笔新路的两端都在地面带内（离地不超过 GROUND_BAND），且地面不是平地：可以写 profile: 'terrain'。 */
export function canHugTerrain(ground: Ground, ends: readonly { readonly position: Vec2; readonly elevation: number }[]): boolean {
  return !ground.flat && ends.every((e) => Math.abs(e.elevation - ground.heightAt(e.position.x, e.position.y)) <= GROUND_BAND);
}
