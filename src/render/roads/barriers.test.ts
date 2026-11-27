import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../../core/math/types';
import { fromThree } from '../coords';
import { Vector3 } from 'three';
import { type BarrierKind, addBarrierBody } from './barriers';
import { MeshBuilder } from './MeshBuilder';
import { BARRIER_BASE_HEIGHT } from './palette';

/** 沿 x 轴、宽 0.5 m、长 20 m 的护栏条带上的护栏本体，返回全部顶点（core 坐标）。 */
function body(kind: BarrierKind, open: boolean): Vec3[] {
  const L: Vec3[] = [0, 10, 20].map((x) => ({ x, y: 0.25, z: 0 }));
  const R: Vec3[] = [0, 10, 20].map((x) => ({ x, y: -0.25, z: 0 }));
  const b = new MeshBuilder();
  addBarrierBody({ L, R, startOpen: open, endOpen: open }, kind, 'both', () => b);
  const m = b.finish();
  const out: Vec3[] = [];
  for (let i = 0; i < m.count; i++) out.push(fromThree(new Vector3(m.position[i * 3], m.position[i * 3 + 1], m.position[i * 3 + 2])));
  return out;
}

const maxZNear = (pts: readonly Vec3[], x: number) => Math.max(...pts.filter((p) => Math.abs(p.x - x) < 1e-3).map((p) => p.z));

describe('护栏本体', () => {
  it('混凝土护栏：露在外面的一端降到底座高度，相接的一端保持全高', () => {
    const open = body('concrete', true);
    expect(maxZNear(open, 0)).toBeCloseTo(BARRIER_BASE_HEIGHT, 6);
    expect(maxZNear(open, 20)).toBeCloseTo(BARRIER_BASE_HEIGHT, 6);
    expect(maxZNear(open, 10)).toBeCloseTo(0.85, 6);
    const joined = body('concrete', false);
    expect(maxZNear(joined, 0)).toBeCloseTo(0.85, 6);
  });

  it('金属隔离栏：高约 1 m；露在外面的一端以端柱收口，端柱立在底座上', () => {
    const open = body('fence', true);
    expect(Math.max(...open.map((p) => p.z))).toBeCloseTo(1.06, 6);
    expect(Math.min(...open.map((p) => p.x))).toBeCloseTo(0.15 - 0.04, 5);
    expect(Math.max(...open.map((p) => p.x))).toBeCloseTo(20 - 0.15 + 0.04, 5);
    expect(Math.min(...open.map((p) => p.z))).toBeGreaterThanOrEqual(BARRIER_BASE_HEIGHT - 1e-6);
  });
});
