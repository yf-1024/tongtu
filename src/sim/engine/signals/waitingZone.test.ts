import { describe, expect, it } from 'vitest';
import { signalTemplate } from '../../../core/geometry/junctionControl';
import { waitingZoneStops } from '../../../core/geometry/waitingZones';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import type { SignalPlan } from '../../../core/network/types';
import { addRoad, v } from '../../../core/testing/scenarios';
import { LaneGraphCompiler, compileLaneGraph } from '../../graph/compile';
import { compileNetwork, junctionNode, laneGraphDiff } from '../../graph/testing';
import { WAITING_ZONE_END_MARGIN, WAITING_ZONE_MIN_LENGTH } from '../../../core/geometry/constants';
import { VEHICLE_CAR, VEHICLE_SPECS, VEHICLE_TRUCK } from '../../../core/vehicleTypes';
import { EDGE_CONNECTION, TURN_LEFT } from '../../graph/types';
import { BodyOverlapCounter } from '../junction/testing';
import { Simulation } from '../Simulation';
import { FLAG_ZONE } from '../vehicles';
import { LIGHT_RED } from './controller';
import { withControl } from './testing';

// 左转待转区（docs/modules/junction-signals.md"路口里等待"）：四块板主干路十字（三车道进口、专用左转车道）四相位，左转流量大，
// 有、没有待转区时每个左转相位驶出的左转车数；待转区里的车在左转红灯时不越过 waitStop；冲突不变量成立。

/** 两条同一横断面的主干路垂直相交（三车道进口、专用左转车道）。 */
function bigCross(cs = 'arterial-4board-6') {
  const net = new RoadNetwork();
  addRoad(net, v(-200, 0), v(200, 0), { cs });
  addRoad(net, v(0, -200), v(0, 200), { cs });
  return compileNetwork(net);
}

function run(zones: boolean) {
  const c = bigCross();
  const node = junctionNode(c);
  const j = c.cache.getJunction(node)!;
  const base = signalTemplate('fourPhase', j)!;
  const approaches = j.arms.map((a) => a.segmentId).filter((s) => waitingZoneStops(j, base, s).size > 0);
  expect(approaches.length).toBe(4);
  const plan: SignalPlan = zones ? { ...base, waitingZones: approaches } : base;
  const compiler = new LaneGraphCompiler(c.net, c.cache);
  compiler.compile();
  const g = withControl(c, node, { kind: 'signal', plan });
  // 待转区（edgeWaitStop）随节点增量编译，与全量编译逐字段相同
  expect(laneGraphDiff(compiler.compile(), compileLaneGraph(c.net, c.cache))).toBeNull();
  compiler.dispose();
  let zoneEdges = 0;
  for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) if (g.edgeWaitStop[e]! > 0) zoneEdges++;
  expect(zoneEdges > 0).toBe(zones);

  const sim = new Simulation(g, { demandPerMinute: 120, debugInvariants: true }, 7);
  const body = new BodyOverlapCounter();
  const lastEdge = new Map<number, number>();
  /** 驶出路口的左转车数、走过的周期数（相位回到第一个的次数）。 */
  let lefts = 0;
  let round = 0;
  let prevPhase = -1;
  let zoneEntries = 0;
  let maxBeyond = -Infinity;
  for (let k = 0; k < 6000; k++) {
    sim.step();
    body.update(sim.engine);
    const { store, signals } = sim.engine;
    if (signals.phase[0] !== prevPhase) {
      prevPhase = signals.phase[0]!;
      if (prevPhase === 0) round++;
    }
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1) continue;
      const id = store.id[v]!;
      const e = store.edge[v]!;
      const before = lastEdge.get(id);
      lastEdge.set(id, e);
      if (g.edgeKind[e] === EDGE_CONNECTION && g.edgeTurn[e] === TURN_LEFT) {
        if (before !== e && signals.edgeLight(e) === LIGHT_RED) zoneEntries++;
        // 待转区里、左转红灯：车头不越过 waitStop
        if ((store.flags[v]! & FLAG_ZONE) !== 0 && signals.edgeLight(e) === LIGHT_RED) maxBeyond = Math.max(maxBeyond, store.s[v]! - g.edgeWaitStop[e]!);
      }
      if (before !== undefined && before !== e && g.edgeKind[before] === EDGE_CONNECTION && g.edgeTurn[before] === TURN_LEFT) lefts++;
    }
  }
  const s = sim.stats();
  expect(s.redLightEntries).toBe(0);
  expect(s.antiOverlap).toBe(0);
  expect(s.deadlockBreaks).toBe(0);
  expect(body.hits).toBe(0);
  expect(sim.engine.junctions.holds.zoneOverruns).toBe(0);
  expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  // 四相位每个周期两个左转相位（第 2、4 个），左转只在这两个相位驶入路口
  const leftPhases = round * 2;
  return { s, avg: lefts / leftPhases, zoneEntries, maxBeyond, zoneEdges, lefts, leftPhases };
}

describe('左转待转区（四块板主干路十字 四相位每分钟 120 次出行 10 分钟）', () => {
  it('有待转区时每个左转相位驶出的左转车更多；待转区里的车左转红灯时不越过 waitStop；不变量为 0', () => {
    const without = run(false);
    const withZone = run(true);
    console.log(
      `没有待转区：每个左转相位（两个对向进口合计）驶出左转车 ${without.avg.toFixed(2)}（${without.lefts} / ${without.leftPhases}），完成 ${without.s.completedTrips}\n` +
        `有待转区（${withZone.zoneEdges} 条左转连接）：${withZone.avg.toFixed(2)}（${withZone.lefts} / ${withZone.leftPhases}），完成 ${withZone.s.completedTrips}，` +
        `红灯时驶入待转区 ${withZone.zoneEntries} 次，左转红灯时车头离 waitStop 最近 ${(-withZone.maxBeyond).toFixed(2)} m`,
    );
    expect(without.zoneEntries).toBe(0);
    expect(withZone.zoneEntries).toBeGreaterThan(20);
    expect(withZone.maxBeyond).toBeLessThanOrEqual(0);
    expect(withZone.avg).toBeGreaterThan(without.avg);
  });
});

describe('车辆连续驶入待转区（M5-P76：三块板主干路十字 四相位，小客车、大货车各半）', () => {
  // 三块板主干路十字的待转区从人行横道远边量到 waitStop 约 11.3 m，只放得下一辆完整的小客车（4.8 m），放不下大货车（12 m）。
  // 车头能停到等待点前或前车之后（不在待行区起点之前）就驶入，车尾可以压在横道上或还在停止线后，大货车同样驶入
  it('大货车也驶入待转区；停着的车车头都在待行区起点之后，有车尾压在横道上；不越过 waitStop、不重叠', () => {
    const c = bigCross('arterial-3board-6');
    const node = junctionNode(c);
    const j = c.cache.getJunction(node)!;
    const base = signalTemplate('fourPhase', j)!;
    const approaches = j.arms.map((a) => a.segmentId);
    const g = withControl(c, node, { kind: 'signal', plan: { ...base, waitingZones: approaches } });
    const sim = new Simulation(g, { demandPerMinute: 120, vehicleMix: [0.5, 0, 0.5, 0], debugInvariants: true }, 11);
    // 几何层最短长度 = 小客车车长 + 前后余量
    const car = VEHICLE_SPECS[VEHICLE_CAR]!.length;
    expect(WAITING_ZONE_MIN_LENGTH).toBeCloseTo(car + 2 * WAITING_ZONE_END_MARGIN, 9);
    const holds = sim.engine.junctions.holds;
    // 每个进口一块待转区；唯一左转车道的额外落点与默认落点共用一块（zoneSlot）
    const zones = new Set<number>();
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
      if (holds.zone[e]! < 0) continue;
      zones.add(holds.zoneSlot[e]!);
      expect(g.edgeWaitStop[e]! - (g.edgeZoneStart[e]! - WAITING_ZONE_END_MARGIN)).toBeGreaterThanOrEqual(WAITING_ZONE_MIN_LENGTH - 1e-9);
      // 放得下一辆完整的小客车，放不下大货车
      expect(holds.zone[e]! - car).toBeGreaterThanOrEqual(g.edgeZoneStart[e]! - 1e-6);
      expect(holds.zone[e]! - VEHICLE_SPECS[VEHICLE_TRUCK]!.length).toBeLessThan(g.edgeZoneStart[e]!);
    }
    expect(zones.size).toBe(4);
    const entries = [0, 0, 0, 0];
    let minHeadGap = Infinity;
    let minTailGap = Infinity;
    let zoneSeen = 0;
    /**
     * 上一步带 FLAG_ZONE 的车（车辆 id → 驶向的连接边），以及其中待转区仍开放、还没驶上连接边、按占用长度已放不下时被收回许可的次数。
     * 打开它的直行转黄灯时按规则收回，不算；冲突点被上一相位清尾的车占着时收回（待转区仍放得下）也是按规则，不算。
     */
    let zoneIds = new Map<number, number>();
    let revoked = 0;
    for (let k = 0; k < 3000; k++) {
      sim.step();
      const { store, signals } = sim.engine;
      const now = new Map<number, number>();
      for (let v = 0; v < store.highWater; v++) {
        if (store.alive[v] !== 1) continue;
        const was = zoneIds.get(store.id[v]!);
        if ((store.flags[v]! & FLAG_ZONE) === 0) {
          if (was !== undefined && store.edge[v] !== was && holds.zoneOpen(was) && !holds.zoneFits(was)) revoked++;
          continue;
        }
        now.set(store.id[v]!, store.junctionEdge[v]!);
        const e = store.junctionEdge[v]!;
        entries[store.type[v]!]!++;
        // 停在待转区里（车头在连接边上、左转红灯、已停下）的车：车头不在待行区起点之前，车尾可以越过它往回
        if (store.edge[v] === e && signals.edgeLight(e) === LIGHT_RED && store.v[v]! < 0.01) {
          zoneSeen++;
          minHeadGap = Math.min(minHeadGap, store.s[v]! - g.edgeZoneStart[e]!);
          minTailGap = Math.min(minTailGap, store.s[v]! - store.length[v]! - g.edgeZoneStart[e]!);
        }
      }
      zoneIds = now;
    }
    expect(g.edgeZoneStart.some((x) => x > 1)).toBe(true);
    // 前面的短车不会被后面也已获准的长车挤掉许可
    expect(revoked).toBe(0);
    expect(entries[VEHICLE_TRUCK]).toBeGreaterThan(0);
    expect(entries[VEHICLE_CAR]).toBeGreaterThan(0);
    expect(zoneSeen).toBeGreaterThan(0);
    expect(minHeadGap).toBeGreaterThanOrEqual(-1e-6);
    // 车尾压过待行区起点往回半米以上，即压在人行横道远边以内
    expect(minTailGap).toBeLessThan(-WAITING_ZONE_END_MARGIN);
    const s = sim.stats();
    expect(s.antiOverlap).toBe(0);
    expect(s.redLightEntries).toBe(0);
    expect(holds.zoneOverruns).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0 });
  });
});
