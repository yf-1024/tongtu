import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { addRoad, v } from '../core/testing/scenarios';
import type { TrafficOverview } from '../sim/engine/junctionStats';
import { nodeAt } from '../sim/engine/testing';
import { junctionName } from '../api/labels';
import { type OverviewInfo, OverviewWatch, busiestRows } from './overviewWatch';
import type { TrafficSim } from './TrafficSim';

describe('概览页最堵路口', () => {
  it('路口名写进口里等级最高的两条路', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(0, 0));
    addRoad(net, v(0, 0), v(300, 0));
    addRoad(net, v(0, -300), v(0, 0));
    expect(junctionName(net, nodeAt(net, v(0, 0)))).toMatch(/^.+ × .+$/);
    expect(junctionName(net, nodeAt(net, v(300, 0)))).toMatch(/路口$/);
  });

  it('延误不超过 20 秒/车（未到轻度拥堵）的不列，路口已被删掉的不列', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(0, 0));
    addRoad(net, v(0, 0), v(300, 0));
    addRoad(net, v(0, -300), v(0, 0));
    const node = nodeAt(net, v(0, 0));
    const rows = busiestRows(
      [
        { node, delay: 25, queueLength: 40 },
        { node, delay: 20, queueLength: 0 },
        { node: 99999, delay: 100, queueLength: 0 },
      ],
      net,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.delay).toBe(25);
    expect(rows[0]!.level).toBe('light');
  });
});

/** 用给的查询结果依次回应，返回 watch 和记录；车辆数固定。 */
function watchWith(overviews: (TrafficOverview | null)[], vehicles: number) {
  const calls: (TrafficOverview | null)[] = [];
  const pushed: (OverviewInfo | null)[] = [];
  const traffic = {
    inspectOverview(_limit: number, callback: (overview: TrafficOverview | null) => void) {
      const overview = overviews.shift() ?? null;
      calls.push(overview);
      callback(overview);
    },
  } as unknown as TrafficSim;
  const watch = new OverviewWatch(
    traffic,
    () => new RoadNetwork(),
    () => ({ simTime: calls.length, averageSpeedKmh: 50, averageTripTime: 0, vehicles }),
    (overview) => pushed.push(overview),
  );
  return { watch, calls, pushed };
}

describe('概览数据的查询节奏', () => {
  it('有车但还没有车速比时 2 秒后重查，不等关着概览页时的 10 秒', () => {
    const t = watchWith([{ speedRatio: null, busiest: [] }, { speedRatio: 0.8, busiest: [] }], 5);
    t.watch.frame(false, 0);
    expect(t.calls).toHaveLength(1);
    t.watch.frame(false, 2.1);
    expect(t.calls).toHaveLength(2);
    expect(t.pushed.at(-1)?.speedRatio).toBe(0.8);
  });

  it('打开概览页时马上查一次，不等关着时的定时', () => {
    const t = watchWith([{ speedRatio: null, busiest: [] }, { speedRatio: null, busiest: [] }, { speedRatio: 0.6, busiest: [] }], 0);
    t.watch.frame(false, 0);
    t.watch.frame(false, 1);
    expect(t.calls).toHaveLength(1);
    t.watch.frame(true, 0.1);
    expect(t.calls).toHaveLength(2);
  });
});
