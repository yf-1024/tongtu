import { describe, expect, it } from 'vitest';
import { junctionCrossings } from '../core/geometry/crossings';
import { GeometryCache } from '../core/geometry/GeometryCache';
import { computeJunctionLayout } from '../core/geometry/junctionLayout';
import { junctionFrom } from '../core/testing/junctions';
import { compileScenario } from './graph/testing';
import { Simulation } from './engine/Simulation';
import { type RawOptions, type Row, buildNetwork, measure, normalizeOptions } from './measure';

// 测量入口（scripts/measure.mjs）的输出与直接调用模拟、几何的结果一致。

function rows(raw: RawOptions): Row[] {
  const out: Row[] = [];
  measure(normalizeOptions(raw), (r) => out.push(r));
  return out;
}

describe('测量：模拟', () => {
  it('计数与直接跑 Simulation 的 stats() 相同；打开检查不改变模拟结果', () => {
    const [row] = rows({ scene: 'cross', demand: '120', minutes: '1' });
    const sim = new Simulation(compileScenario('cross').g, { demandPerMinute: 120 }, 1);
    for (let k = 0; k < 600; k++) sim.step();
    const s = sim.stats();
    expect(row).toMatchObject({ scene: 'cross', seed: 1, demand: 120, signals: 'on' });
    for (const k of ['completedTrips', 'reroutes', 'laneChanges', 'wrongLaneReroutes', 'unroutable', 'antiOverlap', 'vehicles', 'queued'] as const) {
      expect(row![k], k).toBe(s[k]);
    }
    expect(row).toHaveProperty('bodyOverlapHits');
    expect(row).toHaveProperty('hardBrakes');
    expect(row).toHaveProperty('overlaps');
  });

  it('--sum 行等于各种子之和；--every 按模拟时间多输出；--fields 只留标识字段和指定字段', () => {
    const out = rows({ scene: 'tee', seeds: '1,2', demand: '60', minutes: '1', every: '30', sum: true, fields: 'completedTrips', 'no-checks': true });
    expect(out.map((r) => [r.seed, r.time])).toEqual([
      [1, 30],
      [1, 60],
      [2, 30],
      [2, 60],
      ['1+2', 60],
    ]);
    expect(out[4]!.completedTrips).toBe((out[1]!.completedTrips as number) + (out[3]!.completedTrips as number));
    expect(Object.keys(out[0]!).sort()).toEqual(['completedTrips', 'demand', 'scene', 'seed', 'signals', 'time']);
  });
});

describe('测量：单车追踪', () => {
  it('同参数跑两次逐行相同；打开 trace 不改变汇总行；单独 trace 不输出汇总行', () => {
    const params = { scene: 'cross', seeds: '1', demand: '300', minutes: '1', 'no-checks': true };
    const plain = rows(params);
    const traceRows = (rs: Row[]): Row[] => rs.filter((r) => 't' in r);
    const a = rows({ ...params, what: 'sim,trace', vehicles: '1,2' });
    const b = rows({ ...params, what: 'sim,trace', vehicles: '1,2' });
    expect(traceRows(a).length).toBeGreaterThan(0);
    expect(traceRows(a)).toEqual(traceRows(b));
    expect(a.filter((r) => !('t' in r))).toEqual(plain);
    const present = traceRows(a).find((r) => r.state !== 'absent')!;
    expect(present).toMatchObject({ type: '机动车', edgeKind: '车道' });
    expect(rows({ ...params, what: 'trace', vehicles: '1' }).every((r) => 't' in r)).toBe(true);
  });
});

describe('测量：几何', () => {
  it('arms 的退让、横道与 GeometryCache、junctionCrossings 相同', () => {
    const net = buildNetwork('threeBoard', [], null);
    const cache = new GeometryCache(net);
    const out = rows({ scene: 'threeBoard', what: 'arms' });
    expect(out.length).toBeGreaterThan(0);
    for (const r of out) {
      const j = cache.getJunction(r.node as number)!;
      const a = j.arms[r.arm as number]!;
      expect(r.segment).toBe(a.segmentId);
      expect(r.cutback).toBeCloseTo(a.cutback, 3);
      const band = junctionCrossings(computeJunctionLayout(net, j.nodeId)!).bands.find((b) => b.segmentId === a.segmentId && b.end === a.end);
      expect(r.crosswalk).toEqual(band ? [expect.closeTo(band.near, 3), expect.closeTo(band.far, 3)] : null);
    }
  });

  it('stopLine 只在路段画了停止线（让行线）的进口有值：tee 的优先方向进口为 null', () => {
    const cache = new GeometryCache(buildNetwork('tee', [], null));
    const out = rows({ scene: 'tee', what: 'arms' });
    const kinds = new Set(['stop-line', 'yield-line', 'stop-sign-line']);
    // tee 每条臂的路段另一端是断头，路段上的停止类标线都属于这个路口
    for (const r of out) expect(r.stopLine !== null, `路段 ${r.segment}`).toBe(cache.getSegment(r.segment as number)!.markings.some((m) => kinds.has(m.kind)));
    expect(out.some((r) => r.stopLine === null)).toBe(true);
  });

  it('--roads 修出的路网与 junctionFrom 同样的道路列表相同；connections 每条连接一行', () => {
    const roads = [[-150, 0, 150, 0, 'arterial-3board-6'], [0, 0, 75, 130, 'local-2']] as const;
    const { j } = junctionFrom(roads);
    const out = rows({ roads: '-150,0,150,0,arterial-3board-6; 0,0,75,130,local-2', what: 'arms,connections' });
    const arms = out.filter((r) => r.kind === 'arm');
    expect(arms.map((r) => r.cutback)).toEqual(j.arms.map((a) => expect.closeTo(a.cutback, 3)));
    expect(out.filter((r) => r.kind === 'connection')).toHaveLength(j.connections.length);
  });
});

describe('测量：参数', () => {
  it('写错时报中文错误', () => {
    expect(() => normalizeOptions({ scene: 'nope' })).toThrow('未知场景');
    expect(() => normalizeOptions({})).toThrow('--scene、--roads 或 --save');
    expect(() => normalizeOptions({ scene: 'cross', config: 'noSuchKey=1' })).toThrow('不能设');
    expect(() => normalizeOptions({ scene: 'cross', config: 'turnPenaltyShortLane=abc' })).toThrow('要是数');
    expect(() => normalizeOptions({ scene: 'cross', signals: 'maybe' })).toThrow('--signals');
    expect(() => normalizeOptions({ scene: 'cross', bogus: '1' })).toThrow('未知参数');
    expect(normalizeOptions({ scene: 'cross', config: 'turnPenaltyShortLane=10', junction: 'priority' }).config).toEqual({
      turnPenaltyShortLane: 10,
      junctionRule: 'priority',
    });
  });
});

describe('测量：自行车统计', () => {
  it('bikeBlock：混行单行路上机动车被自行车挡住有读数，只输出点名的字段', () => {
    const out = rows({ roads: '0,0,1500,0,local-oneway-1', demand: '30', bike: '4', minutes: '5', fields: 'bikeBlock', 'no-checks': true });
    expect(out[0]!.carBlockedByBike).toBeGreaterThan(0);
    expect(out[0]).toHaveProperty('rightTurnWaitBike');
    expect(out[0]).not.toHaveProperty('completedTrips');
  });
});
