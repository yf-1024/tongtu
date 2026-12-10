import { splitBezierMulti, tAtLength } from '../math/bezier';
import type { SampledCurve } from '../math/curve';
import type { Degrade } from './degrades';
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

export function done(changeset: Changeset, warnings: string[] = [], degrades: readonly Degrade[] = []): LaneEditResult {
  return { ok: true, changeset, warnings, laneLinksReset: laneLinksResetBy(changeset), controlReset: controlResetBy(changeset), ...(degrades.length ? { degrades } : {}) };
}

/** 中间节点上的标记字段，只有一项。 */
export type MidMark = Pick<RoadNode, 'midCrossing' | 'uturnOpening' | 'sideOpening' | 'splitPoint'>;

export interface SegmentSplit {
  readonly base: ReturnType<typeof networkBase>;
  readonly node: RoadNode;
  readonly a: RoadSegment;
  readonly b: RoadSegment;
  readonly changeset: Changeset;
}

/** 一刀：弧长位置 s 和新节点上的标记（没有标记是普通接缝节点）。 */
export interface SplitCut {
  readonly s: number;
  readonly mark?: MidMark;
}

export interface SegmentMultiSplit {
  readonly base: ReturnType<typeof networkBase>;
  /** 新节点，按弧长从小到大，与 cuts 一一对应。 */
  readonly nodes: RoadNode[];
  /** 新路段，比 nodes 多一段，按弧长从小到大。 */
  readonly pieces: RoadSegment[];
  readonly changeset: Changeset;
}

/**
 * 在路段的几个弧长位置（cuts 按弧长从小到大）切开：各段都沿用原路段的交通属性，新节点带各自的标记；两端节点的臂换成对应的新段。
 * 进口道展宽和端点偏移跟着靠原路段那一端的段：偏移是按端点处的切线定的，切后第一段、最后一段的曲线仍在同一条切线上，端点位置不变。
 * 路面在桥上或隧道里（onSurfaceLevel）时返回"桥上不能设 what"或"隧道里不能设 what"；anyLevel 为真时不查（分段点不受此限）。
 */
export function splitSegmentAt(
  net: RoadNetwork,
  seg: ReadonlyRoadSegment,
  c: SampledCurve,
  cuts: readonly SplitCut[],
  what: string,
  anyLevel = false,
): SegmentMultiSplit | string {
  const parts = splitBezierMulti(
    c.bezier,
    cuts.map((x) => tAtLength(c.table, x.s)),
  );
  const elevations = cuts.map((x) => segmentElevationAt(net, seg, x.s, c.length));
  const surface = isTerrainSegment(net, seg);
  for (let i = 0; i < cuts.length; i++) {
    const position = parts[i]!.p3;
    const h = elevations[i]! - net.ground.heightAt(position.x, position.y);
    if (!anyLevel && !surface && !onSurfaceLevel(h)) return h > 0 ? `桥上不能设${what}` : `隧道里不能设${what}`;
  }

  const base = networkBase(net);
  const firstNode = base.peekNextNodeId();
  const firstSeg = base.peekNextSegmentId();
  const last = cuts.length;
  const pieces: RoadSegment[] = parts.map((part, i) => {
    const piece: RoadSegment = { ...cloneSegment(seg as RoadSegment), id: firstSeg + i, c1: part.p1, c2: part.p2 };
    if (i > 0) {
      piece.start = firstNode + i - 1;
      delete piece.startApproach;
      delete piece.startShift;
    }
    if (i < last) {
      piece.end = firstNode + i;
      delete piece.endApproach;
      delete piece.endShift;
    }
    return piece;
  });
  const nodes: RoadNode[] = cuts.map((x, i) => {
    const position = parts[i]!.p3;
    return { id: firstNode + i, position: { x: position.x, y: position.y }, elevation: elevations[i]!, segments: [pieces[i]!.id, pieces[i + 1]!.id], ...x.mark };
  });
  const modified: { before: RoadNode; after: RoadNode }[] = [];
  for (const [nid, piece] of [
    [seg.start, pieces[0]!],
    [seg.end, pieces[last]!],
  ] as const) {
    const before = cloneNode(net.getNode(nid)! as RoadNode);
    const after = cloneNode(before);
    // 与修路一样按升序：接缝合并等按 segments[0] 选方向的代码要和修出同样路网时结果相同
    after.segments = after.segments.map((x) => (x === seg.id ? piece.id : x)).sort((x, y) => x - y);
    carryJunctionSettings(before, after, new Map([[seg.id, piece.id]]), { base: net, after: (x) => pieces.find((p) => p.id === x) ?? net.getSegment(x) });
    modified.push({ before, after });
  }
  const changeset: Changeset = {
    nodes: { added: nodes, removed: [], modified },
    segments: { added: pieces, removed: [cloneSegment(seg as RoadSegment)], modified: [] },
    splits: [{ whole: seg.id, pieces: pieces.map((p) => p.id), at: cuts.map((x) => x.s / c.length) }],
  };
  return { base, nodes, pieces, changeset };
}

/** 在路段弧长 s 处切成两段，中间新节点带 mark(a.id, b.id) 给的标记。 */
export function splitSegmentWithNode(
  net: RoadNetwork,
  seg: ReadonlyRoadSegment,
  c: SampledCurve,
  s: number,
  mark: (first: SegmentId, second: SegmentId) => MidMark,
  what: string,
  anyLevel = false,
): SegmentSplit | string {
  const firstId = networkBase(net).peekNextSegmentId();
  const r = splitSegmentAt(net, seg, c, [{ s, mark: mark(firstId, firstId + 1) }], what, anyLevel);
  if (typeof r === 'string') return r;
  return { base: r.base, node: r.nodes[0]!, a: r.pieces[0]!, b: r.pieces[1]!, changeset: r.changeset };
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
