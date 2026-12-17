import { describe, expect, it } from 'vitest';
import { MAX_STEPS_PER_REQUEST, SimClient } from './SimClient';
import { Simulation } from './engine/Simulation';
import { gridWithGateways } from './engine/testing';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { addRoad, v } from '../core/testing/scenarios';
import { compileNetwork } from './graph/testing';
import { EDGE_CONNECTION } from './graph/types';
import { SnapshotView } from './snapshot';
import type { VehicleInfo } from './engine/vehicleInfo';
import type { EdgeTraffic } from './engine/edgeStats';
import type { JunctionStats } from './engine/junctionStats';
import type { RoadUse } from './engine/roadUse';
import type { FromWorker, SimPort, ToWorker } from './worker/protocol';
import { createSimHost } from './worker/simHost';

// SimClient 与 Worker 消息处理（docs/modules/sim-engine.md"SimClient 与 Worker"），用在同一进程里运行模拟的替身代替 Worker。
// 消息先排队，调用 flush() 才送达，用来检查"上一次结果回来之前不发新请求"。
// clone 为 true 时按 postMessage 的转移语义传递（structuredClone + transfer），发送方的缓冲区随之失效。

class FakePort implements SimPort {
  onmessage: ((event: { readonly data: FromWorker }) => void) | null = null;
  readonly sent: ToWorker[] = [];
  private readonly toWorker: ToWorker[] = [];
  private readonly toMain: FromWorker[] = [];
  private readonly host = createSimHost((msg, transfer) => this.toMain.push(this.pass(msg, transfer)));

  constructor(private readonly clone: boolean) {}

  postMessage(message: ToWorker, transfer: Transferable[]): void {
    this.sent.push(message);
    this.toWorker.push(this.pass(message, transfer));
  }

  /** 把排队的消息送到 Worker，再把 Worker 的回复送回主线程。 */
  flush(): void {
    while (this.toWorker.length > 0) this.host(this.toWorker.shift()!);
    while (this.toMain.length > 0) this.onmessage!({ data: this.toMain.shift()! });
  }

  advances(): (ToWorker & { type: 'advance' })[] {
    return this.sent.filter((m): m is ToWorker & { type: 'advance' } => m.type === 'advance');
  }

  private pass<T>(msg: T, transfer: Transferable[]): T {
    return this.clone ? structuredClone(msg, { transfer: transfer as Transferable[] }) : msg;
  }
}

const grid = () => gridWithGateways(3, 150, 100).g;

describe('SimClient', () => {
  it('锁定、跳转后，改动之前发出的推进请求回来的快照不覆盖新状态（立即写存档读的是 clock）', () => {
    const port = new FakePort(true);
    const client = new SimClient(port);
    client.init(grid(), { demandPerMinute: 120 }, 3, { time: 7 * 3600, locked: false });
    client.setSpeed(1);
    client.tick(1);
    client.setClockLocked(true);
    client.setClockTime(9 * 3600);
    expect(client.clock).toEqual({ time: 9 * 3600, locked: true });
    // 在途的请求先于改动发出，它的快照还是旧时刻、没锁定
    port.flush();
    expect(client.latest()!.clock.locked).toBe(false);
    expect(client.clock).toEqual({ time: 9 * 3600, locked: true });
    client.tick(1);
    port.flush();
    expect(client.latest()!.clock).toEqual({ time: 9 * 3600, locked: true });
    expect(client.clock).toEqual({ time: 9 * 3600, locked: true });
  });

  it('上一次结果回来之前不发新的推进请求；期间的时间累计到下一次请求里', () => {
    const port = new FakePort(true);
    const client = new SimClient(port);
    client.init(grid(), { demandPerMinute: 120 }, 3);
    for (let k = 0; k < 5; k++) client.tick(1 / 60);
    expect(port.advances()).toHaveLength(1);
    port.flush();
    expect(client.latest()).not.toBeNull();
    for (let k = 0; k < 6; k++) client.tick(1 / 60);
    // 第一次 tick 发出请求，后 5 帧的时间留到下一次
    expect(port.advances()).toHaveLength(2);
    port.flush();
    client.tick(0);
    expect(port.advances()).toHaveLength(3);
    expect(port.advances()[2]!.seconds).toBeCloseTo(5 / 60, 9);
  });

  it('每次最多推进 40 步；setSpeed(0) 暂停；2、4、6 倍速推进的模拟时间正确', () => {
    const port = new FakePort(true);
    const client = new SimClient(port);
    client.init(grid(), { demandPerMinute: 120 }, 3);
    client.tick(10);
    port.flush();
    expect(port.advances()[0]!.maxSteps).toBe(MAX_STEPS_PER_REQUEST);
    expect(client.latest()!.time).toBeCloseTo(4, 9);

    client.setSpeed(0);
    for (let k = 0; k < 10; k++) {
      client.tick(0.5);
      port.flush();
    }
    expect(port.advances()).toHaveLength(1);
    expect(client.latest()!.time).toBeCloseTo(4, 9);

    client.setSpeed(2);
    client.tick(0.5);
    port.flush();
    expect(client.latest()!.time).toBeCloseTo(5, 9);
    client.setSpeed(4);
    client.tick(0.5);
    port.flush();
    expect(client.latest()!.time).toBeCloseTo(7, 9);
    client.setSpeed(6);
    client.tick(0.5);
    port.flush();
    expect(client.latest()!.time).toBeCloseTo(10, 9);
    client.setSpeed(1);
    for (let k = 0; k < 60; k++) {
      client.tick(1 / 60);
      port.flush();
    }
    expect(client.latest()!.time).toBeCloseTo(11, 9);
    expect(client.previous()!.time).toBeLessThan(client.latest()!.time);
  });

  it('快照缓冲区来回转移、不重复分配；结果与直接运行 Simulation 相同', () => {
    const port = new FakePort(false);
    // 初始缓冲区只放得下 16 辆车，检查放不下时换更大的缓冲区
    const client = new SimClient(port, 16);
    client.init(grid(), { demandPerMinute: 300 }, 8);
    client.setDemandRate(200);
    const buffers = new Set<ArrayBuffer>();
    for (let k = 0; k < 1500; k++) {
      client.tick(1 / 30);
      port.flush();
      buffers.add(client.latest()!.buffer);
    }
    const view = client.latest()!;
    expect(view.count).toBeGreaterThan(100);
    // 初始的三块，加上车辆变多后按 1.5 倍换的更大的缓冲区：从 16 辆到几百辆，每块最多换 8 次
    expect(buffers.size).toBeGreaterThan(3);
    expect(buffers.size).toBeLessThanOrEqual(3 + 3 * 8);

    // 同样的种子、需求和推进序列直接运行，快照相同（每步耗时除外）
    const sim = new Simulation(grid(), { demandPerMinute: 300 }, 8);
    sim.setDemandRate(200);
    for (const m of port.advances()) sim.advance(m.seconds, m.maxSteps);
    const buf = new ArrayBuffer(sim.snapshotBytes());
    sim.writeSnapshot(buf);
    const direct = new SnapshotView(buf);
    expect(direct.count).toBe(view.count);
    expect(direct.time).toBe(view.time);
    for (let i = 0; i < view.count; i++) {
      expect(view.id(i)).toBe(direct.id(i));
      expect(view.x(i)).toBe(direct.x(i));
      expect(view.heading(i)).toBe(direct.heading(i));
    }
    const { stepMs: _a, ...a } = view.stats();
    const { stepMs: _b, ...b } = direct.stats();
    expect(a).toEqual(b);
  });

  it('修改路网后即使暂停也取一次快照；Worker 出错时送回缓冲区，客户端可以继续', () => {
    const port = new FakePort(true);
    const client = new SimClient(port);
    client.tick(1);
    expect(port.sent).toHaveLength(0);
    client.init(grid(), { demandPerMinute: 300 }, 1);
    client.tick(5);
    port.flush();
    client.setSpeed(0);
    const before = client.latest()!.count;
    expect(before).toBeGreaterThan(0);
    client.updateGraph(gridWithGateways(2, 150, 100).g);
    client.tick(1 / 60);
    port.flush();
    expect(port.advances()).toHaveLength(2);
    expect(port.advances()[1]!.seconds).toBe(0);
    expect(client.latest()!.count).toBeLessThan(before);

    // 推进时出错：给还没有初始化的模拟发推进请求
    const port2 = new FakePort(true);
    const c2 = new SimClient(port2);
    (c2 as unknown as { initialized: boolean }).initialized = true;
    c2.tick(1);
    port2.flush();
    expect(c2.lastError).toContain('没有初始化');
    c2.tick(1);
    expect(port2.advances()).toHaveLength(2);
  });

  it('时间相同的快照只替换 latest，previous 保留更早的时间', () => {
    const port = new FakePort(true);
    const client = new SimClient(port);
    client.init(grid(), { demandPerMinute: 120 }, 3);
    client.tick(0.2);
    port.flush();
    const t1 = client.latest()!.time;
    expect(client.previous()).toBeNull();
    client.tick(0.1);
    port.flush();
    const t2 = client.latest()!.time;
    expect(t2).toBeGreaterThan(t1);
    expect(client.previous()!.time).toBe(t1);
    // 1× 每帧约 0.017 s：不足一步，模拟时间不变，previous 不动
    for (let k = 0; k < 3; k++) {
      client.tick(1 / 60);
      port.flush();
      expect(client.latest()!.time).toBe(t2);
      expect(client.previous()!.time).toBe(t1);
    }
  });

  it('暂停时修改路网后取回的快照替换 latest，previous 不变；缓冲区仍是三块', () => {
    const port = new FakePort(false);
    const client = new SimClient(port);
    client.init(grid(), { demandPerMinute: 300 }, 1);
    const buffers = new Set<ArrayBuffer>();
    for (let k = 0; k < 50; k++) {
      client.tick(0.1);
      port.flush();
      buffers.add(client.latest()!.buffer);
    }
    client.setSpeed(0);
    const prevTime = client.previous()!.time;
    const before = client.latest()!;
    const beforeTime = before.time;
    const beforeCount = before.count;
    expect(beforeCount).toBeGreaterThan(0);
    client.updateGraph(gridWithGateways(2, 150, 100).g);
    client.tick(1 / 60);
    port.flush();
    const after = client.latest()!;
    expect(after.time).toBe(beforeTime);
    expect(after.count).toBeLessThan(beforeCount);
    expect(client.previous()!.time).toBe(prevTime);
    buffers.add(after.buffer);
    expect(buffers.size).toBe(3);
  });

  it('inspect：回调按请求的顺序调用，结果与 Simulation.vehicleInfo 相同；出错时收到 null', () => {
    const port = new FakePort(true);
    const client = new SimClient(port);
    client.init(grid(), { demandPerMinute: 300 }, 2);
    client.tick(10);
    port.flush();
    const snap = client.latest()!;
    expect(snap.count).toBeGreaterThan(2);
    const ids = [snap.id(0), 999999, snap.id(1)];
    const got: [number, VehicleInfo | null][] = [];
    for (const id of ids) client.inspect(id, (info) => got.push([id, info]));
    port.flush();
    expect(got.map(([id]) => id)).toEqual(ids);
    expect(got[0]![1]!.id).toBe(ids[0]);
    expect(got[1]![1]).toBeNull();
    expect(got[2]![1]!.id).toBe(ids[2]);
    expect(got[0]![1]!.route.length).toBeGreaterThan(0);

    const direct = new Simulation(grid(), { demandPerMinute: 300 }, 2);
    direct.advance(4, MAX_STEPS_PER_REQUEST);
    expect(got[0]![1]).toEqual(direct.vehicleInfo(ids[0]!));

    // 出错：初始化之前的查询出错，之后的查询照常按顺序回来
    const port2 = new FakePort(true);
    const c2 = new SimClient(port2);
    const order: string[] = [];
    c2.inspect(ids[0]!, (info) => order.push(`a:${info === null}`));
    c2.init(grid(), { demandPerMinute: 300 }, 2);
    c2.tick(10);
    c2.inspect(ids[0]!, (info) => order.push(`b:${info === null}`));
    c2.inspect(999999, (info) => order.push(`c:${info === null}`));
    port2.flush();
    expect(order).toEqual(['a:true', 'b:false', 'c:true']);
    expect(c2.lastError).toContain('没有初始化');
  });

  it('inspectEdgeTraffic：转移回来的车速比和流量覆盖全部机动车边；有车的边有车速比，没车的边为 NaN', () => {
    const port = new FakePort(true);
    const client = new SimClient(port);
    const g = grid();
    const motor = g.bikeEdgeStart;
    client.init(g, { demandPerMinute: 300 }, 2);
    client.tick(10);
    port.flush();
    let got: EdgeTraffic | null = null;
    client.inspectEdgeTraffic((t) => (got = t));
    port.flush();
    const t = got! as EdgeTraffic;
    expect(t.speedRatio.length).toBe(motor);
    expect(t.flow.length).toBe(motor);
    const ratios = Array.from(t.speedRatio);
    expect(ratios.some((r) => Number.isNaN(r))).toBe(true);
    expect(ratios.some((r) => r > 0 && r <= 2)).toBe(true);
  });

  it('inspectRoadUse、inspectJunction：结果按请求顺序回到回调，路口统计覆盖所有进口', () => {
    const port = new FakePort(true);
    const client = new SimClient(port);
    const g = grid();
    // 图转移给 Worker 后不能再读
    const connection = Array.from(g.edgeKind).findIndex((k, e) => k === EDGE_CONNECTION && e < g.bikeEdgeStart);
    const node = g.edgeFromNode[connection]!;
    const segment = g.edgeSegment[connection]!;
    client.init(g, { demandPerMinute: 300 }, 2);
    client.tick(10);
    port.flush();
    let use: RoadUse | null = null;
    let stats: JunctionStats | null = null;
    client.inspectRoadUse(segment, (u) => (use = u));
    client.inspectJunction(node, (s) => (stats = s));
    port.flush();
    expect((use as RoadUse | null)?.segment).toBe(segment);
    const s = stats as JunctionStats | null;
    expect(s?.node).toBe(node);
    expect(s!.approaches.length).toBeGreaterThan(0);
  });

  it('updateGraph 把切分记录传给 Worker：切分的路段上的车保留', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(500, 0));
    const port = new FakePort(true);
    const client = new SimClient(port);
    client.init(compileNetwork(net).g, { demandPerMinute: 40 }, 1);
    for (let k = 0; k < 15; k++) {
      client.tick(4);
      port.flush();
    }
    const before = client.latest()!.count;
    expect(before).toBeGreaterThan(15);
    const r = addRoad(net, v(250, 0), v(250, 150));
    client.updateGraph(compileNetwork(net).g, r.changeset.splits!.map((x) => ({ ...x, merge: false })));
    client.tick(0);
    port.flush();
    const s = client.latest()!.stats();
    // 只移除车头落在新路口范围（沿路约 34 m，4 条车道）里的车；不传切分记录时整条路上的车都会被移除
    expect(s.editRemovedVehicles).toBeLessThanOrEqual(6);
    expect(client.latest()!.count).toBe(before - s.editRemovedVehicles);
  });
});
