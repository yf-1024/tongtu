import { GROUND_BAND } from '../geometry/tunnel';
import type { Vec2 } from '../math/types';
import type { SnapTarget } from './operations';
import type { PlanBase } from './planBase';
import type { RampPoint } from './rampPath';
import { isTerrainSegment, nodeOnTerrain } from './terrainSegment';
import type { SegmentId } from './types';

// 匝道贴地（RoadSegment.profile）：近端接在贴地的主线上或在地面上，远端和各中间点在地面上时，整条匝道贴地。
// 一端或某个中间点离地面高（跨线桥匝道），整条匝道按直线走。

const onGround = (base: PlanBase, p: Vec2, z: number): boolean => Math.abs(z - base.ground.heightAt(p.x, p.y)) <= GROUND_BAND;

/** 匝道远端是否在地面上：已有节点或路段是贴地的，或空地点离地不超过 GROUND_BAND。 */
function farOnGround(base: PlanBase, far: SnapTarget, position: Vec2, elevation: number): boolean {
  if (far.kind === 'node') {
    const n = base.getNode(far.nodeId);
    if (n && nodeOnTerrain(base, n)) return true;
  } else if (far.kind === 'segment') {
    const seg = base.getSegment(far.segmentId);
    if (seg && isTerrainSegment(base, seg)) return true;
  }
  return onGround(base, position, elevation);
}

/**
 * 匝道是否贴地：地面不是平地，近端的主线路段是贴地的（或近端在地面上），远端和各中间点都在地面上。
 * mainSegmentId 是匝道接的主线路段；stops 是各笔的中间点。
 */
export function rampHugsTerrain(
  base: PlanBase,
  mainSegmentId: SegmentId,
  near: { readonly position: Vec2; readonly elevation: number },
  far: { readonly target: SnapTarget; readonly position: Vec2; readonly elevation: number },
  stops: readonly RampPoint[],
): boolean {
  if (base.ground.flat) return false;
  const main = base.getSegment(mainSegmentId);
  if (!(main && isTerrainSegment(base, main)) && !onGround(base, near.position, near.elevation)) return false;
  return farOnGround(base, far.target, far.position, far.elevation) && stops.every((p) => onGround(base, p.position, p.elevation));
}
