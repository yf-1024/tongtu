import type { ProbeContext } from '../measureProbe';

// 按用地性质汇总地块数、用地面积、建筑面积（米²）。
//   node scripts/measure.mjs --scene demo --seeds 1 --demand 60 --minutes 1 --probe src/sim/probes/parcelFloorArea.ts
export default async function parcelFloorArea({ api }: ProbeContext): Promise<unknown> {
  const r = (await api.call('parcels')) as { value: { items: { use: string | null; area: number; floorArea: number; facility: { kind: string } | null }[] } };
  const out: Record<string, { parcels: number; area: number; floorArea: number }> = {};
  for (const p of r.value.items) {
    const k = p.use === 'public' ? `public:${p.facility!.kind}` : (p.use ?? '未规划');
    const o = (out[k] ??= { parcels: 0, area: 0, floorArea: 0 });
    o.parcels++;
    o.area += p.area;
    o.floorArea += p.floorArea;
  }
  return out;
}
