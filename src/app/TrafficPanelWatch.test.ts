import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../core/geometry/GeometryCache';
import { planGreenWave } from '../core/network/greenWave';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { planSetAutoSignalClass, planSetClassSpeedLimit } from '../core/network/trafficRules';
import { addRoad, v } from '../core/testing/scenarios';
import type { TrafficOverview } from '../sim/engine/junctionStats';
import { nodeAt } from '../sim/engine/testing';
import { type TrafficPanelInfo, TrafficPanelWatch, trafficRows } from './TrafficPanelWatch';
import type { TrafficSim } from './TrafficSim';

/** 两个十字路口：(0, 0) 和 (600, 0)。 */
function twoCrosses() {
  const net = new RoadNetwork();
  for (const cx of [0, 600]) {
    addRoad(net, v(cx - 300, 0), v(cx, 0));
    addRoad(net, v(cx, 0), v(cx + 300, 0));
    addRoad(net, v(cx, -300), v(cx, 0));
    addRoad(net, v(cx, 0), v(cx, 300));
  }
  return { net, geo: new GeometryCache(net), first: nodeAt(net, v(0, 0)), second: nodeAt(net, v(600, 0)) };
}

describe('交通管理路口清单', () => {
  it('全路网路口一行一个，带上平均等待和路口名，按等待从高到低，没有观测的排最后', () => {
    const { net, geo, first, second } = twoCrosses();
    const rows = trafficRows(net, geo, true, [{ node: first, delay: 30, queueLength: 0 }]);
    expect(rows.counts.total).toBe(2);
    expect(rows.counts.signal + rows.counts.signs + rows.counts.none).toBe(2);
    expect(rows.rows.map((r) => r.node)).toEqual([first, second]);
    expect(rows.rows[0]!.delay).toBe(30);
    expect(rows.rows[0]!.name).toMatch(/×/);
    expect(rows.rows[1]!.delay).toBeNull();

    const mixed = trafficRows(net, geo, true, [
      { node: first, delay: 5, queueLength: 0 },
      { node: second, delay: 40, queueLength: 0 },
    ]);
    expect(mixed.rows.map((r) => r.delay)).toEqual([40, 5]);
  });

  it('绿波列表带所在道路、方向、路口数和状态；批量规则带各等级限速和装灯门槛', () => {
    const { net, geo, first, second } = twoCrosses();
    const wave = planGreenWave(net, [first, second], 50);
    if (!wave.ok) throw new Error(wave.errors.join('；'));
    net.applyChangeset(wave.changeset, 'forward');
    const info = trafficRows(net, geo, true, []);
    expect(info.greenWaves).toHaveLength(1);
    expect(info.greenWaves[0]).toMatchObject({ state: 'ok', direction: '东向', count: 2, speedKmh: 50 });
    expect(net.segmentIds().map((id) => net.getSegment(id)!.name)).toContain(info.greenWaves[0]!.road);
    expect(info.rules.autoSignalClass).toBe('collector');

    const speed = planSetClassSpeedLimit(net, 'collector', 40);
    if (!speed.ok) throw new Error(speed.errors.join('；'));
    net.applyChangeset(speed.changeset, 'forward');
    const threshold = planSetAutoSignalClass(net, 'arterial');
    if (!threshold.ok) throw new Error(threshold.errors.join('；'));
    net.applyChangeset(threshold.changeset, 'forward');

    const after = trafficRows(net, geo, true, []);
    expect(after.rules.classSpeedsKmh.collector).toBe(40);
    expect(after.rules.autoSignalClass).toBe('arterial');
    // 绿波生成时把路口配时存成了显式方案，提高装灯门槛不影响它
    expect(after.greenWaves[0]!.state).toBe('ok');
  });
});

/** 用给的查询结果依次回应；路网是两个十字路口。 */
function watchWith(makeOverviews: (first: number) => (TrafficOverview | null)[]) {
  const calls: (number | null)[] = [];
  const pushed: TrafficPanelInfo[] = [];
  const { net, geo, first } = twoCrosses();
  const overviews = makeOverviews(first);
  const traffic = {
    inspectOverview(limit: number | null, callback: (overview: TrafficOverview | null) => void) {
      calls.push(limit);
      callback(overviews.shift() ?? null);
    },
  } as unknown as TrafficSim;
  const watch = new TrafficPanelWatch(
    traffic,
    () => ({ network: net, geometry: geo, revision: 1 }),
    () => true,
    (info) => pushed.push(info),
  );
  return { watch, calls, pushed, first };
}

describe('交通管理清单的查询节奏', () => {
  it('打开面板立刻查一次，之后每 2 秒查；关着不查', () => {
    const t = watchWith(() => [
      { speedRatio: 0.8, busiest: [] },
      { speedRatio: 0.8, busiest: [] },
    ]);
    t.watch.frame(false, 0);
    expect(t.calls).toHaveLength(0);
    t.watch.frame(true, 0);
    expect(t.calls).toEqual([null]);
    t.watch.frame(true, 1);
    expect(t.calls).toHaveLength(1);
    t.watch.frame(true, 1.1);
    expect(t.calls).toHaveLength(2);
    t.watch.frame(false, 5);
    expect(t.calls).toHaveLength(2);
  });

  it('查询回来把各路口平均等待拼进清单', () => {
    const t = watchWith((first) => [{ speedRatio: 0.8, busiest: [{ node: first, delay: 12, queueLength: 0 }] }]);
    t.watch.frame(true, 0);
    const rows = t.pushed.at(-1)!.rows;
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.node === t.first)!.delay).toBe(12);
  });

  it('换地图后丢掉上一张地图的等待，晚到的旧查询也不再推进来', () => {
    const a = twoCrosses();
    const b = twoCrosses();
    // 节点 id 会重复，才有把旧延误拼到新路口的风险
    expect(b.first).toBe(a.first);
    let world = { network: a.net, geometry: a.geo, revision: 1 };
    const callbacks: ((overview: TrafficOverview | null) => void)[] = [];
    const traffic = {
      inspectOverview(_limit: number | null, callback: (overview: TrafficOverview | null) => void) {
        callbacks.push(callback);
      },
    } as unknown as TrafficSim;
    const pushed: TrafficPanelInfo[] = [];
    const watch = new TrafficPanelWatch(traffic, () => world, () => true, (info) => pushed.push(info));

    watch.frame(true, 0);
    callbacks[0]!({ speedRatio: 0.8, busiest: [{ node: a.first, delay: 30, queueLength: 0 }] });
    expect(pushed.at(-1)!.rows.find((r) => r.node === a.first)!.delay).toBe(30);

    world = { network: b.net, geometry: b.geo, revision: 2 };
    watch.frame(true, 0.1);
    expect(pushed.at(-1)!.rows.find((r) => r.node === b.first)!.delay).toBeNull();

    // 换地图前发出的查询回来了，不能把上一张地图的 99 秒当成本图的等待
    const stale = pushed.length;
    callbacks[0]!({ speedRatio: 0.5, busiest: [{ node: a.first, delay: 99, queueLength: 0 }] });
    expect(pushed).toHaveLength(stale);
    expect(pushed.at(-1)!.rows.find((r) => r.node === b.first)!.delay).toBeNull();
  });
});
