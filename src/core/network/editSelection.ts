import type { Changeset } from '../commands/Changeset';
import { planSetSegmentTraffic } from './laneOperations';
import type { RoadNetwork } from './RoadNetwork';
import type { SegmentId } from './types';

// 点选编辑里对一批选中路段的限速修改：逐段规划后合成一个变更集（一条撤销记录），任何一段不合法整批不改。

export type SpeedBatchResult = { readonly ok: true; readonly changeset: Changeset; readonly changed: number } | { readonly ok: false; readonly errors: string[] };

/** 把 ids 的限速都设成 kmh；等于该段横断面默认限速的存成"没有值"，与交通工具里改限速一致。 */
export function planSpeedBatch(net: RoadNetwork, ids: readonly SegmentId[], kmh: number): SpeedBatchResult {
  const modified: Changeset['segments']['modified'][number][] = [];
  const errors: string[] = [];
  for (const id of ids) {
    const seg = net.getSegment(id);
    if (!seg) continue;
    const isDefault = kmh === net.getCrossSection(seg.crossSectionId)!.speedLimitKmh;
    const r = planSetSegmentTraffic(net, id, { speedLimitKmh: isDefault ? null : kmh });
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
