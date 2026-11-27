import { describe, expect, it } from 'vitest';
import { planRemoveSegment } from '../../core/network/operations';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { buildGrid } from '../../core/testing/scenarios';
import { type Compiled, compileNetwork, compileScenario } from '../graph/testing';
import { Simulation } from './Simulation';
import { gridWithGateways } from './testing';

/** 车辆状态的全部数组（截到 highWater）和统计（去掉实际耗时）。 */
function capture(sim: Simulation): Record<string, unknown> {
  const st = sim.engine.store;
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(st)) {
    if (ArrayBuffer.isView(val) && k !== 'free') out[k] = Array.from((val as Float64Array).subarray(0, st.highWater));
  }
  const { stepMs: _, ...stats } = sim.stats();
  out.stats = stats;
  out.edgeSpeed = Array.from(sim.engine.edgeStats.speed);
  return out;
}

/** 推进序列：各种长度的 advance 和 step 交替；editNetwork 时中途删一条路段、换上重新编译的车道图。 */
function run(make: () => Compiled, seed: number, editNetwork: boolean): Simulation {
  const c = make();
  const sim = new Simulation(c.g, { autoSignals: false, demandPerMinute: 150 }, seed);
  for (let k = 0; k < 40; k++) {
    sim.advance(0.37 * (k % 7) + 0.05, 40);
    sim.step();
    if (k === 20) sim.setDemandRate(90);
  }
  sim.advance(100, 1000);
  if (editNetwork) {
    const rm = planRemoveSegment(c.net, c.net.segmentIds()[3]!);
    if (!rm.ok) throw new Error('删除失败');
    c.net.applyChangeset(rm.changeset, 'forward');
    sim.setGraph(compileNetwork(c.net).g);
  }
  sim.advance(100, 1000);
  return sim;
}

describe('确定性', () => {
  it('同样的车道图、配置、种子和推进序列（中途改一次路网）：车辆状态和统计逐项相同', () => {
    const grid = () => gridWithGateways(5, 120, 100);
    const a = run(grid, 77, true);
    const b = run(grid, 77, true);
    expect(a.stats().vehicles).toBeGreaterThan(50);
    expect(a.stats().completedTrips).toBeGreaterThan(50);
    // 变道相关的状态（冷却、横向偏移、让行间隙）在车辆数组里，一起比较
    expect(a.stats().laneChanges).toBeGreaterThan(20);
    expect(capture(b)).toEqual(capture(a));
    const c = run(grid, 78, true);
    expect(capture(c)).not.toEqual(capture(a));
  });

  it('匝道（分流、合流、加速车道汇入）：车辆状态和统计逐项相同', () => {
    const a = run(() => compileScenario('rampPair'), 5, false);
    const b = run(() => compileScenario('rampPair'), 5, false);
    expect(a.engine.laneChanger.ramp.merges).toBeGreaterThan(30);
    expect(capture(b)).toEqual(capture(a));
  });

  it('advance 留下不足一步的零头，超过 maxSteps 的部分丢弃', () => {
    const net = new RoadNetwork();
    buildGrid(net, 2, 200);
    const { g } = compileNetwork(net);
    const sim = new Simulation(g, { autoSignals: false }, 1);
    expect(sim.advance(0.25, 40)).toBe(2);
    expect(sim.advance(0.05, 40)).toBe(1);
    expect(sim.advance(10, 40)).toBe(40);
    expect(sim.advance(0.1, 40)).toBe(1);
    expect(sim.time).toBeCloseTo(4.4, 9);
  });
});
