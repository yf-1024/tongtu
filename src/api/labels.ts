import { ROAD_CLASS_NAMES } from '../core/network/roadClassNames';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import type { NodeId, SegmentId } from '../core/network/types';
import { ROAD_CLASS_RANK } from '../sim/graph/types';

// 给人读的名字。调用接口时仍只认 id，名字只出现在返回值的 label 里。

/** 路口里的一条路：有路名用路名，没有（匝道等）用道路等级名；rank 是等级，用来排序。 */
interface JunctionRoad {
  readonly text: string;
  readonly named: boolean;
  readonly rank: number;
}

function roadsAt(network: RoadNetwork, node: NodeId): JunctionRoad[] {
  const roads = new Map<string, JunctionRoad>();
  for (const id of network.getNode(node)?.segments ?? []) {
    const seg = network.getSegment(id);
    const cross = seg && network.getCrossSection(seg.crossSectionId);
    if (!seg || !cross) continue;
    const named = seg.name !== undefined;
    const text = seg.name ?? ROAD_CLASS_NAMES[cross.roadClass];
    const key = named ? text : `class:${cross.roadClass}`;
    if (!roads.has(key)) roads.set(key, { text, named, rank: ROAD_CLASS_RANK[cross.roadClass] });
  }
  return [...roads.values()].sort((a, b) => b.rank - a.rank || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
}

/** 同样两条路相交的所有节点（路名都有时才有意义）。 */
function crossingsOf(network: RoadNetwork, a: string, b: string): NodeId[] {
  const nodes = new Set<NodeId>();
  for (const id of network.segmentIds()) {
    const seg = network.getSegment(id)!;
    if (seg.name !== a) continue;
    for (const n of [seg.start, seg.end]) {
      const hasB = (network.getNode(n)?.segments ?? []).some((sid) => network.getSegment(sid)?.name === b);
      if (hasB) nodes.add(n);
    }
  }
  return [...nodes].sort((x, y) => x - y);
}

/** node 相对这些路口的中心偏哪个方向（东西、南北里偏得多的一个）。 */
function directionAmong(network: RoadNetwork, node: NodeId, all: readonly NodeId[]): string {
  let cx = 0;
  let cy = 0;
  for (const n of all) {
    const p = network.getNode(n)!.position;
    cx += p.x / all.length;
    cy += p.y / all.length;
  }
  const p = network.getNode(node)!.position;
  const dx = p.x - cx;
  const dy = p.y - cy;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? '东' : '西';
  return dy >= 0 ? '北' : '南';
}

/**
 * 路口名：进口里等级最高的两条路的路名，"人民路 × 建设路"；同样两条路相交不止一次时加方位，"人民路 × 建设路（东）"。
 * 没有路名的路（匝道等）用道路等级名；只有一条路时写"人民路路口"。
 */
export function junctionName(network: RoadNetwork, node: NodeId): string {
  const roads = roadsAt(network, node);
  if (roads.length < 2) return roads[0] ? `${roads[0].text}路口` : '路口';
  const [first, second] = roads as [JunctionRoad, JunctionRoad];
  const name = `${first.text} × ${second.text}`;
  if (!first.named || !second.named) return name;
  const all = crossingsOf(network, first.text, second.text);
  if (all.length < 2) return name;
  return `${name}（${directionAmong(network, node, all)}）`;
}

/** 节点的标签："人民路 × 建设路 #12"。 */
export function nodeLabel(network: RoadNetwork, node: NodeId): string {
  return `${junctionName(network, node)} #${node}`;
}

export function segmentLabel(network: RoadNetwork, id: SegmentId): string {
  const seg = network.getSegment(id);
  const roadClass = seg && network.getCrossSection(seg.crossSectionId)?.roadClass;
  return `${seg?.name ?? (roadClass ? ROAD_CLASS_NAMES[roadClass] : '路段')} #${id}`;
}
