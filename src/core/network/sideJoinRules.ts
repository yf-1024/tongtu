import type { JunctionLayout } from '../geometry/junctionLayout';
import type { SideJoinPlan } from '../geometry/sideJoin';
import { isIntersection } from '../geometry/types';
import { walkAlongRoad, walkToSideOpening } from './alongRoad';
import { parseCombinedSectionId } from './combinedSection';
import { plannedLayout } from './planLayouts';
import type { NodeId } from './types';
import type { NetworkView, ReadonlyRoadNode } from './view';

// 辅路接入口的间距（docs/modules/side-join.md）：与相邻路口、同侧进出口太近只建议，不拒绝。
// 数值依据：CJJ 193-2012 第 9.2.3 条（平面交叉口间距不宜小于 150 m）；
// GB 50647-2011 第 4.2.4 条第 3 款（入口段在交叉口出口道渐变段下游不宜小于 80 m，类比同侧进出口的间距）。

/** 接入口（或普通路口）与相邻路口的建议最小间距（米）。 */
export const SIDE_JOIN_JUNCTION_SPACING = 150;

/** 接入口与同侧进出口的建议最小间距（米）。 */
export const SIDE_JOIN_OPENING_SPACING = 80;

/** 3 条臂以上的平面路口布局；其他节点（进出口、掉头开口、分合流点等）返回 null。 */
function junctionLayoutAt(view: NetworkView, nodeId: NodeId): JunctionLayout | null {
  const layout = plannedLayout(view, nodeId);
  return layout && isIntersection(layout) ? layout : null;
}

/** 接入口某一侧的幅序：最外一幅和它与相邻一幅之间的分隔带序号（面向路段 start → end）。 */
function auxParts(n: number, side: 'left' | 'right'): { aux: number; median: number } {
  const aux = side === 'left' ? 0 : n - 1;
  return { aux, median: aux === 0 ? 0 : n - 2 };
}

/**
 * 从节点沿路段往一端走，走到的第一个 3 条臂以上的节点是普通路口时返回它；
 * 是分合流点、分幅点等时返回 null，之后的节点不再找。
 */
function nearestJunction(view: NetworkView, from: NodeId, segId: number): { layout: JunctionLayout; distance: number } | null {
  let found: { layout: JunctionLayout; distance: number } | null = null;
  walkAlongRoad(view, from, view.getSegment(segId)!, SIDE_JOIN_JUNCTION_SPACING, ({ node, distance }) => {
    const layout = junctionLayoutAt(view, node.id);
    if (!layout) return;
    found = { layout, distance };
    return true;
  });
  return found;
}

/**
 * 节点是接入口或普通路口时，与相邻路口、同侧进出口的间距建议。这个节点是接入口，或最近的路口是接入口时报；
 * 两个普通路口之间的间距不在这里管。
 */
export function sideJoinSpacingWarnings(view: NetworkView, nodeId: NodeId): string[] {
  const node = view.getNode(nodeId);
  const layout = junctionLayoutAt(view, nodeId);
  if (!node || !layout) return [];
  const out: string[] = [];
  for (const sid of node.segments) {
    const near = nearestJunction(view, nodeId, sid);
    if (!near || near.distance >= SIDE_JOIN_JUNCTION_SPACING - 1e-6) continue;
    const join = near.layout.sideJoin !== null;
    // 接入口自己与相邻路口之间、普通路口与接入口之间都给；普通路口之间不管
    if (!layout.sideJoin && !join) continue;
    const name = join ? '辅路接入口' : '相邻路口';
    out.push(`与${name}相距 ${Math.round(near.distance)} m，建议不少于 ${SIDE_JOIN_JUNCTION_SPACING} m`);
  }
  const sj = layout.sideJoin;
  if (sj) out.push(...openingWarnings(view, node, layout, sj));
  return [...new Set(out)];
}

/** 接入口与同一条分隔带上进出口的间距建议（两侧横路各看自己那一侧）。 */
function openingWarnings(view: NetworkView, node: ReadonlyRoadNode, layout: JunctionLayout, sj: SideJoinPlan): string[] {
  const n = parseCombinedSectionId(layout.arms[sj.through[0]]!.crossSection.id)!.parts.length;
  const out: string[] = [];
  for (const side of sj.sides) {
    const { aux, median } = auxParts(n, side.side);
    for (const i of sj.through) {
      const arm = layout.arms[i]!;
      const found = walkToSideOpening(view, node.id, arm.segment, arm.crossSection.id, n, median, SIDE_JOIN_OPENING_SPACING);
      if (!found || found.distance >= SIDE_JOIN_OPENING_SPACING - 1e-6) continue;
      // 驶入辅幅是入口，驶出辅幅是出口
      const name = found.from === aux ? '入口' : '出口';
      out.push(`与同侧的${name}相距 ${Math.round(found.distance)} m，建议不少于 ${SIDE_JOIN_OPENING_SPACING} m`);
    }
  }
  return out;
}

/** 从进出口的节点看同一条分隔带上最近的接入口（放置或拖动进出口时给建议）。 */
export function sideJoinNearOpeningWarnings(view: NetworkView, nodeId: NodeId): string[] {
  const node = view.getNode(nodeId);
  const o = node?.sideOpening;
  if (!node || !o) return [];
  const up = node.segments.map((sid) => view.getSegment(sid)!).find((s) => s.end === nodeId);
  const down = node.segments.map((sid) => view.getSegment(sid)!).find((s) => s.start === nodeId);
  if (!up || !down) return [];
  const cs = view.getCrossSection(up.crossSectionId)!;
  const parsed = parseCombinedSectionId(cs.id);
  if (!parsed) return [];
  const n = parsed.parts.length;
  const median = Math.min(o.from, o.to);
  const out: string[] = [];
  for (const start of [down, up]) {
    walkAlongRoad(
      view,
      nodeId,
      start,
      SIDE_JOIN_OPENING_SPACING,
      ({ node: at, distance, reversed }) => {
        const sj = junctionLayoutAt(view, at.id)?.sideJoin;
        if (!sj) return;
        const hit = sj.sides.some((side) => {
          const { median: joinMedian } = auxParts(n, side.side);
          const mapped = reversed ? n - 1 - joinMedian : joinMedian;
          return mapped === median;
        });
        if (!hit || distance >= SIDE_JOIN_OPENING_SPACING - 1e-6) return;
        out.push(`与同侧的辅路接入口相距 ${Math.round(distance)} m，建议不少于 ${SIDE_JOIN_OPENING_SPACING} m`);
        return true;
      },
      cs.id,
    );
  }
  return [...new Set(out)];
}
