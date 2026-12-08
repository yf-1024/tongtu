import { describe, expect, it } from 'vitest';
import { GeometryCache } from './GeometryCache';
import { LAYER_DZ, TUNNEL_WALL_THICKNESS } from './tunnel';
import { isCombinedSectionId, parseCombinedSectionId } from '../network/combinedSection';
import { totalWidth } from '../network/crossSections';
import { mainSplitSite, type MainSplitSite } from '../network/mainCrossSite';
import { mainCrossTrench } from '../network/mainCrossTrench';
import { buildScenario } from '../testing/scenarios';
import type { RoadNetwork } from '../network/RoadNetwork';
import type { SegmentId } from '../network/types';

// 主辅路组合路段的分隔带处理：主幅同层（地面、敞开段）不画，暗埋段顶上按路面画，上跨照常。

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
    // 暗埋段只盖端口线以内（路口下面），组合路段画出来的部分都在敞开槽旁，没有按路面画的暗埋段顶（#333）
    expect(outSeg.coveredStrips).toBeUndefined();
  });

  it('不画的范围覆盖主幅在地面、敞开段和暗埋段两侧的敞开槽，两者不重叠', () => {
    for (const sid of segments) {
      const g = cache.getSegment(sid)!;
      const offsets = mainOffsets(net, cache, site, sid);
      const hidden = g.hiddenStrips ?? [];
      // 深度够了但出了端口线的位置是敞开槽，同样不画；整条组合路段上没有暗埋段顶
      expect(g.coveredStrips).toBeUndefined();
      for (let i = 0; i < offsets.length; i++) {
        const dz = offsets[i]!;
        // 采样点离边界太近的不判：洞口、接地点落在两个采样点之间
        if (Math.abs(Math.abs(dz) - LAYER_DZ) < 0.1) continue;
        if (Math.abs(dz) < LAYER_DZ) expect(inside(hidden, i)).toBe(true);
      }
    }
  });

  it('主幅在地面以上的组合路段（路口端以外）照常画绿化带', () => {
    // 两侧完整的组合路段在合幅点以外，主幅从分隔带里出来到地面以上：这些段没有不画、暗埋段的范围
    const ground = net.segmentIds().filter((id) => {
      const cs = net.getSegment(id)!.crossSectionId;
      const parsed = parseCombinedSectionId(cs);
      return parsed !== null && parsed.parts.length === 3;
    });
    expect(ground.length).toBeGreaterThan(0);
    for (const sid of ground) {
      const g = cache.getSegment(sid)!;
      expect(g.hiddenStrips).toBeUndefined();
      expect(g.coveredStrips).toBeUndefined();
    }
  });

  it('绿化窄条落在不画的范围里：主幅在地下时从槽墙外缘铺起，到地面后从主幅外缘铺起', () => {
    const mainWidth = Math.min(...site.mainChain.map((m) => totalWidth(net.getCrossSection(net.getSegment(m)!.crossSectionId)!)));
    let checked = 0;
    for (const sid of segments) {
      const g = cache.getSegment(sid)!;
      const offsets = mainOffsets(net, cache, site, sid);
      const hidden = g.hiddenStrips ?? [];
      const trench = mainCrossTrench(net, junction, sid);
      expect(trench).not.toBeNull();
      for (const m of g.marginStrips ?? []) {
        // 窄条只铺在不画的范围里；暗埋段顶上的整块按路面画，不需要窄条
        expect(hidden.some((h) => h.strip === m.strip && m.from >= h.from && m.to <= h.to)).toBe(true);
        expect(m.to - m.from).toBeGreaterThan(0);
        expect(m.left).toHaveLength(m.to - m.from + 1);
        expect(m.right).toHaveLength(m.left.length);
        for (let i = 0; i < m.left.length; i++) {
          const dz = offsets[m.from + i]!;
          if (Math.abs(dz) < 0.1) continue;
          if (dz < 0) {
            // 主幅在地下：地面从槽墙外缘开始，窄条从那里铺到条带边，槽墙到辅路车道之间不留地形草地（#291）
            expect(m.left[i]!).toBeCloseTo(trench!.trenchLeft - TUNNEL_WALL_THICKNESS, 6);
            expect(m.right[i]!).toBeCloseTo(trench!.trenchRight + TUNNEL_WALL_THICKNESS, 6);
          } else {
            // 主幅在地面及以上：内缘是主幅外缘，两者之间剩下的宽度正好是主幅的横断面宽度（主幅居中，两边对称）
            expect(m.right[i]! - m.left[i]!).toBeCloseTo(mainWidth, 6);
            expect(m.left[i]! + m.right[i]!).toBeCloseTo(0, 6);
          }
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('槽墙外缘到辅路车道边不足 1.5 m 的一侧窄条铺路面，够宽的一侧仍是绿化（#306）', () => {
    let paved = 0;
    let green = 0;
    for (const sid of segments) {
      const g = cache.getSegment(sid)!;
      const trench = mainCrossTrench(net, junction, sid)!;
      const center = g.centerline.points;
      const lat = (pts: readonly { x: number; y: number }[], i: number, p: { x: number; y: number }): number => {
        const c = pts[i]!;
        const a = pts[Math.max(0, i - 1)]!;
        const b = pts[Math.min(pts.length - 1, i + 1)]!;
        const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const tx = (b.x - a.x) / len;
        const ty = (b.y - a.y) / len;
        return (p.x - c.x) * ty - (p.y - c.y) * tx;
      };
      for (const m of g.marginStrips ?? []) {
        const surface = g.surfaces[m.strip]!;
        expect(surface.left).toHaveLength(center.length);
        for (let i = 0; i < m.left.length; i++) {
          const gi = m.from + i;
          const open = m.left[i]! === trench.trenchLeft - TUNNEL_WALL_THICKNESS && m.right[i]! === trench.trenchRight + TUNNEL_WALL_THICKNESS;
          if (!open) {
            // 主幅还在地面上：不铺路面
            expect(m.pavedLeft?.[i] ?? false).toBe(false);
            expect(m.pavedRight?.[i] ?? false).toBe(false);
            continue;
          }
          const leftWidth = trench.trenchLeft - TUNNEL_WALL_THICKNESS - lat(center, gi, surface.left[gi]!);
          const rightWidth = lat(center, gi, surface.right[gi]!) - (trench.trenchRight + TUNNEL_WALL_THICKNESS);
          expect(m.pavedLeft?.[i] ?? false).toBe(leftWidth < 1.5);
          expect(m.pavedRight?.[i] ?? false).toBe(rightWidth < 1.5);
          if (leftWidth < 1.5 || rightWidth < 1.5) paved++;
          else green++;
        }
      }
    }
    // 主幅在两个方向的敞开段旁：一侧是加宽后的槽边（不足 1.5 m），一侧没有加宽（仍是绿化带）
    expect(paved).toBeGreaterThan(0);
    expect(green).toBeGreaterThan(0);
  });
});
