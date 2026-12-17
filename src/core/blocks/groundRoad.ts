import { nodeHeightAboveGround } from '../ground';
import { isTerrainSegment } from '../network/terrainSegment';
import type { NetworkView, ReadonlyRoadSegment } from '../network/view';
import { GROUND_MAX_HEIGHT } from './types';

/**
 * 路段是不是地面道路（参与街坊围合）：贴地路段，或两端节点离地高度都不超过 GROUND_MAX_HEIGHT。
 * 贴地路段中间切出的节点取路面高程，离原始地形可达数米，不能只看节点离地高度。
 */
export function isGroundRoad(net: NetworkView, seg: ReadonlyRoadSegment): boolean {
  if (isTerrainSegment(net, seg)) return true;
  const a = net.getNode(seg.start);
  const b = net.getNode(seg.end);
  return a !== undefined && b !== undefined && Math.abs(nodeHeightAboveGround(net, a)) <= GROUND_MAX_HEIGHT && Math.abs(nodeHeightAboveGround(net, b)) <= GROUND_MAX_HEIGHT;
}
