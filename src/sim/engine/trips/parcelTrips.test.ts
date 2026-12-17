import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { buildGrid } from '../../../core/testing/scenarios';
import { createHeadlessGame } from '../../../api/headless';

// 地块出行生成（docs/modules/parcel-trips.md）：刷了居住、办公、商业的网格上，早高峰从居住出发去办公，晚高峰反向。

function city(config: Record<string, number> = {}) {
  const network = new RoadNetwork();
  buildGrid(network, 3, 300, 'collector-4', 60);
  const game = createHeadlessGame({ network, config: { demandPerMinute: 0, autoSignals: false, walkMultiplier: 1, ...config } });
  return { network, game };
}

async function zone(game: ReturnType<typeof city>['game'], points: { x: number; y: number }[], use: string) {
  const r = await game.api.apply('zoneParcels', { points, use });
  expect(r.ok).toBe(true);
}

describe('地块出行', () => {
  it('没有地块时不生成地块出行，出入口随机出行照旧', () => {
    const { game } = city({ demandPerMinute: 60 });
    game.run(30);
    expect(game.sim.tripStats(null, game.sim.bikeStats()).active).toBe(false);
    expect(game.sim.stats().completedTrips + game.sim.stats().vehicles).toBeGreaterThan(0);
  });

  it('早高峰居住地块放出通勤出行，去办公地块；内部断头不再随机出车', async () => {
    const { game } = city({ demandPerMinute: 60 });
    await zone(game, [{ x: -150, y: -150 }, { x: -150, y: 150 }], 'residential');
    await zone(game, [{ x: 150, y: -150 }, { x: 150, y: 150 }], 'office');
    game.sim.setClockTime(7.5 * 3600);
    game.sim.setClockLocked(true);
    game.run(120);
    const stats = game.sim.tripStats(game.sim.walkStats(), game.sim.bikeStats());
    expect(stats.active).toBe(true);
    const commute = stats.counts.byPurpose[0]!;
    expect(commute).toBeGreaterThan(50);
    expect(stats.walk.generated + stats.bike.generated + stats.car.generated).toBeGreaterThan(30);
    expect(stats.counts.byPurpose[5]!).toBe(0);
  });
  it('晚高峰办公地块放出回家出行，通勤出行远少于回家', async () => {
    const { game } = city({ demandPerMinute: 60 });
    await zone(game, [{ x: -150, y: -150 }, { x: -150, y: 150 }], 'residential');
    await zone(game, [{ x: 150, y: -150 }, { x: 150, y: 150 }], 'office');
    game.sim.setClockTime(17.5 * 3600);
    game.sim.setClockLocked(true);
    game.run(120);
    const stats = game.sim.tripStats(game.sim.walkStats(), game.sim.bikeStats());
    expect(stats.counts.byPurpose[5]!).toBeGreaterThan(50);
    expect(stats.counts.byPurpose[0]!).toBeLessThan(stats.counts.byPurpose[5]! / 5);
  });

  it('出行倍数为 0 时不生成地块出行', async () => {
    const { game } = city({ tripMultiplier: 0 });
    await zone(game, [{ x: -150, y: -150 }, { x: -150, y: 150 }], 'residential');
    await zone(game, [{ x: 150, y: -150 }, { x: 150, y: 150 }], 'office');
    game.sim.setClockTime(7.5 * 3600);
    game.sim.setClockLocked(true);
    game.run(60);
    const stats = game.sim.tripStats(game.sim.walkStats(), game.sim.bikeStats());
    expect(stats.counts.byPurpose.reduce((a, b) => a + b, 0)).toBe(0);
  });
});
