import type { ProbeContext } from '../measureProbe';

// 示例探针：读一条路段的横断面几何。不跑模拟，几秒内出结果。
//   node scripts/measure.mjs --scene cross --demand 60 --probe src/sim/probes/crossSection.ts --probe-args segment=1
// --probe-args segment=编号 指定路段，默认路网里编号最小的路段。
export default function crossSection({ network, cache, args }: ProbeContext): unknown {
  const id = args.segment === undefined ? network.segmentIds()[0]! : Number(args.segment);
  const seg = network.getSegment(id);
  const geom = cache.getSegment(id);
  if (!seg || !geom) throw new Error(`没有路段 ${id}`);
  const cs = network.getCrossSection(seg.crossSectionId)!;
  return {
    segment: id,
    crossSection: cs.id,
    roadClass: cs.roadClass,
    length: Math.round(geom.length * 100) / 100,
    startCutback: Math.round(geom.startCutback * 100) / 100,
    endCutback: Math.round(geom.endCutback * 100) / 100,
    width: cs.elements.reduce((sum, e) => sum + e.width, 0),
    elements: cs.elements.map((e) => ({ kind: e.kind, width: e.width, ...(e.kind === 'lane' ? { direction: e.direction, use: e.use } : {}) })),
    lanes: geom.lanes.length,
  };
}
