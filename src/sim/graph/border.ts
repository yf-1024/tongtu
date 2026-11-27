import { MAP_SIDES, mapSideAt } from '../../core/mapBounds';
import type { RoadNetwork } from '../../core/network/RoadNetwork';
import type { NodeId } from '../../core/network/types';

/** 落在地图边界上的节点（LaneGraph.borderNodes、borderSide）。 */
export interface BorderNodes {
  readonly borderNodes: Int32Array;
  readonly borderSide: Uint8Array;
}

/** nodeIds 升序；结果也按节点 id 升序。只看位置，是不是断头由出入口识别判断。 */
export function findBorderNodes(network: RoadNetwork, nodeIds: readonly NodeId[]): BorderNodes {
  const nodes: number[] = [];
  const sides: number[] = [];
  for (const id of nodeIds) {
    const side = mapSideAt(network.getNode(id)!.position);
    if (side === null) continue;
    nodes.push(id);
    sides.push(MAP_SIDES.indexOf(side));
  }
  return { borderNodes: Int32Array.from(nodes), borderSide: Uint8Array.from(sides) };
}
