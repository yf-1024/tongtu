import { describe, expect, it } from 'vitest';
import { polygonsOverlap } from '../math/polygon';
import type { Vec2 } from '../math/types';
import { INTENSITIES, intensitySpec, LAND_USES, zoningOf } from './landUse';
import { LAYOUTS } from './layouts';
import { type MassBuilding, type MassDoor, planMassing } from './massing';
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

  it('大地块上各性质、档、排法的容积率误差都在 3% 内', () => {
    const parcel = rectParcel(300, 250);
    for (const use of LAND_USES.filter((u) => u !== 'green')) {
      for (const intensity of INTENSITIES) {
        for (const layout of LAYOUTS) {
          const m = marker(use, intensity, layout);
          const far = planMassing(parcel, m, []).stats.far;
          expect(Math.abs(far - m.far) / m.far, `${use} ${intensity} ${layout}`).toBeLessThan(0.03);
        }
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
