import { describe, expect, it } from 'vitest';
import { compileScenario, upPiece } from '../../graph/testing';
import { EDGE_CONNECTION, SIGN_NONE, SIGN_STOP } from '../../graph/types';
import { Simulation } from '../Simulation';
import { checkInvariants, newReport } from '../testing';
import { VEHICLE_BUS } from '../../../core/vehicleTypes';

// 掉头段里的掉头汇入驶出车道中间（docs/modules/uturn-zone.md"引擎"）：汇入点之前让驶出车道上的车；过了让行点之后驶出车道上的后车把它当前车。

/** 客车驶过汇入点的测试：掉头车离 up 终点的距离、客车在驶出车道上的起点和初速（米、米、米/秒）。 */
const BUS_TURNER_BACK = 4;
const BUS_START = 12;
const BUS_SPEED = 3;

function zoneUturn(): { g: ReturnType<typeof compileScenario>['g']; conn: number; up: number; out: number } {
  const { g } = compileScenario('cross');
  for (let c = g.laneEdgeCount; c < g.bikeEdgeStart; c++) {
    if (g.edgeKind[c] === EDGE_CONNECTION && g.edgeEntryS[c]! > 0) {
      return { g, conn: c, up: upPiece(g, g.edgeInLane[c]!), out: g.edgeOutLane[c]! };
    }
  }
  throw new Error('cross 里没有掉头段里的掉头连接');
}

describe('掉头段里的掉头汇入让行', () => {
  it('汇入点上停着一辆车：掉头车不进驶出车道，车身不重叠', () => {
    const { g, conn, up, out } = zoneUturn();
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0, debugInvariants: true }, 1);
    const st = sim.engine;
    const entry = g.edgeEntryS[conn]!;
    // 掉头连接横跨的同向驶出车道（目标车道和它相邻的车道）上各停一辆车，车头越过汇入点 2 m，前面有障碍挡着走不了
    const lanes = [out, g.edgeLeft[out]!, g.edgeRight[out]!].filter((l) => l !== -1);
    for (const lane of lanes) {
      sim.setObstacle(lane, entry + 2.5);
      expect(sim.insertVehicle(lane, entry + 2, 0, g.edgeToNode[out]!)).toBeGreaterThanOrEqual(0);
    }
    const turner = sim.insertVehicle(up, g.edgeLength[up]! - 8, 5, g.edgeToNode[out]!);
    expect(turner).toBeGreaterThanOrEqual(0);
    const id = st.store.id[turner]!;
    const report = newReport();
    let entered = false;
    for (let k = 0; k < 150; k++) {
      sim.step();
      checkInvariants(sim, report);
      if (st.store.alive[turner] === 1 && st.store.id[turner] === id && st.store.edge[turner] === out) entered = true;
    }
    expect(entered).toBe(false);
    expect(sim.stats().antiOverlap).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, negativeSpeed: 0, offRoute: 0 });
  });

  it('驶出车道在汇入点排着静止的队：掉头车停在进口车道上等，不驶上连接；队散开后汇入', () => {
    // 排满的出口车道上掉头车等不到汇入空档：驶上连接会停在让行点挡住横穿区，还让横穿区的车道按 keepClear 让位（M5.7-P8）。
    // 因此静止的队压着汇入点时，它留在进口车道上等（等出口），不占连接边
    const { g, conn, up, out } = zoneUturn();
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0, debugInvariants: true }, 1);
    const st = sim.engine;
    const entry = g.edgeEntryS[conn]!;
    const lanes = [out, g.edgeLeft[out]!, g.edgeRight[out]!].filter((l) => l !== -1);
    for (const lane of lanes) {
      sim.setObstacle(lane, entry + 2.5);
      expect(sim.insertVehicle(lane, entry + 2, 0, g.edgeToNode[out]!)).toBeGreaterThanOrEqual(0);
    }
    const turner = sim.insertVehicle(up, g.edgeLength[up]! - 8, 5, g.edgeToNode[out]!);
    expect(turner).toBeGreaterThanOrEqual(0);
    const id = st.store.id[turner]!;
    for (let k = 0; k < 150; k++) {
      sim.step();
      expect(st.store.edge[turner]).not.toBe(conn);
    }
    expect(st.store.id[turner]).toBe(id);
    expect(st.store.edge[turner]).toBe(up);
    expect(st.store.v[turner]!).toBeLessThan(0.1);
    // 队散开（障碍移走）后掉头车驶上连接、汇入驶出车道
    for (const lane of lanes) sim.setObstacle(lane, null);
    let merged = false;
    for (let k = 0; k < 300 && !merged; k++) {
      sim.step();
      merged = st.store.id[turner] === id && st.store.edge[turner] === out;
    }
    expect(merged).toBe(true);
  });

  it('12 m 的客车驶过汇入点：等在让行点的掉头车不算车身重叠', () => {
    // 掉头车等在让行点时，它车头换算到驶出车道上的位置在汇入点之前；客车车头刚过汇入点时车尾还在这个位置之后，
    // 按换算的间距是负的，但让行点之前车身压不到驶出车道（M5-P33 示例城市默认交通组成种子 1 的 5 次防重叠）
    const { g, conn, up, out } = zoneUturn();
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0, debugInvariants: true }, 1);
    const st = sim.engine;
    const entry = g.edgeEntryS[conn]!;
    const turner = sim.insertVehicle(up, g.edgeLength[up]! - BUS_TURNER_BACK, 3, g.edgeToNode[out]!);
    const bus = sim.insertVehicle(out, BUS_START, BUS_SPEED, g.edgeToNode[out]!, VEHICLE_BUS);
    expect(turner).toBeGreaterThanOrEqual(0);
    expect(bus).toBeGreaterThanOrEqual(0);
    expect(st.store.length[bus]).toBe(12);
    const busId = st.store.id[bus]!;
    const turnerId = st.store.id[turner]!;
    const stop = st.leader.mergeStop[conn]!;
    let passed = false;
    let beyondStop = 0;
    let onConnHeld = 0;
    for (let k = 0; k < 150; k++) {
      sim.step();
      const busOn = st.store.alive[bus] === 1 && st.store.id[bus] === busId && st.store.edge[bus] === out;
      if (busOn && st.store.s[bus]! > entry) passed = true;
      const turnerOn = st.store.alive[turner] === 1 && st.store.id[turner] === turnerId;
      // 客车车尾还压着汇入点时，掉头车不越过让行点
      if (busOn && st.store.s[bus]! - st.store.length[bus]! < entry && turnerOn && st.store.edge[turner] === conn) onConnHeld++;
      if (busOn && st.store.s[bus]! - st.store.length[bus]! < entry && turnerOn && st.store.edge[turner] === conn && st.store.s[turner]! > stop) beyondStop++;
    }
    expect(passed).toBe(true);
    expect(beyondStop).toBe(0);
    // 掉头车在客车压着汇入点时确实已在掉头连接上，上一条断言才测到了让行
    expect(onConnHeld).toBeGreaterThan(0);
    expect(sim.stats().antiOverlap).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, negativeSpeed: 0, offRoute: 0 });
  });

  it('驶出车道上没有车：掉头车汇入后驶出，不闯灯，车身不重叠', () => {
    const { g, up, out } = zoneUturn();
    const sim = new Simulation(g, { autoSignals: true, demandPerMinute: 0, debugInvariants: true }, 1);
    const st = sim.engine;
    const turner = sim.insertVehicle(up, g.edgeLength[up]! - 8, 5, g.edgeToNode[out]!);
    expect(turner).toBeGreaterThanOrEqual(0);
    const id = st.store.id[turner]!;
    let entered = false;
    for (let k = 0; k < 300; k++) {
      sim.step();
      if (st.store.alive[turner] === 1 && st.store.id[turner] === id && st.store.edge[turner] === out) entered = true;
    }
    expect(entered || sim.stats().completedTrips === 1).toBe(true);
    expect(sim.stats().redLightEntries).toBe(0);
    expect(sim.stats().antiOverlap).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, negativeSpeed: 0, offRoute: 0 });
  });

  it('驶出车道上有车正驶向汇入点：掉头车等它过了汇入点才驶到连接终点', () => {
    const { g, conn, up, out } = zoneUturn();
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0, debugInvariants: true }, 1);
    const st = sim.engine;
    const entry = g.edgeEntryS[conn]!;
    const dest = g.edgeToNode[out]!;
    const turner = sim.insertVehicle(up, g.edgeLength[up]! - 6, 6, dest);
    const runner = sim.insertVehicle(out, 1, 1, dest);
    expect(turner).toBeGreaterThanOrEqual(0);
    expect(runner).toBeGreaterThanOrEqual(0);
    const turnerId = st.store.id[turner]!;
    const runnerId = st.store.id[runner]!;
    let reached = false;
    let runnerAheadWhenPassed = false;
    for (let k = 0; k < 200 && !reached; k++) {
      sim.step();
      if (st.store.alive[turner] !== 1 || st.store.id[turner] !== turnerId) break;
      if (st.store.edge[turner] === conn && st.store.s[turner]! >= g.edgeLength[conn]! - 1) {
        reached = true;
        const alive = st.store.alive[runner] === 1 && st.store.id[runner] === runnerId;
        // 前车要么已驶离驶出车道，要么车尾已过汇入点
        runnerAheadWhenPassed = !alive || st.store.edge[runner] !== out || st.store.s[runner]! - st.store.length[runner]! >= entry;
      }
    }
    expect(reached).toBe(true);
    expect(runnerAheadWhenPassed).toBe(true);
    expect(sim.stats().antiOverlap).toBe(0);
  });

  it('进口有停车让行标志：掉头连接边不带标志，掉头车不在掉头段上游端停住，停止线前的其他连接仍带标志', () => {
    // mixedClass：支路进口默认停车让行
    const { g } = compileScenario('mixedClass');
    let stopArms = 0;
    for (let c = g.laneEdgeCount; c < g.bikeEdgeStart; c++) {
      if (g.edgeKind[c] !== EDGE_CONNECTION) continue;
      const entry = g.edgeEntryS[c]! > 0;
      if (entry) expect(g.edgeSign[c], g.keys[c]).toBe(SIGN_NONE);
      else if (g.edgeSign[c] === SIGN_STOP) stopArms++;
    }
    expect(stopArms).toBeGreaterThan(0);
    // 支路进口的掉头：空路上从掉头段上游端前 25 m、8 m/s 驶来，最低车速不低于 2 m/s（没有标志时只受转弯半径限速，约 2.7 m/s；停车让行时要停到 0.5 m/s 以下）
    let tested = 0;
    for (let c = g.laneEdgeCount; c < g.bikeEdgeStart; c++) {
      if (g.edgeKind[c] !== EDGE_CONNECTION || g.edgeEntryS[c]! <= 0) continue;
      const up = upPiece(g, g.edgeInLane[c]!);
      const out = g.edgeOutLane[c]!;
      const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 1);
      const turner = sim.insertVehicle(up, g.edgeLength[up]! - 25, 8, g.edgeToNode[out]!);
      if (turner < 0) continue;
      const store = sim.engine.store;
      const id = store.id[turner]!;
      let minSpeed = Infinity;
      for (let k = 0; k < 400 && store.alive[turner] === 1 && store.id[turner] === id && store.edge[turner] !== out; k++) {
        sim.step();
        minSpeed = Math.min(minSpeed, store.v[turner]!);
      }
      expect(minSpeed, g.keys[c]).toBeGreaterThan(2);
      tested++;
    }
    expect(tested).toBeGreaterThan(0);
  });

  it('主路下穿槽口的掉头：只让路径压到的车道，目标车道外侧够不到的车道不让', () => {
    // 辅路同向 4 条车道，槽口掉头路径止于目标车道（里侧一条），外侧三条离路径 3.6 m 以上，那里的车不挡掉头车（#421）；
    // 另一侧辅路只有 2 条同向车道，路径横跨其中的两条
    const { g } = compileScenario('mainSideUnderpass');
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 1);
    const crossed = new Map<number, number>();
    for (let c = g.laneEdgeCount; c < g.edgeCount; c++) {
      if (g.edgeKind[c] === EDGE_CONNECTION && g.edgeEntryS[c]! > 0) crossed.set(c, sim.engine.leader.crossedLanes(c).length);
    }
    expect([...crossed.values()].sort()).toEqual([1, 1, 2, 2]);
  });
});
