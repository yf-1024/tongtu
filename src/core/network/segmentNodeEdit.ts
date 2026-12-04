import { splitBezierMulti, tAtLength } from '../math/bezier';
import type { SampledCurve } from '../math/curve';
import { type Changeset, cloneNode, cloneSegment, combineChangesets, isEmptyChangeset } from '../commands/Changeset';
import { onSurfaceLevel } from '../geometry/nodeType';
import { isTerrainSegment } from './terrainSegment';
import { carryJunctionSettings, controlResetBy } from './controlLinkage';
import { laneLinksResetBy } from './laneLinks';
import type { LaneEditResult } from './laneOperations';
import { extendBase, networkBase } from './planBase';
import type { RoadNetwork } from './RoadNetwork';
import { mergeSeams } from './seamCleanup';
import type { NodeId, RoadNode, RoadSegment, SegmentId } from './types';
import { OverlayView, type ReadonlyRoadSegment, segmentElevationAt } from './view';

// 路段中间的 2 条臂节点（路段人行横道、掉头开口、主辅路进出口）共用的"切开路段放节点"和"去掉节点合回路段"。校验各自在调用方做。

export const fail = (...errors: string[]): LaneEditResult => ({ ok: false, errors, warnings: [] });

export function done(changeset: Changeset, warnings: string[] = []): LaneEditResult {
  return { ok: true, changeset, warnings, laneLinksReset: laneLinksResetBy(changeset), controlReset: controlResetBy(changeset) };
}

/** 中间节点上的标记字段，只有一项。 */
type MidMark = Pick<RoadNode, 'midCrossing' | 'uturnOpening' | 'sideOpening'>;

export interface SegmentSplit {
  readonly base: ReturnType<typeof networkBase>;
  readonly node: RoadNode;
  readonly a: RoadSegment;
  readonly b: RoadSegment;
  readonly changeset: Changeset;
}

/**
 * 在路段弧长 s 处切开：两段都沿用原路段的交通属性，中间新节点带 mark(a.id, b.id) 给的标记；两端节点的臂换成对应的新段。
 * 路面在桥上或隧道里（onSurfaceLevel）时返回"桥上不能设 what"或"隧道里不能设 what"。
 */
export function splitSegmentWithNode(
  net: RoadNetwork,
  seg: ReadonlyRoadSegment,
  c: SampledCurve,
  s: number,
  mark: (first: SegmentId, second: SegmentId) => MidMark,
  what: string,
): SegmentSplit | string {
  const elevation = segmentElevationAt(net, seg, s, c.length);
  const t = tAtLength(c.table, s);
  const [p0, p1] = splitBezierMulti(c.bezier, [t]) as [ReturnType<typeof splitBezierMulti>[number], ReturnType<typeof splitBezierMulti>[number]];
  const position = p0.p3;
  const h = elevation - net.ground.heightAt(position.x, position.y);
  if (!isTerrainSegment(net, seg) && !onSurfaceLevel(h)) return h > 0 ? `桥上不能设${what}` : `隧道里不能设${what}`;

  const base = networkBase(net);
  const nodeId = base.peekNextNodeId();
  const firstId = base.peekNextSegmentId();
  const a: RoadSegment = { ...cloneSegment(seg as RoadSegment), id: firstId, end: nodeId, c1: p0.p1, c2: p0.p2 };
  const b: RoadSegment = { ...cloneSegment(seg as RoadSegment), id: firstId + 1, start: nodeId, c1: p1.p1, c2: p1.p2 };
  // 进口道展宽跟着靠路口的那一段
  delete a.endApproach;
  delete b.startApproach;
  const node: RoadNode = { id: nodeId, position: { x: position.x, y: position.y }, elevation, segments: [a.id, b.id], ...mark(a.id, b.id) };
  const modified: { before: RoadNode; after: RoadNode }[] = [];
  for (const [nid, piece] of [
    [seg.start, a.id],
    [seg.end, b.id],
  ] as const) {
    const before = cloneNode(net.getNode(nid)! as RoadNode);
    const after = cloneNode(before);
    // 与修路一样按升序：接缝合并等按 segments[0] 选方向的代码要和修出同样路网时结果相同
    after.segments = after.segments.map((x) => (x === seg.id ? piece : x)).sort((x, y) => x - y);
    carryJunctionSettings(before, after, new Map([[seg.id, piece]]), { base: net, after: (x) => (x === a.id ? a : x === b.id ? b : net.getSegment(x)) });
    modified.push({ before, after });
  }
  const changeset: Changeset = {
    nodes: { added: [node], removed: [], modified },
    segments: { added: [a, b], removed: [cloneSegment(seg as RoadSegment)], modified: [] },
    splits: [{ whole: seg.id, pieces: [a.id, b.id], at: [s / c.length] }],
  };
  return { base, node, a, b, changeset };
}

/** 去掉节点上的标记；两侧路段能无损合成一段时合回去，合不成（两侧交通属性不同等）时留下普通接缝。 */
export function removeMidMark(net: RoadNetwork, nodeId: NodeId, field: keyof MidMark): LaneEditResult {
  const before = cloneNode(net.getNode(nodeId)! as RoadNode);
  const after = cloneNode(before);
  delete after[field];
  const removal: Changeset = {
    nodes: { added: [], removed: [], modified: [{ before, after }] },
    segments: { added: [], removed: [], modified: [] },
  };
  const view = new OverlayView(net, removal);
  const merge = mergeSeams(view, [nodeId], extendBase(networkBase(net), removal).peekNextSegmentId());
  return done(isEmptyChangeset(merge) ? removal : combineChangesets(removal, merge));
}
