import { WrongLaneProbe, summarize } from '../engine/wrongLaneProbe';
import type { ProbeContext } from '../measureProbe';

// 走错车道按原因、进口分类（wrongLaneProbe.ts 的 summarize）；--probe-args ds=编号 时改为列出该进口的事件。
//   node scripts/measure.mjs --scene demo --seeds 1 --demand 300 --minutes 10 --probe src/sim/probes/wrongLane.ts
export default function wrongLane({ sim, steps, args }: ProbeContext): unknown {
  const probe = new WrongLaneProbe(sim);
  for (let k = 0; k < steps; k++) probe.step();
  if (args.ds === undefined) return summarize(probe.events, 25).split('\n');
  return probe.events.filter((e) => e.ds === Number(args.ds)).slice(0, Number(args.n ?? 8));
}
