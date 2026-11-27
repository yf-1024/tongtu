import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../network/RoadNetwork';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { validateNetwork } from '../network/validate';
import { CORRIDOR_SPACING, buildGrid, buildScenario } from './scenarios';

function deadEnds(net: RoadNetwork): number {
  let n = 0;
  for (const id of net.nodeIds()) if (net.getNode(id)!.segments.length === 1) n++;
  return n;
}

describe('buildGrid', () => {
  it('伸出长度为 0 时与不传相同', () => {
    const a = new RoadNetwork();
    buildGrid(a, 4, 100);
    const b = new RoadNetwork();
    buildGrid(b, 4, 100, 'collector-4', 0);
    expect(JSON.stringify(b.toJSON())).toBe(JSON.stringify(a.toJSON()));
    expect(deadEnds(a)).toBe(0);
  });

  it('n × n 网格设了伸出长度时，断头节点有 4n 个', () => {
    const net = new RoadNetwork();
    buildGrid(net, 5, 100, 'collector-4', 100);
    expect(deadEnds(net)).toBe(20);
  });
});

describe('corridor', () => {
  it('4 车道主干路穿过 5 个间距 250 m 的十字路口，都自动装信号灯；端点都是出入口', () => {
    const net = buildScenario('corridor');
    const cache = new GeometryCache(net);
    const junctions = net.nodeIds().filter((id) => net.getNode(id)!.segments.length >= 3);
    expect(junctions.length).toBe(5);
    const xs = junctions.map((id) => net.getNode(id)!.position.x).sort((a, b) => a - b);
    // 切分路段时按曲线求交点，坐标有 1e-12 量级的误差
    expect(xs).toEqual([0, 1, 2, 3, 4].map((i) => expect.closeTo(i * CORRIDOR_SPACING, 9)));
    for (const id of junctions) {
      const j = cache.getJunction(id)!;
      expect(j.arms.length).toBe(4);
      expect(j.control).toMatchObject({ kind: 'signal', auto: true });
      expect(net.getNode(id)!.position.y).toBeCloseTo(0, 9);
    }
    expect(deadEnds(net)).toBe(12);
    const main = net.getCrossSection('corridor-arterial-4')!;
    expect(main.roadClass).toBe('arterial');
    expect(main.elements.filter((e) => e.kind === 'lane' && e.use === 'car').length).toBe(4);
    expect(validateNetwork(net)).toEqual([]);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
    // 存档往返：自己注册的横断面跟着存档走
    const back = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    expect(JSON.stringify(back.toJSON())).toBe(JSON.stringify(net.toJSON()));
  });
});

describe('M5 场景', () => {
  const kinds = (net: RoadNetwork, cache: GeometryCache) => {
    const out: Record<string, number> = {};
    for (const id of net.nodeIds()) {
      const k = cache.getJunction(id)!.kind;
      out[k] = (out[k] ?? 0) + 1;
    }
    return out;
  };
  const valid = (net: RoadNetwork, cache: GeometryCache) => {
    expect(validateNetwork(net)).toEqual([]);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
  };

  it('rampPair：单幅快速路一个出口（减速车道起点渐变）、一个入口（加速车道末端渐变），匝道远端是出入口', () => {
    const net = buildScenario('rampPair');
    const cache = new GeometryCache(net);
    valid(net, cache);
    expect(kinds(net, cache)).toMatchObject({ diverge: 1, merge: 1, 'dead-end': 4 });
    const aux = net.segmentIds().flatMap((id) => net.getSegment(id)!.auxLanes ?? []);
    expect(aux).toEqual([{ width: 4, startTaper: expect.closeTo(80, 6) }, { width: 4, endTaper: 70 }]);
  });

  it('weave：入口的加速车道与下游出口的减速车道贯通成一条两端满宽的辅助车道', () => {
    const net = buildScenario('weave');
    const cache = new GeometryCache(net);
    valid(net, cache);
    expect(kinds(net, cache)).toMatchObject({ diverge: 1, merge: 1 });
    const withAux = net.segmentIds().filter((id) => net.getSegment(id)!.auxLanes);
    expect(withAux.length).toBe(1);
    const seg = net.getSegment(withAux[0]!)!;
    expect(seg.auxLanes).toEqual([{ width: 4 }]);
    expect(cache.getJunction(seg.start)!.kind).toBe('merge');
    expect(cache.getJunction(seg.end)!.kind).toBe('diverge');
  });

  it('dualExpressway：两幅各一出一入，匝道落在地面主干路上；快速路上没有平面路口', () => {
    const net = buildScenario('dualExpressway');
    const cache = new GeometryCache(net);
    valid(net, cache);
    expect(kinds(net, cache)).toMatchObject({ diverge: 2, merge: 2 });
    for (const id of net.nodeIds()) {
      const n = net.getNode(id)!;
      if (n.segments.some((s) => net.getSegment(s)!.crossSectionId === 'expressway-1way-3')) {
        expect(['diverge', 'merge', 'continuation', 'dead-end']).toContain(cache.getJunction(id)!.kind);
      }
    }
    // 匝道地面端：主干路上两个路口，各接一条出口匝道、一条入口匝道
    const rampEnds = net.nodeIds().filter((id) => cache.getJunction(id)!.kind === 'junction');
    // 切分路段时按曲线求交点，坐标有浮点误差
    expect(rampEnds.map((id) => net.getNode(id)!.position.y).sort((a, b) => a - b)).toEqual([expect.closeTo(-96, 9), expect.closeTo(96, 9)]);
    for (const id of rampEnds) expect(net.getNode(id)!.segments.filter((s) => net.getSegment(s)!.crossSectionId === 'ramp-1').length).toBe(2);
  });

  it('doubleDeck：沿 arterial-4board-6 正上方的高架墩都在中央绿化带里（单柱），沿 collector-4 的都是门式墩', () => {
    const net = buildScenario('doubleDeck');
    const cache = new GeometryCache(net);
    valid(net, cache);
    // 地面道路（x 在 ±400 之间）正上方、两端都在 8 m 的高架路段上的墩
    const piersAbove = (y: number) =>
      net
        .segmentIds()
        .filter((id) => {
          const seg = net.getSegment(id)!;
          const a = net.getNode(seg.start)!;
          return a.elevation === 8 && net.getNode(seg.end)!.elevation === 8 && a.position.y === y;
        })
        .flatMap((id) => cache.getSegmentPiers(id)!.piers)
        .filter((p) => Math.abs(p.position.x) < 380);
    const median = piersAbove(0);
    const gantry = piersAbove(400);
    expect(median.length).toBeGreaterThan(10);
    expect(gantry.length).toBeGreaterThan(10);
    for (const p of median) expect(p.gantry).toBe(false);
    for (const p of gantry) expect(p.gantry).toBe(true);
  });
});
