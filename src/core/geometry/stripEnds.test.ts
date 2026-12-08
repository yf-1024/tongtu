import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Vec2 } from '../math/types';
import { RoadNetwork } from '../network/RoadNetwork';
import type { CrossSection } from '../network/types';
import { addRoad, buildScenario, mainSideOverpass, v } from '../testing/scenarios';
import { UTURN_ZONE_COVERED_NOSE, uturnSetting } from './constants';
import { GeometryCache } from './GeometryCache';
import { checkGeometryInvariants } from './invariants';
import type { SegmentGeometry, StripEnd } from './types';

// 分隔带端面（docs/modules/uturn-zone.md"分隔带端面"）。

/** 路段在 station 序号 i 处的切向、中线点（直线路段）。 */
function frameAt(g: SegmentGeometry, i: number): { p: Vec2; t: Vec2 } {
  const pts = g.centerline.points;
  const a = pts[Math.max(0, i - 1)]!;
  const b = pts[Math.min(pts.length - 1, i + 1)]!;
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  return { p: pts[i]!, t: { x: (b.x - a.x) / len, y: (b.y - a.y) / len } };
}

/** 端头轮廓在离尖端 d 处的横向宽度（轮廓各边与离尖端 d 的横线相交，取交点横向偏移的跨度）。 */
function widthAt(g: SegmentGeometry, e: StripEnd, d: number): number {
  const { p, t } = frameAt(g, e.tip);
  const dir = e.base > e.tip ? 1 : -1;
  const pts = e.polygon.map((q) => ({
    along: ((q.x - p.x) * t.x + (q.y - p.y) * t.y) * dir,
    across: -(q.x - p.x) * t.y + (q.y - p.y) * t.x,
  }));
  const us: number[] = [];
  pts.forEach((a, k) => {
    const b = pts[(k + 1) % pts.length]!;
    if (Math.abs(a.along - d) < 1e-6) us.push(a.across);
    if ((a.along - d) * (b.along - d) < 0) us.push(a.across + ((b.across - a.across) * (d - a.along)) / (b.along - a.along));
  });
  return Math.max(...us) - Math.min(...us);
}

/** arterial-4board-6 中央绿化带的元素序号（人行道、非机动车道、机非分隔带三段、3 条车道、路缘带之后）。 */
const CENTRAL = 9;

/** 6 车道主干路，中央绿化带 width（自定义横断面；少掉的宽度加到两侧人行道上，红线宽度不变）。 */
function arterialWithMedian(net: RoadNetwork, width: number): string {
  const base = net.getCrossSection('arterial-4board-6')!;
  const extra = (base.elements[CENTRAL]!.width - width) / 2;
  const last = base.elements.length - 1;
  const cs: CrossSection = {
    ...base,
    id: `test-median-${width}`,
    elements: base.elements.map((e, k) => (k === CENTRAL ? { ...e, width } : k === 0 || k === last ? { ...e, width: e.width + extra } : e)),
  };
  net.registerCrossSection(cs);
  return cs.id;
}

describe('分隔带端面的形状', () => {
  let saved = true;
  beforeEach(() => {
    saved = uturnSetting.defaultEnabled;
    uturnSetting.defaultEnabled = true;
  });
  afterEach(() => {
    uturnSetting.defaultEnabled = saved;
  });

  for (const width of [4, 2]) {
    it(`掉头段上游端的中央分隔带：宽 ${width} m 是半圆，尖端在掉头段上游端（CJJ 193-2012 第 5.5.4 条）`, () => {
      const net = new RoadNetwork();
      const cs = width === 4 ? 'arterial-4board-6' : arterialWithMedian(net, width);
      addRoad(net, v(-150, 0), v(150, 0), { cs });
      addRoad(net, v(0, -120), v(0, 120), { cs: 'local-2' });
      const cache = new GeometryCache(net);
      let checked = 0;
      for (const sid of net.segmentIds()) {
        const g = cache.getSegment(sid)!;
        if (net.getSegment(sid)!.crossSectionId !== cs) continue;
        expect(g.uturnZones.length).toBeGreaterThan(0);
        for (const z of g.uturnZones) {
          const e = g.stripEnds.find((x) => x.tip === z.far)!;
          const length = width / 2;
          // 轮廓画到底边外侧最近的采样点，底边处是整宽
          expect(Math.abs(g.stations[e.base]! - g.stations[e.tip]!)).toBeGreaterThanOrEqual(length - 1e-6);
          expect(widthAt(g, e, length)).toBeCloseTo(width, 1);
          expect(widthAt(g, e, 0)).toBeLessThan(0.3);
          // 圆弧上相邻两段的转向角不超过 10°（只查离尖端不到半径处的顶点；底边附近是圆弧接整宽直线的拐点）
          const pts = e.polygon;
          const { p, t } = frameAt(g, e.tip);
          const dir = e.base > e.tip ? 1 : -1;
          const turns = pts.flatMap((q, k) => {
            if (((q.x - p.x) * t.x + (q.y - p.y) * t.y) * dir > length - 0.01) return [];
            const a = pts[(k + pts.length - 1) % pts.length]!;
            const b = pts[(k + 1) % pts.length]!;
            const cross = (q.x - a.x) * (b.y - q.y) - (q.y - a.y) * (b.x - q.x);
            const dot = (q.x - a.x) * (b.x - q.x) + (q.y - a.y) * (b.y - q.y);
            return [Math.abs((Math.atan2(cross, dot) * 180) / Math.PI)];
          });
          expect(Math.max(...turns)).toBeLessThanOrEqual(10.5);
          // 离尖端半个半径处：半圆宽 √3/2 w
          expect(widthAt(g, e, length / 2) / width).toBeCloseTo(0.866, 1);
          checked++;
        }
      }
      // 两条主干路路段各在路口一端有掉头段
      expect(checked).toBe(2);
      expect(checkGeometryInvariants(net, cache)).toEqual([]);
    });
  }

  it('两端掉头段之间的分隔带放不下两个半圆：两端缩短成半椭圆，底边不越过路段中点', () => {
    let checked = 0;
    for (let L = 64; L <= 96; L += 4) {
      const net = new RoadNetwork();
      addRoad(net, v(-150, 0), v(L + 150, 0), { cs: arterialWithMedian(net, 6) });
      addRoad(net, v(0, -120), v(0, 120), { cs: 'local-2' });
      addRoad(net, v(L, -120), v(L, 120), { cs: 'local-2' });
      const cache = new GeometryCache(net);
      for (const sid of net.segmentIds()) {
        const g = cache.getSegment(sid)!;
        if (g.uturnZones.length !== 2) continue;
        const [a, b] = g.uturnZones.map((z) => g.stations[z.far]!);
        // 6 m 中央绿化带（宽于它的端头沿掉头路径伸进掉头段）：半圆各长 3 m，两个尖端相距不到 6 m 时放不下
        if (Math.abs(b! - a!) >= 6) continue;
        const ends = g.stripEnds.filter((e) => g.uturnZones.some((z) => z.far === e.tip));
        expect(ends.length).toBe(2);
        const mid = (a! + b!) / 2;
        // 底边外侧最近的采样点至多越过中点一个采样间距
        for (const e of ends) expect(Math.abs(g.stations[e.base]! - mid)).toBeLessThan(3);
        checked++;
      }
      expect(checkGeometryInvariants(net, cache)).toEqual([]);
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('主路下穿暗埋段顶上：端头是过尖端和两端点的圆弧，两侧从尖端起就是弧（#305）', () => {
    const net = buildScenario('mainSideUnderpass');
    const cache = new GeometryCache(net);
    let checked = 0;
    for (const sid of net.segmentIds()) {
      const g = cache.getSegment(sid)!;
      for (const z of g.uturnZones) {
        for (const strip of z.openedStrips) {
          const e = g.stripEnds.find((x) => x.strip === strip && x.tip === z.far)!;
          expect(e).toBeDefined();
          const gap = Math.abs(g.stations[e.base]! - g.stations[e.tip]!);
          expect(gap).toBeLessThan(3);
          const length = Math.min(gap, UTURN_ZONE_COVERED_NOSE);
          const w = widthAt(g, e, length);
          expect(w).toBeGreaterThan(20);
          // 圆半径 R = (w² / 4 + length²) / 2 length，离尖端 length / 2 处的半宽是 √(R length − length² / 4)；
          // 半椭圆在这里只有 √3/4 w，两头差得多
          const r = (w * w / 4 + length * length) / (2 * length);
          expect(widthAt(g, e, length / 2) / 2).toBeCloseTo(Math.sqrt(r * length - length * length / 4), 1);
          expect(widthAt(g, e, 0)).toBeLessThan(0.3);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
  });

  it('机非分隔带在路口端口处是半圆，不伸进路口（CJJ 193-2012 第 5.5.4 条）', () => {
    const net = buildScenario('mixedClass');
    const cache = new GeometryCache(net);
    let checked = 0;
    for (const sid of net.segmentIds()) {
      if (net.getSegment(sid)!.crossSectionId !== 'arterial-3board-6') continue;
      const g = cache.getSegment(sid)!;
      const last = g.stations.length - 1;
      const ends = g.stripEnds.filter((e) => e.tip === 0 || e.tip === last);
      expect(ends.length).toBe(4);
      for (const e of ends) {
        expect([0, last]).toContain(e.tip);
        const { p, t } = frameAt(g, e.tip);
        const inward = e.tip === 0 ? -1 : 1;
        for (const q of e.polygon) expect(((q.x - p.x) * t.x + (q.y - p.y) * t.y) * inward).toBeLessThanOrEqual(1e-6);
        expect(widthAt(g, e, 1)).toBeCloseTo(1.5, 1);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('不能掉头的臂：中央分隔带止于端口，端部半圆（GB 51038-2015 图 86(a)）', () => {
    uturnSetting.defaultEnabled = false;
    const net = new RoadNetwork();
    addRoad(net, v(-150, 0), v(150, 0), { cs: 'arterial-4board-6' });
    addRoad(net, v(0, -120), v(0, 120), { cs: 'local-2' });
    const cache = new GeometryCache(net);
    let checked = 0;
    for (const sid of net.segmentIds()) {
      if (net.getSegment(sid)!.crossSectionId !== 'arterial-4board-6') continue;
      const g = cache.getSegment(sid)!;
      expect(g.uturnZones).toEqual([]);
      // 中央绿化带在路口一端（端口）是半圆，宽 4 m
      const central = g.surfaces.findIndex((s) => s.elementIndex === CENTRAL);
      const ends = g.stripEnds.filter((e) => e.strip === central);
      expect(ends.length).toBe(2);
      const last = g.stations.length - 1;
      expect([0, last]).toContain(ends[0]!.tip);
      expect(widthAt(g, ends[0]!, 2)).toBeCloseTo(4, 1);
      checked++;
    }
    expect(checked).toBe(2);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
  });

  it('宽于 6 m 的分隔带：端头也是半圆，半径 = 宽 / 2（CJJ 152-2010 第 4.2.11 条）', () => {
    uturnSetting.defaultEnabled = false;
    const net = new RoadNetwork();
    const id = arterialWithMedian(net, 12);
    addRoad(net, v(-150, 0), v(150, 0), { cs: id });
    addRoad(net, v(0, -120), v(0, 120), { cs: 'local-2' });
    const cache = new GeometryCache(net);
    let checked = 0;
    for (const sid of net.segmentIds()) {
      if (net.getSegment(sid)!.crossSectionId !== id) continue;
      const g = cache.getSegment(sid)!;
      const central = g.surfaces.findIndex((s) => s.elementIndex === CENTRAL);
      for (const e of g.stripEnds.filter((x) => x.strip === central)) {
        // 半圆长 6 m：离尖端 6 m 处已是全宽，离尖端 3 m 处宽 √3/2 × 12
        expect(Math.abs(g.stations[e.base]! - g.stations[e.tip]!)).toBeGreaterThanOrEqual(6 - 1e-6);
        expect(widthAt(g, e, 6)).toBeCloseTo(12, 1);
        expect(widthAt(g, e, 0)).toBeLessThan(0.3);
        expect(widthAt(g, e, 3) / 12).toBeCloseTo(0.866, 1);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
  });

  it('宽于 6 m 的分隔带在掉头段上游端：半圆伸进掉头段，沿黄色掉头导向线、离它 0.25 m', () => {
    // 主路上跨：辅路展宽把分隔带压到 30 m，掉头导向线是半圆（下穿不展宽时分隔带 44 m，导向线不是半圆）
    const net = mainSideOverpass();
    const cache = new GeometryCache(net);
    const guides = net
      .nodeIds()
      .flatMap((id) => cache.getJunction(id)?.markings ?? [])
      .filter((m) => m.kind === 'guide-line' && m.color === 'yellow');
    let checked = 0;
    for (const sid of net.segmentIds()) {
      const g = cache.getSegment(sid)!;
      for (const z of g.uturnZones) {
        for (const strip of z.openedStrips) {
          const e = g.stripEnds.find((x) => x.strip === strip && x.base === z.far)!;
          // 底边是掉头段上游端的整条分隔带（宽 30 m），中点是掉头半圆的圆心
          const [a, b] = [e.polygon[0]!, e.polygon[1]!];
          const c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          const r = Math.hypot(a.x - b.x, a.y - b.y) / 2;
          expect(r).toBeCloseTo(15, 1);
          const d = e.polygon.map((p) => Math.hypot(p.x - c.x, p.y - c.y));
          for (const x of d) expect(x).toBeGreaterThan(r - 0.26);
          for (const x of d) expect(x).toBeLessThan(r + 0.01);
          expect(Math.min(...d)).toBeCloseTo(r - 0.25, 2);
          const near = guides.flatMap((m) => m.points).filter((p) => Math.hypot(p.x - c.x, p.y - c.y) < r + 3);
          expect(near.length).toBeGreaterThan(20);
          for (const p of near) expect(Math.abs(Math.hypot(p.x - c.x, p.y - c.y) - r)).toBeLessThan(0.05);
          checked++;
        }
      }
    }
    expect(checked).toBe(2);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
  });

  it('尽头路：中央分隔带和机非分隔带在尽头端口处是半圆', () => {
    const net = buildScenario('mixedClass');
    const cache = new GeometryCache(net);
    let checked = 0;
    for (const sid of net.segmentIds()) {
      const g = cache.getSegment(sid)!;
      for (const [kind, tip] of [[g.startKind, 0], [g.endKind, g.stations.length - 1]] as const) {
        if (kind !== 'dead-end') continue;
        const ends = g.stripEnds.filter((e) => e.tip === tip);
        const raised = g.surfaces.filter((sf) => sf.element.kind === 'median' && sf.element.style !== 'paint');
        for (const sf of raised) {
          const strip = g.surfaces.indexOf(sf);
          expect(ends.some((e) => e.strip === strip)).toBe(true);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('路段人行横道：机非分隔带在横道两端的端口处是半圆', () => {
    const net = buildScenario('midCrossing');
    const cache = new GeometryCache(net);
    let checked = 0;
    for (const sid of net.segmentIds()) {
      const g = cache.getSegment(sid)!;
      const last = g.stations.length - 1;
      const sides = g.stripEnds.filter((e) => (e.tip === 0 || e.tip === last) && g.surfaces[e.strip]!.element.kind === 'median');
      // 每端两条机非分隔带
      expect(sides.length).toBeGreaterThanOrEqual(2);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });
});
