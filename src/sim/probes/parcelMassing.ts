import type { ProbeContext } from '../measureProbe';

// 按用地性质（设施按种类）汇总排出的体块：地块数、楼栋数、用地面积、目标面积、排出面积、加权容积率、建筑密度。
//   node scripts/measure.mjs --scene demo --seeds 1 --demand 60 --minutes 0.1 --probe src/sim/probes/parcelMassing.ts
// fill=1：先把没有标记点的街坊按 居住、办公、居住、商业、工业、居住（循环，低档）全部刷上用地再统计，用于 grid 等空场景。
// detail=1：另给出每个地块的明细（排查容积率 0 的设施等）。

interface MassBuilding {
  readonly kind: string;
  readonly service: string | null;
  readonly width: number;
  readonly depth: number;
  readonly floors: number;
  readonly height: number;
}

interface MassParcel {
  readonly marker: number;
  readonly layout: string;
  readonly area: number;
  readonly targetFloorArea: number;
  readonly floorArea: number;
  readonly far: number;
  readonly coverage: number;
  readonly maxHeight: number;
  readonly buildings: readonly MassBuilding[];
}

interface Group {
  parcels: number;
  emptyParcels: number;
  buildings: number;
  area: number;
  target: number;
  floorArea: number;
  footprint: number;
  maxFloors: number;
  plans: Record<string, number>;
}

const add = (g: Group, p: MassParcel): void => {
  g.parcels++;
  g.buildings += p.buildings.length;
  if (p.buildings.length === 0) g.emptyParcels++;
  g.area += p.area;
  g.target += p.targetFloorArea;
  g.floorArea += p.floorArea;
  for (const b of p.buildings) {
    g.footprint += b.width * b.depth;
    g.maxFloors = Math.max(g.maxFloors, b.floors);
    const k = `${Math.round(b.width)}×${Math.round(b.depth)}`;
    g.plans[k] = (g.plans[k] ?? 0) + 1;
  }
};

const finish = (g: Group) => ({
  parcels: g.parcels,
  emptyParcels: g.emptyParcels,
  buildings: g.buildings,
  area: Math.round(g.area),
  target: Math.round(g.target),
  floorArea: Math.round(g.floorArea),
  far: g.area > 0 ? Math.round((g.floorArea / g.area) * 1000) / 1000 : 0,
  targetFar: g.area > 0 ? Math.round((g.target / g.area) * 1000) / 1000 : 0,
  coverage: g.area > 0 ? Math.round((g.footprint / g.area) * 1000) / 1000 : 0,
  maxFloors: g.maxFloors,
  plans: Object.fromEntries(Object.entries(g.plans).sort((a, b) => b[1] - a[1])),
});

export default async function parcelMassing({ api, args }: ProbeContext): Promise<unknown> {
  if (args.fill === '1') {
    const blocks = (await api.call('blocks')) as { value: { items: { key: string; bounds: { minX: number; minY: number; maxX: number; maxY: number } }[] } };
    const uses = ['residential', 'office', 'residential', 'commercial', 'industrial', 'residential'];
    const centers = blocks.value.items.map((b) => ({ x: (b.bounds.minX + b.bounds.maxX) / 2, y: (b.bounds.minY + b.bounds.maxY) / 2 }));
    for (let u = 0; u < uses.length; u++) {
      const points = centers.filter((_, i) => i % uses.length === u);
      for (let k = 0; k < points.length; k += 250) {
        const r = await api.apply('zoneParcels', { points: points.slice(k, k + 250), use: uses[u]!, intensity: 'low' });
        if (!r.ok) throw new Error(`zoneParcels 失败：${JSON.stringify(r).slice(0, 300)}`);
      }
    }
  }
  const parcels = (await api.call('parcels')) as {
    value: {
      items: { marker: number | null; bounds: { minX: number; minY: number; maxX: number; maxY: number } }[];
      markers: { id: number; use: string | null; facility: { kind: string } | null; far: number; height: number }[];
    };
  };
  const markers = new Map(parcels.value.markers.map((p) => [p.id, p]));
  const bounds = new Map(parcels.value.items.filter((p) => p.marker !== null).map((p) => [p.marker!, p.bounds]));
  const res = (await api.call('parcelMassing')) as { ok: boolean; errors?: unknown; value: { parcels: readonly MassParcel[] } };
  if (!res.ok) throw new Error(`parcelMassing 查询失败：${JSON.stringify(res.errors)}`);
  const groups: Record<string, Group> = {};
  const all: Group = { parcels: 0, emptyParcels: 0, buildings: 0, area: 0, target: 0, floorArea: 0, footprint: 0, maxFloors: 0, plans: {} };
  const empty: { marker: number; group: string; area: number; layout: string; use: string }[] = [];
  const detail: {
    marker: number;
    group: string;
    layout: string;
    area: number;
    far: number;
    targetFar: number;
    limitHeight: number;
    w: number;
    h: number;
    coverage: number;
    buildings: number;
    plans: string[];
  }[] = [];
  for (const p of res.value.parcels) {
    const m = markers.get(p.marker);
    const use = m?.use ?? '?';
    const group = use === 'public' ? `public:${m?.facility?.kind ?? '?'}` : use;
    const g = (groups[group] ??= { parcels: 0, emptyParcels: 0, buildings: 0, area: 0, target: 0, floorArea: 0, footprint: 0, maxFloors: 0, plans: {} });
    add(g, p);
    add(all, p);
    if (p.buildings.length === 0) empty.push({ marker: p.marker, group, area: Math.round(p.area), layout: p.layout, use });
    if (args.detail === '1') {
      const b = bounds.get(p.marker);
      detail.push({
        marker: p.marker,
        group,
        layout: p.layout,
        area: Math.round(p.area),
        far: p.far,
        targetFar: Math.round((m?.far ?? 0) * 1000) / 1000,
        limitHeight: m?.height ?? 0,
        w: b ? Math.round(b.maxX - b.minX) : 0,
        h: b ? Math.round(b.maxY - b.minY) : 0,
        coverage: p.coverage,
        buildings: p.buildings.length,
        plans: [...new Set(p.buildings.map((x) => `${Math.round(x.width)}×${Math.round(x.depth)}×${x.floors}`))],
      });
    }
  }
  return {
    summary: Object.fromEntries(Object.entries(groups).sort().map(([k, v]) => [k, finish(v)])),
    total: finish(all),
    ...(empty.length > 0 ? { empty } : {}),
    ...(args.detail === '1' ? { detail } : {}),
  };
}
