import { describe, expect, it } from 'vitest';
import { type Changeset, combineChangesets, invertChangeset } from '../../core/commands/Changeset';
import type { RoadSegment } from '../../core/network/types';
import { planRemoveSegment } from '../../core/network/operations';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { addRoad, planRoad, v } from '../../core/testing/scenarios';
import { pointAt } from '../graph/query';
import { compileNetwork } from '../graph/testing';
import { type SplitRecord, composeSplits } from './segmentSplits';
import { STEP_SECONDS } from './config';
import { Simulation } from './Simulation';
import { FLAG_ROUTE_INVALID } from './vehicles';

// 切分路段时保留车辆（docs/modules/graph-change.md"车辆的映射"）。

function recordsOf(cs: Changeset, direction: 'forward' | 'backward'): SplitRecord[] {
  const [splits, merges] = direction === 'forward' ? [cs.splits, cs.merges] : [cs.merges, cs.splits];
  return [...(splits ?? []).map((s) => ({ ...s, merge: false })), ...(merges ?? []).map((s) => ({ ...s, merge: true }))];
}

/** 修改路网并换图；返回换图前每辆车（按编号）的车头位置和所在边涉及的路段。 */
function apply(sim: Simulation, net: RoadNetwork, cs: Changeset, direction: 'forward' | 'backward') {
  const st = sim.engine;
  const g = st.g;
  /** route：从游标起的路线经过的路段；lane：所在车道边的车道号，在路口连接上为 -1；v：车速。 */
  const before = new Map<number, { x: number; y: number; segs: number[]; route: number[]; lane: number; v: number }>();
  for (let s = 0; s < st.store.highWater; s++) {
    if (st.store.alive[s] !== 1) continue;
    const e = st.store.edge[s]!;
    const p = pointAt(g, e, st.store.s[s]!);
    const segs = e < g.laneEdgeCount ? [g.edgeSegment[e]!] : [g.edgeSegment[e]!, g.edgeSegment[g.edgeOutLane[e]!]!];
    const lane = e < g.laneEdgeCount ? g.edgeLane[e]! : -1;
    const route = routeSegments(sim, s).slice(st.store.cursor[s]!);
    before.set(st.store.id[s]!, { x: p.x, y: p.y, segs, route, lane, v: st.store.v[s]! });
  }
  const removed0 = sim.stats().editRemovedVehicles;
  const reroutes0 = sim.stats().reroutes;
  net.applyChangeset(cs, direction);
  sim.setGraph(compileNetwork(net).g, recordsOf(cs, direction));
  return { before, removed: sim.stats().editRemovedVehicles - removed0, reroutes0 };
}

function alive(sim: Simulation): Map<number, number> {
  const store = sim.engine.store;
  const out = new Map<number, number>();
  for (let s = 0; s < store.highWater; s++) if (store.alive[s] === 1) out.set(store.id[s]!, s);
  return out;
}

function headPoint(sim: Simulation, slot: number): { x: number; y: number } {
  const st = sim.engine;
  return pointAt(st.g, st.store.edge[slot]!, st.store.s[slot]!);
}

/** 路线（整条）经过的路段。 */
function routeSegments(sim: Simulation, slot: number): number[] {
  const { store, pool, rg } = sim.engine;
  const out: number[] = [];
  for (let i = 0; i < store.routeLength[slot]!; i++) out.push(rg.dsSegment[pool.get(store.routeStart[slot]!, i)]!);
  return out;
}

function runClean(sim: Simulation, seconds: number): void {
  const completed = sim.stats().completedTrips;
  sim.advance(seconds, 100000);
  const s = sim.stats();
  expect(s.completedTrips).toBeGreaterThan(completed);
  expect(s.antiOverlap).toBe(0);
  expect(s.lostVehicles).toBe(0);
  expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
}

describe('切分路段时保留车辆', () => {
  it('500 m 双向四车道路中点接丁字支路：只移除落进新路口的车，其余位置不变、路线不作废', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(500, 0));
    const x = net.segmentIds()[0]!;
    const sim = new Simulation(compileNetwork(net).g, { autoSignals: false, demandPerMinute: 40, debugInvariants: true }, 1);
    sim.advance(55, 100000);
    const count = sim.stats().vehicles;
    expect(count).toBeGreaterThanOrEqual(25);
    expect(count).toBeLessThanOrEqual(35);
    for (const [, s] of alive(sim)) expect(routeSegments(sim, s)).toEqual([x]);

    const r = planRoad(net, v(250, 0), v(250, 150));
    if (!r.ok) throw new Error(r.errors.join('；'));
    const { before, removed, reroutes0 } = apply(sim, net, r.changeset, 'forward');
    const [a, b] = r.changeset.splits![0]!.pieces;
    const after = alive(sim);
    expect(removed).toBeLessThanOrEqual(4);
    expect(after.size).toBe(count - removed);
    for (const [id, p] of before) {
      if (after.has(id)) continue;
      // 被移除的车都在新路口附近
      expect(Math.abs(p.x - 250)).toBeLessThan(25);
    }
    const store = sim.engine.store;
    for (const [id, s] of after) {
      // 车头位置不变（同一条边上重叠时放到前车车尾，测试场景里没有）
      const p = headPoint(sim, s);
      const q = before.get(id)!;
      expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeLessThan(0.05);
      expect(store.flags[s]! & FLAG_ROUTE_INVALID).toBe(0);
      const segs = routeSegments(sim, s);
      expect(segs).toHaveLength(2);
      expect(new Set(segs)).toEqual(new Set([a, b]));
      expect(segs[store.cursor[s]!]).toBe(sim.engine.g.edgeSegment[store.edge[s]!]);
    }
    expect(sim.stats().pendingReroutes).toBe(0);
    sim.step();
    expect(sim.stats().reroutes).toBe(reroutes0);
    runClean(sim, 120);
  });

  it('十字路口有车流，撤销修路再重做：被合回、切分的路段上的车保留，只移除被删掉的那条路上的车', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0));
    const r = addRoad(net, v(0, -300), v(0, 300));
    const vertical = new Set(r.newSegmentIds);
    const sim = new Simulation(compileNetwork(net).g, { autoSignals: false, demandPerMinute: 80, debugInvariants: true }, 2);
    sim.advance(90, 100000);

    const undo = apply(sim, net, r.changeset, 'backward');
    const afterUndo = alive(sim);
    // 在竖路车道上的车全部移除；在转向竖路、来自竖路的连接上的车，车头离横路车道不超过 0.5 m（刚驶入或快驶出连接）时
    // 留在合成的横路上、位置不变，其余移除；不涉及竖路的车全部保留
    let onVerticalLane = 0;
    let onVerticalConnection = 0;
    let keptFromConnection = 0;
    for (const [id, p] of undo.before) {
      const touchesVertical = p.segs.some((s) => vertical.has(s));
      if (!touchesVertical) {
        expect(afterUndo.has(id)).toBe(true);
      } else if (p.segs.length === 1) {
        onVerticalLane++;
        expect(afterUndo.has(id)).toBe(false);
      } else {
        onVerticalConnection++;
        const s = afterUndo.get(id);
        if (s === undefined) continue;
        keptFromConnection++;
        const q = headPoint(sim, s);
        expect(Math.hypot(q.x - p.x, q.y - p.y)).toBeLessThan(0.5);
        expect(vertical.has(sim.engine.g.edgeSegment[sim.engine.store.edge[s]!]!)).toBe(false);
      }
    }
    expect(undo.removed).toBe(onVerticalLane + onVerticalConnection - keptFromConnection);
    // 驶入横路的连接沿截掉的驶出车道一截延长（掉头段），撤销后这一截又是横路车道，上面的车留下
    expect(keptFromConnection).toBeLessThanOrEqual(4);
    expect(afterUndo.size).toBeGreaterThan(20);
    // 路线经过被删掉的路的车重新寻路，其余路线不作废
    const store = sim.engine.store;
    let rerouted = 0;
    for (const [id, s] of afterUndo) {
      const invalid = (store.flags[s]! & FLAG_ROUTE_INVALID) !== 0;
      expect(invalid).toBe(undo.before.get(id)!.route.some((x) => vertical.has(x)));
      if (invalid) rerouted++;
    }
    // 比例取决于流量里走竖路的出行占多少，只要求不是全部作废
    expect(rerouted).toBeLessThan(afterUndo.size);
    runClean(sim, 30);

    const redo = apply(sim, net, r.changeset, 'forward');
    const afterRedo = alive(sim);
    expect(redo.removed).toBeLessThanOrEqual(6);
    // 驶出车道从对向掉头段上游端（离路口中心约 40 m）开始，车尾落在它之前的放不下
    for (const [id, p] of redo.before) if (!afterRedo.has(id)) expect(Math.abs(p.x)).toBeLessThan(45);
    for (const [, s] of afterRedo) expect(store.flags[s]! & FLAG_ROUTE_INVALID).toBe(0);
    runClean(sim, 120);
  });

  it('换图之间连续切分：原路段上的车落到最终的路段上', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(600, 0));
    const sim = new Simulation(compileNetwork(net).g, { autoSignals: false, demandPerMinute: 40, debugInvariants: true }, 5);
    sim.advance(60, 100000);
    const count = sim.stats().vehicles;
    const r1 = addRoad(net, v(300, 0), v(300, 100));
    const r2 = addRoad(net, v(150, 0), v(150, 100));
    sim.setGraph(compileNetwork(net).g, [...recordsOf(r1.changeset, 'forward'), ...recordsOf(r2.changeset, 'forward')]);
    expect(sim.stats().editRemovedVehicles).toBeLessThanOrEqual(8);
    expect(sim.stats().vehicles).toBe(count - sim.stats().editRemovedVehicles);
    const store = sim.engine.store;
    for (const [, s] of alive(sim)) {
      expect(store.flags[s]! & FLAG_ROUTE_INVALID).toBe(0);
      expect(routeSegments(sim, s)).toHaveLength(3);
    }
    runClean(sim, 120);
  });

  it('两段直路的接缝旁 4 m 横穿（先合并再切分）：远处的车车道、位置连续，路线不作废', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(250, 0));
    addRoad(net, v(250, 0), v(500, 0), { mergeSeams: false });
    const [a, b] = net.segmentIds();
    const sim = new Simulation(compileNetwork(net).g, { autoSignals: false, demandPerMinute: 40, debugInvariants: true }, 3);
    sim.advance(55, 100000);
    const count = sim.stats().vehicles;
    expect(count).toBeGreaterThanOrEqual(20);
    // 两段上都有车在跑
    const onSeg = (seg: number) => [...alive(sim).values()].filter((s) => sim.engine.g.edgeSegment[sim.engine.store.edge[s]!] === seg);
    expect(onSeg(a!).length).toBeGreaterThan(3);
    expect(onSeg(b!).length).toBeGreaterThan(3);

    const r = planRoad(net, v(254, -150), v(254, 150));
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.changeset.merges?.length).toBeGreaterThan(0);
    const { before, removed, reroutes0 } = apply(sim, net, r.changeset, 'forward');
    const after = alive(sim);
    expect(removed).toBeLessThanOrEqual(6);
    expect(after.size).toBe(count - removed);
    const store = sim.engine.store;
    const g = sim.engine.g;
    for (const [id, p] of before) {
      const s = after.get(id);
      // 被移除的只能在新路口附近：驶出车道从对向掉头段上游端（离路口中心约 40 m）开始，车尾落在它之前的放不下
      if (s === undefined) {
        expect(Math.abs(p.x - 254)).toBeLessThan(45);
        continue;
      }
      const q = headPoint(sim, s);
      // 合成曲线与原来最多差 0.1 m；换图不推进，给一步的行驶距离作余量
      expect(Math.hypot(q.x - p.x, q.y - p.y)).toBeLessThan(p.v * STEP_SECONDS + 0.15);
      const e = store.edge[s]!;
      if (p.lane >= 0) expect(e < g.laneEdgeCount ? g.edgeLane[e] : -1).toBe(p.lane);
      expect(store.flags[s]! & FLAG_ROUTE_INVALID).toBe(0);
      expect(routeSegments(sim, s)[store.cursor[s]!]).toBe(g.edgeSegment[e]);
      // 路线上不再有已被合掉的旧路段
      for (const seg of routeSegments(sim, s)) expect(net.getSegment(seg)).toBeDefined();
    }
    expect(sim.stats().pendingReroutes).toBe(0);
    sim.step();
    expect(sim.stats().reroutes).toBe(reroutes0);
    runClean(sim, 120);
  });

  it('拆掉丁字路口的支路（主路两段合成一段）：主路车道上的车都保留、位置连续', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(500, 0));
    const stem = addRoad(net, v(250, 0), v(250, 150)).newSegmentIds[0]!;
    const sim = new Simulation(compileNetwork(net).g, { autoSignals: false, demandPerMinute: 60, debugInvariants: true }, 4);
    sim.advance(70, 100000);

    const r = planRemoveSegment(net, stem);
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.changeset.merges?.length).toBe(1);
    const { before } = apply(sim, net, r.changeset, 'forward');
    expect(net.segmentCount).toBe(1);
    const whole = net.segmentIds()[0]!;
    const after = alive(sim);
    const store = sim.engine.store;
    const g = sim.engine.g;
    let onMain = 0;
    for (const [id, p] of before) {
      // 只看主路车道上的车；支路上的、路口连接上的按 B7 的规则移除或保留，由前面的测试覆盖
      if (p.lane < 0 || p.segs[0] === stem) continue;
      onMain++;
      const s = after.get(id);
      expect(s).toBeDefined();
      const q = headPoint(sim, s!);
      expect(Math.hypot(q.x - p.x, q.y - p.y)).toBeLessThan(p.v * STEP_SECONDS + 0.15);
      const e = store.edge[s!]!;
      expect(e).toBeLessThan(g.laneEdgeCount);
      expect(g.edgeSegment[e]).toBe(whole);
      expect(g.edgeLane[e]).toBe(p.lane);
      // 路线经过被拆的支路的车重新寻路，其余路线不作废
      expect((store.flags[s!]! & FLAG_ROUTE_INVALID) !== 0).toBe(p.route.includes(stem));
    }
    expect(onMain).toBeGreaterThan(8);
    runClean(sim, 60);
  });
});

describe('composeSplits', () => {
  const split = (whole: number, pieces: number[]): SplitRecord => ({ whole, pieces, at: pieces.slice(1).map(() => 0.5), merge: false });
  const merge = (whole: number, pieces: number[]): SplitRecord => ({ ...split(whole, pieces), merge: true });

  it('连续切分、切分后合并回原路段、合并原有的路段', () => {
    expect(composeSplits([split(1, [2, 3]), split(2, [4, 5])])).toEqual(new Map([[1, [4, 5, 3]]]));
    expect(composeSplits([split(1, [2, 3]), merge(1, [2, 3])])).toEqual(new Map([[1, [1]]]));
    expect(composeSplits([merge(9, [7, 8])])).toEqual(new Map([[7, [9]], [8, [9]]]));
    // 撤销、重做、再撤销
    expect(composeSplits([merge(9, [7, 8]), split(9, [7, 8]), merge(9, [7, 8])])).toEqual(new Map([[7, [9]], [8, [9]]]));
  });

  it('撤销连续合并（1、2 合成临时路段 5，5、3 再合成 6）：反向变更集倒序拆开，6 由 1、2、3 接替', () => {
    const cs: Changeset = {
      nodes: { added: [], removed: [], modified: [] },
      segments: { added: [], removed: [], modified: [] },
      merges: [
        { whole: 5, pieces: [1, 2], at: [0.5] },
        { whole: 6, pieces: [5, 3], at: [0.6] },
      ],
    };
    const inv = invertChangeset(cs);
    expect(composeSplits((inv.splits ?? []).map((r) => ({ ...r, merge: false })))).toEqual(new Map([[6, [1, 2, 3]]]));
  });

  it('合成变更集：后一步切开前一步合并出的路段（修路穿过接缝附近后再切一次），正向、撤销的接替关系都对', () => {
    const seg = (id: number) => ({ id }) as RoadSegment;
    const cs = (added: number[], removed: number[], extra: Partial<Changeset>): Changeset => ({
      nodes: { added: [], removed: [], modified: [] },
      segments: { added: added.map(seg), removed: removed.map(seg), modified: [] },
      ...extra,
    });
    // 第一步：1 切成 [3, 5]，5 与接缝另一侧的 2 合成 4（5 占 4 的前 1/4）
    const first = cs([3, 4], [1, 2], { splits: [{ whole: 1, pieces: [3, 5], at: [0.9] }], merges: [{ whole: 4, pieces: [5, 2], at: [0.25] }], tempSegments: [5] });
    const map = (c: Changeset, d: 'forward' | 'backward') => composeSplits(recordsOf(c, d));
    // 切点落在 2 上：8 = 5 + 2 的前段，9 = 2 的后段
    const a = combineChangesets(first, cs([8, 9], [4], { splits: [{ whole: 4, pieces: [8, 9], at: [0.5] }] }));
    expect(map(a, 'forward')).toEqual(new Map([[1, [3, 8]], [2, [8, 9]]]));
    expect(map(a, 'backward')).toEqual(new Map([[3, [1]], [8, [1, 2]], [9, [2]]]));
    // 切点落在 5 上：8 = 5 的前段，9 = 5 的后段 + 2
    const b = combineChangesets(first, cs([8, 9], [4], { splits: [{ whole: 4, pieces: [8, 9], at: [0.1] }] }));
    expect(map(b, 'forward')).toEqual(new Map([[1, [3, 8, 9]], [2, [9]]]));
    expect(map(b, 'backward')).toEqual(new Map([[3, [1]], [8, [1]], [9, [1, 2]]]));
    expect(b.splits).toEqual([{ whole: 1, pieces: [3, 8, 10], at: [0.9, 0.9 + 0.1 * 0.4] }]);
    expect(b.tempSegments).toEqual([4, 5, 10]);
    // 下一步规划时不知道临时路段 10，新修的路段也可能分到 10：合成时临时路段换号
    const c = combineChangesets(b, cs([10], [], {}));
    expect(c.segments.added.map((x) => x.id)).toEqual([3, 8, 9, 10]);
    expect(c.splits).toEqual([{ whole: 1, pieces: [3, 8, 11], at: b.splits![0]!.at }]);
    expect(c.tempSegments).toEqual([4, 5, 11]);
  });
});
