import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../geometry/GeometryCache';
import type { Vec3 } from '../math/types';
import { LEGACY_CROSS_SECTION_IDS, PANEL_CROSS_SECTIONS, openedMedianRuns, totalWidth } from './crossSections';
import { findParallelGroup } from './parallelRoad';
import { RoadNetwork } from './RoadNetwork';
import { junctionFrom } from '../testing/junctions';
import { validateNetwork } from './validate';

// 旧存档（M5-T17）：expressway-1way-2、expressway-1way-4、ramp-2 改了宽度，原 id 保留原宽度只给旧存档。
// 夹具 fixtures/legacyPresets.json 是改动前的代码（main b09a1fc）修出来的存档：两组双幅（单幅 2 车道直线、单幅 4 车道弧线），
// 2 车道那组上一个双车道匝道出口、一个入口，匝道近主线一段是 ramp-1（车道 4 m），接 4 m 宽的附加车道（M5-P106 起 ramp-1 也只给旧存档，新的单车道匝道是 ramp-1-8m）；legacyPresets.geometry.json 是同一份代码算出的几何摘要（摘要的算法同下面的 digest）；M5-P20 把匝道横断面单向加宽的渐变段从 30 m 改成 70 m 后重新生成过一次，只有加宽的那条 ramp-2 路段变了。M5-P172 出入口路肩加宽、分流鼻端偏置后又重新生成一次，只有出口、入口节点的三角区和相连路段（一段带附加车道的主线、两条 ramp-1）的外缘变了。

const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

// + 0 把 -0 变成 0：夹具经过 JSON，-0 写出来就是 0
const r4 = (x: number) => Math.round(x * 1e4) / 1e4 + 0;
const p3 = (p: Vec3) => [r4(p.x), r4(p.y), r4(p.z)];
const sample = (pts: readonly Vec3[]) => pts.filter((_, i) => i % 8 === 0 || i === pts.length - 1).map(p3);

/** 几何摘要：每条路段的长度、裁剪、条带和标线个数、两侧红线（每 8 个采样点取一个），每个节点的类型和路面多边形。 */
function digest(net: RoadNetwork) {
  const cache = new GeometryCache(net);
  return {
    segments: cache.segmentIds().map((id) => {
      const g = cache.getSegment(id)!;
      const strips = g.surfaces;
      return {
        id,
        cs: g.crossSectionId,
        length: r4(g.length),
        cut: [r4(g.startCutback), r4(g.endCutback)],
        kinds: [g.startKind, g.endKind],
        strips: strips.length,
        lanes: g.lanes.length,
        markings: g.markings.length,
        left: sample(strips[0]!.left),
        right: sample(strips[strips.length - 1]!.right),
      };
    }),
    junctions: cache.nodeIds().map((id) => {
      const j = cache.getJunction(id)!;
      return { id, kind: j.kind, polygon: j.polygon.map(p3), connections: j.connections.length };
    }),
  };
}

describe('旧存档里改了宽度的预设', () => {
  const net = RoadNetwork.fromJSON(fixture('legacyPresets.json'));

  it('读入后横断面 id 和宽度不变，修路面板不显示它们', () => {
    const ids = new Set(net.segmentIds().map((id) => net.getSegment(id)!.crossSectionId));
    expect([...ids].sort()).toEqual(['expressway-1way-2', 'expressway-1way-4', 'ramp-1', 'ramp-2']);
    expect(totalWidth(net.getCrossSection('expressway-1way-2')!)).toBe(16);
    expect(totalWidth(net.getCrossSection('expressway-1way-4')!)).toBe(24);
    expect(totalWidth(net.getCrossSection('ramp-2')!)).toBe(16);
    expect(totalWidth(net.getCrossSection('ramp-1')!)).toBe(8);
    for (const id of ['expressway-1way-2', 'expressway-1way-4', 'ramp-2', 'ramp-1']) {
      expect(LEGACY_CROSS_SECTION_IDS.has(id)).toBe(true);
      expect(PANEL_CROSS_SECTIONS.some((c) => c.id === id)).toBe(false);
    }
    expect(validateNetwork(net).join('\n')).toBe('');
  });

  it('几何与改动前逐项相同', () => {
    expect(digest(net)).toEqual(fixture('legacyPresets.geometry.json'));
  });

  it('两幅仍贴合：四个路端都认作一组平行路（两条，红线贴合）', () => {
    for (const [p, cs] of [
      [{ x: 0, y: 0 }, 'expressway-1way-2'],
      [{ x: 1200, y: 0 }, 'expressway-1way-2'],
      [{ x: 0, y: 400 }, 'expressway-1way-4'],
      [{ x: 1100, y: 700 }, 'expressway-1way-4'],
    ] as const) {
      const ends = net.nodeIds().filter((id) => net.getNode(id)!.segments.length === 1 && Math.hypot(net.getNode(id)!.position.x - p.x, net.getNode(id)!.position.y - p.y) < 20);
      const group = findParallelGroup(net, ends[0]!);
      expect(group?.ends.map((e) => e.crossSectionId)).toEqual([cs, cs]);
    }
  });
});

describe('M5-P106 下架的预设', () => {
  it('存档里的 arterial-3board-6、collector-4-32m 读入后横断面不变，修路面板不显示；24 m 的 collector-4 回到面板', () => {
    const { net } = junctionFrom([
      [-100, 0, 0, 0, 'arterial-3board-6'],
      [0, 0, 100, 0, 'arterial-3board-6'],
      [0, 0, 0, 100, 'collector-4-32m'],
      [0, 0, 0, -100, 'collector-4'],
    ]);
    const back = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    const ids = back.segmentIds().map((id) => back.getSegment(id)!.crossSectionId);
    expect(ids.sort()).toEqual(['arterial-3board-6', 'arterial-3board-6', 'collector-4', 'collector-4-32m']);
    expect(totalWidth(back.getCrossSection('arterial-3board-6')!)).toBe(40);
    // 对向机动车道之间没有分隔设施
    expect(openedMedianRuns(back.getCrossSection('arterial-3board-6')!.elements)).toEqual([]);
    expect(totalWidth(back.getCrossSection('collector-4-32m')!)).toBe(32);
    expect(totalWidth(back.getCrossSection('collector-4')!)).toBe(24);
    for (const id of ['arterial-3board-6', 'collector-4-32m', 'ramp-1']) {
      expect(LEGACY_CROSS_SECTION_IDS.has(id)).toBe(true);
      expect(PANEL_CROSS_SECTIONS.some((c) => c.id === id)).toBe(false);
    }
    expect(PANEL_CROSS_SECTIONS.some((c) => c.id === 'collector-4')).toBe(true);
    expect(validateNetwork(back).join('\n')).toBe('');
  });
});
