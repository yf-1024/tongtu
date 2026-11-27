import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VEHICLE_MIX,
  MOTOR_TYPE_COUNT,
  VEHICLE_BUS,
  VEHICLE_CAR,
  VEHICLE_SMALL_TRUCK,
  VEHICLE_SPECS,
  VEHICLE_TRUCK,
  VEHICLE_TYPE_COUNT,
} from '../../core/vehicleTypes';
import { pointAt } from '../graph/query';
import { Simulation } from './Simulation';
import { gridWithGateways, straightRoad } from './testing';
import { VEHICLE_DYNAMICS } from './vehicleTypes';

// 基础车型（docs/modules/vehicles.md"车型"）：车长、加速度、最高车速随车型，交通组成按比例生成。

const KMH = 1 / 3.6;

/** 空旷的 80 km/h 直路上放一辆静止的车（期望速度系数固定 1.1），返回模拟和槽位。 */
function freeRoad(type: number): { sim: Simulation; slot: number } {
  const { g } = straightRoad(3000, 'expressway-1way-2');
  const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 1);
  let lane = -1;
  for (let e = 0; e < g.laneEdgeCount && lane < 0; e++) if (pointAt(g, e, 10).x > pointAt(g, e, 0).x) lane = e;
  const slot = sim.insertVehicle(lane, 20, 0, g.edgeToNode[lane]!, type);
  expect(slot).toBeGreaterThanOrEqual(0);
  sim.engine.store.speedFactor[slot] = 1.1;
  return { sim, slot };
}

describe('车型参数', () => {
  it('车长、最大加速度、最高车速按车型写进车辆状态', () => {
    for (let t = 0; t < VEHICLE_TYPE_COUNT; t++) {
      const { sim, slot } = freeRoad(t);
      const store = sim.engine.store;
      expect(store.type[slot]).toBe(t);
      expect(store.length[slot]).toBe(VEHICLE_SPECS[t]!.length);
      expect(store.accel[slot]).toBe(VEHICLE_DYNAMICS[t]!.accel);
      expect(store.maxSpeed[slot]).toBe(VEHICLE_DYNAMICS[t]!.maxSpeed);
    }
  });

  it('空路上从静止加速到 60 km/h 的时间：小客车 < 小货车 < 大客车 < 大货车', () => {
    const times: number[] = [];
    for (const t of [VEHICLE_CAR, VEHICLE_SMALL_TRUCK, VEHICLE_BUS, VEHICLE_TRUCK]) {
      const { sim, slot } = freeRoad(t);
      let k = 0;
      while (sim.engine.store.v[slot]! < 60 * KMH && k < 3000) {
        sim.step();
        k++;
      }
      times.push(sim.time);
    }
    expect(times[0]!).toBeLessThan(times[1]!);
    expect(times[1]!).toBeLessThan(times[2]!);
    expect(times[2]!).toBeLessThan(times[3]!);
  });

  it('空路上的稳态车速不超过本车型最高车速：限速 80 km/h、系数 1.1 时小客车能到 80 km/h 以上，大货车不超过 80 km/h', () => {
    const speed = (t: number) => {
      const { sim, slot } = freeRoad(t);
      let top = 0;
      for (let k = 0; k < 1500; k++) {
        sim.step();
        if (sim.engine.store.alive[slot] !== 1) break;
        top = Math.max(top, sim.engine.store.v[slot]!);
      }
      return top;
    };
    expect(speed(VEHICLE_CAR)).toBeGreaterThan(84 * KMH);
    expect(speed(VEHICLE_TRUCK)).toBeLessThanOrEqual(80 * KMH + 1e-6);
    expect(speed(VEHICLE_TRUCK)).toBeGreaterThan(70 * KMH);
  });

  it('vehicleInfo 返回车型', () => {
    const { sim, slot } = freeRoad(VEHICLE_BUS);
    sim.step();
    expect(sim.vehicleInfo(sim.engine.store.id[slot]!)!.type).toBe(VEHICLE_BUS);
  });
});

/** 在 gridWithGateways 上用 rate 次/分钟跑 seconds 秒，记下每次进入排队的出行的车型。 */
function generatedTypes(mix: readonly number[] | null, seconds: number, rate: number, seed = 3) {
  const { g } = gridWithGateways(3, 120, 100);
  const sim = new Simulation(g, { autoSignals: false, demandPerMinute: rate, ...(mix ? { vehicleMix: mix } : {}) }, seed);
  const types: number[] = [];
  const queues = sim.engine.queues;
  const push = queues.push.bind(queues);
  queues.push = (origin, dest, type) => {
    types.push(type ?? 0);
    push(origin, dest, type);
  };
  return { sim, types, run: () => sim.advance(seconds, seconds * 10) };
}

describe('交通组成', () => {
  it('2000 次出行里各车型占比与 vehicleMix 相差不超过 3 个百分点', () => {
    const mix = [0.5, 0.2, 0.2, 0.1];
    const { types, run } = generatedTypes(mix, 60, 3000);
    run();
    expect(types.length).toBeGreaterThan(2000);
    for (let t = 0; t < MOTOR_TYPE_COUNT; t++) {
      const share = types.filter((x) => x === t).length / types.length;
      expect(Math.abs(share - mix[t]!)).toBeLessThan(0.03);
    }
  });

  it('游戏的默认组成以小客车为主，四种车型都会出现', () => {
    const { types, run } = generatedTypes(DEFAULT_VEHICLE_MIX, 60, 3000);
    run();
    const counts = [0, 0, 0, 0];
    for (const t of types) counts[t]!++;
    expect(counts[0]!).toBeGreaterThan(types.length * 0.7);
    for (const c of counts) expect(c).toBeGreaterThan(0);
  });

  it('全给小客车时只出小客车；运行中改组成只影响之后的出行', () => {
    const { sim, types, run } = generatedTypes([1, 0, 0, 0], 20, 1500);
    run();
    expect(types.length).toBeGreaterThan(100);
    expect(types.every((t) => t === VEHICLE_CAR)).toBe(true);
    const before = types.length;
    sim.setVehicleMix([0, 0, 0, 1]);
    sim.advance(20, 200);
    expect(types.length).toBeGreaterThan(before + 100);
    expect(types.slice(0, before).every((t) => t === VEHICLE_CAR)).toBe(true);
    expect(types.slice(before).every((t) => t === VEHICLE_BUS)).toBe(true);
  });

  it('放进路网的车按排队里的车型设置车长，混合车流里不重叠、不超速', () => {
    const { g } = gridWithGateways(3, 120, 100);
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 200, vehicleMix: [0.4, 0.2, 0.2, 0.2], debugInvariants: true }, 5);
    const seen = new Set<number>();
    for (let k = 0; k < 3000; k++) {
      sim.step();
      const st = sim.engine.store;
      for (let v = 0; v < st.highWater; v++) {
        if (st.alive[v] !== 1) continue;
        seen.add(st.type[v]!);
        expect(st.length[v]).toBe(VEHICLE_SPECS[st.type[v]!]!.length);
      }
    }
    expect(seen.size).toBe(MOTOR_TYPE_COUNT);
    expect(sim.stats().antiOverlap).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  });
});
