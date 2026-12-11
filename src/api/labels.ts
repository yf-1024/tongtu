import { ROAD_CLASS_NAMES } from '../core/network/roadClassNames';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import type { NodeId, RoadClass, SegmentId } from '../core/network/types';
import { ROAD_CLASS_RANK } from '../sim/graph/types';

// 给人读的名字。调用接口时仍只认 id，名字只出现在返回值的 label 里。

/** 路口名：进口里等级最高的两条路，"主干路 × 次干路"；只有一条路时写"主干路路口"。 */
export function junctionName(network: RoadNetwork, node: NodeId): string {
  const classes: RoadClass[] = [];
  for (const id of network.getNode(node)?.segments ?? []) {
    const seg = network.getSegment(id);
    const cross = seg && network.getCrossSection(seg.crossSectionId);
    if (cross) classes.push(cross.roadClass);
  }
  classes.sort((a, b) => ROAD_CLASS_RANK[b] - ROAD_CLASS_RANK[a]);
  if (classes.length < 2) return classes[0] ? `${ROAD_CLASS_NAMES[classes[0]]}路口` : '路口';
  return `${ROAD_CLASS_NAMES[classes[0]!]} × ${ROAD_CLASS_NAMES[classes[1]!]}`;
}

/** 节点的标签："主干路 × 次干路 #12"。 */
export function nodeLabel(network: RoadNetwork, node: NodeId): string {
  return `${junctionName(network, node)} #${node}`;
}

export function segmentLabel(network: RoadNetwork, id: SegmentId): string {
  const seg = network.getSegment(id);
  const roadClass = seg && network.getCrossSection(seg.crossSectionId)?.roadClass;
  return `${roadClass ? ROAD_CLASS_NAMES[roadClass] : '路段'} #${id}`;
}
