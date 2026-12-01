import type { Changeset } from '../commands/Changeset';
import { SOLID_APPROACH_LENGTH } from '../geometry/constants';
import { type SegmentTrafficPatch, planSetSegmentTraffic } from './laneOperations';
import type { RoadNetwork } from './RoadNetwork';
import type { SegmentId } from './types';

// 点选编辑里对一批选中路段的限速修改：逐段规划后合成一个变更集（一条撤销记录），任何一段不合法整批不改。

export type SpeedBatchResult = { readonly ok: true; readonly changeset: Changeset; readonly changed: number } | { readonly ok: false; readonly errors: string[] };

/**
 * 把 patch 里的交通属性设到 ids 的每一段；限速等于该段横断面默认值、实线长度等于默认值的存成"没有值"，
 * 与 SegmentTrafficEditor.apply 一致。
 */
export function planTrafficBatch(net: RoadNetwork, ids: readonly SegmentId[], patch: SegmentTrafficPatch): SpeedBatchResult {
  const modified: Changeset['segments']['modified'][number][] = [];
  const errors: string[] = [];
  for (const id of ids) {
    const seg = net.getSegment(id);
    if (!seg) continue;
    const p: { -readonly [K in keyof SegmentTrafficPatch]: SegmentTrafficPatch[K] } = { ...patch };
    if (p.speedLimitKmh === net.getCrossSection(seg.crossSectionId)!.speedLimitKmh) p.speedLimitKmh = null;
    if (p.approachSolidLength === SOLID_APPROACH_LENGTH) p.approachSolidLength = null;
    const r = planSetSegmentTraffic(net, id, p);
    if (!r.ok) errors.push(...r.errors);
    else modified.push(...r.changeset.segments.modified);
  }
  if (errors.length > 0) return { ok: false, errors: [...new Set(errors)] };
  return {
    ok: true,
    changed: modified.length,
    changeset: { nodes: { added: [], removed: [], modified: [] }, segments: { added: [], removed: [], modified } },
  };
}
