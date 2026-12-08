import { cloneSegment } from '../commands/Changeset';
import {
  combinedSectionId,
  isCombinedSectionId,
  mainSideSectionId,
  parseCombinedSectionId,
  parseMainSideSectionId,
  SIDE_ROAD_SECTION_ID,
} from './combinedSection';
import { finishSectionEdit, setSection, type SectionEditResult } from './changeSection';
import { isOneWay } from './crossSections';
import { type PlanBase, toPlanBase } from './planBase';
import { dualSplitNode, isShiftedTransition } from './rampRules';
import { findRoadChain, type RoadChain } from './roadChain';
import type { RoadNetwork } from './RoadNetwork';
import type { CrossSection, NodeId, RoadSegment, SegmentId } from './types';

// 把已有的一条路整条换成两侧主辅路，以及换回原来的路型（docs/modules/road-planning-combine-part.md"换成主辅路、还原"）。
// 只改横断面：曲线、节点、路段 id 和交通属性不动，两端的路口按新横断面重建（与改横断面同一条 finishSectionEdit 路径）。
// 换成主辅路后主幅的 id 是 `mainside:<原横断面>`，还原时按它换回原横断面，所以曲线和属性逐位相同。

/**
 * 换成主辅路后的组合横断面 id：`[左辅路（反向）| 派生主幅 | 右辅路]`，幅间红线间距 0。
 * 组合横断面居中、主幅在中间，所以主幅的机动车道在路段上的横向位置与原来的路相同。
 */
export function mainSideComboId(plain: CrossSection): string {
  return combinedSectionId(
    [
      { crossSectionId: SIDE_ROAD_SECTION_ID, reversed: true },
      { crossSectionId: mainSideSectionId(plain.id), reversed: false },
      { crossSectionId: SIDE_ROAD_SECTION_ID, reversed: false },
    ],
    [0, 0],
  );
}

/** 这条路（整条路链）能不能换成主辅路：能时返回 null，不能时返回原因。 */
export function makeMainSideProblem(network: RoadNetwork | PlanBase, segmentId: SegmentId): string | null {
  const base = toPlanBase(network);
  const seg = base.getSegment(segmentId);
  if (!seg) return `路段 ${segmentId} 不存在`;
  const cs = base.getCrossSection(seg.crossSectionId)!;
  if (isCombinedSectionId(cs.id)) return '这条路已经是主辅路';
  if (cs.roadClass === 'ramp') return '匝道不能换成主辅路';
  if (cs.roadClass === 'highway') return '高速公路不能换成主辅路（做不出两侧辅路）';
  if (isOneWay(cs)) return '单向路不能换成主辅路（两侧辅路的方向由主路的双向车道定）';
  // 组合横断面按 id 现生成，生成时会先派生主幅；派生不出来时这里也查不到
  if (!base.getCrossSection(mainSideComboId(cs))) return '这种横断面不能换成主辅路（派生不出主幅）';
  return chainEndProblem(base, findRoadChain(base, segmentId)!, '换成主辅路');
}

/**
 * 这条路是不是用「换成主辅路」换出来的：是时返回原来的横断面，不是时返回 null。
 * 只认 `[左辅路（反向）| 派生主幅 | 右辅路]` 这一种组合，间隔和主幅里改过一幅的都不算（分段换幅之后要分开还原）。
 */
function convertedPlain(base: PlanBase, segmentId: SegmentId): CrossSection | null {
  const seg = base.getSegment(segmentId);
  if (!seg) return null;
  const parsed = parseCombinedSectionId(seg.crossSectionId);
  if (!parsed || parsed.parts.length !== 3) return null;
  const [left, main, right] = parsed.parts;
  if (!left || !main || !right) return null;
  if (left.crossSectionId !== SIDE_ROAD_SECTION_ID || !left.reversed) return null;
  if (right.crossSectionId !== SIDE_ROAD_SECTION_ID || right.reversed) return null;
  if (main.reversed) return null;
  const parsedMain = parseMainSideSectionId(main.crossSectionId);
  if (!parsedMain) return null;
  return base.getCrossSection(parsedMain.plainId) ?? null;
}

/** 这条路能不能换回原来的路型：能时返回 null，不能时返回原因。 */
export function restorePlainProblem(network: RoadNetwork | PlanBase, segmentId: SegmentId): string | null {
  const base = toPlanBase(network);
  if (!base.getSegment(segmentId)) return `路段 ${segmentId} 不存在`;
  if (!convertedPlain(base, segmentId)) return '这条路不是用「换成主辅路」换出来的，没有原来的路型';
  return chainEndProblem(base, findRoadChain(base, segmentId)!, '还原原来的路型');
}

/**
 * 整条路链不能接在合幅点、变宽点上，也不能带变速车道：接在合幅点上的这一段只是整条主辅路里的一幅，
 * 换掉横断面会拆散合幅点（先合成一条、把主路改回地面）；变宽点的偏移记在较窄的一臂上，另一边也查一遍。
 */
function chainEndProblem(base: PlanBase, chain: RoadChain, what: string): string | null {
  if (chain.nodes.some((nid) => dualSplitNode(base, nid) !== null)) return `这条路接在主辅路的合幅点上，不能${what}（先把各幅合成一条）`;
  if (chain.nodes.some((nid) => isShiftedTransition(base, nid))) return `这条路接在变宽点上，不能${what}（先把那一端的横断面改成一样）`;
  for (const sid of chain.segments) {
    const seg = base.getSegment(sid)!;
    if (seg.startShift !== undefined || seg.endShift !== undefined) return `这条路接在合幅点或变宽点上，不能${what}`;
    if (seg.auxLanes?.length) return `带变速车道的路不能${what}（先拆掉变速车道）`;
  }
  return null;
}

/** 分幅的限速、限行、禁止变道：只对组合路段有定义，换回普通横断面时要清掉，否则存档读不回来。 */
const PART_TRAFFIC_FIELDS = ['partSpeedsKmh', 'partBannedVehicleTypes', 'partNoLaneChange'] as const;

/** 把整条路链的横断面从 from 换成 to：曲线、节点、路段 id 不动，两端的路口按新横断面重建。 */
function replaceChainSection(base: PlanBase, chain: RoadChain, from: CrossSection, to: CrossSection): SectionEditResult {
  const segments = new Map<SegmentId, RoadSegment>();
  let clearedPartTraffic = false;
  for (const sid of chain.segments) {
    const after = cloneSegment(base.getSegment(sid)! as RoadSegment);
    setSection(after, from, to);
    if (!isCombinedSectionId(to.id)) {
      for (const key of PART_TRAFFIC_FIELDS) {
        if (after[key] === undefined) continue;
        delete after[key];
        clearedPartTraffic = true;
      }
    }
    segments.set(sid, after);
  }
  // 车道数变了：两端的路口车道列表都变了（车道连接恢复默认、信号方案整理）。
  // 路链中间的节点都是 2 条臂的接缝，车道逐条相同，不用改
  const ends = new Set<NodeId>([chain.nodes[0]!, chain.nodes[chain.nodes.length - 1]!]);
  const r = finishSectionEdit(base, { segments, nodes: [...new Set(chain.nodes)], lanesChanged: ends });
  if (r.ok && clearedPartTraffic) return { ...r, warnings: [...r.warnings, '辅路单独的限速、限行、禁止变道已取消'] };
  return r;
}

/**
 * 把 segmentId 所在的整条路换成两侧主辅路：整条路链换成 `[左辅路 | 派生主幅 | 右辅路]`，
 * 主幅的机动车道位置不动，两端路口一起重建；不能换时返回原因。
 */
export function planMakeMainSide(network: RoadNetwork, segmentId: SegmentId): SectionEditResult {
  const problem = makeMainSideProblem(network, segmentId);
  if (problem) return { ok: false, errors: [problem], warnings: [] };
  const base = toPlanBase(network);
  const from = base.getCrossSection(base.getSegment(segmentId)!.crossSectionId)!;
  const to = base.getCrossSection(mainSideComboId(from))!;
  return replaceChainSection(base, findRoadChain(base, segmentId)!, from, to);
}

/** 把用「换成主辅路」换出来的整条路换回原来的路型；不能还原时返回原因。 */
export function planRestorePlain(network: RoadNetwork, segmentId: SegmentId): SectionEditResult {
  const problem = restorePlainProblem(network, segmentId);
  if (problem) return { ok: false, errors: [problem], warnings: [] };
  const base = toPlanBase(network);
  const from = base.getCrossSection(base.getSegment(segmentId)!.crossSectionId)!;
  const to = convertedPlain(base, segmentId)!;
  return replaceChainSection(base, findRoadChain(base, segmentId)!, from, to);
}
