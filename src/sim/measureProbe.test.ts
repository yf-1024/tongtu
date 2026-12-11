import { describe, expect, it } from 'vitest';
import { Simulation } from './engine/Simulation';
import { compileScenario } from './graph/testing';
import { normalizeOptions } from './measure';
import { type Probe, measureProbe } from './measureProbe';
import crossSection from './probes/crossSection';
import laneChanges from './probes/laneChanges';

// measure.mjs --probe 的运行部分与示例探针（src/sim/probes/）。

async function run(probe: Probe, raw: Parameters<typeof normalizeOptions>[0], args: Record<string, string> = {}): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  await measureProbe(normalizeOptions(raw), probe, args, (r) => out.push(r));
  return out;
}

describe('测量探针', () => {
  it('每个场景 × 种子 × 出行率一行；只读几何的探针不创建模拟', async () => {
    let touched = 0;
    const rows = await run((ctx) => ctx.network.segmentIds().length, { scene: 'cross,tee', seeds: '1,2', demand: '60,300' });
    expect(rows).toHaveLength(2 * 2 * 2);
    expect(rows[0]).toEqual({ scene: 'cross', seed: 1, demand: 60, signals: 'on', value: 4 });
    await run((ctx) => {
      touched++;
      return ctx.cache.getSegment(ctx.network.segmentIds()[0]!)!.length;
    }, { scene: 'cross', demand: '60' });
    expect(touched).toBe(1);
  });

  it('run 推进到 --minutes，结果与直接跑 Simulation 相同', async () => {
    const [row] = await run((ctx) => ctx.run().stats().completedTrips, { scene: 'cross', demand: '120', minutes: '1' });
    const sim = new Simulation(compileScenario('cross').g, { demandPerMinute: 120 }, 1);
    for (let k = 0; k < 600; k++) sim.step();
    expect(row!.value).toBe(sim.stats().completedTrips);
  });

  it('示例探针：横断面几何', async () => {
    const [row] = await run(crossSection, { scene: 'cross', demand: '60' }, { segment: '2' });
    expect(row!.value).toMatchObject({ segment: 2, crossSection: 'collector-4', width: 24, lanes: 6 });
  });

  it('示例探针：变道次数按车道统计，总数接近 stats().laneChanges', async () => {
    const rows = await run((ctx) => {
      const counts = laneChanges(ctx) as Record<string, number>;
      return { total: Object.values(counts).reduce((a, b) => a + b, 0), stats: ctx.sim.stats().laneChanges };
    }, { scene: 'laneDropAfterJunction', demand: '300', minutes: '3' });
    const v = rows[0]!.value as { total: number; stats: number };
    expect(v.total).toBeGreaterThan(0);
    // 变道同一步驶出边、被删除的车探针看不到，所以不超过 stats 且差得很少
    expect(v.total).toBeLessThanOrEqual(v.stats);
    expect(v.total).toBeGreaterThan(v.stats * 0.9);
  });
});
