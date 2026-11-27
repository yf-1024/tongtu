import { describe, expect, it } from 'vitest';
import { planRemoveSegment } from '../../../core/network/operations';
import { compileNetwork } from '../../graph/testing';
import type { SimConfig } from '../config';
import { Simulation } from '../Simulation';
import { gridWithGateways } from '../testing';

/** 跑 minutes 分钟，记录每一条被生成的出行（时间、起点、终点），包括因排队满被丢弃的。 */
function runTrips(config: Partial<SimConfig>, seed: number, minutes: number, editAt = -1): { trips: string[]; sim: Simulation } {
  const { g, net } = gridWithGateways(5, 120, 100);
  const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 240, ...config }, seed);
  const trips: string[] = [];
  const queues = sim.engine.queues;
  const push = queues.push.bind(queues);
  queues.push = (origin, dest, type) => {
    trips.push(`${sim.time.toFixed(1)}:${origin}>${dest}`);
    push(origin, dest, type);
  };
  for (let k = 0; k < minutes * 600; k++) {
    if (k === editAt) {
      // 中途删一条路段换图：换图后出行序列沿用，不受车辆行为影响
      const rm = planRemoveSegment(net, net.segmentIds()[3]!);
      if (!rm.ok) throw new Error('删除失败');
      net.applyChangeset(rm.changeset, 'forward');
      sim.setGraph(compileNetwork(net).g);
      const q = sim.engine.queues;
      const p = q.push.bind(q);
      q.push = (origin, dest, type) => {
        trips.push(`${sim.time.toFixed(1)}:${origin}>${dest}`);
        p(origin, dest, type);
      };
    }
    sim.step();
  }
  return { trips, sim };
}

describe('出行生成与车辆行为解耦', () => {
  it('路网、流量、种子相同，车辆行为不同：出行的时间、起点、终点逐条相同', () => {
    const a = runTrips({}, 11, 4);
    // 车头时距和左转惩罚都改变放车时刻、路线和重新寻路次数，从而改变车辆序列被取用的次数
    const b = runTrips({ idmHeadway: 2.4, turnPenaltyLeft: 40 }, 11, 4);
    expect(a.trips.length).toBeGreaterThan(900);
    expect(b.trips).toEqual(a.trips);
    // 确认车辆行为确实不同，否则上面的相等没有意义
    expect(b.sim.stats().completedTrips).not.toBe(a.sim.stats().completedTrips);
    expect(Array.from(b.sim.engine.store.routeSeed.subarray(0, 50))).not.toEqual(Array.from(a.sim.engine.store.routeSeed.subarray(0, 50)));
    // 种子不同，出行序列不同
    expect(runTrips({}, 12, 4).trips).not.toEqual(a.trips);
  });

  it('中途换图后，出行的时间、起点、终点仍与车辆行为无关', () => {
    const a = runTrips({}, 11, 4, 1200);
    const b = runTrips({ idmHeadway: 2.4, turnPenaltyLeft: 40 }, 11, 4, 1200);
    expect(a.trips.length).toBeGreaterThan(900);
    expect(b.trips).toEqual(a.trips);
  });

  it('交通组成不同：出行的时间、起点、终点逐条相同（每次出行固定取 1 个随机数定车型）', () => {
    const a = runTrips({}, 11, 4);
    const b = runTrips({ vehicleMix: [0, 0, 1, 0] }, 11, 4);
    expect(a.trips.length).toBeGreaterThan(900);
    expect(b.trips).toEqual(a.trips);
    expect(b.sim.stats().completedTrips).not.toBe(a.sim.stats().completedTrips);
  });
});
