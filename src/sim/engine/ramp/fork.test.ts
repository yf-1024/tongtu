import { describe, expect, it } from 'vitest';
import { buildNet } from '../../../core/network/rampTesting';
import { planRampFork } from '../../../core/network/rampFork';
import type { RoadNetwork } from '../../../core/network/RoadNetwork';
import type { NodeId } from '../../../core/network/types';
import { STEP_SECONDS } from '../config';
import { stepWithLaneChanges } from '../laneChange/testing';
import { Simulation } from '../Simulation';
import { type Flow, Arrivals, compileNetwork } from './testing';

// 匝道分岔节点（M5-P133）：双车道匝道在节点上直接分成两条单车道匝道（分岔）、两条单车道匝道直接汇成双车道匝道（汇合）。

/** 600 m 双车道匝道（节点 1 ↔ 节点 2，节点 2 在原点）加两条分支；返回主干远端和两条分支的远端。 */
function forkScene(kind: 'exit' | 'entry'): { net: RoadNetwork; trunkEnd: NodeId; fars: NodeId[] } {
  const net =
    kind === 'exit'
      ? buildNet({ 1: { x: -600, y: 0 }, 2: { x: 0, y: 0 } }, [{ id: 1, from: 1, to: 2, cs: 'ramp-2-12m' }])
      : buildNet({ 2: { x: 0, y: 0 }, 1: { x: 600, y: 0 } }, [{ id: 1, from: 2, to: 1, cs: 'ramp-2-12m' }]);
  const x = kind === 'exit' ? 800 : -800;
  const b = (side: 'left' | 'right', y: number) => ({ side, far: { kind: 'point' as const, position: { x, y } }, farElevation: 0, strokes: [{ type: 'curve' as const }] });
  const r = planRampFork(net, { kind, nodeId: 2, branches: [b('left', 60), b('right', -60)] });
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return { net, trunkEnd: 1, fars: r.farNodeIds };
}

function run(net: RoadNetwork, flows: Flow[], steps: number, seed: number) {
  const { g } = compileNetwork(net);
  const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true }, seed);
  const arrivals = new Arrivals(flows, seed + 100);
  for (let k = 0; k < steps; k++) {
    arrivals.step(sim, STEP_SECONDS);
    stepWithLaneChanges(sim, []);
  }
  return { added: arrivals.added.reduce((a, b) => a + b, 0), s: sim.stats() };
}

function expectClean(r: ReturnType<typeof run>): void {
  const { s } = r;
  expect(s.completedTrips + s.vehicles + s.queued).toBe(r.added);
  expect(s.completedTrips).toBeGreaterThan(r.added * 0.7);
  expect(s.wrongLaneReroutes).toBe(0);
  expect(s.laneEndRuns).toBe(0);
  expect(s.antiOverlap).toBe(0);
  expect(s.lostVehicles).toBe(0);
  expect(s.invariantViolations).toBe(0);
}

describe('匝道分岔节点（模拟）', () => {
  it('分岔：主干上的车换到对应车道，分别驶入两条分支', () => {
    const { net, trunkEnd, fars } = forkScene('exit');
    for (const seed of [3, 4]) {
      const r = run(net, [
        { origin: trunkEnd, dest: fars[0]!, perHour: 500 },
        { origin: trunkEnd, dest: fars[1]!, perHour: 500 },
      ], 6000, seed);
      expectClean(r);
    }
  });

  it('汇合：两股车直接汇成两车道，不用换道', () => {
    const { net, trunkEnd, fars } = forkScene('entry');
    for (const seed of [5, 6]) {
      const r = run(net, [
        { origin: fars[0]!, dest: trunkEnd, perHour: 600 },
        { origin: fars[1]!, dest: trunkEnd, perHour: 600 },
      ], 6000, seed);
      expectClean(r);
    }
  });
});
