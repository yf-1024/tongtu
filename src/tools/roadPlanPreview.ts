import type { BufferGeometry } from 'three';
import type { Changeset } from '../core/commands/Changeset';
import { computeSegmentGeometry } from '../core/geometry/GeometryCache';
import { buildJunctionGeometry } from '../core/geometry/junction';
import type { JunctionGeometry } from '../core/geometry/types';
import { buildProfile, chainFromSegments, profileOffGround } from '../core/network/longitudinalProfile';
import type { PlanResult } from '../core/network/operations';
import { toPlanBase } from '../core/network/planBase';
import { rampPreviewGeometry } from '../core/network/rampSite';
import type { NodeId, SegmentId } from '../core/network/types';
import { OverlayView } from '../core/network/view';
import { junctionOverlayGeometry, segmentOverlayGeometry } from '../render/roads/overlayGeometry';
import type { EditorContext, ProfileUi } from './EditorContext';

type Network = EditorContext['network'];

/**
 * 虚影换成规划结果里新增、修改的路段和它们两端的节点（在"路网 + 变更集"上算）：平行匝道有一条修成了出入口时
 * （匝道线形和主线变速车道都与按笔线偏移的不同），以及自动合幅时（组合路段、各幅靠外的一截、合幅点和路口）。
 */
export function changesetPreview(net: Network, changeset: Changeset): { geoms: BufferGeometry[]; underground: boolean } {
  const ground = net.ground;
  const g = rampPreviewGeometry(net, changeset);
  return {
    geoms: [...g.segments.map((x) => segmentOverlayGeometry(x, ground)), ...g.junctions.map((j) => junctionOverlayGeometry(j, ground))],
    underground: g.segments.some((x) => x.tunnel),
  };
}

/**
 * 虚影换成规划结果里的几何（在"路网 + 变更集"上算），两种情况：
 * - 接在宽度不同的路端上（transition）：渐变段画在较宽一条里、节点按规划的位置，已有的较宽路段也一起画出来；
 * - 新路一端与已有的路成同一条路的转弯（按弯道画，M5-P4）：画出弯道和两侧路段，端口处不画端面，与建成后一致（M5-P9）。
 * 两种都不是时返回 null，保留按画线算的虚影。tapers 是新路两端变宽点的渐变段长度（米）。
 */
export function plannedPreview(net: Network, plan: PlanResult & { ok: true }, transition: boolean): { geoms: BufferGeometry[]; tapers: number[] } | null {
  const view = new OverlayView(toPlanBase(net), plan.changeset);
  // 合成一段时被合掉的端点在规划结果里不存在
  const ends = [plan.startNodeId, plan.endNodeId].filter((nid) => view.getNode(nid));
  const bends = new Map<NodeId, JunctionGeometry>();
  for (const nid of ends) {
    if (view.getNode(nid)!.segments.length !== 2) continue;
    const j = buildJunctionGeometry(view, nid);
    if (j?.bend) bends.set(nid, j);
  }
  if (!transition && bends.size === 0) return null;
  const ids = new Set<SegmentId>(plan.newSegmentIds);
  for (const nid of ends) for (const sid of view.getNode(nid)!.segments) ids.add(sid);
  const endSet = new Set(ends);
  const tapers: number[] = [];
  const geoms: BufferGeometry[] = [];
  for (const id of [...ids].sort((a, b) => a - b)) {
    const g = computeSegmentGeometry(view, id);
    if (!g) continue;
    const seg = view.getSegment(id)!;
    // 只报新路两端的变宽点：已有较宽路段另一端的渐变段与这次修路无关
    for (const t of g.tapers) if (endSet.has(t.end === 'start' ? seg.start : seg.end)) tapers.push(t.length);
    geoms.push(segmentOverlayGeometry(g, net.ground, { start: bends.get(seg.start), end: bends.get(seg.end), segment: () => undefined }));
  }
  for (const j of bends.values()) geoms.push(junctionOverlayGeometry(j, net.ground));
  return { geoms, tapers };
}

/** 规划结果的纵断面图数据：不全在地面上时给只读图，否则（或建不出链）为 null。 */
export function planProfile(net: Network, plan: PlanResult & { ok: true }): ProfileUi | null {
  const view = new OverlayView(toPlanBase(net), plan.changeset);
  const chain = chainFromSegments(view, plan.newSegmentIds);
  if (!chain) return null;
  const data = buildProfile(view, chain, (box) => net.querySegments(box));
  return profileOffGround(data) ? { data, editable: false, selectedNode: null, error: null, warnings: [] } : null;
}
