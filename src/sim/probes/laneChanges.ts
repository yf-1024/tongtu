import { EDGE_LANE } from '../graph/types';
import type { ProbeContext } from '../measureProbe';

// 示例探针：统计整个 --minutes 内每条车道上的变道次数（按变道前所在的车道计，同一路段同一方向内换到别的车道才算）。
//   node scripts/measure.mjs --scene laneDropAfterJunction --demand 300 --minutes 10 --probe src/sim/probes/laneChanges.ts
// --probe-args segment=编号 只统计这条路段，默认全部路段。
export default function laneChanges({ run, graph, args }: ProbeContext): unknown {
  const only = args.segment === undefined ? null : Number(args.segment);
  const last = new Map<number, number>(); // 车辆编号 → 上一步所在的边
  const counts = new Map<string, number>(); // "路段:方向:车道" → 次数
  run((sim) => {
    const { store } = sim.engine;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1) continue;
      const id = store.id[v]!;
      const e = store.edge[v]!;
      const prev = last.get(id);
      last.set(id, e);
      if (prev === undefined || prev === e || prev < 0 || e < 0) continue;
      if (graph.edgeKind[prev] !== EDGE_LANE || graph.edgeKind[e] !== EDGE_LANE) continue;
      if (graph.edgeSegment[prev] !== graph.edgeSegment[e] || graph.edgeDirection[prev] !== graph.edgeDirection[e]) continue;
      // 同一车道换到下一条边（进掉头段）不是变道
      if (graph.edgeLane[prev] === graph.edgeLane[e]) continue;
      if (only !== null && graph.edgeSegment[prev] !== only) continue;
      const key = `${graph.edgeSegment[prev]}:${graph.edgeDirection[prev]}:${graph.edgeLane[prev]}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  });
  return Object.fromEntries([...counts].sort(([a], [b]) => (a < b ? -1 : 1)));
}
