import { describe, expect, it } from 'vitest';
import { UndoStack } from '../commands/UndoStack';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { buildJunctionGeometry } from '../geometry/junction';
import { signalTemplate } from '../geometry/junctionControl';
import { fixedTimeState } from '../geometry/signalState';
import { addRoad, buildScenario, v } from '../testing/scenarios';
import { type ControlEditResult, planSetJunctionControl } from './controlOperations';
import { greenWaveCorridor, greenWaveStatus, phaseGreenStart, planGreenWave, planRemoveGreenWave } from './greenWave';
import { RoadNetwork } from './RoadNetwork';
import { SIGNAL_ALL_RED, SIGNAL_YELLOW, cycleLength } from './signals';
import type { NodeId, SignalPlan } from './types';
import { validateNetwork } from './validate';

function ok<T>(r: T): Extract<T, { ok: true }> {
  const r0 = r as { ok: boolean; errors?: readonly string[] };
  if (!r0.ok) throw new Error((r0.errors ?? []).join('；'));
  return r as Extract<T, { ok: true }>;
}

function errorsOf(r: ControlEditResult): string {
  expect(r.ok).toBe(false);
  return r.ok ? '' : r.errors.join('；');
}

function apply(net: RoadNetwork, r: ControlEditResult): void {
  net.applyChangeset(ok(r).changeset, 'forward');
}

/** corridor 场景的 5 个路口，自西向东。 */
function corridor(): { net: RoadNetwork; ids: NodeId[] } {
  const net = buildScenario('corridor');
  const ids = net
    .nodeIds()
    .filter((id) => net.getNode(id)!.segments.length >= 3)
    .sort((a, b) => net.getNode(a)!.position.x - net.getNode(b)!.position.x);
  return { net, ids };
}

const planOf = (net: RoadNetwork, id: NodeId): SignalPlan => {
  const c = net.getNode(id)!.control;
  if (c?.kind !== 'signal' || !c.plan) throw new Error(`节点 ${id} 没有存信号方案`);
  return c.plan;
};

/** 协调方向直行在每个路口的绿灯开始时刻，正好按 沿线距离 / 车速 依次推后（相位差取整到 1 s）。 */
function checkWave(net: RoadNetwork, ids: NodeId[], speedKmh: number): void {
  const c = greenWaveCorridor(net, ids);
  if (typeof c === 'string') throw new Error(c);
  const plans = ids.map((id) => planOf(net, id));
  const k = plans.map((p, i) => p.phases.findIndex((ph) => ph.movements.some((m) => m.from === c.stops[i]!.movement.from && m.to === c.stops[i]!.movement.to)));
  const t0 = plans[0]!.offset + phaseGreenStart(plans[0]!, k[0]!);
  for (let i = 0; i < ids.length; i++) {
    const arrive = t0 + c.stops[i]!.distance / (speedKmh / 3.6);
    // 到达时刻之后 0.6 s：取整误差不超过 0.5 s，所以一定在这个相位的绿灯开头 1.1 s 以内
    const st = fixedTimeState(plans[i]!, arrive + 0.6);
    expect(st.phase).toBe(k[i]);
    expect(st.stage).toBe('green');
    expect(st.elapsed).toBeGreaterThanOrEqual(0.1 - 1e-9);
    expect(st.elapsed).toBeLessThanOrEqual(1.1 + 1e-9);
  }
}

describe('planGreenWave', () => {
  it('corridor 自西向东：自动配时转为定时方案，相位差按沿线距离 / 车速对齐；撤销重做逐字相同', () => {
    const { net, ids } = corridor();
    const c = greenWaveCorridor(net, ids);
    if (typeof c === 'string') throw new Error(c);
    expect(c.stops.map((s) => s.distance)).toEqual([0, 250, 500, 750, 1000].map((d) => expect.closeTo(d, 6)));

    const r = planGreenWave(net, ids, 50);
    const stack = new UndoStack(net);
    const before = JSON.stringify(net.contentJSON());
    stack.execute('绿波', ok(r).changeset);
    const after = JSON.stringify(net.contentJSON());
    checkWave(net, ids, 50);
    expect(planOf(net, ids[0]!).offset).toBe(0);
    for (const id of ids) {
      expect(Number.isInteger(planOf(net, id).offset)).toBe(true);
      expect(buildJunctionGeometry(net, id)!.control).toMatchObject({ kind: 'signal', auto: false, autoPlan: false });
    }
    stack.undo();
    expect(JSON.stringify(net.contentJSON())).toBe(before);
    stack.redo();
    expect(JSON.stringify(net.contentJSON())).toBe(after);
    expect(validateNetwork(net)).toEqual([]);
    expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
  });

  it('自东向西也可以；再生成一次相同的绿波是空变更集', () => {
    const { net, ids } = corridor();
    const back = [...ids].reverse();
    apply(net, planGreenWave(net, back, 40));
    checkWave(net, back, 40);
    expect(ok(planGreenWave(net, back, 40)).changeset.nodes.modified).toEqual([]);
  });

  it('公共周期取最长的周期，其余路口按比例拉长绿灯（取整到 1 s，余数给最长的相位）；感应控制转为定时', () => {
    const { net, ids } = corridor();
    const j2 = buildJunctionGeometry(net, ids[2]!)!;
    const four = signalTemplate('fourPhase', j2)!;
    apply(net, planSetJunctionControl(net, ids[2]!, { kind: 'signal', plan: four }));
    const autoOf = (id: NodeId) => (buildJunctionGeometry(net, id)!.control as { plan: SignalPlan }).plan;
    const auto = autoOf(ids[0]!);
    const a1 = autoOf(ids[1]!);
    const actuated: SignalPlan = { ...a1, actuated: true, phases: a1.phases.map((p) => ({ ...p, green: p.green + 3, minGreen: 8 })) };
    apply(net, planSetJunctionControl(net, ids[1]!, { kind: 'signal', plan: actuated }));
    const C = cycleLength(four);
    expect(C).toBeGreaterThan(cycleLength(actuated));

    apply(net, planGreenWave(net, ids, 50));
    checkWave(net, ids, 50);
    for (const id of ids) expect(cycleLength(planOf(net, id))).toBe(C);
    // 四相位路口不变（只改相位差）
    expect(planOf(net, ids[2]!).phases).toEqual(four.phases);
    // 两相位路口：绿灯总和 = 公共周期 − 每相位 5 s，按比例取整，余数在最长的相位（相同时第一个）
    const target = C - 2 * (SIGNAL_YELLOW + SIGNAL_ALL_RED);
    const stretched = planOf(net, ids[0]!).phases.map((p) => p.green);
    const floor = auto.phases.map((p) => Math.floor((p.green * target) / auto.phases.reduce((s, x) => s + x.green, 0)));
    const longest = auto.phases.reduce((best, p, i) => (p.green > auto.phases[best]!.green ? i : best), 0);
    const others = (xs: readonly number[]) => xs.filter((_, i) => i !== longest);
    expect(others(stretched)).toEqual(others(floor));
    expect(stretched[longest]).toBe(target - others(floor).reduce((s, g) => s + g, 0));
    // 感应控制转为定时，最短绿灯留着
    const p1 = planOf(net, ids[1]!);
    expect(p1.actuated).toBeUndefined();
    expect(p1.phases.every((p) => p.minGreen === 8 && Number.isInteger(p.green))).toBe(true);
    expect(validateNetwork(net)).toEqual([]);
  });

  it('只隔着道路延续节点的两个路口相邻，沿线距离是中间路段长度之和', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(200, 0));
    addRoad(net, v(-200, 300), v(200, 300));
    addRoad(net, v(0, -150), v(0, 150));
    addRoad(net, v(0, 150), v(20, 450));
    const at = (x: number, y: number) => net.nodeIds().find((id) => Math.hypot(net.getNode(id)!.position.x - x, net.getNode(id)!.position.y - y) < 0.5)!;
    const a = at(0, 0);
    const b = at(10, 300);
    const mid = at(0, 150);
    expect(net.getNode(mid)!.segments.length).toBe(2);
    const c = greenWaveCorridor(net, [a, b]);
    if (typeof c === 'string') throw new Error(c);
    const len = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.hypot(p.x - q.x, p.y - q.y);
    expect(c.stops[1]!.distance).toBeCloseTo(150 + len(v(0, 150), v(10, 300)), 3);
    apply(net, planGreenWave(net, [a, b], 50));
    checkWave(net, [a, b], 50);
  });

  it('拒绝：不到 2 个、重复、不是信号路口、不相邻、方向上没有直行、车速超出范围', () => {
    const { net, ids } = corridor();
    expect(errorsOf(planGreenWave(net, [ids[0]!], 50))).toBe('绿波至少要选 2 个相邻的信号路口');
    expect(errorsOf(planGreenWave(net, [ids[0]!, ids[1]!, ids[0]!], 50))).toBe('同一个路口选了两次');
    expect(errorsOf(planGreenWave(net, [ids[0]!, ids[2]!], 50))).toBe('第 1 个路口和第 2 个路口不沿路相邻');
    expect(errorsOf(planGreenWave(net, ids, 5))).toBe('绿波车速要在 10–120 km/h 之间');
    apply(net, planSetJunctionControl(net, ids[3]!, { kind: 'unsignalized', signs: [] }));
    expect(errorsOf(planGreenWave(net, ids, 50))).toBe('第 4 个路口不是信号路口');
    const dead = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 1)!;
    expect(errorsOf(planGreenWave(net, [ids[0]!, dead], 50))).toBe('第 2 个路口不是信号路口');

    // 在第 2 个路口右转：方向上没有直行
    const turn = new RoadNetwork();
    addRoad(turn, v(-200, 0), v(200, 0));
    addRoad(turn, v(-200, 250), v(450, 250));
    addRoad(turn, v(0, -200), v(0, 450));
    addRoad(turn, v(250, 100), v(250, 450));
    const at = (x: number, y: number) => turn.nodeIds().find((id) => Math.hypot(turn.getNode(id)!.position.x - x, turn.getNode(id)!.position.y - y) < 0.5)!;
    expect(errorsOf(planGreenWave(turn, [at(0, 0), at(0, 250), at(250, 250)], 50))).toBe('第 2 个路口沿绿波方向没有直行');
    expect(planGreenWave(turn, [at(0, 0), at(0, 250)], 50).ok).toBe(true);
  });
});

describe('绿波记录', () => {
  it('生成时记下路口、车速和配时指纹；同样路口再生成是更新同一条；撤销重做记录和配时一起回退', () => {
    const { net, ids } = corridor();
    const stack = new UndoStack(net);
    const empty = JSON.stringify(net.contentJSON());
    const r1 = ok(planGreenWave(net, ids, 50));
    expect(r1.waveId).toBe(1);
    stack.execute('绿波', r1.changeset);
    const wave = net.settings.greenWaves![0]!;
    expect(wave.nodes).toEqual(ids);
    expect(wave.speedKmh).toBe(50);
    expect(wave.stops.map((s) => s.node)).toEqual(ids);
    expect(greenWaveStatus(net, wave).state).toBe('ok');

    const r2 = ok(planGreenWave(net, ids, 40));
    expect(r2.waveId).toBe(1);
    stack.execute('绿波', r2.changeset);
    expect(net.settings.greenWaves).toHaveLength(1);
    expect(net.settings.greenWaves![0]!.speedKmh).toBe(40);

    stack.undo();
    expect(net.settings.greenWaves![0]!.speedKmh).toBe(50);
    stack.undo();
    expect(JSON.stringify(net.contentJSON())).toBe(empty);
    stack.redo();
    expect(net.settings.greenWaves![0]!.speedKmh).toBe(50);
    expect(validateNetwork(net)).toEqual([]);
  });

  it('存档往返保留绿波和下一个编号；删除只删记录，配时不变，删除后的新记录编号更大', () => {
    const { net, ids } = corridor();
    apply(net, planGreenWave(net, ids, 50));
    const saved = JSON.parse(JSON.stringify(net.toJSON()));
    expect(saved.nextGreenWaveId).toBe(2);
    const back = RoadNetwork.fromJSON(saved);
    expect(back.toJSON()).toEqual(net.toJSON());

    const plans = ids.map((id) => JSON.stringify(planOf(net, id)));
    apply(net, planRemoveGreenWave(net, 1));
    expect(net.settings.greenWaves).toBeUndefined();
    expect(ids.map((id) => JSON.stringify(planOf(net, id)))).toEqual(plans);

    expect(ok(planGreenWave(net, [...ids].reverse(), 50)).waveId).toBe(2);
  });

  it('配时改过标"配时已改"，路口不再是信号路口或已不存在标"失效"，原因指出第几个路口', () => {
    const { net, ids } = corridor();
    apply(net, planGreenWave(net, ids, 50));
    const wave = () => net.settings.greenWaves![0]!;
    const three = planOf(net, ids[2]!);
    apply(net, planSetJunctionControl(net, ids[2]!, { kind: 'signal', plan: { ...three, offset: three.offset + 5 } }));
    expect(greenWaveStatus(net, wave())).toMatchObject({ state: 'changed', reason: '第 3 个路口的配时改过' });
    apply(net, planSetJunctionControl(net, ids[2]!, { kind: 'signal', plan: three }));
    expect(greenWaveStatus(net, wave()).state).toBe('ok');

    const w = wave();
    expect(greenWaveStatus(net, { ...w, nodes: [...ids.slice(0, 2), 999], stops: w.stops.slice(0, 2) })).toMatchObject({
      state: 'broken',
      reason: '第 3 个路口已不存在',
    });
    apply(net, planSetJunctionControl(net, ids[1]!, { kind: 'unsignalized', signs: [] }));
    expect(greenWaveStatus(net, wave())).toMatchObject({ state: 'broken', reason: '第 2 个路口不是信号路口' });
  });
});
