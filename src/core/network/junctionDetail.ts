import { junctionCrossings } from '../geometry/crossings';
import { CROSSWALK_SHIFT_MAX, UTURN_ZONE_LENGTH, UTURN_ZONE_LENGTH_MAX, UTURN_ZONE_LENGTH_MIN } from '../geometry/constants';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { type ControlEditResult, nodeEdit } from './controlOperations';
import { isIntersectionNode } from './laneLinks';
import type { RoadNetwork } from './RoadNetwork';
import type { CrosswalkEdit, LaneLink, NodeId, SegmentId } from './types';
import { type NetworkView, OverlayView } from './view';

// 路口细项（docs/modules/junction-settings.md"路口细项"）：掉头方式、掉头段长度、路口人行横道的删除和挪动。
// 都是节点上的玩家设定，存在节点里，路网改动时的联动见 controlLinkage.ts。

const fail = (...errors: string[]): ControlEditResult => ({ ok: false, errors, warnings: [] });

/** 掉头方式：zone 是路段上的掉头段（默认），inside 是路口里掉头，none 是禁止掉头。 */
export type UturnChoice = 'zone' | 'inside' | 'none';

const isUturnLink = (l: LaneLink) => l.from.segment === l.to.segment;

/** 路口细项字段的结构问题（validateNetwork 用）：只能设在路口上，范围、重复、臂的引用、禁止掉头与掉头连接矛盾。 */
export function junctionDetailProblems(view: NetworkView, nodeId: NodeId): string[] {
  const node = view.getNode(nodeId);
  if (!node) return [];
  if (node.uturnMode === undefined && node.uturnZoneLength === undefined && node.crosswalkEdits === undefined) return [];
  const out: string[] = [];
  if (!isIntersectionNode(view, nodeId)) return [`节点 ${nodeId} 不是路口，不能设掉头方式、掉头段长度或人行横道`];
  const length = node.uturnZoneLength;
  if (length !== undefined && !(length >= UTURN_ZONE_LENGTH_MIN && length <= UTURN_ZONE_LENGTH_MAX)) {
    out.push(`节点 ${nodeId} 的掉头段长度要在 ${UTURN_ZONE_LENGTH_MIN}–${UTURN_ZONE_LENGTH_MAX} m 之间`);
  }
  if (node.uturnMode === 'none' && node.laneLinks?.some(isUturnLink)) out.push(`节点 ${nodeId} 设为禁止掉头，车道连接里却有掉头`);
  const seen = new Set<SegmentId>();
  for (const e of node.crosswalkEdits ?? []) {
    if (!node.segments.includes(e.segment)) out.push(`节点 ${nodeId} 的人行横道设定引用的路段 ${e.segment} 不是它的臂`);
    if (seen.has(e.segment)) out.push(`节点 ${nodeId} 的路段 ${e.segment} 有多条人行横道设定`);
    seen.add(e.segment);
    if (e.removed && e.shift !== undefined) out.push(`节点 ${nodeId} 的路段 ${e.segment} 的人行横道已删除，不能再挪`);
    if (e.shift !== undefined && !(e.shift > 0 && e.shift <= CROSSWALK_SHIFT_MAX)) {
      out.push(`节点 ${nodeId} 的人行横道挪动距离要在 0–${CROSSWALK_SHIFT_MAX} m 之间（不含 0）`);
    }
    if (!e.removed && e.shift === undefined) out.push(`节点 ${nodeId} 的路段 ${e.segment} 的人行横道设定是空的`);
  }
  return out;
}

/** 这个路口当前的掉头方式。 */
export function uturnChoiceOf(node: { readonly uturnMode?: 'inside' | 'none' }): UturnChoice {
  return node.uturnMode ?? 'zone';
}

/** 这个路口当前的掉头段长度（米）。 */
export function uturnLengthOf(node: { readonly uturnZoneLength?: number }): number {
  return node.uturnZoneLength ?? UTURN_ZONE_LENGTH;
}

/**
 * 设路口的掉头方式；choice 为 'zone' 时可同时设掉头段长度 length（米，整数，默认值不存）。
 * 设为禁止掉头时去掉车道连接里的掉头。掉头段放不下的臂仍在路口里掉头，在 warnings 里说明。
 */
export function planSetUturn(net: RoadNetwork, nodeId: NodeId, choice: UturnChoice, length?: number): ControlEditResult {
  if (!isIntersectionNode(net, nodeId)) return fail(`节点 ${nodeId} 不是路口，不能设掉头方式`);
  if (length !== undefined && !(Number.isInteger(length) && length >= UTURN_ZONE_LENGTH_MIN && length <= UTURN_ZONE_LENGTH_MAX)) {
    return fail(`掉头段长度要在 ${UTURN_ZONE_LENGTH_MIN}–${UTURN_ZONE_LENGTH_MAX} m 之间`);
  }
  const result = nodeEdit(net, nodeId, (after) => {
    if (choice === 'zone') delete after.uturnMode;
    else after.uturnMode = choice;
    if (length !== undefined) {
      if (length === UTURN_ZONE_LENGTH) delete after.uturnZoneLength;
      else after.uturnZoneLength = length;
    }
    if (choice === 'none' && after.laneLinks) {
      const rest = after.laneLinks.filter((l) => !isUturnLink(l));
      if (rest.length !== after.laneLinks.length) after.laneLinks = rest;
    }
  });
  if (!result.ok || choice !== 'zone') return result;
  const view = new OverlayView(net, result.changeset);
  const layout = computeJunctionLayout(view, nodeId);
  const warnings = (layout?.arms ?? []).flatMap((a, i) => (layout!.zoneRoom[i] ? [] : [`路段 ${a.segmentId} 放不下这么长的掉头段，这条臂在路口里掉头`]));
  return { ...result, warnings };
}

/** 对一条臂的人行横道的设定：删除，或往路口里挪 shift 米；null 恢复默认。 */
export type CrosswalkChange = { readonly removed: true } | { readonly shift: number } | null;

/**
 * 删除、挪动或恢复路口一条臂上的人行横道。
 * 挪动后横道放不进路口、或和相邻臂的横道冲突而画不出来时拒绝。
 */
export function planSetCrosswalk(net: RoadNetwork, nodeId: NodeId, segment: SegmentId, change: CrosswalkChange): ControlEditResult {
  const node = net.getNode(nodeId);
  if (!node || !isIntersectionNode(net, nodeId)) return fail(`节点 ${nodeId} 不是路口`);
  if (!node.segments.includes(segment)) return fail(`路段 ${segment} 不是节点 ${nodeId} 的臂`);
  if (change && 'shift' in change && !(change.shift >= 0 && change.shift <= CROSSWALK_SHIFT_MAX)) {
    return fail(`人行横道最多往路口里挪 ${CROSSWALK_SHIFT_MAX} m`);
  }
  const hadBand = bandOf(net, nodeId, segment);
  const result = nodeEdit(net, nodeId, (after) => {
    const rest = (after.crosswalkEdits ?? []).filter((e) => e.segment !== segment);
    const next: CrosswalkEdit | null = change === null ? null : 'removed' in change ? { segment, removed: true } : change.shift > 0 ? { segment, shift: change.shift } : null;
    const all = next ? [...rest, next].sort((a, b) => a.segment - b.segment) : rest;
    if (all.length > 0) after.crosswalkEdits = all;
    else delete after.crosswalkEdits;
  });
  if (!result.ok) return result;
  if (change && 'shift' in change && change.shift > 0 && hadBand && !bandOf(new OverlayView(net, result.changeset), nodeId, segment)) {
    return fail('人行横道挪到这里放不下（路口里没有这么大的地方，或会碰到相邻的人行横道）');
  }
  return result;
}

function bandOf(view: NetworkView, nodeId: NodeId, segment: SegmentId): boolean {
  const layout = computeJunctionLayout(view, nodeId);
  return !!layout && junctionCrossings(layout).bands.some((b) => b.segmentId === segment);
}

/** 节点上某条臂的人行横道设定；没有设定为 undefined。 */
export function crosswalkEditOf(node: { readonly crosswalkEdits?: readonly CrosswalkEdit[] }, segment: SegmentId): CrosswalkEdit | undefined {
  return node.crosswalkEdits?.find((e) => e.segment === segment);
}
