import { describe, expect, it } from 'vitest';
import { GeometryCache } from './GeometryCache';
import { COVER_MIN_DEPTH, LAYER_DZ, TUNNEL_WALL_THICKNESS } from './tunnel';
import { isCombinedSectionId, parseCombinedSectionId } from '../network/combinedSection';
import { coverSlab, plannedCutbackOf } from '../network/coverRanges';
import { totalWidth } from '../network/crossSections';
import { mainSplitSite, type MainSplitSite } from '../network/mainCrossSite';
import { mainCrossTrench } from '../network/mainCrossTrench';
import { buildScenario } from '../testing/scenarios';
import type { RoadNetwork } from '../network/RoadNetwork';
import type { SegmentId } from '../network/types';

// 主辅路组合路段的分隔带处理：主幅同层（地面、敞开段）不画，暗埋段顶上照常画绿化分隔带，上跨照常。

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
    // 暗埋段盖住端口线外 22.2 m：靠路口一端的掉头段上方照常画绿化分隔带
    for (const [g, end] of [
      [inSeg, 'end'],
      [outSeg, 'start'],
    ] as const) {
      const covered = g.coveredStrips ?? [];
      expect(covered.length).toBeGreaterThan(0);
      const n = g.centerline.points.length - 1;
      if (end === 'end') expect(covered.some((s) => s.to === n)).toBe(true);
      else expect(covered.some((s) => s.from === 0)).toBe(true);
    }
  });

  it('不画的范围覆盖主幅在地面、敞开段和洞口外的敞开槽，盖板顶上照常画，两者不重叠', () => {
    for (const sid of segments) {
      const g = cache.getSegment(sid)!;
      const offsets = mainOffsets(net, cache, site, sid);
      const hidden = g.hiddenStrips ?? [];
      const covered = g.coveredStrips ?? [];
      // 不画和暗埋段顶上的范围不重叠
      for (const c of covered) expect(hidden.every((h) => h.strip !== c.strip || c.to <= h.from || c.from >= h.to)).toBe(true);
      // 深度够的采样点：在可盖范围里画盖板顶上的分隔带，出了可盖范围是敞开槽（不画）
      const slab = coverSlab(net, sid, plannedCutbackOf(net))!;
      expect(slab).not.toBeNull();
      const inCover = g.centerline.points.map((p) => slab.contains(p));
      for (let i = 0; i < offsets.length; i++) {
        const dz = offsets[i]!;
        // 采样点离边界太近的不判：洞口、接地点落在两个采样点之间
        if (Math.abs(Math.abs(dz) - LAYER_DZ) < 0.1) continue;
        if (Math.abs(dz) < LAYER_DZ) {
          expect(inside(hidden, i)).toBe(true);
          continue;
        }
        if (dz > -COVER_MIN_DEPTH) continue;
        // 可盖范围的端点落在两个采样点之间时两端各让一格
        if (inCover.slice(Math.max(0, i - 1), i + 2).some((v) => v !== inCover[i])) continue;
        if (inCover[i]) expect(inside(covered, i)).toBe(true);
        else expect(inside(hidden, i)).toBe(true);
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
        // 窄条只铺在不画的范围里；暗埋段顶上照常画整块绿化分隔带，不需要窄条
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
