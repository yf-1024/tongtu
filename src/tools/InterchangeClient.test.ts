import { describe, expect, it } from 'vitest';
import { createPlanHost } from '../core/network/interchangeJob';
import { type Crossing, type InterchangeForm, type InterchangeTier, TemplateRun, findCrossing, planInterchange } from '../core/network/interchangeTemplate';
import { networkBase } from '../core/network/planBase';
import { plannedPreviewGeometry } from '../core/network/rampSite';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { addDualRoad, addRoad, v } from '../core/testing/scenarios';
import { InterchangeClient, type PlanPort, type PlanProgress } from './InterchangeClient';

const CROSS = 'arterial-3board-6-barrier';

/** 消息经结构化克隆在主线程和处理器之间传递，与真 Worker 一样会暴露不可克隆的内容。 */
function loopback(): PlanPort {
  const port: PlanPort = {
    onmessage: null,
    postMessage: (m) => host(structuredClone(m)),
  };
  const host = createPlanHost(
    (m) => {
      const copy = structuredClone(m);
      setTimeout(() => port.onmessage?.({ data: copy }), 0);
    },
    () => new Promise((r) => setTimeout(r, 0)),
  );
  return port;
}

function scene(form: InterchangeForm, extra?: (net: RoadNetwork) => void): RoadNetwork {
  const net = new RoadNetwork();
  addDualRoad(net, v(-2000, 0), v(2000, 0), { cs: 'expressway-1way-3', z0: 9, z1: 9 });
  if (form === 'cloverleaf') addDualRoad(net, v(0, -2000), v(0, 2000), { cs: 'expressway-1way-3' });
  else addRoad(net, v(0, -800), v(0, 800), { cs: CROSS });
  extra?.(net);
  return net;
}

function crossingOf(net: RoadNetwork): Crossing {
  const c = findCrossing(networkBase(net), v(5, 5));
  if (c === null || typeof c === 'string') throw new Error(`没有立体交叉：${c}`);
  return c;
}

function finished(client: InterchangeClient): Promise<PlanProgress> {
  return new Promise((resolve) => {
    client.onUpdate = () => {
      const p = client.progress;
      if (client.error) throw new Error(client.error);
      if (p?.result) resolve(p);
    };
  });
}

const CASES: { name: string; form: InterchangeForm; tier: InterchangeTier; net: () => RoadNetwork }[] = [
  { name: '菱形', form: 'diamond', tier: 'standard', net: () => scene('diamond') },
  { name: '单点菱形', form: 'spui', tier: 'standard', net: () => scene('spui') },
  { name: '部分苜蓿叶紧凑档', form: 'parclo', tier: 'compact', net: () => scene('parclo') },
  { name: '紧凑苜蓿叶', form: 'cloverleaf', tier: 'standard', net: () => scene('cloverleaf') },
  // 占地外有道路：走两遍规划
  { name: '菱形，周边有道路', form: 'diamond', tier: 'standard', net: () => scene('diamond', (n) => addRoad(n, v(600, 600), v(800, 600), { cs: 'local-2' })) },
  // 占地内有道路：挡路失败
  { name: '菱形，挡路', form: 'diamond', tier: 'standard', net: () => scene('diamond', (n) => addRoad(n, v(-300, 100), v(300, 100), { cs: 'local-2' })) },
];

describe('立交规划在 Worker 处理器里跑', () => {
  for (const c of CASES) {
    it(`${c.name}：结果与直接规划逐项相同，有几何`, async () => {
      const net = c.net();
      const crossing = crossingOf(net);
      const client = new InterchangeClient(loopback());
      const done = finished(client);
      client.start(net, 1, crossing, c.form, c.tier);
      const p = await done;
      const expected = planInterchange(networkBase(net), crossing, c.form, c.tier);
      expect(p.result).toEqual(expected);
      expect(expected.ok).toBe(c.name !== '菱形，挡路');
      if (expected.ok) {
        expect(p.done).toBe(p.total);
        expect(p.segments.length).toBeGreaterThan(0);
      }
    });
  }

  it('每步预览几何与同步规划逐步叠加后的相同，没变的几何对象不重发', async () => {
    const net = scene('diamond');
    const crossing = crossingOf(net);
    const client = new InterchangeClient(loopback());
    const seen: PlanProgress[] = [];
    const done = finished(client);
    const inner = client.onUpdate!;
    client.onUpdate = () => {
      if (client.progress) seen.push(client.progress);
      inner();
    };
    client.start(net, 1, crossing, 'diamond', 'standard');
    await done;
    const run = new TemplateRun(networkBase(net), crossing, 'diamond', 'standard');
    let i = 0;
    while (!run.finished) {
      run.step();
      i++;
      const want = plannedPreviewGeometry(run.view, run.changeset!);
      const got = seen[i]!;
      expect(got.segments).toEqual(want.segments);
      expect(got.junctions).toEqual(want.junctions);
    }
    // 相邻两步没变的路段沿用同一个对象
    const reused = seen[seen.length - 1]!.segments.filter((s) => seen[seen.length - 2]!.segments.includes(s));
    expect(reused.length).toBeGreaterThan(0);
  });

  it('两遍规划（周边有道路）：每步还原的几何与同步规划逐步叠加的相同', async () => {
    const net = scene('diamond', (n) => addRoad(n, v(600, 600), v(800, 600), { cs: 'local-2' }));
    const crossing = crossingOf(net);
    const client = new InterchangeClient(loopback());
    const seen: PlanProgress[] = [];
    const done = new Promise<void>((resolve) => {
      client.onUpdate = () => {
        seen.push(client.progress!);
        if (client.progress!.result) resolve();
      };
    });
    client.start(net, 1, crossing, 'diamond', 'standard');
    await done;
    const run = new TemplateRun(networkBase(net), crossing, 'diamond', 'standard');
    let i = 0;
    while (!run.finished) {
      run.step();
      i++;
      // 第一遍走完换到第二遍的那一步，新的规划还没有变更集，预览为空
      const want = run.changeset ? plannedPreviewGeometry(run.view, run.changeset) : { segments: [], junctions: [] };
      expect(seen[i]!.segments).toEqual(want.segments);
      expect(seen[i]!.junctions).toEqual(want.junctions);
    }
  });

  it('新任务打断旧任务：旧任务的消息被丢弃，Worker 不再为它发消息；路网版本没变时不重发路网', async () => {
    const net = scene('diamond');
    const crossing = crossingOf(net);
    const sent: { type: string; network?: unknown }[] = [];
    const fromHost: { job: number }[] = [];
    const port: PlanPort = { onmessage: null, postMessage: (m) => host(structuredClone(m)) };
    const host = createPlanHost(
      (m) => {
        fromHost.push(m);
        const copy = structuredClone(m);
        setTimeout(() => port.onmessage?.({ data: copy }), 0);
      },
      () => new Promise((r) => setTimeout(r, 0)),
    );
    const post = port.postMessage;
    port.postMessage = (m) => {
      sent.push(m);
      post(m);
    };
    const client = new InterchangeClient(port);
    client.start(net, 1, crossing, 'cloverleaf', 'standard');
    await new Promise((r) => setTimeout(r, 30));
    const doneBefore = fromHost.filter((m) => m.job === 1).length;
    const done = finished(client);
    client.start(net, 1, crossing, 'diamond', 'standard');
    const p = await done;
    expect(p.result).toEqual(planInterchange(networkBase(net), crossing, 'diamond', 'standard'));
    // 旧任务最多再发出打断前已排队的一条
    expect(fromHost.filter((m) => m.job === 1).length).toBeLessThanOrEqual(doneBefore + 1);
    expect(sent[0]!.network).toBeDefined();
    expect(sent[1]!.network).toBeUndefined();
    // 过期任务号的消息被丢弃
    const before = client.progress;
    port.onmessage!({ data: { type: 'progress', job: 1, done: 0, total: 0, segmentIds: [], junctionIds: [], segments: [], junctions: [], result: null } });
    expect(client.progress).toBe(before);
  });
});
