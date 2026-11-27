import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { addRoad, v } from '../../core/testing/scenarios';
import { compileNetwork } from '../graph/testing';
import { STEP_SECONDS } from './config';
import { Arrivals } from './ramp/testing';
import { Simulation } from './Simulation';
import { nodeAt } from './testing';

// 短进口道（docs/modules/lane-change.md"目标车道"）：示例城市走错车道的主要原因的小场景。3 车道主干路东行，x = −100 处南侧接一条支路（丁字路口），
// x = 0 处与次干路相交。丁字路口到十字路口之间的路段只有约 60 m，减去实线区只剩二三十米：从西端直行过丁字路口、
// 在十字路口左转的车，只看下一条有向路段时多半落在中间或最右车道，来不及换到左转车道。

function net(): RoadNetwork {
  const n = new RoadNetwork();
  addRoad(n, v(-600, 0), v(400, 0), { cs: 'arterial-3board-6' });
  addRoad(n, v(0, -300), v(0, 300));
  addRoad(n, v(-100, -200), v(-100, 0), { cs: 'local-2' });
  return n;
}

function run(seed: number) {
  const n = net();
  const { g } = compileNetwork(n);
  const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true }, seed);
  const west = nodeAt(n, v(-600, 0));
  const arrivals = new Arrivals(
    [
      { origin: west, dest: nodeAt(n, v(0, 300)), perHour: 500 },
      { origin: west, dest: nodeAt(n, v(400, 0)), perHour: 900 },
      { origin: nodeAt(n, v(-100, -200)), dest: nodeAt(n, v(400, 0)), perHour: 200 },
    ],
    seed + 100,
  );
  for (let k = 0; k < 6000; k++) {
    arrivals.step(sim, STEP_SECONDS);
    sim.step();
  }
  return { s: sim.stats(), inv: sim.invariants, added: arrivals.added.reduce((a, b) => a + b, 0) };
}

describe('短进口道：在上一个路口之前就按再下一个转向选车道', () => {
  // 改动前（5895e9a）种子 1：276 次出行走错车道 44 次；改动后 1 次
  it('直行过丁字路口、紧接着左转的车很少走错车道', () => {
    const r = run(1);
    console.log(`短进口道：出行 ${r.added}，完成 ${r.s.completedTrips}，走错车道 ${r.s.wrongLaneReroutes}，变道 ${r.s.laneChanges}（强制 ${r.s.mandatoryLaneChanges}）`);
    expect(r.s.wrongLaneReroutes).toBeLessThanOrEqual(r.added * 0.02);
    expect(r.s.antiOverlap).toBe(0);
    expect(r.inv).toMatchObject({ overlaps: 0, conflictOccupied: 0, negativeSpeed: 0, offRoute: 0 });
  });

  // 上游路口转弯驶入短进口道：x = −100 处北侧的支路南行左转进入东行主干路，约 60 m 后在十字路口右转。
  // 默认落点只有最左车道时右转车要在二三十米里跨两条车道（M5-P112 改动前种子 1：193 次出行走错车道 45 次；改动后 1 次；M5-P225 行人绿灯加起步时间改变配时后 4 次，阈值取 3%）。左转可以落到其余出口车道后，右转车直接落在最右车道
  it('上游左转驶入短进口道、紧接着右转的车很少走错车道', () => {
    const n = new RoadNetwork();
    addRoad(n, v(-600, 0), v(400, 0), { cs: 'arterial-3board-6' });
    addRoad(n, v(0, -300), v(0, 300));
    addRoad(n, v(-100, 200), v(-100, 0), { cs: 'local-2' });
    const { g } = compileNetwork(n);
    const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true }, 1);
    const stem = nodeAt(n, v(-100, 200));
    const arrivals = new Arrivals(
      [
        { origin: stem, dest: nodeAt(n, v(0, -300)), perHour: 300 },
        { origin: nodeAt(n, v(-600, 0)), dest: nodeAt(n, v(400, 0)), perHour: 900 },
      ],
      101,
    );
    for (let k = 0; k < 6000; k++) {
      arrivals.step(sim, STEP_SECONDS);
      sim.step();
    }
    const s = sim.stats();
    const added = arrivals.added.reduce((a, b) => a + b, 0);
    console.log(`上游左转后右转：出行 ${added}，完成 ${s.completedTrips}，走错车道 ${s.wrongLaneReroutes}`);
    expect(s.wrongLaneReroutes).toBeLessThanOrEqual(added * 0.03);
    expect(s.antiOverlap).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, negativeSpeed: 0, offRoute: 0 });
  });
});
