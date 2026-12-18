import { describe, expect, it } from 'vitest';
import { polygonsOverlap } from '../math/polygon';
import type { Vec2 } from '../math/types';
import { FACILITIES, FACILITY_KINDS } from './facilities';
import { facilityZoning, INTENSITIES, intensitySpec, LAND_USES, zoningOf } from './landUse';
import { LAYOUTS } from './layouts';
import { type FrontageEdge, type MassBuilding, type MassDoor, planMassing } from './massing';
import type { RoadClass } from '../network/types';
import type { Intensity, LandUse, Layout, Parcel, ParcelMarker } from './types';

function rectParcel(w: number, h: number, angle = 0): Parcel {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const polygon = [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ].map((p) => ({ x: p.x * c - p.y * s + 500, y: p.x * s + p.y * c + 300 }));
  return {
    blockKey: 'b',
    index: 0,
    polygon,
    holes: [],
    area: w * h,
    bounds: { minX: 0, minY: 0, maxX: w, maxY: h },
    point: { x: 500 + (w / 2) * c - (h / 2) * s, y: 300 + (w / 2) * s + (h / 2) * c },
  };
}

function marker(use: LandUse, intensity: Intensity, layout?: Layout): ParcelMarker {
  return { id: 1, position: { x: 0, y: 0 }, ...zoningOf(use, intensity), ...(layout ? { layout } : {}) };
}

function corners(b: MassBuilding): Vec2[] {
  const c = Math.cos(b.angle);
  const s = Math.sin(b.angle);
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([u, v]) => ({ x: b.center.x + (u! * b.width * c) / 2 - (v! * b.depth * s) / 2, y: b.center.y + (u! * b.width * s) / 2 + (v! * b.depth * c) / 2 }));
}

function inside(p: Vec2, poly: readonly Vec2[]): boolean {
  let r = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) r = !r;
  }
  return r;
}

describe('体块排法', () => {
  for (const use of LAND_USES.filter((u) => u !== 'green')) {
    for (const intensity of INTENSITIES) {
      for (const layout of LAYOUTS) {
        it(`${use} ${intensity} ${layout}：容积率、密度、限高、不出地块、互不重叠`, () => {
          const parcel = rectParcel(220, 160, 0.3);
          const m = marker(use, intensity, layout);
          const spec = intensitySpec(use, intensity);
          const out = planMassing(parcel, m, []);
          expect(out.buildings.length).toBeGreaterThan(0);
          expect(out.stats.maxHeight).toBeLessThanOrEqual(m.height + 1e-6);
          expect(out.stats.coverage).toBeLessThanOrEqual(spec.coverageMax + 1e-6);
          // 小地块排不下时容积率只会偏低，不会超
          expect(out.stats.far).toBeLessThanOrEqual(m.far * 1.08);
          for (const b of out.buildings) for (const c of corners(b)) expect(inside(c, parcel.polygon)).toBe(true);
          for (let i = 0; i < out.buildings.length; i++) {
            for (let j = i + 1; j < out.buildings.length; j++) expect(polygonsOverlap(corners(out.buildings[i]!), corners(out.buildings[j]!))).toBe(false);
          }
        });
      }
    }
  }

  it('大地块上各性质、档、排法的容积率误差都在 3% 内（住宅高层围合式受日照间距限制会偏低）', () => {
    const parcel = rectParcel(300, 250);
    for (const use of LAND_USES.filter((u) => u !== 'green')) {
      for (const intensity of INTENSITIES) {
        for (const layout of LAYOUTS) {
          const m = marker(use, intensity, layout);
          const far = planMassing(parcel, m, []).stats.far;
          const label = `${use} ${intensity} ${layout}`;
          if ((use === 'residential' || use === 'mixed') && intensity === 'high' && layout === 'courtyard') {
            expect(far, label).toBeLessThan(m.far);
            continue;
          }
          expect(Math.abs(far - m.far) / m.far, label).toBeLessThan(0.03);
        }
      }
    }
  });

  it('住宅楼距不小于实际楼高，凑不够容积率也不压紧楼距', () => {
    const parcel = rectParcel(240, 200);
    for (const layout of ['rows', 'points'] as const) {
      const m = marker('residential', 'high', layout);
      const out = planMassing(parcel, m, []);
      const main = out.buildings.filter((b) => !b.service);
      expect(out.stats.far, layout).toBeLessThanOrEqual(m.far * 1.08);
      const rows = new Map<number, MassBuilding[]>();
      for (const b of main) {
        const key = Math.round(b.center.y * 100) / 100;
        rows.set(key, [...(rows.get(key) ?? []), b]);
      }
      expect(rows.size, layout).toBeGreaterThan(1);
      const ys = [...rows.keys()].sort((a, b) => a - b);
      for (let i = 0; i + 1 < ys.length; i++) {
        const a = rows.get(ys[i]!)!;
        const b = rows.get(ys[i + 1]!)!;
        const depth = Math.max(...a.map((x) => x.depth), ...b.map((x) => x.depth));
        const gap = ys[i + 1]! - ys[i]! - depth;
        const height = Math.max(...a.map((x) => x.height), ...b.map((x) => x.height));
        expect(gap, `${layout} 第 ${i + 1} 排`).toBeGreaterThanOrEqual(height - 1e-6);
      }
    }
  });

  it('住宅围合式院落南北两排的间距也不小于楼高', () => {
    const parcel = rectParcel(220, 160);
    const out = planMassing(parcel, marker('residential', 'high', 'courtyard'), []);
    const bars = out.buildings.filter((b) => !b.service && b.width > b.depth);
    expect(bars).toHaveLength(2);
    const [a, b] = bars as [MassBuilding, MassBuilding];
    const gap = Math.abs(a.center.y - b.center.y) - (a.depth + b.depth) / 2;
    expect(gap).toBeGreaterThanOrEqual(Math.max(a.height, b.height) - 1e-6);
  });

  it('临路边退线按各边道路等级和楼高取，楼不越过退线', () => {
    const parcel = rectParcel(220, 160);
    const edges: [Vec2, Vec2][] = [
      [{ x: 500, y: 300 }, { x: 720, y: 300 }],
      [{ x: 720, y: 300 }, { x: 720, y: 460 }],
      [{ x: 720, y: 460 }, { x: 500, y: 460 }],
      [{ x: 500, y: 460 }, { x: 500, y: 300 }],
    ];
    const classes: RoadClass[] = ['collector', 'local', 'arterial', 'local'];
    const cases: [Intensity, number[]][] = [
      ['low', [8, 5, 10, 5]],
      ['high', [10, 8, 15, 8]],
    ];
    for (const [intensity, expected] of cases) {
      const frontage: FrontageEdge[] = edges.map(([a, b], i) => ({ a, b, roadClass: classes[i]! }));
      const out = planMassing(parcel, marker('residential', intensity, 'rows'), [], [], [], frontage);
      expect(out.buildings.length, intensity).toBeGreaterThan(0);
      const closest = edges.map(() => Infinity);
      for (const b of out.buildings) {
        for (const c of corners(b)) {
          edges.forEach(([a, d], i) => {
            const dx = d.x - a.x;
            const dy = d.y - a.y;
            const t = Math.min(1, Math.max(0, ((c.x - a.x) * dx + (c.y - a.y) * dy) / (dx * dx + dy * dy)));
            closest[i] = Math.min(closest[i]!, Math.hypot(a.x + dx * t - c.x, a.y + dy * t - c.y));
          });
        }
      }
      edges.forEach((_, i) => expect(closest[i], `${intensity} 第 ${i + 1} 边`).toBeGreaterThanOrEqual(expected[i]! - 1e-3));
      // 东西两侧楼排贴着各自的退线，按每条边自己的等级退，不用全地块最高一档
      expect(closest[1], intensity).toBeLessThan(expected[1]! + 1e-2);
      expect(closest[3], intensity).toBeLessThan(expected[3]! + 1e-2);
    }
  });

  it('工业点式楼横向间距不小于最小间距', () => {
    const out = planMassing(rectParcel(300, 220), marker('industrial', 'mid', 'points'), []);
    const main = out.buildings.filter((b) => !b.service);
    expect(main.length).toBeGreaterThan(1);
    const rows = new Map<number, MassBuilding[]>();
    for (const b of main) {
      const key = Math.round(b.center.y * 100) / 100;
      rows.set(key, [...(rows.get(key) ?? []), b]);
    }
    let checked = 0;
    for (const row of rows.values()) {
      row.sort((a, b) => a.center.x - b.center.x);
      for (let i = 0; i + 1 < row.length; i++) {
        const gap = row[i + 1]!.center.x - row[i]!.center.x - (row[i]!.width + row[i + 1]!.width) / 2;
        expect(gap).toBeGreaterThanOrEqual(12 - 1e-6);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('围合式放不下院落的小商业地块退回行列式，不会空着', () => {
    const parcel = rectParcel(74, 77);
    const edges: [Vec2, Vec2][] = [
      [{ x: 500, y: 300 }, { x: 574, y: 300 }],
      [{ x: 574, y: 300 }, { x: 574, y: 377 }],
      [{ x: 574, y: 377 }, { x: 500, y: 377 }],
      [{ x: 500, y: 377 }, { x: 500, y: 300 }],
    ];
    const frontage: FrontageEdge[] = edges.map(([a, b]) => ({ a, b, roadClass: 'collector' }));
    const out = planMassing(parcel, marker('commercial', 'low', 'courtyard'), [], [], [], frontage);
    expect(out.buildings.length).toBeGreaterThan(0);
  });

  it('办公点式楼按地块形状和容积率选板楼、矩形塔、方塔', () => {
    const dims = (w: number, h: number, intensity: Intensity) => {
      const out = planMassing(rectParcel(w, h), marker('office', intensity, 'points'), []);
      expect(out.buildings.length).toBeGreaterThan(0);
      return [...new Set(out.buildings.map((b) => `${b.width}×${b.depth}`))];
    };
    expect(dims(240, 120, 'low')).toEqual(['56×20']);
    expect(dims(160, 160, 'mid')).toEqual(['44×30']);
    expect(dims(160, 160, 'high')).toEqual(['34×34']);
  });

  it('每种设施规模档的用地都能排出楼，且不超密度上限', () => {
    for (const kind of FACILITY_KINDS) {
      for (const scale of FACILITIES[kind].scales) {
        const side = Math.sqrt(scale.landArea);
        const parcel = rectParcel(side, side);
        const m: ParcelMarker = { id: 1, position: { x: 0, y: 0 }, ...facilityZoning({ kind, scale: scale.id }, scale) };
        const out = planMassing(parcel, m, []);
        expect(out.buildings.length, `${kind} ${scale.id}`).toBeGreaterThan(0);
        expect(out.stats.coverage, `${kind} ${scale.id}`).toBeLessThanOrEqual(intensitySpec('public', 'mid').coverageMax + 1e-6);
        for (const b of out.buildings) for (const c of corners(b)) expect(inside(c, parcel.polygon), `${kind} ${scale.id}`).toBe(true);
      }
    }
  });

  it('绿地不生成楼', () => {
    const out = planMassing(rectParcel(100, 100), marker('green', 'low'), []);
    expect(out.buildings).toEqual([]);
  });

  it('大居住地块带社区服务站和幼儿园，小地块没有', () => {
    const big = planMassing(rectParcel(260, 200), marker('residential', 'low', 'rows'), []);
    expect(big.buildings.some((b) => b.service === 'community')).toBe(true);
    expect(big.buildings.some((b) => b.service === 'kindergarten')).toBe(true);
    const small = planMassing(rectParcel(90, 80), marker('residential', 'low', 'rows'), []);
    expect(small.buildings.some((b) => b.service)).toBe(false);
  });

  it('楼不压在车行门前的坡道范围内', () => {
    const parcel = rectParcel(160, 120);
    const door: MassDoor = { kind: 'vehicle', point: { x: 580, y: 300 }, outward: { x: 0, y: -1 } };
    const out = planMassing(parcel, marker('residential', 'low', 'rows'), [door]);
    const ramp = [
      { x: 575.5, y: 301 },
      { x: 584.5, y: 301 },
      { x: 584.5, y: 316 },
      { x: 575.5, y: 316 },
    ];
    for (const b of out.buildings) expect(polygonsOverlap(corners(b), ramp)).toBe(false);
  });

  it('商住混合按商业占比分出商业楼', () => {
    const m: ParcelMarker = { id: 1, position: { x: 0, y: 0 }, ...zoningOf('mixed', 'mid', 0.4) };
    const out = planMassing(rectParcel(220, 160), m, []);
    const total = out.buildings.reduce((s, b) => s + b.width * b.depth * b.floors, 0);
    const commercial = out.buildings.filter((b) => b.kind === 'commercial').reduce((s, b) => s + b.width * b.depth * b.floors, 0);
    expect(commercial / total).toBeGreaterThan(0.25);
    expect(commercial / total).toBeLessThan(0.55);
  });

  it('同样输入排出同样结果', () => {
    const a = planMassing(rectParcel(200, 150, 0.2), marker('residential', 'mid'), []);
    const b = planMassing(rectParcel(200, 150, 0.2), marker('residential', 'mid'), []);
    expect(a).toEqual(b);
  });
});
