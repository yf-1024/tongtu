import { describe, expect, it } from 'vitest';
import { GeometryCache } from './GeometryCache';
import { COVER_MIN_DEPTH, LAYER_DZ } from './tunnel';
import { isCombinedSectionId, parseCombinedSectionId } from '../network/combinedSection';
import { mainSplitSite, type MainSplitSite } from '../network/mainCrossSite';
import { buildScenario } from '../testing/scenarios';
import type { RoadNetwork } from '../network/RoadNetwork';
import type { SegmentId } from '../network/types';

// 主辅路组合路段的分隔带处理：主幅同层（地面、敞开段）不画，暗埋段画成实体分隔带，上跨照常。

/** 场景里两侧辅路合成、中间夹着主幅的组合路段（2 幅、中间有一段间距）。 */
function combinedSegments(net: RoadNetwork): SegmentId[] {
  return net.segmentIds().filter((id) => {
    const parsed = parseCombinedSectionId(net.getSegment(id)!.crossSectionId);
    return isCombinedSectionId(net.getSegment(id)!.crossSectionId) && parsed !== null && parsed.parts.length === 2;
  });
}

/** 组合路段每个采样点上主幅最近采样点的高差（主幅在地面以下时为负）。 */
function mainOffsets(net: RoadNetwork, cache: GeometryCache, site: MainSplitSite, sid: SegmentId): number[] {
  const g = cache.getSegment(sid)!;
  const mains: { x: number; y: number; z: number }[] = [];
  for (const m of site.mainChain) for (const p of cache.getSegment(m)!.centerline.points) mains.push(p);
  return g.centerline.points.map((c) => {
    let best = Infinity;
    let z = c.z;
    for (const p of mains) {
      const d = Math.hypot(p.x - c.x, p.y - c.y);
      if (d < best) {
        best = d;
        z = p.z;
      }
    }
    return z - c.z;
  });
}

const inside = (spans: readonly { from: number; to: number }[], i: number): boolean => spans.some((s) => i >= s.from && i <= s.to);

describe('主辅路组合路段的分隔带处理', () => {
  const net = buildScenario('mainSideUnderpass');
  const cache = new GeometryCache(net);
  const junction = net.nodeIds().find((n) => mainSplitSite(net, n) !== null)!;
  const site = mainSplitSite(net, junction)!;
  const segments = combinedSegments(net);

  it('路口两侧的组合路段都算出了范围，包括首点在进口道展宽里的那条', () => {
    expect(segments).toHaveLength(2);
    const inSeg = cache.getSegment(site.inSeg)!;
    const outSeg = cache.getSegment(site.outSeg)!;
    // 路口一端的组合路段首点落在进口道展宽里（分隔带比主幅窄），原来按首点宽度筛条带会整条漏掉
    expect((inSeg.hiddenStrips ?? []).length).toBeGreaterThan(0);
    expect((outSeg.hiddenStrips ?? []).length).toBeGreaterThan(0);
    expect((outSeg.bareStrips ?? []).length).toBeGreaterThan(0);
  });

  it('不画的范围对应主幅在地面、敞开段；实体的范围对应主幅在暗埋段，两者不重叠', () => {
    for (const sid of segments) {
      const g = cache.getSegment(sid)!;
      const offsets = mainOffsets(net, cache, site, sid);
      const hidden = g.hiddenStrips ?? [];
      const bare = g.bareStrips ?? [];
      for (let i = 0; i < offsets.length; i++) {
        const dz = offsets[i]!;
        // 采样点离边界太近的不判：洞口、接地点落在两个采样点之间
        if (Math.abs(Math.abs(dz) - LAYER_DZ) < 0.1) continue;
        if (Math.abs(dz) < LAYER_DZ) expect(inside(hidden, i)).toBe(true);
        else if (dz <= -COVER_MIN_DEPTH) expect(inside(bare, i)).toBe(true);
      }
      for (const s of hidden) for (let i = s.from; i <= s.to; i++) expect(offsets[i]!).toBeGreaterThan(-COVER_MIN_DEPTH - 0.1);
      for (const s of bare) for (let i = s.from; i <= s.to; i++) expect(offsets[i]!).toBeLessThanOrEqual(-COVER_MIN_DEPTH + 0.1);
      for (const a of hidden) for (const b of bare) if (a.strip === b.strip) expect(a.to <= b.from || b.to <= a.from).toBe(true);
    }
  });

  it('主幅在地面以上的组合路段（路口端以外）照常画绿化带', () => {
    // 两侧完整的组合路段在合幅点以外，主幅从分隔带里出来到地面以上：这些段没有不画、实体的范围
    const ground = net.segmentIds().filter((id) => {
      const cs = net.getSegment(id)!.crossSectionId;
      const parsed = parseCombinedSectionId(cs);
      return parsed !== null && parsed.parts.length === 3;
    });
    expect(ground.length).toBeGreaterThan(0);
    for (const sid of ground) {
      const g = cache.getSegment(sid)!;
      expect(g.hiddenStrips).toBeUndefined();
      expect(g.bareStrips).toBeUndefined();
    }
  });
});
