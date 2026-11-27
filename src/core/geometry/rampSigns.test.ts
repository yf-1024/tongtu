import { describe, expect, it } from 'vitest';
import { auxCenter, buildNet, divergeNet } from '../network/rampTesting';
import { tangentControlPoint } from '../network/view';
import { buildScenario } from '../testing/scenarios';
import { GeometryCache } from './GeometryCache';
import { EXIT_SIGN_DISTANCES, mergeSignDistance } from './rampSigns';

describe('出入口标志位置', () => {
  const net = buildScenario('rampPair');
  const cache = new GeometryCache(net);
  const signs = cache.rampSigns();

  it('出口预告：只立得下的，距离不超出主线能走到的长度，0 m 在渐变段起点', () => {
    const exits = signs.filter((s) => s.kind === 'exit');
    expect(exits.length).toBeGreaterThanOrEqual(1);
    for (const s of exits) expect(EXIT_SIGN_DISTANCES as readonly number[]).toContain(s.distance);
    const zero = exits.find((s) => s.distance === 0)!;
    const g = cache.getSegment(zero.segmentId)!;
    expect(g.aux.some((a) => a.role === 'decel')).toBe(true);
    expect(zero.station).toBeCloseTo(0, 6);
    // 距离大的更靠上游：同一条路段上弧长更小，或在更上游的路段上
    const sameSeg = exits.filter((s) => s.segmentId === zero.segmentId);
    for (const s of sameSeg) expect(s.station).toBeLessThanOrEqual(g.length + 1e-9);
  });

  it('注意合流：立在入口匝道上，离合流节点前置距离（匝道不够长时取中点）', () => {
    const merge = signs.filter((s) => s.kind === 'merge');
    expect(merge).toHaveLength(1);
    const m = merge[0]!;
    const seg = net.getSegment(m.segmentId)!;
    const len = cache.getSegment(m.segmentId)!.length;
    const speed = seg.speedLimitKmh ?? net.getCrossSection(seg.crossSectionId)!.speedLimitKmh;
    const d = Math.min(mergeSignDistance(speed), len / 2);
    expect(m.station).toBeCloseTo(len - d, 6);
    expect(m.direction).toBe('forward');
  });

  it('没有匝道的路网没有这类标志', () => {
    expect(new GeometryCache(buildScenario('cross')).rampSigns()).toEqual([]);
  });

  it('主线上游只有 300 m：500、1000、2000 m 的预告立不下，只有 0 m 的在渐变段起点（路段 2 的起点）', () => {
    const signs = new GeometryCache(divergeNet()).rampSigns();
    expect(signs).toHaveLength(1);
    expect(signs[0]).toMatchObject({ kind: 'exit', distance: 0, segmentId: 2, direction: 'forward' });
    expect(signs[0]!.station).toBeCloseTo(0, 6);
  });

  it('主线上游够长：2000、1000、500、0 m 四块，跨过延续节点，越靠上游弧长或路段越靠前', () => {
    // 与 divergeNet 同形，主线整体往西延长到 2300 m，中间 1000 m 处多一个延续节点
    const shift = auxCenter();
    const D = { x: 2380, y: 0 };
    const c1 = tangentControlPoint(D, { x: 1, y: 0 }, shift, 60, 'start');
    const net = buildNet(
      { 1: { x: 0, y: 0 }, 6: { x: 1000, y: 0 }, 2: { x: 2300, y: 0 }, 3: D, 4: { x: 2800, y: 0 }, 5: { x: 2560, y: -150 } },
      [
        { id: 5, from: 1, to: 6 },
        { id: 1, from: 6, to: 2 },
        { id: 2, from: 2, to: 3, aux: [{ width: 4, startTaper: 80 }] },
        { id: 3, from: 3, to: 4 },
        { id: 4, from: 3, to: 5, cs: 'ramp-1', c1, c2: { x: 2530, y: -60 }, startShift: shift },
      ],
    );
    const exits = new GeometryCache(net).rampSigns().filter((s) => s.kind === 'exit');
    expect(exits.map((s) => s.distance)).toEqual([2000, 1000, 500, 0]);
    // x = 2300 − d（渐变段起点 x = 2300）
    const xOf = (s: (typeof exits)[number]) => (s.segmentId === 5 ? s.station : s.segmentId === 1 ? 1000 + s.station : 2300 + s.station);
    expect(exits.map(xOf).map((x) => Math.round(x))).toEqual([300, 1300, 1800, 2300]);
  });

  it('减速车道由贯通辅助车道延续时，0 m 预告离分流节点不超过规范全长，不立到上游入口的合流点', () => {
    const c = new GeometryCache(buildScenario('weave'));
    const zero = c.rampSigns().find((s) => s.kind === 'exit' && s.distance === 0)!;
    const g = c.getSegment(zero.segmentId)!;
    expect(g.length - zero.station).toBeLessThanOrEqual(250);
  });
});
