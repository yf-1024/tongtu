import { describe, expect, it } from 'vitest';
import { UndoStack } from '../../core/commands/UndoStack';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { BUILTIN_CROSS_SECTIONS } from '../../core/network/crossSections';
import { armMotorLanes } from '../../core/network/laneLinks';
import { planSetLaneLinks } from '../../core/network/laneOperations';
import { type AddRoadRequest, planAddRoad, planRemoveSegment } from '../../core/network/operations';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import type { LaneRef } from '../../core/network/types';
import { planAddMidCrossing, planRemoveMidCrossing, planSetMidCrossingControl } from '../../core/network/midCrossings';
import { planAddUturnOpening, planRemoveUturnOpening, planSetUturnOpening } from '../../core/network/uturnOpenings';
import { validateNetwork } from '../../core/network/validate';
import { mulberry32, randomRequest } from '../../core/testing/fuzz';
import { buildGrid, roadRequest, v } from '../../core/testing/scenarios';
import { ACCEPT } from '../../core/testing/tier';
import { LaneGraphCompiler, compileLaneGraph } from './compile';
import { transferList } from './query';
import { laneGraphDiff } from './testing';
import { EDGE_CONNECTION } from './types';
import { WALK_CROSSWALK } from './walkTypes';

// 随机修路、删路、撤销、重做：每次增量编译的结果都必须与同一时刻的全量编译逐字段相同。
// 修改之间不一定都编译，模拟"同一帧内多次修改只编译一次"。

const GRID = 5;
const SPACING = 100;
const GROUND_SECTIONS = BUILTIN_CROSS_SECTIONS.filter((c) => c.roadClass !== 'expressway' && c.roadClass !== 'ramp');

/** 端点取网格的格点或格子中点：容易接到已有路口、打断已有路段、形成延续节点和断头路。 */
function gridRequest(net: RoadNetwork, rnd: () => number): AddRoadRequest {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const lo = (-(GRID - 1) / 2) * SPACING;
  const lattice = () => lo + (Math.floor(rnd() * (GRID + 2) * 2) - 2) * (SPACING / 2);
  const a = v(lattice(), lattice());
  let b = v(lattice(), lattice());
  if (rnd() < 0.6) b = rnd() < 0.5 ? v(a.x, b.y) : v(b.x, a.y);
  const curved = rnd() < 0.2;
  const k = (rnd() * 2 - 1) * 0.4;
  const control = curved ? v((a.x + b.x) / 2 + (b.y - a.y) * k, (a.y + b.y) / 2 - (b.x - a.x) * k) : undefined;
  return roadRequest(net, a, b, { cs: pick(GROUND_SECTIONS).id, ...(control ? { control } : {}) });
}

describe('车道图增量编译', () => {
  it('每次编译的数组都是新分配的：上一份转移给 Worker 后，下一次编译不受影响', () => {
    const net = new RoadNetwork();
    buildGrid(net, 3, SPACING);
    const geo = new GeometryCache(net);
    const compiler = new LaneGraphCompiler(net, geo);
    const first = compiler.compile();
    // 转移会让 first 的数组全部失效（长度变为 0）
    structuredClone(first, { transfer: transferList(first) });
    expect(first.points.length).toBe(0);
    expect(laneGraphDiff(compiler.compile(), compileLaneGraph(net, geo))).toBeNull();
    compiler.dispose();
  });
});

describe('车道图增量编译（模糊测试）', () => {
  const totals = { compiles: 0, edits: 0, undos: 0, conflicts: 0, connections: 0, walkEdges: 0, crosswalkEdges: 0 };
  for (const seed of ACCEPT ? [1, 2024] : [2024]) {
    it(`种子 ${seed}：每次增量编译与全量编译逐字段相同`, () => {
      const rnd = mulberry32(seed);
      const net = new RoadNetwork();
      buildGrid(net, GRID, SPACING, 'collector-4', 40);
      const undo = new UndoStack(net);
      const geo = new GeometryCache(net);
      const compiler = new LaneGraphCompiler(net, geo);
      const check = (what: string) => {
        const inc = compiler.compile();
        const full = compileLaneGraph(net, geo);
        const diff = laneGraphDiff(inc, full);
        if (diff !== null) throw new Error(`${what}：增量与全量不同，${diff}`);
        totals.compiles++;
        totals.conflicts += full.conflictCount;
        for (let e = full.laneEdgeCount; e < full.bikeEdgeStart; e++) if (full.edgeKind[e] === EDGE_CONNECTION) totals.connections++;
        // 步行网络（walk）也在 laneGraphDiff 里逐字段比较
        totals.walkEdges += full.walk!.edgeCount;
        totals.crosswalkEdges += full.walk!.edgeKind.filter((k) => k === WALK_CROSSWALK).length;
      };
      /** 七成的修改之后立即编译，其余的与下一次修改合在一起编译。 */
      const maybeCheck = (what: string) => {
        if (rnd() < 0.7) check(what);
      };
      check('初始');

      let edits = 0;
      for (let i = 0; i < 100; i++) {
        const r = planAddRoad(net, rnd() < 0.7 ? gridRequest(net, rnd) : randomRequest(net, rnd, 250));
        if (r.ok) {
          undo.execute('修路', r.changeset);
          edits++;
          totals.edits++;
          maybeCheck(`第 ${i} 次修路后`);
        }
        if (rnd() < 0.3 && net.segmentCount > 0) {
          const ids = net.segmentIds();
          const rm = planRemoveSegment(net, ids[Math.floor(rnd() * ids.length)]!);
          if (rm.ok) {
            undo.execute('删除', rm.changeset);
            edits++;
            totals.edits++;
            maybeCheck(`第 ${i} 次删路后`);
          }
        }
        if (rnd() < 0.15) {
          // 撤销几步再重做其中一部分（重做栈随后被新的修改清空）
          const back = 1 + Math.floor(rnd() * 3);
          let undone = 0;
          for (let k = 0; k < back && undo.undo(); k++) {
            undone++;
            totals.undos++;
            maybeCheck(`第 ${i} 次：撤销 ${k + 1} 步后`);
          }
          const fwd = Math.floor(rnd() * (undone + 1));
          for (let k = 0; k < fwd; k++) {
            undo.redo();
            maybeCheck(`第 ${i} 次：重做 ${k + 1} 步后`);
          }
        }
      }
      check('随机修改结束');
      expect(edits).toBeGreaterThan(25);

      // 全部撤销（回到初始网格）再全部重做
      while (undo.undo()) maybeCheck('全部撤销途中');
      check('全部撤销后');
      while (undo.redo()) maybeCheck('全部重做途中');
      check('全部重做后');

      // 增量的几何缓存 + 增量编译 = 全新的几何缓存 + 全量编译
      expect(laneGraphDiff(compiler.compile(), compileLaneGraph(net, new GeometryCache(net)))).toBeNull();
      compiler.dispose();
    }, 120000);
  }

  // 阈值按种子 1、2024 合计定
  it.runIf(ACCEPT)('随机路网确实有足够多的修改、连接边和冲突（否则上面的比较没有意义）', () => {
    expect(totals.edits).toBeGreaterThan(60);
    expect(totals.undos).toBeGreaterThan(7);
    expect(totals.compiles).toBeGreaterThan(100);
    expect(totals.connections).toBeGreaterThan(totals.compiles * 50);
    expect(totals.conflicts).toBeGreaterThan(totals.compiles * 50);
    expect(totals.walkEdges).toBeGreaterThan(totals.compiles * 100);
    expect(totals.crosswalkEdges).toBeGreaterThan(totals.compiles * 10);
  });
});

// 掉头开口的放置、改方向、删除与修路、删路、撤销混在一起：增量编译、增量几何缓存都与全量相同
describe('车道图增量编译：掉头开口（模糊测试）', () => {
  for (const seed of [7]) {
    it(`种子 ${seed}：开口增删改后增量编译与全量编译逐字段相同`, () => {
      const rnd = mulberry32(seed);
      const net = new RoadNetwork();
      // 间距 300 m：干路路口退让约 40 m，开口离两端掉头段上游端都要有 50 m，200 m 的路段放不下开口
      buildGrid(net, 3, 300, 'arterial-3board-6', 120);
      const undo = new UndoStack(net);
      const geo = new GeometryCache(net);
      const compiler = new LaneGraphCompiler(net, geo);
      const counts = { added: 0, set: 0, removed: 0 };
      const check = (what: string) => {
        const diff = laneGraphDiff(compiler.compile(), compileLaneGraph(net, geo));
        if (diff !== null) throw new Error(`${what}：增量与全量不同，${diff}`);
        const v = validateNetwork(net);
        if (v.length) throw new Error(`${what}：路网不合法，${v.join('；')}`);
      };
      const openings = () => net.nodeIds().filter((id) => net.getNode(id)!.uturnOpening);
      check('初始');
      for (let i = 0; i < 80; i++) {
        const x = rnd();
        if (x < 0.4) {
          const ids = net.segmentIds();
          const id = ids[Math.floor(rnd() * ids.length)]!;
          const r = planAddUturnOpening(net, id, rnd() * net.getCurve(id)!.length);
          if (r.ok) {
            undo.execute('放掉头开口', r.changeset);
            counts.added++;
          }
        } else if (x < 0.55 && openings().length) {
          const os = openings();
          const id = os[Math.floor(rnd() * os.length)]!;
          const segs = net.getNode(id)!.segments;
          const r = planSetUturnOpening(net, id, rnd() < 0.5 ? segs : [segs[Math.floor(rnd() * segs.length)]!]);
          if (r.ok) {
            undo.execute('改掉头方向', r.changeset);
            counts.set++;
          }
        } else if (x < 0.65 && openings().length) {
          const os = openings();
          const r = planRemoveUturnOpening(net, os[Math.floor(rnd() * os.length)]!);
          if (r.ok) {
            undo.execute('删除掉头开口', r.changeset);
            counts.removed++;
          }
        } else if (x < 0.85) {
          const r = planAddRoad(net, gridRequest(net, rnd));
          if (r.ok) undo.execute('修路', r.changeset);
        } else if (x < 0.92) {
          const ids = net.segmentIds();
          const rm = planRemoveSegment(net, ids[Math.floor(rnd() * ids.length)]!);
          if (rm.ok) undo.execute('删除', rm.changeset);
        } else {
          for (let k = 0; k < 2; k++) undo.undo();
          if (rnd() < 0.5) undo.redo();
        }
        if (rnd() < 0.7) check(`第 ${i} 次后`);
      }
      check('随机修改结束');
      // 路口端口按人行横道位置反推、转角不足 6 m 时加大后退后，离路口近的位置放不下开口，种子 7 放成 3 个
      expect(counts.added).toBeGreaterThan(2);
      expect(counts.set + counts.removed).toBeGreaterThan(3);
      while (undo.undo()) {}
      check('全部撤销后');
      while (undo.redo()) {}
      check('全部重做后');
      const fresh = new GeometryCache(net);
      for (const id of net.nodeIds()) expect(geo.getJunction(id)).toEqual(fresh.getJunction(id));
      for (const id of net.segmentIds()) expect(geo.getSegment(id)).toEqual(fresh.getSegment(id));
      expect(laneGraphDiff(compiler.compile(), compileLaneGraph(net, fresh))).toBeNull();
      compiler.dispose();
    }, 120000);
  }
});

// 路段横道的放置、改控制方式、删除与修路、删路、撤销混在一起：增量编译、增量几何缓存都与全量相同
describe('车道图增量编译：路段横道（模糊测试）', () => {
  for (const seed of [11]) {
    it(`种子 ${seed}：横道增删改后增量编译与全量编译逐字段相同`, () => {
      const rnd = mulberry32(seed);
      const net = new RoadNetwork();
      buildGrid(net, 3, 300, 'arterial-3board-6', 120);
      const undo = new UndoStack(net);
      const geo = new GeometryCache(net);
      const compiler = new LaneGraphCompiler(net, geo);
      const counts = { added: 0, set: 0, removed: 0 };
      const check = (what: string) => {
        const diff = laneGraphDiff(compiler.compile(), compileLaneGraph(net, geo));
        if (diff !== null) throw new Error(`${what}：增量与全量不同，${diff}`);
        const v = validateNetwork(net);
        if (v.length) throw new Error(`${what}：路网不合法，${v.join('；')}`);
      };
      const openings = () => net.nodeIds().filter((id) => net.getNode(id)!.midCrossing);
      check('初始');
      for (let i = 0; i < 80; i++) {
        const x = rnd();
        if (x < 0.4) {
          const ids = net.segmentIds();
          const id = ids[Math.floor(rnd() * ids.length)]!;
          const r = planAddMidCrossing(net, id, rnd() * net.getCurve(id)!.length, rnd() < 0.5 ? 'zebra' : 'button');
          if (r.ok) {
            undo.execute('放路段横道', r.changeset);
            counts.added++;
          }
        } else if (x < 0.55 && openings().length) {
          const os = openings();
          const id = os[Math.floor(rnd() * os.length)]!;
          const r = planSetMidCrossingControl(net, id, rnd() < 0.5 ? 'zebra' : 'button');
          if (r.ok) {
            undo.execute('改横道控制方式', r.changeset);
            counts.set++;
          }
        } else if (x < 0.65 && openings().length) {
          const os = openings();
          const r = planRemoveMidCrossing(net, os[Math.floor(rnd() * os.length)]!);
          if (r.ok) {
            undo.execute('删除路段横道', r.changeset);
            counts.removed++;
          }
        } else if (x < 0.85) {
          const r = planAddRoad(net, gridRequest(net, rnd));
          if (r.ok) undo.execute('修路', r.changeset);
        } else if (x < 0.92) {
          const ids = net.segmentIds();
          const rm = planRemoveSegment(net, ids[Math.floor(rnd() * ids.length)]!);
          if (rm.ok) undo.execute('删除', rm.changeset);
        } else {
          for (let k = 0; k < 2; k++) undo.undo();
          if (rnd() < 0.5) undo.redo();
        }
        if (rnd() < 0.7) check(`第 ${i} 次后`);
      }
      check('随机修改结束');
      expect(counts.added).toBeGreaterThan(2);
      expect(counts.set + counts.removed).toBeGreaterThan(3);
      while (undo.undo()) {}
      check('全部撤销后');
      while (undo.redo()) {}
      check('全部重做后');
      const fresh = new GeometryCache(net);
      for (const id of net.nodeIds()) expect(geo.getJunction(id)).toEqual(fresh.getJunction(id));
      for (const id of net.segmentIds()) expect(geo.getSegment(id)).toEqual(fresh.getSegment(id));
      expect(laneGraphDiff(compiler.compile(), compileLaneGraph(net, fresh))).toBeNull();
      compiler.dispose();
    }, 120000);
  }
});

// 改车道连接只重算路口和臂上的路段（导向箭头），臂上路段的中间结果没变时另一端的节点不重建（M5.7-P23）。
// 随机增删车道连接、夹杂修路和撤销，增量编译与全量相同
describe('车道图增量编译：车道连接（模糊测试）', () => {
  it('种子 3：车道连接增删后增量编译与全量编译逐字段相同', () => {
    const rnd = mulberry32(3);
    const net = new RoadNetwork();
    buildGrid(net, 3, 200, 'arterial-3board-6', 120);
    const undo = new UndoStack(net);
    const geo = new GeometryCache(net);
    const compiler = new LaneGraphCompiler(net, geo);
    const check = (what: string) => {
      const diff = laneGraphDiff(compiler.compile(), compileLaneGraph(net, geo));
      if (diff !== null) throw new Error(`${what}：增量与全量不同，${diff}`);
    };
    const same = (a: LaneRef, b: LaneRef) => a.segment === b.segment && a.laneIndex === b.laneIndex;
    let toggles = 0;
    check('初始');
    for (let i = 0; i < 60; i++) {
      const x = rnd();
      if (x < 0.75) {
        const junctions = net.nodeIds().filter((id) => geo.getJunction(id)?.kind === 'junction');
        const id = junctions[Math.floor(rnd() * junctions.length)]!;
        const arms = armMotorLanes(net, id);
        const inbound = arms.flatMap((a) => a.inbound.map((k) => ({ segment: a.segmentId, laneIndex: k })));
        const outbound = arms.flatMap((a) => a.outbound.map((k) => ({ segment: a.segmentId, laneIndex: k })));
        if (!inbound.length || !outbound.length) continue;
        const links = geo
          .getJunction(id)!
          .connections.filter((c) => !c.alternate && inbound.some((r) => same(r, c.from)))
          .map((c) => ({ from: c.from, to: c.to }));
        const from = inbound[Math.floor(rnd() * inbound.length)]!;
        const to = outbound[Math.floor(rnd() * outbound.length)]!;
        const k = links.findIndex((l) => same(l.from, from) && same(l.to, to));
        const next = k < 0 ? [...links, { from, to }] : links.filter((_, j) => j !== k);
        const r = planSetLaneLinks(net, id, next);
        if (!r.ok) continue;
        undo.execute('车道连接', r.changeset);
        toggles++;
      } else if (x < 0.9) {
        const r = planAddRoad(net, gridRequest(net, rnd));
        if (r.ok) undo.execute('修路', r.changeset);
      } else {
        undo.undo();
      }
      if (rnd() < 0.7) check(`第 ${i} 次后`);
    }
    check('随机修改结束');
    expect(toggles).toBeGreaterThan(20);
    while (undo.undo()) {}
    check('全部撤销后');
    compiler.dispose();
  }, 120000);
});
