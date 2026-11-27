import { describe, expect, it } from 'vitest';
import { UndoStack } from '../../../core/commands/UndoStack';
import { planGreenWave } from '../../../core/network/greenWave';
import { CORRIDOR_JUNCTIONS, CORRIDOR_SPACING } from '../../../core/testing/scenarios';
import { compileLaneGraph } from '../../graph/compile';
import { compileScenario } from '../../graph/testing';
import { Simulation } from '../Simulation';
import { nodeAt } from '../testing';
import { pinFixedTime } from './testing';

// 绿波（docs/modules/junction-signals.md"绿波"）：corridor 主干路自西向东单向的车流，planGreenWave 之后与所有相位差为 0 相比，
// 每辆车经过 5 个路口的平均停车次数（车速从高于 15 km/h 降到 1 m/s 以下算一次）至少减少一半。

const FAST = 15 / 3.6;
const STOPPED = 1;

function stopsPerVehicle(wave: boolean, speedKmh: number) {
  const c = pinFixedTime(compileScenario('corridor'));
  const west = nodeAt(c.net, { x: -CORRIDOR_SPACING, y: 0 });
  const east = nodeAt(c.net, { x: (CORRIDOR_JUNCTIONS - 1) * CORRIDOR_SPACING + CORRIDOR_SPACING, y: 0 });
  const nodes = Array.from({ length: CORRIDOR_JUNCTIONS }, (_, i) => nodeAt(c.net, { x: i * CORRIDOR_SPACING, y: 0 }));
  let g = c.g;
  if (wave) {
    const r = planGreenWave(c.net, nodes, speedKmh);
    if (!r.ok) throw new Error(r.errors.join('；'));
    new UndoStack(c.net).execute('绿波', r.changeset);
    g = compileLaneGraph(c.net, c.cache);
  }
  const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true }, 3);
  /** 每辆车：是否开快过（可以算下一次停车）、停车次数。 */
  const armed = new Map<number, boolean>();
  const stops = new Map<number, number>();
  const finished: number[] = [];
  for (let k = 0; k < 9000; k++) {
    // 每 6 s 一辆，前 10 分钟发车，之后等车走完
    if (k < 6000 && k % 60 === 0) sim.addTrip(west, east);
    sim.step();
    const store = sim.engine.store;
    const alive = new Set<number>();
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1) continue;
      const id = store.id[v]!;
      alive.add(id);
      const speed = store.v[v]!;
      if (speed > FAST) armed.set(id, true);
      else if (speed < STOPPED && armed.get(id)) {
        armed.set(id, false);
        stops.set(id, (stops.get(id) ?? 0) + 1);
      }
    }
    for (const id of armed.keys()) {
      if (alive.has(id)) continue;
      finished.push(stops.get(id) ?? 0);
      armed.delete(id);
    }
  }
  const s = sim.stats();
  expect(s.redLightEntries).toBe(0);
  expect(s.antiOverlap).toBe(0);
  expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0 });
  expect(finished.length).toBeGreaterThan(80);
  return { avg: finished.reduce((a, b) => a + b, 0) / finished.length, n: finished.length };
}

describe('绿波（corridor 自西向东每 6 s 一辆，10 分钟）', () => {
  it('planGreenWave 之后每辆车经过 5 个路口的平均停车次数比相位差都为 0 时至少少一半', () => {
    const zero = stopsPerVehicle(false, 0);
    const wave = stopsPerVehicle(true, 50);
    console.log(`相位差都为 0：每辆车平均停车 ${zero.avg.toFixed(2)} 次（${zero.n} 辆）；绿波 50 km/h：${wave.avg.toFixed(2)} 次（${wave.n} 辆）`);
    expect(wave.avg).toBeLessThanOrEqual(zero.avg / 2);
  });
});
