import type { JunctionLayout } from '../geometry/junctionLayout';
import type { SideJoinPlan } from '../geometry/sideJoin';
import { isIntersection } from '../geometry/types';
import { walkAlongRoad, walkToSideOpening } from './alongRoad';
import { isCombinedSectionId, parseCombinedSectionId } from './combinedSection';
import { plannedLayout } from './planLayouts';
import type { NodeId } from './types';
import type { NetworkView, ReadonlyRoadNode, ReadonlyRoadSegment } from './view';

// 辅路接入口的间距和连不通建议（docs/modules/side-join.md）：都只建议，不拒绝。
// 数值依据：CJJ 193-2012 第 9.2.3 条（平面交叉口间距不宜小于 150 m）；
// GB 50647-2011 第 4.2.4 条第 3 款（入口段在交叉口出口道渐变段下游不宜小于 80 m，类比同侧进出口的间距）。

/** 接入口（或普通路口）与相邻路口的建议最小间距（米）。 */
export const SIDE_JOIN_JUNCTION_SPACING = 150;

/** 接入口与同侧进出口的建议最小间距（米）。 */
export const SIDE_JOIN_OPENING_SPACING = 80;

/** 仅辅路节点沿主辅路两个方向到最近能过主辅路的节点的上限（米）；1000 m 是游戏取值，不来自规范。 */
export const SIDE_JOIN_CROSSING_MAX = 1000;

/** 两侧之间过不去时的建议。 */
export const SIDE_JOIN_CROSSING_WARNING = '这段主辅路两侧之间没有可以掉头或过街的路口，车辆和行人要绕远';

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
 * 从仅辅路节点沿一条组合臂走，到最近能过主辅路的节点的沿路距离；`SIDE_JOIN_CROSSING_MAX` 内没有时为 null。
 * 2 条臂的节点照常经过；仅辅路节点穿过（主路在接入口直通），沿另一条组合臂继续走；
 * 主路下穿、上跨的合幅点换到辅路组合路段继续走到路口。
 */
function nearestCrossing(view: NetworkView, from: NodeId, seg: ReadonlyRoadSegment): number | null {
  let distance = 0;
  let at = from;
  let cur = seg;
  for (;;) {
    distance += view.getCurve(cur.id)!.length;
    if (distance > SIDE_JOIN_CROSSING_MAX) return null;
    const next = cur.start === at ? cur.end : cur.start;
    if (next === from) return null;
    const node = view.getNode(next)!;
    let other: ReadonlyRoadSegment | undefined;
    if (node.segments.length === 2) {
      // 掉头开口生效时能过；否则是延续、变宽点、进出口，沿另一条路段继续走
      if (node.uturnOpening && plannedLayout(view, next)?.opening) return distance;
      if (node.segments[0] === node.segments[1]) return null;
      other = view.getSegment(node.segments[0] === cur.id ? node.segments[1]! : node.segments[0]!);
    } else {
      const layout = plannedLayout(view, next);
      // 掉头开口之外的完整路口（平交、主路下穿或上跨，丁字也算）才能过
      if (layout && isIntersection(layout) && layout.sideJoin === null) return distance;
      if (layout?.sideJoin) {
        // 仅辅路节点：主路和两侧辅路直通，沿另一条组合臂继续走
        const through = layout.sideJoin.through;
        other = layout.arms[through[0]]!.segmentId === cur.id ? layout.arms[through[1]]!.segment : layout.arms[through[0]]!.segment;
      } else {
        // 主路下穿、上跨的合幅点：换成辅路组合路段继续走到路口
        const parts = node.segments
          .filter((id) => id !== cur.id)
          .map((id) => view.getSegment(id)!)
          .filter((s) => isCombinedSectionId(s.crossSectionId));
        if (parts.length !== 1) return null;
        other = parts[0];
      }
    }
    // 主辅路中途换横断面（变宽点）仍是同一条主辅路，只有离开组合路段才停
    if (!other || !isCombinedSectionId(other.crossSectionId)) return null;
    at = next;
    cur = other;
  }
}

/**
 * 仅辅路节点（`layout`、`sj`）沿主辅路两个方向到最近的能过主辅路的节点都超过 `SIDE_JOIN_CROSSING_MAX`
 * （或一直到路的尽头都没有）时给建议：这段主辅路两侧之间过不去，车辆和行人要绕远。照建，不拒绝。
 */
function crossingWarnings(view: NetworkView, nodeId: NodeId, layout: JunctionLayout, sj: SideJoinPlan): string[] {
  for (const i of sj.through) {
    const arm = layout.arms[i]!;
    if (nearestCrossing(view, nodeId, arm.segment) !== null) return [];
  }
  return [SIDE_JOIN_CROSSING_WARNING];
}

/**
 * 节点是接入口或普通路口时，与相邻路口、同侧进出口的间距建议。这个节点是接入口，或最近的路口是接入口时报；
 * 两个普通路口之间的间距不在这里管。接入口还报两侧之间过不去（`crossingWarnings`）。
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
  if (sj) {
    out.push(...openingWarnings(view, node, layout, sj));
    out.push(...crossingWarnings(view, nodeId, layout, sj));
  }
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
