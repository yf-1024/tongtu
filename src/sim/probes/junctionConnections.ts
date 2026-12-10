import { isMotorUse, laneInfos } from '../../core/network/crossSections';
import type { ProbeContext } from '../measureProbe';

// 示例探针：逐进口列出一个路口的机动车道连接（进口车道 → 出口车道、转向）。不跑模拟，几秒内出结果。
//   node scripts/measure.mjs --scene demo --demand 60 --probe src/sim/probes/junctionConnections.ts --probe-args node=267
export default function junctionConnections({ network, cache, args }: ProbeContext): unknown {
  const id = Number(args.node);
  const j = cache.getJunction(id);
  if (!j) throw new Error(`节点 ${id} 没有路口`);
  const motor = (segment: number, laneIndex: number) => {
    const cs = network.getCrossSection(network.getSegment(segment)!.crossSectionId)!;
    return laneInfos(cs).some((l) => l.laneIndex === laneIndex && isMotorUse(l.use));
  };
  const out: Record<string, string[]> = {};
  for (const c of j.connections) {
    if (!motor(c.from.segment, c.from.laneIndex)) continue;
    (out[`进口${c.from.segment}`] ??= []).push(`${c.from.laneIndex} → ${c.to.segment}:${c.to.laneIndex} ${c.turn}${c.alternate ? '（额外落点）' : ''}`);
  }
  return { node: id, arms: j.arms.map((a) => ({ segment: a.segmentId, end: a.end })), connections: out };
}
