import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { addRoad, v } from '../../../core/testing/scenarios';
import { compileNetwork, compileScenario } from '../../graph/testing';
import { Random } from '../random';
import { buildRouteGraph } from '../routing/routeGraph';
import { Simulation } from '../Simulation';
import { checkInvariants, newReport } from '../testing';
import { DEMAND_UNREACHABLE, DemandGenerator, TripQueues } from './demand';
import { findGateways } from './gateways';

describe('出入口', () => {
  it('T 形路口：三个断头端点；主干路端点各 3 条驶出车道，支路端点 1 条', () => {
    const { g } = compileScenario('tee');
    const gw = findGateways(g, buildRouteGraph(g));
    expect(gw.count).toBe(3);
    const lanes = Array.from({ length: gw.count }, (_, i) => gw.outLaneStart[i + 1]! - gw.outLaneStart[i]!).sort();
    expect(lanes).toEqual([1, 3, 3]);
    for (let i = 0; i < gw.count; i++) {
      expect(gw.outDs[i]).toBeGreaterThanOrEqual(0);
      expect(gw.inDs[i]).toBeGreaterThanOrEqual(0);
    }
  });

  it('出入口少于 2 个时不生成车辆，统计里写明原因', () => {
    // 一个三角形的环，加一条断头支路：只有支路末端一个出入口
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0));
    addRoad(net, v(200, 0), v(100, 150));
    addRoad(net, v(100, 150), v(0, 0));
    addRoad(net, v(100, 150), v(100, 400));
    const { g } = compileNetwork(net);
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false }, 1);
    for (let k = 0; k < 600; k++) sim.step();
    const s = sim.stats();
    expect(s.gateways).toBe(1);
    expect(s.demandDisabledReason).toContain('出入口');
    expect(s.vehicles).toBe(0);
    expect(s.queued).toBe(0);
  });
});

/** 注册一个单行两车道的横断面 test-oneway。 */
function registerOneway(net: RoadNetwork): void {
  const lane = { kind: 'lane', direction: 'forward', use: 'car', width: 3.5 } as const;
  net.registerCrossSection({
    id: 'test-oneway',
    name: '测试',
    roadClass: 'collector',
    speedLimitKmh: 60,
    elements: [{ kind: 'sidewalk', width: 3 }, lane, lane, { kind: 'sidewalk', width: 6 }],
  });
}

describe('终点只在能到达的出入口里选', () => {
  it('立体交叉（两条互不连通的路）：终点总是同一条路的另一端，没有无法到达的出行', () => {
    const { g } = compileScenario('overpass');
    const rg = buildRouteGraph(g);
    const gw = findGateways(g, rg);
    expect(gw.count).toBe(4);
    for (let i = 0; i < gw.count; i++) {
      const reach = Array.from(gw.reach.subarray(gw.reachStart[i]!, gw.reachStart[i + 1]!));
      expect(reach.length).toBe(1);
      // 能到达的出入口与起点在同一条路段上
      const segOf = (ds: number) => rg.dsSegment[ds];
      expect(segOf(gw.inDs[reach[0]!]!)).toBe(segOf(gw.outDs[i]!));
    }
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 60 }, 3);
    for (let k = 0; k < 3000; k++) sim.step();
    const s = sim.stats();
    expect(s.completedTrips).toBeGreaterThan(100);
    expect(s.unroutable).toBe(0);
    expect(s.demandDisabledReason).toBeNull();
  });

  it('出入口之间都不连通时不生成车辆，统计里写明原因', () => {
    // 单行道驶进一个环（只有起点），另一个环驶出一条单行道（只有终点）
    const net = new RoadNetwork();
    const oneway = { cs: 'test-oneway' };
    registerOneway(net);
    for (const x0 of [0, 1000]) {
      addRoad(net, v(x0, 0), v(x0 + 200, 0));
      addRoad(net, v(x0 + 200, 0), v(x0 + 100, 150));
      addRoad(net, v(x0 + 100, 150), v(x0, 0));
    }
    addRoad(net, v(100, -300), v(100, 0), oneway);
    addRoad(net, v(1100, 0), v(1100, -300), oneway);
    const { g } = compileNetwork(net);
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 60 }, 1);
    for (let k = 0; k < 600; k++) sim.step();
    const s = sim.stats();
    expect(s.gateways).toBe(2);
    expect(sim.engine.demand.disabledCode).toBe(DEMAND_UNREACHABLE);
    expect(s.demandDisabledReason).toContain('无法互通');
    expect(s.queued + s.vehicles + s.unroutable).toBe(0);
  });
});

describe('出行生成', () => {
  it('总出行率按驶出车道数分配，终点在其他出入口中均匀选取', () => {
    const { g } = compileScenario('tee');
    const gw = findGateways(g, buildRouteGraph(g));
    const gen = new DemandGenerator(gw, new Random(8));
    const queues = new TripQueues(gw.count, 100000);
    gen.setRate(60, 0);
    gen.generate(60 * 200, queues);
    // 200 分钟、每分钟 60 次：约 12000 次
    expect(queues.total).toBeGreaterThan(11500);
    expect(queues.total).toBeLessThan(12500);
    const total = queues.total;
    const destCount = new Map<string, number>();
    for (let i = 0; i < gw.count; i++) {
      const lanes = gw.outLaneStart[i + 1]! - gw.outLaneStart[i]!;
      expect(queues.length[i]! / total).toBeCloseTo(lanes / 7, 1);
      while (queues.length[i]! > 0) {
        const d = queues.peek(i);
        expect(d).not.toBe(i);
        const key = `${i}>${d}`;
        destCount.set(key, (destCount.get(key) ?? 0) + 1);
        queues.pop(i);
      }
      // 两个终点各占一半
      const counts = [...destCount].filter(([k]) => k.startsWith(`${i}>`)).map(([, n]) => n);
      expect(counts.length).toBe(2);
      expect(Math.abs(counts[0]! - counts[1]!) / (counts[0]! + counts[1]!)).toBeLessThan(0.06);
    }
  });

  it('排队已满时丢弃并计数', () => {
    const q = new TripQueues(2, 3);
    for (let k = 0; k < 5; k++) q.push(0, 1);
    expect(q.length[0]).toBe(3);
    expect(q.dropped).toBe(2);
    q.pop(0);
    q.push(0, 1);
    expect(q.length[0]).toBe(3);
    expect(q.total).toBe(3);
  });

  it('十字路口按默认出行率运行：出入口空间不足时排队，车辆陆续到达', () => {
    const { g } = compileScenario('cross');
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 120 }, 2);
    const report = newReport();
    for (let k = 0; k < 3000; k++) {
      sim.step();
      checkInvariants(sim, report);
    }
    const s = sim.stats();
    expect(s.gateways).toBe(4);
    // 路口让行之后十字路口的通过能力约为每分钟 50 次出行，低于这里的出行率，出入口持续排队
    expect(s.completedTrips).toBeGreaterThan(200);
    expect(s.queued).toBeGreaterThan(100);
    expect(s.antiOverlap).toBe(0);
    expect(report.overlaps).toBe(0);
    expect(report.conflictOccupied).toBe(0);
    expect(report.negativeSpeed).toBe(0);
    expect(report.overSpeed).toBe(0);
    expect(report.offRoute).toBe(0);
    console.log(`十字路口每分钟 120 次出行运行 300 s：${JSON.stringify(s)}`);
  });
});
