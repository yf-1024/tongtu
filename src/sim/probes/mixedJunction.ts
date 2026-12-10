import { BodyOverlapCounter, StopLineWait } from '../engine/junction/testing';
import { EDGE_CONNECTION } from '../graph/types';
import type { ProbeContext } from '../measureProbe';

// 混合车流（默认组成 85/7/5/3 %）路口里车身相交、通行量、停止线前停车时间。
//   node scripts/measure.mjs --scene demo --demand 300 --minutes 10 --probe src/sim/probes/mixedJunction.ts
// --probe-args mix=1;0;0;0 改组成（默认 0.85,0.07,0.05,0.03）。
export default function mixedJunction({ run, sim, args }: ProbeContext): unknown {
  const mix = (args.mix ?? '0.85;0.07;0.05;0.03').split(';').map(Number);
  sim.engine.demand.setMix(mix);
  const body = new BodyOverlapCounter();
  const wait = new StopLineWait();
  const lastEdge = new Map<number, number>();
  const seen = [new Set<number>(), new Set<number>(), new Set<number>(), new Set<number>(), new Set<number>()];
  let passes = 0;
  let stopSeconds = 0;
  run((s) => {
    const st = s.engine;
    body.update(st);
    wait.update(st);
    const { g, store } = st;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1) continue;
      const id = store.id[v]!;
      const e = store.edge[v]!;
      if (g.edgeKind[e] === EDGE_CONNECTION && lastEdge.get(id) !== e) passes++;
      lastEdge.set(id, e);
      seen[store.type[v]!]!.add(id);
      if (store.junctionEdge[v] !== -1 && store.v[v]! < st.config.waitSpeed && g.edgeKind[e] !== EDGE_CONNECTION) stopSeconds += 0.1;
    }
  });
  return { types: seen.map((x) => x.size), hits: body.hits, pairs: body.pairs.size, maxDepth: Math.round(body.maxDepth * 100) / 100, passes, stopSeconds: Math.round(stopSeconds), maxStop: Math.round(wait.max) };
}
