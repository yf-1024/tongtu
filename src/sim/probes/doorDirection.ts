import type { ProbeContext } from '../measureProbe';

// 按用地性质统计车行门的出发、到达车数：看早晚高峰方向。
//   node scripts/measure.mjs --scene demo --seeds 1 --minutes 20 --probe src/sim/probes/doorDirection.ts --probe-args hour=7[,lock=0]
// --probe-args hour=时刻（小时，可带小数，默认 7）：时钟锁在这个时刻（lock=0 时不锁，随时间走），--minutes 分钟内累计（用 game.run 推进，地块出行才会同步进模拟）。
export default async function doorDirection({ network, game, args, steps }: ProbeContext): Promise<unknown> {
  const { sim } = game;
  sim.setClockTime(Number(args.hour ?? 7) * 3600);
  sim.setClockLocked(args.lock !== '0');
  game.run(Math.round(steps / 10));
  const use = new Map(network.parcelData.markers().map((m) => [m.id, m.facility ? `${m.use}:${m.facility.kind}` : m.use]));
  const res = (await game.api.call('doors')) as { ok: boolean; errors?: unknown; value: { doors: { key: string | null; departed: number; arrived: number }[] } };
  if (!res.ok) throw new Error(`doors 查询失败：${JSON.stringify(res.errors)}`);
  const doors = res.value.doors;
  const byUse: Record<string, { doors: number; departed: number; arrived: number }> = {};
  for (const d of doors) {
    if (d.key === null) continue;
    const u = use.get(Number(d.key.split(':')[0])) ?? '?';
    const r = (byUse[u] ??= { doors: 0, departed: 0, arrived: 0 });
    r.doors++;
    r.departed += d.departed;
    r.arrived += d.arrived;
  }
  return { hour: args.hour ?? '7', byUse, trips: sim.tripStats(sim.walkStats(), sim.bikeStats()) };
}
