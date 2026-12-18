import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { buildGrid } from '../../../core/testing/scenarios';
import { commuteLimitMinutes, residentsOf } from '../../../core/trips/tripModel';
import { createHeadlessGame } from '../../../api/headless';

// 地块经营数据（docs/modules/parcel-trips.md"经营数据"）。

function city() {
  const network = new RoadNetwork();
  buildGrid(network, 3, 300, 'collector-4', 60);
  const game = createHeadlessGame({ network, config: { demandPerMinute: 0, autoSignals: false, walkMultiplier: 1 } });
  return { game };
}

async function zone(game: ReturnType<typeof city>['game'], points: { x: number; y: number }[], use: string) {
  const r = await game.api.apply('zoneParcels', { points, use });
  expect(r.ok).toBe(true);
}

describe('地块经营数据', () => {
  it('通勤限值：100 万人以上 60 分钟，其余 40 分钟', () => {
    expect(commuteLimitMinutes(999_999)).toBe(40);
    expect(commuteLimitMinutes(1_000_000)).toBe(60);
    expect(residentsOf(1000)).toBeCloseTo(28);
  });

  it('居住地块能到办公地块的岗位，有通勤用时和起点出行计数，事件记下建成', async () => {
    const { game } = city();
    await zone(game, [{ x: -150, y: -150 }, { x: -150, y: 150 }], 'residential');
    await zone(game, [{ x: 150, y: -150 }, { x: 150, y: 150 }], 'office');
    game.sim.setClockTime(7.5 * 3600);
    game.sim.setClockLocked(true);
    game.run(600);
    const r = await game.api.call('parcelStats', {});
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const stats = r.value as ReturnType<typeof game.sim.parcelStats>;
    const home = stats.parcels.find((p) => p.kinds.some((k) => k.kind === 'residential'))!;
    const work = stats.parcels.find((p) => p.kinds.some((k) => k.kind === 'office'))!;
    expect(home.residents).toBeGreaterThan(0);
    expect(stats.city.population).toBeGreaterThan(0);
    expect(stats.city.commuteLimit).toBe(40);
    expect(home.access.jobs30).toBeGreaterThan(0);
    expect(home.access.jobs30).toBeGreaterThanOrEqual(home.access.jobs15);
    expect(work.access.jobs15).toBeGreaterThan(0);
    expect(home.commute?.avgMinutes).toBeGreaterThan(0);
    expect(home.commute?.overLimit).toBeGreaterThanOrEqual(0);
    expect(work.commute).toBeNull();
    expect(home.trips.walk + home.trips.bike + home.trips.car).toBeGreaterThan(10);
    const sum = (f: (p: (typeof stats.parcels)[number]) => number): number => stats.parcels.reduce((n, p) => n + f(p), 0);
    expect(sum((p) => p.trips.completed.walk)).toBe(game.sim.walkStats()!.completed);
    expect(sum((p) => p.trips.completed.bike)).toBe(game.sim.bikeStats().completed);
    expect(sum((p) => p.trips.completed.car)).toBeGreaterThan(0);
    expect(home.trips.completed.walk + home.trips.completed.bike + home.trips.completed.car).toBeGreaterThan(0);
    for (const p of stats.parcels) {
      expect(p.trips.completed.walk).toBeLessThanOrEqual(p.trips.walk);
      expect(p.trips.completed.bike).toBeLessThanOrEqual(p.trips.bike);
      expect(p.trips.completed.car).toBeLessThanOrEqual(p.trips.car);
    }
    expect(stats.events.filter((e) => e.kind === 'built')).toHaveLength(stats.parcels.length);
    const one = await game.api.call('parcelStats', { marker: home.marker });
    expect(one.ok && (one.value as { parcels: unknown[] }).parcels).toHaveLength(1);
    const direct = game.sim.parcelStats(home.marker);
    expect(direct.parcels.map((p) => p.marker)).toEqual([home.marker]);
    expect(direct.parcels[0]!.access).toEqual(game.sim.parcelStats().parcels.find((p) => p.marker === home.marker)!.access);
    expect(direct.events.length).toBeGreaterThan(0);
    expect(direct.events.every((e) => e.marker === home.marker)).toBe(true);
  });

  it('只取一个地块时只返回它；全城通勤指标分批算，算完前沿用旧值', async () => {
    const network = new RoadNetwork();
    const n = 10;
    const spacing = 100;
    buildGrid(network, n, spacing, 'collector-4', 60);
    const game = createHeadlessGame({ network, config: { demandPerMinute: 0, autoSignals: false, walkMultiplier: 1 } });
    const half = ((n - 1) * spacing) / 2;
    const pts: { x: number; y: number }[] = [];
    for (let i = 0; i < n - 1; i++) for (let j = 0; j < n - 1; j++) pts.push({ x: -half + spacing / 2 + i * spacing, y: -half + spacing / 2 + j * spacing });
    // 81 块都是商住混合：81 个居住起点 × 约 80 个通勤目的地，超过每批 6000 对
    await zone(game, pts, 'mixed');
    game.run(0);
    const full = game.sim.parcelStats();
    const home = full.parcels.find((p) => p.kinds.some((k) => k.kind === 'residential'))!;
    const oldAvg = full.city.avgCommuteMinutes;
    expect(oldAvg).not.toBeNull();
    // 改掉另一块：计划变了，人口和通勤都变了，缓存清空
    const otherPoint = pts[1]!;
    const queried = await game.api.call('parcels', {});
    expect(queried.ok).toBe(true);
    if (!queried.ok) return;
    const markers = (queried.value as { markers: { id: number; x: number; y: number }[] }).markers;
    const other = markers.find((m) => m.x === otherPoint.x && m.y === otherPoint.y)!;
    expect(other.id).not.toBe(home.marker);
    await zone(game, [otherPoint], 'green');
    game.run(0);
    const first = game.sim.parcelStats(home.marker);
    expect(first.parcels.map((p) => p.marker)).toEqual([home.marker]);
    expect(first.city.population).toBeLessThan(full.city.population);
    expect(first.city.avgCommuteMinutes).toBe(oldAvg);
    let last = first;
    for (let k = 0; k < 10 && last.city.avgCommuteMinutes === oldAvg; k++) last = game.sim.parcelStats(home.marker);
    expect(last.city.avgCommuteMinutes).not.toBe(oldAvg);
    const again = game.sim.parcelStats();
    expect(again.parcels).toHaveLength(80);
    expect(again.city.avgCommuteMinutes).toBeCloseTo(last.city.avgCommuteMinutes!, 10);
    expect(again.city.commuteOverLimit).toBeCloseTo(last.city.commuteOverLimit!, 10);
    // 居住地块全部改掉后没有居住起点，全城通勤指标立即变空，不沿用旧值
    await zone(game, pts, 'office');
    game.run(0);
    expect(game.sim.parcelStats(home.marker).city.avgCommuteMinutes).toBeNull();
  });

  it('改性质记一条事件，缓存的可达性和通勤用时跟着重算', async () => {
    const { game } = city();
    await zone(game, [{ x: -150, y: -150 }, { x: -150, y: 150 }], 'residential');
    await zone(game, [{ x: 150, y: -150 }, { x: 150, y: 150 }], 'office');
    game.run(1);
    const before = game.sim.parcelStats();
    const home = before.parcels.find((p) => p.kinds.some((k) => k.kind === 'residential'))!;
    expect(home.commute).not.toBeNull();
    expect(home.access.jobs15).toBeGreaterThan(0);
    await zone(game, [{ x: 150, y: -150 }, { x: 150, y: 150 }], 'green');
    game.run(1);
    const mid = game.sim.parcelStats();
    expect(mid.parcels.find((p) => p.marker === home.marker)!.access.jobs15).toBe(0);
    await zone(game, [{ x: -150, y: -150 }, { x: -150, y: 150 }], 'commercial');
    game.run(1);
    const stats = game.sim.parcelStats();
    const changed = stats.parcels.find((p) => p.marker === home.marker)!;
    expect(before.events.every((e) => e.kind === 'built')).toBe(true);
    expect(stats.events.some((e) => e.kind === 'rezoned')).toBe(true);
    expect(changed.kinds.map((k) => k.kind)).toEqual(['commercial']);
    expect(changed.commute).toBeNull();
  });

  it('拆掉车行门后缓存的可达性和通勤用时重算', async () => {
    const { game } = city();
    await zone(game, [{ x: -150, y: -150 }, { x: -150, y: 150 }], 'residential');
    await zone(game, [{ x: 150, y: -150 }, { x: 150, y: 150 }], 'office');
    game.sim.setClockTime(7.5 * 3600);
    game.sim.setClockLocked(true);
    game.run(10);
    const before = game.sim.parcelStats();
    const home = before.parcels.find((p) => p.kinds.some((k) => k.kind === 'residential'))!;
    const door = game.sim.doors().find((d) => d.key === `${home.marker}:vehicle`)!;
    expect(home.commute?.avgMinutes).not.toBeNull();
    game.sim.removeDoor(door.id);
    const after = game.sim.parcelStats();
    const changed = after.parcels.find((p) => p.marker === home.marker)!;
    expect(changed.door).toBeNull();
    expect(changed.commute!.avgMinutes!).toBeGreaterThan(home.commute!.avgMinutes!);
  });
});
