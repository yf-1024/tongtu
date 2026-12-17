import { describe, expect, it } from 'vitest';
import { ACCEPT } from '../core/testing/tier';
import { VEHICLE_TRUCK } from '../core/vehicleTypes';
import { pointAt } from './graph/query';
import { Simulation } from './engine/Simulation';
import { gridWithGateways, straightRoad } from './engine/testing';
import { HEADER_BYTES, SnapshotView } from './snapshot';

// 快照（docs/modules/sim-engine.md"快照"）：位置、横向偏移、编号、缓冲区来回转移。确定性（含中途改路网）见 engine/determinism.test.ts，
// 快照与直接运行一致见 SimClient.test.ts。

function snapshot(sim: Simulation): SnapshotView {
  const buf = new ArrayBuffer(sim.snapshotBytes());
  expect(sim.writeSnapshot(buf)).toBe(true);
  return new SnapshotView(buf);
}

describe('快照', () => {
  it('位置是车身中心（按车型的车长），横向偏移沿右侧法向加到 x、y 上，朝向沿行驶方向，车型随记录写入', () => {
    const { g } = straightRoad(400, 'collector-4');
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0 }, 1);
    // 找一条向东（+x）行驶的车道
    let lane = -1;
    for (let e = 0; e < g.laneEdgeCount && lane < 0; e++) if (pointAt(g, e, 10).x > pointAt(g, e, 0).x) lane = e;
    const dest = g.edgeToNode[lane]!;
    const slot = sim.insertVehicle(lane, 100, 8, dest, VEHICLE_TRUCK);
    expect(slot).toBeGreaterThanOrEqual(0);
    const a = snapshot(sim);
    expect(a.count).toBe(1);
    expect(a.id(0)).toBe(sim.engine.store.id[slot]);
    const c = pointAt(g, lane, 100 - sim.engine.store.length[slot]! / 2);
    expect(a.x(0)).toBeCloseTo(c.x, 3);
    expect(a.y(0)).toBeCloseTo(c.y, 3);
    expect(a.z(0)).toBeCloseTo(c.z, 3);
    expect(a.heading(0)).toBeCloseTo(0, 4);
    expect(a.speed(0)).toBeCloseTo(8, 5);
    expect(a.type(0)).toBe(VEHICLE_TRUCK);

    // 正值向右：向东行驶时右侧是 −y
    sim.engine.store.lateralOffset[slot] = 1.5;
    const b = snapshot(sim);
    expect(b.x(0)).toBeCloseTo(a.x(0), 3);
    expect(b.y(0)).toBeCloseTo(a.y(0) - 1.5, 3);
  });

  it('车尾还在上一条边上时，中心和朝向沿两条边计算', () => {
    const { g } = gridWithGateways(2, 200, 100);
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0 }, 1);
    // 一条转弯的连接边：车头刚驶入 1 m，车尾在进口车道上
    let conn = -1;
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart && conn < 0; e++) if (g.edgeTurn[e] === 3) conn = e;
    const inLane = g.edgeInLane[conn]!;
    const slot = sim.engine.store.add();
    sim.engine.store.length[slot] = 4.5;
    sim.engine.store.s[slot] = 1;
    sim.engine.store.dest[slot] = 0;
    sim.engine.lists.insert(sim.engine.store, slot, conn);
    const front = pointAt(g, conn, 1);
    const rear = pointAt(g, inLane, g.edgeLength[inLane]! - 3.5);
    const a = snapshot(sim);
    expect(a.x(0)).toBeCloseTo((front.x + rear.x) / 2, 3);
    expect(a.y(0)).toBeCloseTo((front.y + rear.y) / 2, 3);
    expect(a.heading(0)).toBeCloseTo(Math.atan2(front.y - rear.y, front.x - rear.x), 4);
  });

  it('车辆编号在槽位复用后不重复；缓冲区来回转移后内容正确；容量不够时不写', () => {
    const { g } = gridWithGateways(3, 150, 100);
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 200 }, 3);
    const gone = new Set<number>();
    let last = new Set<number>();
    let buf = new ArrayBuffer(HEADER_BYTES);
    let grown = 0;
    // 日常档 120 s 已有大量槽位复用；验收档 300 s
    for (let k = 0; k < (ACCEPT ? 300 : 120); k++) {
      sim.advance(1, 40);
      if (!sim.writeSnapshot(buf)) {
        expect(buf.byteLength).toBeLessThan(sim.snapshotBytes());
        buf = new ArrayBuffer(sim.snapshotBytes() * 2);
        grown++;
        expect(sim.writeSnapshot(buf)).toBe(true);
      }
      // 模拟线程转移给主线程，再转移回来：原缓冲区失效，内容不变
      const moved = structuredClone(buf, { transfer: [buf] });
      expect(buf.byteLength).toBe(0);
      const view = new SnapshotView(moved);
      expect(view.count).toBe(sim.stats().vehicles);
      expect(view.time).toBeCloseTo(sim.time, 9);
      expect(view.stats().completedTrips).toBe(sim.stats().completedTrips);
      const ids = new Set<number>();
      for (let i = 0; i < view.count; i++) {
        const id = view.id(i);
        expect(gone.has(id)).toBe(false);
        ids.add(id);
      }
      expect(ids.size).toBe(view.count);
      for (const id of last) if (!ids.has(id)) gone.add(id);
      last = ids;
      buf = structuredClone(moved, { transfer: [moved] });
    }
    // 确实发生了槽位复用：出现过的编号比槽位多
    expect(gone.size + last.size).toBeGreaterThan(sim.engine.store.highWater * 1.2);
    expect(grown).toBeLessThan(10);
  });

  it('快照带时刻和锁定状态：锁定时模拟秒照走、时刻不动，跳转只改时刻', () => {
    const { g } = straightRoad(400, 'collector-4');
    const sim = new Simulation(g, { demandPerMinute: 0 });
    sim.setClockTime(7 * 3600);
    sim.advance(60, 10000);
    // 早高峰每游戏小时 5 分钟：60 s 走 12 分钟
    expect(snapshot(sim).clock.time).toBeCloseTo(7 * 3600 + 12 * 60, 3);
    sim.setClockLocked(true);
    sim.advance(60, 10000);
    const locked = snapshot(sim);
    expect(locked.clock).toEqual({ time: sim.clock.time, locked: true });
    expect(locked.clock.time).toBeCloseTo(7 * 3600 + 12 * 60, 3);
    expect(locked.time).toBeCloseTo(120, 6);
    sim.setClockTime(17 * 3600);
    expect(snapshot(sim).clock.time).toBe(17 * 3600);
    expect(snapshot(sim).time).toBeCloseTo(120, 6);
  });
});
