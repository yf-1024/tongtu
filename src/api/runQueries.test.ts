import { describe, expect, it } from 'vitest';
import { Simulation } from '../sim/engine/Simulation';
import { gridWithGateways } from '../sim/engine/testing';
import { SnapshotView } from '../sim/snapshot';
import { createGameApi } from './GameApi';
import { buildLaneTable } from './laneTable';
import type { SimBackend } from './simBackend';

// 运行数据查询：同进程里跑一个 3 × 3 网格的模拟，用同进程的后端（直接调 Simulation，快照读最近一次写出的）。

function setup() {
  const { net, cache, g } = gridWithGateways(3, 150, 100);
  const sim = new Simulation(g, { demandPerMinute: 240 }, 1);
  const table = buildLaneTable(g);
  let view: SnapshotView | null = null;
  const advance = (seconds: number): void => {
    sim.advance(seconds, 100000);
    const buffer = new ArrayBuffer(sim.snapshotBytes());
    sim.writeSnapshot(buffer);
    view = new SnapshotView(buffer);
  };
  const backend: SimBackend = {
    time: () => view?.time ?? null,
    parcelStats: async () => null,
    stats: () => view?.stats() ?? null,
    signal(node) {
      for (let i = 0; i < view!.signalCount; i++) {
        if (view!.signalNode(i) === node) return { phase: view!.signalPhase(i), stage: view!.signalStage(i), elapsed: view!.signalElapsed(i) };
      }
      return null;
    },
    vehicles: () => Array.from({ length: view!.count }, (_, k) => ({ id: view!.id(k), type: view!.type(k), x: view!.x(k), y: view!.y(k), z: view!.z(k), speed: view!.speed(k) })),
    overview: async (limit) => sim.overview(limit),
    junction: async (node) => sim.junctionStats(node),
    roadUse: async (segment) => sim.roadUse(segment),
    lanes: async () => ({ table, load: sim.laneLoad() }),
    vehicle: async (id) => sim.vehicleInfo(id),
    doors: async (op) => sim.doorOp(op),
  };
  const api = createGameApi(() => ({ network: net, geometry: cache, sim: backend }));
  return { api, net, advance };
}

const value = <T>(r: { ok: boolean }): T => {
  expect(r.ok).toBe(true);
  return (r as unknown as { value: T }).value;
};

describe('游戏接口：运行数据查询', () => {
  it('模拟没有快照时报错，不抛错', async () => {
    const { api } = setup();
    const r = await api.call('overview');
    expect(r).toMatchObject({ ok: false, errors: [{ message: expect.stringContaining('没有开始推进') }] });
  });

  it('overview、junctions、junction、segment、lanes 的数据互相对得上', async () => {
    const { api, advance } = setup();
    advance(300);
    const ov = value<{ time: number; vehicles: number; junctions: { total: number }; busiest: { id: number }[] }>(await api.call('overview'));
    expect(ov.time).toBeCloseTo(300, 0);
    expect(ov.vehicles).toBeGreaterThan(0);
    expect(ov.junctions.total).toBe(9);

    const list = value<{ total: number; items: { id: number; delaySeconds: number | null }[] }>(await api.call('junctions', { limit: 100 }));
    expect(list.total).toBe(9);
    expect(list.items[0]!.id).toBe(ov.busiest[0]!.id);

    const j = value<{ stats: { time: number; approaches: { segment: number; queuedVehicles: number }[]; signal: unknown } }>(await api.call('junction', { id: list.items[0]!.id }));
    expect(j.stats.time).toBe(ov.time);
    expect(j.stats.approaches.length).toBeGreaterThan(0);

    const segment = j.stats.approaches[0]!.segment;
    const seg = value<{ stats: { directions: { direction: string; flowPerHour: number; vehicles: number }[] } }>(await api.call('segment', { id: segment }));
    const lanes = value<{ lanes: { direction: string; vehicles: number; flowPerHour: number; turns: string[] }[] }>(await api.call('lanes', { id: segment }));
    for (const d of seg.stats.directions) {
      const mine = lanes.lanes.filter((l) => l.direction === d.direction);
      expect(mine.reduce((s, l) => s + l.vehicles, 0)).toBe(d.vehicles);
      expect(mine.reduce((s, l) => s + l.flowPerHour, 0)).toBeCloseTo(d.flowPerHour, 0);
    }
  });

  it('vehicles 列出快照里的车，vehicle 读出其中一辆的状态；不存在的车 found 为 false', async () => {
    const { api, advance } = setup();
    advance(200);
    const list = value<{ total: number; items: { id: number; x: number; y: number }[] }>(await api.call('vehicles', { limit: 5 }));
    expect(list.total).toBeGreaterThan(0);
    const first = list.items[0]!;
    const near = value<{ items: { id: number; distance: number }[] }>(await api.call('vehicles', { near: { x: first.x, y: first.y, radius: 1 } }));
    expect(near.items[0]).toMatchObject({ id: first.id, distance: 0 });
    const one = value<{ found: boolean; wait: { kind: string }; route: unknown[]; x: number }>(await api.call('vehicle', { id: first.id }));
    expect(one.found).toBe(true);
    expect(one.x).toBe(first.x);
    expect(one.wait.kind).toBeTypeOf('string');
    expect(value<{ found: boolean }>(await api.call('vehicle', { id: 999999 })).found).toBe(false);
  });

  it('poll 先查一次，之后按间隔重复，stop 之后不再回调', async () => {
    const { api, advance } = setup();
    advance(10);
    const times: number[] = [];
    const handle = api.poll('overview', {}, 0.02, (r) => times.push(r.ok ? (r.value as { time: number }).time : -1));
    await new Promise((r) => setTimeout(r, 120));
    handle.stop();
    const count = times.length;
    expect(count).toBeGreaterThanOrEqual(2);
    await new Promise((r) => setTimeout(r, 60));
    expect(times).toHaveLength(count);
  });
});
