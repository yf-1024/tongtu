import { describe, expect, it } from 'vitest';
import { fixedTimeState } from '../../../core/geometry/signalState';
import { planRemoveSegment } from '../../../core/network/operations';
import { compileNetwork, compileScenario, junctionNode } from '../../graph/testing';
import { SnapshotView, snapshotBytes, statByteOffset } from '../../snapshot';
import { Simulation } from '../Simulation';
import { gridWithGateways } from '../testing';
import { pinFixedTime } from './testing';

// 快照里的信号路口状态（docs/modules/junction-signals.md"快照"）和带信号灯时的确定性。

function snapshot(sim: Simulation): SnapshotView {
  const buf = new ArrayBuffer(sim.snapshotBytes());
  expect(sim.writeSnapshot(buf)).toBe(true);
  // 转移给主线程再读：原缓冲区失效，内容不变
  return new SnapshotView(structuredClone(buf, { transfer: [buf] }));
}

describe('快照里的信号路口', () => {
  it('每步的节点、相位、阶段、绿灯以来的秒数与 fixedTimeState 一致；容量只够车辆时不写', () => {
    const c = pinFixedTime(compileScenario('cross'));
    const node = junctionNode(c);
    const j = c.cache.getJunction(node)!;
    if (j.control?.kind !== 'signal') throw new Error('应当是信号路口');
    const sim = new Simulation(c.g, { demandPerMinute: 60 }, 3);
    const stages = new Set<string>();
    for (let k = 0; k < 600; k++) {
      sim.step();
      const view = snapshot(sim);
      const s = fixedTimeState(j.control.plan, sim.time);
      expect(view.signalCount).toBe(1);
      expect(view.signalNode(0)).toBe(node);
      expect(view.signalPhase(0)).toBe(s.phase);
      expect(view.signalStage(0)).toBe(s.stage);
      expect(view.signalElapsed(0)).toBe(s.elapsed);
      expect(view.count).toBe(sim.stats().vehicles);
      expect(view.stats().redLightEntries).toBe(0);
      stages.add(`${s.phase}/${s.stage}`);
    }
    expect(stages.size).toBe(6);
    const small = new ArrayBuffer(snapshotBytes(sim.stats().vehicles));
    expect(sim.writeSnapshot(small)).toBe(false);
  });

  it('autoSignals 为 false：没有信号路口', () => {
    const sim = new Simulation(compileScenario('cross').g, { autoSignals: false, demandPerMinute: 60 }, 3);
    sim.advance(5, 100);
    expect(snapshot(sim).signalCount).toBe(0);
  });

  it('确定性：带信号灯的网格，同样的种子和推进序列（中间修改一次路网），快照逐字节相同', () => {
    const run = (seed: number): Uint8Array => {
      const c = gridWithGateways(4, 150, 100);
      const sim = new Simulation(c.g, { demandPerMinute: 150 }, seed);
      expect(sim.engine.signals.count).toBe(16);
      for (let k = 0; k < 30; k++) sim.advance(0.37 * (k % 5) + 0.1, 40);
      sim.advance(60, 1000);
      const rm = planRemoveSegment(c.net, c.net.segmentIds()[3]!);
      if (!rm.ok) throw new Error('删除失败');
      c.net.applyChangeset(rm.changeset, 'forward');
      sim.setGraph(compileNetwork(c.net).g);
      sim.advance(90, 1000);
      const buf = new ArrayBuffer(sim.snapshotBytes());
      expect(sim.writeSnapshot(buf)).toBe(true);
      new Float64Array(buf, statByteOffset('stepMs'), 1)[0] = 0;
      const view = new SnapshotView(buf);
      expect(view.signalCount).toBe(sim.engine.signals.count);
      expect(view.stats().redLightEntries).toBe(0);
      return new Uint8Array(buf);
    };
    const a = run(31);
    expect(Buffer.from(run(31)).equals(Buffer.from(a))).toBe(true);
    expect(Buffer.from(run(32)).equals(Buffer.from(a))).toBe(false);
  });
});
