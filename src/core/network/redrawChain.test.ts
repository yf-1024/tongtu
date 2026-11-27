import { describe, expect, it } from 'vitest';
import { bezierTangent } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { distance, signedAngle } from '../math/vec';
import { planAddRoad } from './operations';
import { RoadNetwork } from './RoadNetwork';
import { planRedrawChain } from './redrawChain';
import { chainBeziers, findRoadChain } from './roadChain';
import { curvedRoad } from './redrawTesting';
import { validateNetwork } from './validate';

const v = (x: number, y: number): Vec2 => ({ x, y });

describe('路链识别', () => {
  it('直路接圆弧连成一条路链，两端是断头', () => {
    const net = curvedRoad();
    const chain = findRoadChain(net, 1)!;
    expect(chain.segments.length).toBeGreaterThanOrEqual(2);
    expect(chain.nodes.length).toBe(chain.segments.length + 1);
    const ends = [chain.nodes[0]!, chain.nodes[chain.nodes.length - 1]!];
    for (const n of ends) expect(net.getNode(n)!.segments.length).toBe(1);
    const again = findRoadChain(net, chain.segments[chain.segments.length - 1]!)!;
    expect(again.segments).toEqual(chain.segments);
  });

  it('折角处断开', () => {
    const net = new RoadNetwork();
    const a = planAddRoad(net, { start: { kind: 'point', position: v(0, 0) }, end: { kind: 'point', position: v(100, 0) }, crossSectionId: 'local-2', startElevation: 0, endElevation: 0 });
    if (!a.ok) throw new Error('a');
    net.applyChangeset(a.changeset, 'forward');
    const b = planAddRoad(net, { start: { kind: 'node', nodeId: a.endNodeId }, end: { kind: 'point', position: v(100, 100) }, crossSectionId: 'local-2', startElevation: 0, endElevation: 0 });
    if (!b.ok) throw new Error('b');
    net.applyChangeset(b.changeset, 'forward');
    expect(findRoadChain(net, a.newSegmentIds[0]!)!.segments).toEqual([a.newSegmentIds[0]]);
  });
});

describe('重画路链', () => {
  it('不加弯点：两端位置、起点切向保持，结果通过不变量检查', () => {
    const net = curvedRoad();
    const chain = findRoadChain(net, 1)!;
    const before = chainBeziers(net, chain);
    const r = planRedrawChain(net, { chain, vias: [], lockStart: true, lockEnd: false });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    const after = findRoadChain(net, r.segmentIds[0]!)!;
    const bz = chainBeziers(net, after);
    expect(distance(bz[0]!.p0, before[0]!.p0)).toBeLessThan(1e-6);
    expect(distance(bz[bz.length - 1]!.p3, before[before.length - 1]!.p3)).toBeLessThan(1e-6);
    expect(Math.abs(signedAngle(bezierTangent(bz[0]!, 0), bezierTangent(before[0]!, 0)))).toBeLessThan(1e-6);
  });

  it('拖弯点：路链经过弯点附近，相邻段首尾相切', () => {
    const net = curvedRoad();
    const chain = findRoadChain(net, 1)!;
    const r = planRedrawChain(net, { chain, vias: [v(150, 20)], lockStart: true, lockEnd: false });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    const bz = chainBeziers(net, findRoadChain(net, r.segmentIds[0]!)!);
    expect(bz.some((b) => distance(b.p3, v(150, 20)) < 1e-6)).toBe(true);
    for (let i = 1; i < bz.length; i++) expect(Math.abs(signedAngle(bezierTangent(bz[i - 1]!, 1), bezierTangent(bz[i]!, 0)))).toBeLessThan(1e-6);
  });

  it('撤销一次回到原样（变更集反向应用）', () => {
    const net = curvedRoad();
    const json = JSON.stringify(net.contentJSON());
    const chain = findRoadChain(net, 1)!;
    const r = planRedrawChain(net, { chain, vias: [v(150, 20)], lockStart: true });
    if (!r.ok) throw new Error(r.errors.join());
    net.applyChangeset(r.changeset, 'forward');
    net.applyChangeset(r.changeset, 'backward');
    expect(JSON.stringify(net.contentJSON())).toBe(json);
  });

  it('锁定半径：半径放不下时拒绝', () => {
    const net = curvedRoad();
    const chain = findRoadChain(net, 1)!;
    const r = planRedrawChain(net, { chain, vias: [], radius: 400, lockStart: true, lockEnd: true });
    expect(r.ok).toBe(false);
  });

  it('弯点放在起点背后：求不出时拒绝并给原因', () => {
    const net = curvedRoad();
    const chain = findRoadChain(net, 1)!;
    const r = planRedrawChain(net, { chain, vias: [v(-5, 1)], lockStart: true });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toBeTruthy();
  });
});
