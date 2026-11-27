import { describe, expect, it } from 'vitest';
import type { CubicBezier } from '../math/bezier';
import { pickTangentCandidate, tangentCandidates } from '../math/tangentPath';
import type { Vec2 } from '../math/types';
import { scale } from '../math/vec';
import { planConnectRamp } from './rampConnect';
import { rampPath, splitMiddle } from './rampPath';
import { findRampSite, rampDrawStart } from './rampSite';
import { buildNet } from './rampTesting';

const v = (x: number, y: number): Vec2 => ({ x, y });
const line = (x0: number, x1: number): CubicBezier => ({ p0: v(x0, 0), p1: v(x0 + (x1 - x0) / 3, 0), p2: v(x0 + (2 * (x1 - x0)) / 3, 0), p3: v(x1, 0) });

describe('splitMiddle：两半悬殊时在段内切开', () => {
  it('长段接短段：最近的接点只占 1/11，改在长段内按弧长对半切', () => {
    const r = splitMiddle([line(0, 200), line(200, 220)]);
    expect(r.ratio).toBe(0.5);
    expect(r.first.length).toBe(1);
    expect(r.second.length).toBe(2);
    expect(r.first[0]!.p3.x).toBeCloseTo(110, 3);
  });
});

describe('rampPath：path 笔端点一致', () => {
  it('首段起点离匝道起点超过 0.5 m 报错；中间一笔终点离中间点超过 0.5 m 报错；在容差内照常', () => {
    const base = { start: v(0, 0), direction: v(1, 0), elevation: 0, far: { position: v(100, 0), elevation: 0 }, farDirection: null, radius: { min: 0, floor: 0 }, exit: true };
    const bad = rampPath({ ...base, strokes: [{ type: 'path', beziers: [line(3, 100)] }] });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain('接不上');
    const badEnd = rampPath({
      ...base,
      strokes: [
        { type: 'path', beziers: [line(0, 47)], end: { position: v(50, 0), elevation: 0 } },
        { type: 'path', beziers: [line(50, 100)] },
      ],
    });
    expect(badEnd.ok).toBe(false);
    expect(rampPath({ ...base, strokes: [{ type: 'path', beziers: [line(0.2, 100)] }] }).ok).toBe(true);
  });
});

describe('planConnectRamp', () => {
  it('两条反向主线右侧之间：出口、入口在中间节点相接，一个变更集', () => {
    const net = buildNet({ 1: v(0, 0), 2: v(1200, 0), 3: v(1200, -500), 4: v(0, -500) }, [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 3, to: 4 },
    ]);
    const a = findRampSite(net, v(300, -5), 10)!;
    const b = findRampSite(net, v(300, -495), 10)!;
    const from = rampDrawStart(net, a, 'exit', 'ramp-1-8m')!;
    const to = rampDrawStart(net, b, 'entry', 'ramp-1-8m')!;
    const cand = pickTangentCandidate(tangentCandidates({ start: from.position, startDirection: from.direction, end: to.position, endDirection: scale(to.direction, -1), minRadius: 60, floorRadius: 6 }))!;
    const r = planConnectRamp(net, {
      exitSegmentId: a.segmentId,
      exitS: a.s,
      entryPosition: b.position,
      strokes: [],
      pieces: cand.pieces,
      startElevation: from.elevation,
      endElevation: to.elevation,
      crossSectionId: 'ramp-1-8m',
      junctionLanes: 'single',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.second.farNodeId).toBe(r.first.farNodeId);
  });

  it('高速公路连到城市快速路：出口一半按合流处的快速路判定，两半都用 CJJ 152', () => {
    const net = buildNet({ 1: v(0, 0), 2: v(1200, 0), 3: v(1200, -500), 4: v(0, -500) }, [
      { id: 1, from: 1, to: 2, cs: 'highway-1way-3' },
      { id: 2, from: 3, to: 4 },
    ]);
    const a = findRampSite(net, v(300, -5), 10)!;
    const b = findRampSite(net, v(300, -495), 10)!;
    const from = rampDrawStart(net, a, 'exit', 'ramp-1-8m')!;
    const to = rampDrawStart(net, b, 'entry', 'ramp-1-8m')!;
    const cand = pickTangentCandidate(tangentCandidates({ start: from.position, startDirection: from.direction, end: to.position, endDirection: scale(to.direction, -1), minRadius: 60, floorRadius: 6 }))!;
    const r = planConnectRamp(net, {
      exitSegmentId: a.segmentId,
      exitS: a.s,
      entryPosition: b.position,
      strokes: [],
      pieces: cand.pieces,
      startElevation: from.elevation,
      endElevation: to.elevation,
      crossSectionId: 'ramp-1-8m',
      junctionLanes: 'single',
    });
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect([r.first.shape.code, r.second.shape.code]).toEqual(['city', 'city']);
  });
});
