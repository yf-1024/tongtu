import type { ProbeContext } from '../measureProbe';

// 探针：在网格场景里给街坊刷用地，推进模拟，输出地块出行的方式比例、平均出行用时和路网用时表的更新情况。
//   node scripts/measure.mjs --scene stress-grid --demand 0 --minutes 20 --probe src/sim/probes/parcelTrips.ts --probe-args every=4,clock=7.5
// warm：先推进这么多秒再开始统计方式比例（默认 0）；seconds：统计的秒数（默认 600）。
// every：每隔几个街坊刷一块（默认 1 = 全刷）；clock：开局钟点（默认 7.5，锁定）；住宅与办公按街坊序号交替，每 5 块 1 块商业。
export default async function parcelTrips({ api, game, sim, args }: ProbeContext): Promise<unknown> {
  const every = Number(args.every ?? 1);
  const clock = Number(args.clock ?? 7.5);
  const blocks = (await api.call('blocks')) as { value: { items: { key: string; bounds: { minX: number; minY: number; maxX: number; maxY: number } }[] } };
  const heap0 = process.memoryUsage().heapUsed;
  const centers = blocks.value.items
    .filter((_, i) => i % every === 0)
    .map((b) => ({ x: (b.bounds.minX + b.bounds.maxX) / 2, y: (b.bounds.minY + b.bounds.maxY) / 2 }));
  const uses = ['residential', 'office', 'residential', 'commercial', 'residential'];
  for (let u = 0; u < uses.length; u++) {
    const points = centers.filter((_, i) => i % uses.length === u);
    if (points.length === 0) continue;
    // 接口一次最多 256 个点
    for (let k = 0; k < points.length; k += 250) {
      const r = await api.apply('zoneParcels', { points: points.slice(k, k + 250), use: uses[u]! });
      if (!r.ok) throw new Error(`zoneParcels 失败：${JSON.stringify(r).slice(0, 300)}`);
    }
  }
  sim.setClockTime(clock * 3600);
  sim.setClockLocked(true);
  const t0 = performance.now();
  // warm 秒之后才开始计数：路网用时表在这之前算完，比较方式比例时两边都只看表就绪后的出行
  game.run(Number(args.warm ?? 0));
  const at = sim.tripStats(sim.walkStats(), sim.bikeStats());
  game.run(Number(args.seconds ?? 600));
  const ms = performance.now() - t0;
  const end = sim.tripStats(sim.walkStats(), sim.bikeStats());
  const stats = {
    walk: { generated: end.walk.generated - at.walk.generated },
    bike: { generated: end.bike.generated - at.bike.generated },
    car: { generated: end.car.generated - at.car.generated },
    counts: end.counts,
  };
  const modes = stats.walk.generated + stats.bike.generated + stats.car.generated;
  const share = (n: number) => Math.round((n / Math.max(1, modes)) * 1000) / 10;
  return {
    blocks: centers.length,
    walkPct: share(stats.walk.generated),
    bikePct: share(stats.bike.generated),
    carPct: share(stats.car.generated),
    trips: modes,
    noMode: stats.counts.noMode,
    noDestination: stats.counts.noDestination,
    avgTripTime: Math.round(sim.stats().averageTripTime * 10) / 10,
    heapMb: Math.round((process.memoryUsage().heapUsed - heap0) / 1048576),
    wallMs: Math.round(ms),
    network: sim.networkTimesInfo(),
  };
}
