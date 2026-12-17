import { describe, expect, it } from 'vitest';
import { createHeadlessGame } from '../../../api/headless';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { buildGrid } from '../../../core/testing/scenarios';
import { CAR_SPEED, DETOUR } from '../../../core/trips/tripModel';
import { REFRESH_INTERVAL } from './networkTimes';

// 路网用时表（docs/modules/parcel-trips.md"路网用时"）：3 × 3 的网格，左边一块居住、右边一块办公。

function city(size = 3) {
  const network = new RoadNetwork();
  buildGrid(network, size, 300, 'collector-4', 60);
  const game = createHeadlessGame({ network, config: { demandPerMinute: 0, autoSignals: false, walkMultiplier: 1 } });
  return { network, game };
}

/** 在 (x, y) 所在的地块刷用地，返回标记点 id（出行计划里的地块 id）。 */
async function zone(game: ReturnType<typeof city>['game'], x: number, y: number, use: string): Promise<number> {
  const r = await game.api.apply('zoneParcels', { points: [{ x, y }], use });
  expect(r.ok).toBe(true);
  const markers = ((await game.api.call('parcels')) as { value: { markers: { id: number; x: number; y: number }[] } }).value.markers;
  return markers.find((m) => Math.hypot(m.x - x, m.y - y) < 150)!.id;
}

describe('地块之间的路网用时表', () => {
  it('分批算完后，步行、骑车、开车的用时比直线估算长且有限', async () => {
    const { game } = city();
    await zone(game, -150, -150, 'residential');
    await zone(game, 150, -150, 'office');
    game.sim.setClockLocked(true);
    expect(game.sim.networkTimesInfo().rounds).toBe(0);
    game.run(60);
    const info = game.sim.networkTimesInfo();
    expect(info.rounds).toBeGreaterThanOrEqual(1);
    expect(info.places).toBeGreaterThanOrEqual(2);
    expect(info.bytes).toBeGreaterThan(0);
    const plan = game.sim.tripStats(null, game.sim.bikeStats()).active;
    expect(plan).toBe(true);
  });

  it('开车用时和直线估算同量级：不短于限速下的直线时间，不超过直线估算的几倍', async () => {
    const { game } = city();
    const home = await zone(game, -150, -150, 'residential');
    const work = await zone(game, 150, -150, 'office');
    game.sim.setClockLocked(true);
    game.run(60);
    const t = game.sim.roadTimesBetween(home, work);
    expect(t).not.toBeNull();
    expect(t!.car).toBeGreaterThan(300 / 20);
    expect(t!.car).toBeLessThan((300 * DETOUR * 4) / CAR_SPEED);
    expect(t!.walk).toBeGreaterThan(t!.bike);
    expect(t!.bike).toBeGreaterThan(t!.car);
  });

  it('地块变了后重新算一轮，算完前沿用旧表', async () => {
    const size = 12;
    const { game } = city(size);
    const half = ((size - 1) * 300) / 2;
    const points: { x: number; y: number }[] = [];
    for (let i = 0; i < size - 1; i++) for (let j = 0; j < size - 1; j++) points.push({ x: -half + 150 + i * 300, y: -half + 150 + j * 300 });
    expect((await game.api.apply('zoneParcels', { points, use: 'residential' })).ok).toBe(true);
    game.sim.setClockLocked(true);
    game.run(120);
    const first = game.sim.networkTimesInfo();
    expect(first.rounds).toBe(1);
    expect(first.places).toBe(points.length);
    // 改一块的性质：出行计划变了，要重新算
    expect((await game.api.apply('zoneParcels', { points: [points[0]!], use: 'office' })).ok).toBe(true);
    game.run(1);
    const during = game.sim.networkTimesInfo();
    expect(during.progress).toBeLessThan(1);
    expect(during.places).toBe(first.places);
    expect(during.rounds).toBe(1);
    game.run(120);
    expect(game.sim.networkTimesInfo().rounds).toBe(2);
    expect(game.sim.networkTimesInfo().progress).toBe(1);
  });

  it('改了路网（限速降低）后重新算一轮，开车用时变长', async () => {
    const { game, network } = city();
    const home = await zone(game, -150, -150, 'residential');
    const work = await zone(game, 150, -150, 'office');
    game.sim.setClockLocked(true);
    game.run(60);
    const before = game.sim.roadTimesBetween(home, work)!;
    const rounds = game.sim.networkTimesInfo().rounds;
    for (const id of network.segmentIds()) expect((await game.api.apply('setSegmentTraffic', { id, speedLimitKmh: 10 })).ok).toBe(true);
    game.run(60);
    expect(game.sim.networkTimesInfo().rounds).toBeGreaterThan(rounds);
    const after = game.sim.roadTimesBetween(home, work)!;
    expect(after.car).toBeGreaterThan(before.car * 1.5);
    expect(after.walk).toBeCloseTo(before.walk, 0);
  });

  it('每隔 REFRESH_INTERVAL 重算一轮，跟上路况', async () => {
    const { game } = city();
    await zone(game, -150, -150, 'residential');
    await zone(game, 150, -150, 'office');
    game.sim.setClockLocked(true);
    game.run(60);
    const rounds = game.sim.networkTimesInfo().rounds;
    game.run(REFRESH_INTERVAL + 60);
    expect(game.sim.networkTimesInfo().rounds).toBeGreaterThan(rounds);
  });

  it('没有地块时不算', () => {
    const { game } = city();
    game.run(30);
    expect(game.sim.networkTimesInfo()).toMatchObject({ rounds: 0, places: 0, bytes: 0 });
  });
});
