import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoadNetwork } from '../network/RoadNetwork';
import type { JunctionControl, NodeId, RoadNode, SignalPlan } from '../network/types';
import { cloneNode } from '../commands/Changeset';
import { armAt, junctionFrom, junctionOf, mv } from '../testing/junctions';
import { pedestrianSetting } from './constants';
import { buildJunctionGeometry } from './junction';
import { endCapFor } from './junctionEndCap';
import { computeJunctionLayout } from './junctionLayout';
import { defaultControlKind, defaultSignalPlan, signalTemplate, templateApplies } from './junctionControl';
import { waitingZoneStops } from './waitingZones';
import type { JunctionGeometry } from './types';
import { GeometryCache } from './GeometryCache';
import { checkGeometryInvariants } from './invariants';

const sorted = <T extends { from: number; to: number }>(xs: readonly T[]) =>
  [...xs].map((m) => ({ from: m.from, to: m.to })).sort((a, b) => a.from - b.from || a.to - b.to);

const phaseSets = (plan: SignalPlan | null) => plan!.phases.map((p) => sorted(p.movements));

// 本文件测机动车的配时规则，关掉行人约束；行人最短绿灯在 pedestrianSignal.test.ts
beforeAll(() => {
  pedestrianSetting.enabled = false;
});
afterAll(() => {
  pedestrianSetting.enabled = true;
});

function setControl(net: RoadNetwork, id: NodeId, control: JunctionControl): void {
  const before = cloneNode(net.getNode(id)! as RoadNode);
  const after = { ...cloneNode(before), control };
  net.applyChangeset(
    { nodes: { added: [], removed: [], modified: [{ before, after }] }, segments: { added: [], removed: [], modified: [] } },
    'forward',
  );
}

describe('默认控制方式', () => {
  const kind = (r: Parameters<typeof junctionFrom>[0]) => {
    const { net, j } = junctionFrom(r);
    return defaultControlKind(net, j);
  };

  it('规格的例子', () => {
    // 主干路 × 支路十字路口不装灯
    expect(defaultControlKind(...pair(junctionOf('mixedClass')))).toBe('unsignalized');
    // 次干路丁字路口接次干路装灯
    expect(kind([[-150, 0, 150, 0, 'collector-4'], [0, 0, 0, 120, 'collector-4']])).toBe('signal');
    // 菱形立交的匝道接主干路装灯：主干路穿过，单向匝道接入
    expect(kind([[-150, 0, 150, 0, 'arterial-3board-6'], [0, 0, 60, 120, 'ramp-1']])).toBe('signal');
  });

  it('支路 × 支路、主干路穿过接支路不装灯；主干路转弯接支路、五岔次干路装灯', () => {
    expect(kind([[-150, 0, 150, 0, 'local-2'], [0, -120, 0, 120, 'local-2']])).toBe('unsignalized');
    expect(defaultControlKind(...pair(junctionOf('tee')))).toBe('unsignalized');
    // 两条主干路的臂不相对（一条路在路口转弯）：两条不同的路相交
    expect(kind([[-150, 0, 0, 0, 'arterial-3board-6'], [0, 0, 0, 150, 'arterial-3board-6'], [0, 0, 0, -120, 'local-2']])).toBe('signal');
    expect(defaultControlKind(...pair(junctionOf('fiveWay')))).toBe('signal');
  });

  it('快速路主线与匝道的分合流点不装灯', () => {
    expect(kind([[-150, 0, 150, 0, 'expressway-6'], [0, 0, 60, 120, 'ramp-1']])).toBe('unsignalized');
  });
});

function pair(x: { net: RoadNetwork; j: JunctionGeometry }): [RoadNetwork, JunctionGeometry] {
  return [x.net, x.j];
}

describe('模板', () => {
  it('十字路口两相位：每对臂的左转和直行，右转、掉头不进相位', () => {
    const { j } = junctionOf('cross');
    const [e, n, w, s] = [0, 90, 180, 270].map((d) => armAt(j, d));
    const plan = signalTemplate('twoPhase', j)!;
    expect(plan.offset).toBe(0);
    expect(plan.actuated).toBeUndefined();
    expect(phaseSets(plan)).toEqual([
      sorted([mv(j, e!, 'left'), mv(j, e!, 'straight'), mv(j, w!, 'left'), mv(j, w!, 'straight')]),
      sorted([mv(j, n!, 'left'), mv(j, n!, 'straight'), mv(j, s!, 'left'), mv(j, s!, 'straight')]),
    ]);
    // 直行占两条进口车道：10 + 4 × 2
    expect(plan.phases.map((p) => p.green)).toEqual([18, 18]);
  });

  it('四相位：直行在前、左转在后；受灯控的右转跟直行', () => {
    const { j } = junctionOf('cross');
    const [e, n, w, s] = [0, 90, 180, 270].map((d) => armAt(j, d)) as number[];
    const plan = signalTemplate('fourPhase', j, { controlledRight: [e!] })!;
    expect(phaseSets(plan)).toEqual([
      sorted([mv(j, e!, 'straight'), mv(j, w!, 'straight'), mv(j, e!, 'right')]),
      sorted([mv(j, e!, 'left'), mv(j, w!, 'left')]),
      sorted([mv(j, n!, 'straight'), mv(j, s!, 'straight')]),
      sorted([mv(j, n!, 'left'), mv(j, s!, 'left')]),
    ]);
    expect(plan.controlledRight).toEqual([e]);
    // 左转一条车道：10 + 4 = 14，取下限 15
    expect(plan.phases.map((p) => p.green)).toEqual([18, 15, 18, 15]);
  });

  it('车道多的那对臂排在前面', () => {
    const { j } = junctionOf('mixedClass');
    const plan = signalTemplate('twoPhase', j)!;
    const first = new Set(plan.phases[0]!.movements.map((m) => m.from));
    expect([...first].sort()).toEqual([armAt(j, 0), armAt(j, 180)].sort());
  });

  it('丁字路口三相位：主路双向直行；主路有左转的进口的左转和直行；支路', () => {
    const { j } = junctionOf('tee');
    const [e, n, w] = [0, 90, 180].map((d) => armAt(j, d)) as number[];
    const plan = signalTemplate('tee', j)!;
    expect(phaseSets(plan)).toEqual([
      sorted([mv(j, e!, 'straight'), mv(j, w!, 'straight')]),
      sorted([mv(j, w!, 'left'), mv(j, w!, 'straight')]),
      sorted([mv(j, n!, 'left')]),
    ]);
  });

  it('各进口轮流：每个进口道一个相位', () => {
    const { j } = junctionOf('fiveWay');
    const plan = signalTemplate('rotation', j)!;
    expect(plan.phases).toHaveLength(5);
    for (const p of plan.phases) expect(new Set(p.movements.map((m) => m.from)).size).toBe(1);
    expect(plan.phases.flatMap((p) => p.movements).every((m) => j.movements.find((x) => x.from === m.from && x.to === m.to)!.turn !== 'right')).toBe(true);
  });

  it('不适用时为 null', () => {
    const tee = junctionOf('tee').j;
    const cross = junctionOf('cross').j;
    const five = junctionOf('fiveWay').j;
    expect(signalTemplate('twoPhase', tee)).toBeNull();
    expect(signalTemplate('fourPhase', five)).toBeNull();
    expect(signalTemplate('tee', cross)).toBeNull();
    expect(templateApplies('rotation', tee)).toBe(true);
    // Y 形：三条臂一对相对的臂，可以用丁字模板
    expect(templateApplies('tee', junctionOf('wye').j)).toBe(true);
  });
});

describe('自动配时', () => {
  /** 自动配时是模板的感应控制版本：最长绿灯按模板，最短绿灯 10 s（不超过最长）。 */
  const actuatedOf = (plan: SignalPlan | null): SignalPlan | null =>
    plan && { ...plan, phases: plan.phases.map((p) => ({ ...p, minGreen: Math.min(10, p.green) })), actuated: true };

  it('两车道进口的十字路口两相位，三车道及以上、有左转专用车道的四相位，丁字路口三相位，五岔轮流', () => {
    expect(defaultSignalPlan(junctionOf('cross').j)!.phases).toHaveLength(2);
    // 三车道进口（左转加掉头 | 直行 | 直右）：GB 14886-2016 第 6.1.4 条 b），有左转专用车道时单独放行左转（M5.7-P26）
    const three = junctionOf('threeBoard').j;
    const threePlan = defaultSignalPlan(three)!;
    expect(threePlan.waitingZones).toBeDefined();
    expect({ ...threePlan, waitingZones: undefined }).toEqual({ ...actuatedOf(signalTemplate('fourPhase', three)), waitingZones: undefined });
    // 同样三条车道、左转与直行共用最左车道（没有左转专用车道）时仍用两相位。
    // 把左转车道并进直行流向的 fromLanes，等于最左车道既放左转又放直行；左转流向保持不变
    const lane = (from: number, turn: string) => three.movements.find((m) => m.from === from && m.turn === turn)!.fromLanes;
    const shared = three.movements.map((m) => (m.turn === 'straight' ? { ...m, fromLanes: [...new Set([...lane(m.from, 'left'), ...m.fromLanes])].sort((x, y) => x - y) } : m));
    expect(defaultSignalPlan({ arms: three.arms, movements: shared, oppositePairs: three.oppositePairs })!.phases).toHaveLength(2);
    const big = junctionFrom([
      [-150, 0, 150, 0, 'arterial-4board-8'],
      [0, -150, 0, 150, 'arterial-4board-8'],
    ]).j;
    const plan = defaultSignalPlan(big)!;
    // 四相位默认开左转待转区：四个进口都放得下
    const zones = big.arms.map((a) => a.segmentId).filter((s) => waitingZoneStops(big, plan, s).size > 0);
    expect(zones).toHaveLength(4);
    expect(plan).toEqual({ ...actuatedOf(signalTemplate('fourPhase', big)), waitingZones: zones });
    expect(big.control).toEqual({ kind: 'signal', plan, auto: true, autoPlan: true });
    expect(big.connections.filter((c) => c.waitStop !== undefined).length).toBeGreaterThanOrEqual(4);
    // 不给车道连接时（只算相位）没有待转区
    expect(defaultSignalPlan({ arms: big.arms, movements: big.movements, oppositePairs: big.oppositePairs })!.waitingZones).toBeUndefined();
    expect(plan.phases.map((p) => p.green)).toEqual([18, 15, 18, 15]);
    // 两相位没有左转专用信号，不设待转区
    expect(defaultSignalPlan(junctionOf('cross').j)!.waitingZones).toBeUndefined();
    expect(defaultSignalPlan(junctionOf('tee').j)).toEqual(actuatedOf(signalTemplate('tee', junctionOf('tee').j)));
    expect(defaultSignalPlan(junctionOf('fiveWay').j)).toEqual(actuatedOf(signalTemplate('rotation', junctionOf('fiveWay').j)));
  });
});

describe('生效的控制方式', () => {
  it('没有 control 时按道路等级自动决定', () => {
    const cross = junctionOf('cross').j;
    expect(cross.control).toEqual({ kind: 'signal', plan: defaultSignalPlan(cross), auto: true, autoPlan: true });
    const mixed = junctionOf('mixedClass').j;
    const minor = [armAt(mixed, 90), armAt(mixed, 270)].sort((a, b) => a - b);
    expect(mixed.control).toEqual({ kind: 'unsignalized', signs: minor.map((approach) => ({ approach, sign: 'stop' })), auto: true });
  });

  it('有 control 时用它，plan 没有值时补上自动配时', () => {
    const { net, j } = junctionOf('mixedClass');
    setControl(net, j.nodeId, { kind: 'signal' });
    const g = buildJunctionGeometry(net, j.nodeId)!;
    expect(g.control).toEqual({ kind: 'signal', plan: defaultSignalPlan(g), auto: false, autoPlan: true });
    const plan = signalTemplate('fourPhase', g)!;
    setControl(net, j.nodeId, { kind: 'signal', plan });
    expect(buildJunctionGeometry(net, j.nodeId)!.control).toEqual({ kind: 'signal', plan, auto: false, autoPlan: false });
    const signs = [{ approach: armAt(j, 90), sign: 'stop' as const }];
    setControl(net, j.nodeId, { kind: 'unsignalized', signs });
    expect(buildJunctionGeometry(net, j.nodeId)!.control).toEqual({ kind: 'unsignalized', signs, auto: false });
  });
});

describe('无信号路口默认让行（GB 51038-2015 第 13.6.2 条第 1 款）', () => {
  const signsOf = (j: JunctionGeometry) => (j.control?.kind === 'unsignalized' ? j.control.signs : null);
  const capOf = (net: RoadNetwork, j: JunctionGeometry, sid: number) => {
    const layout = computeJunctionLayout(net, j.nodeId)!;
    const arm = j.arms.find((a) => a.segmentId === sid)!;
    return endCapFor(layout, sid, arm.end);
  };

  it('支路接次干路以上：支路进口停车让行，主路进口不画停止线；路段端口与生效的控制方式一致', () => {
    for (const name of ['mixedClass', 'tee', 'curved'] as const) {
      const { net, j } = junctionOf(name);
      const signs = signsOf(j)!;
      expect(signs.length).toBeGreaterThan(0);
      for (const arm of j.arms) {
        const local = net.getCrossSection(net.getSegment(arm.segmentId)!.crossSectionId)!.roadClass === 'local';
        const sign = signs.find((s) => s.approach === arm.segmentId)?.sign;
        expect(sign).toBe(local ? 'stop' : undefined);
        const cap = capOf(net, j, arm.segmentId);
        expect(cap.sign).toBe(sign);
        expect(cap.noStopLine === true).toBe(!local);
      }
    }
  });

  it('同等级道路相交、信号路口没有默认标志，各进口画停止线', () => {
    const cases = [
      junctionFrom([
        [-150, 0, 150, 0, 'local-2'],
        [0, -150, 0, 150, 'local-2'],
      ]),
      junctionOf('cross'),
      junctionOf('threeBoard'),
    ];
    for (const { net, j } of cases) {
      if (j.control!.kind === 'unsignalized') expect(j.control!.signs).toEqual([]);
      for (const arm of j.arms) {
        const cap = capOf(net, j, arm.segmentId);
        expect(cap.sign).toBeUndefined();
        expect(cap.noStopLine).toBeUndefined();
      }
    }
  });

  it('只驶出的单行支路不设标志，主路照常画停止线', () => {
    const { net, j } = junctionOf('oneway');
    expect(signsOf(j)).toEqual([]);
    for (const arm of j.arms) expect(capOf(net, j, arm.segmentId).noStopLine).toBeUndefined();
  });

  it('玩家设过的控制方式优先：无信号、没有标志时先到先走；只设了一个进口时其余进口是优先方向', () => {
    const { net, j } = junctionOf('mixedClass');
    setControl(net, j.nodeId, { kind: 'unsignalized', signs: [] });
    let g = buildJunctionGeometry(net, j.nodeId)!;
    expect(g.control).toEqual({ kind: 'unsignalized', signs: [], auto: false });
    for (const arm of g.arms) expect(capOf(net, g, arm.segmentId).noStopLine).toBeUndefined();
    const north = armAt(j, 90);
    setControl(net, j.nodeId, { kind: 'unsignalized', signs: [{ approach: north, sign: 'yield' }] });
    g = buildJunctionGeometry(net, j.nodeId)!;
    for (const arm of g.arms) {
      const cap = capOf(net, g, arm.segmentId);
      if (arm.segmentId === north) expect(cap).toMatchObject({ sign: 'yield' });
      else expect(cap.noStopLine).toBe(true);
    }
    setControl(net, j.nodeId, { kind: 'signal' });
    g = buildJunctionGeometry(net, j.nodeId)!;
    for (const arm of g.arms) expect(capOf(net, g, arm.segmentId).noStopLine).toBeUndefined();
  });
});

describe('单行 1 车道机非混行支路接平面路口', () => {
  it('穿过 24 m 次干路的十字路口：唯一一条车道直行、左转、右转都有连接，信号配时的相位里有它的直行和左转', () => {
    const { net, j } = junctionFrom([
      [-150, 0, 150, 0, 'collector-4'],
      [0, -120, 0, 0, 'local-oneway-1'],
      [0, 0, 0, 120, 'local-oneway-1'],
    ]);
    const south = armAt(j, 270);
    const fromSouth = j.connections.filter((c) => c.from.segment === south);
    expect(new Set(fromSouth.map((c) => c.turn))).toEqual(new Set(['straight', 'left', 'right']));
    expect(new Set(fromSouth.map((c) => c.from.laneIndex))).toEqual(new Set([0]));
    // 北臂是驶离的单行路，不是进口
    expect(j.connections.some((c) => c.from.segment === armAt(j, 90))).toBe(false);
    const plan = defaultSignalPlan(j)!;
    const inPlan = new Set(plan.phases.flatMap((p) => p.movements.map((m) => `${m.from}>${m.to}`)));
    // 右转不进相位（见"模板"）
    for (const c of fromSouth) if (c.turn === 'straight' || c.turn === 'left') expect(inPlan.has(`${c.from.segment}>${c.to.segment}`)).toBe(true);
    expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
    // 次干路接支路默认不装灯，装灯时用上面的配时
    expect(defaultControlKind(net, j)).toBe('unsignalized');
  });
});
