import type { RampCode } from './alignment';
import type { SnapTarget } from './operations';
import type { SegmentId } from './types';
import type { NetworkView } from './view';

// 匝道指标用哪本规范（M5-P186）：匝道连到的道路都是公路（高速公路）时用 JTG/T D21，有一条是城市道路就用 CJJ 152。
// 依据：JTG/T D21-2014 第 1.0.2 条只管公路与公路的立交；CJJ 152-2010 表 3.1.5 把快速路、主干路等与高速公路相交的立交
// 列入选型范围，第 5.3.4 条条文说明（PDF 第 100 页）写明城市道路与公路相交时匝道按城市道路的标准。理由见决策记录
// .agents/notes/implemented/feature/2026-11-19-城市匝道指标用CJJ152.md。

/**
 * 从给定路段出发判定匝道用哪本规范：非匝道路段直接看等级；匝道路段沿相连的匝道（经任何节点）走遍，收集碰到的非匝道路段。
 * 碰到的非匝道路段都是 highway 时为 highway，否则（有城市道路，或一条也没碰到）为 city。
 */
export function rampCodeOf(view: NetworkView, segmentIds: Iterable<SegmentId>): RampCode {
  const seen = new Set<SegmentId>();
  const stack = [...segmentIds];
  let roads = 0;
  while (stack.length > 0) {
    const sid = stack.pop()!;
    if (seen.has(sid)) continue;
    seen.add(sid);
    const seg = view.getSegment(sid)!;
    const cls = view.getCrossSection(seg.crossSectionId)!.roadClass;
    if (cls !== 'ramp') {
      if (cls !== 'highway') return 'city';
      roads++;
      continue;
    }
    for (const nid of [seg.start, seg.end]) stack.push(...view.getNode(nid)!.segments);
  }
  return roads > 0 ? 'highway' : 'city';
}

/** 吸附目标所在的路段：节点上的全部路段、路段上的点所在路段；空地没有。 */
export function targetSegments(view: NetworkView, t: SnapTarget): SegmentId[] {
  if (t.kind === 'node') return [...view.getNode(t.nodeId)!.segments];
  if (t.kind === 'segment') return [t.segmentId];
  return [];
}
