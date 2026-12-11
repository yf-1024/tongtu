import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../core/geometry/GeometryCache';
import { signalPlanProblems, waitingZoneProblem } from '../core/geometry/signalPlanCheck';
import type { JunctionGeometry } from '../core/geometry/types';
import { planSetApproachSign, planSetJunctionControl } from '../core/network/controlOperations';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { cycleLength } from '../core/network/signals';
import type { NodeId, SignalPlan } from '../core/network/types';
import { addRoad, buildScenario, v } from '../core/testing/scenarios';
import { signalTemplate } from '../core/geometry/junctionControl';
import { armAt, junctionFrom } from '../core/testing/junctions';
import { keepControl } from '../core/network/controlOperations';
import { STRAIGHT_ZONE_ISSUES, WAITING_TOO_SMALL, modeOfSigns, priorityRoadSigns, signalEditInfo } from './signalEditInfo';
import { editPlan } from './signalPlanEdit';

function setup(name: 'cross' | 'mixedClass' | 'tee' | 'fiveWay' | 'threeBoard' | RoadNetwork) {
  const net = typeof name === 'string' ? buildScenario(name) : name;
  const geo = new GeometryCache(net);
  const node: NodeId = net.nodeIds().find((id) => net.getNode(id)!.segments.length >= 3)!;
  const j = () => geo.getJunction(node)!;
  return { net, geo, node, j };
}

function planOf(j: JunctionGeometry): SignalPlan {
  if (j.control?.kind !== 'signal') throw new Error('不是信号路口');
  return j.control.plan;
}

function ok(r: SignalPlan | string): SignalPlan {
  if (typeof r === 'string') throw new Error(r);
  return r;
}

function apply(net: RoadNetwork, node: NodeId, plan: SignalPlan): void {
  const r = planSetJunctionControl(net, node, { kind: 'signal', plan });
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
}

describe('配时编辑器的纯函数', () => {
  it('次干路十字：自动装灯、两相位自动配时，面板数据与方案一致', () => {
    const { net, j } = setup('cross');
    const info = signalEditInfo(net, j(), true, [])!;
    expect(info.auto).toBe(true);
    expect(info.mode).toBe('signal');
    expect(info.autoKind).toBe('signal');
    expect(info.plan!.autoPlan).toBe(true);
    expect(info.plan!.phases).toHaveLength(2);
    expect(info.plan!.cycle).toBe(cycleLength(planOf(j())));
    expect(info.approaches).toHaveLength(4);
    expect(info.plan!.templates.find((t) => t.kind === 'tee')!.problem).not.toBeNull();
    expect(info.plan!.templates.find((t) => t.kind === 'fourPhase')!.problem).toBeNull();
    // 时间条：每个受灯控的流向（左转、直行，右转不受灯控）一行，都有绿灯
    expect(info.plan!.timeline).toHaveLength(8);
    for (const row of info.plan!.timeline) expect(row.phases.length).toBeGreaterThan(0);
  });

  it('冲突的箭头置灰并说明和谁冲突；不受灯控的右转说明原因', () => {
    const { net, j } = setup('cross');
    const info = signalEditInfo(net, j(), true, [])!;
    const cells = info.plan!.phases[0]!.approaches.flatMap((a) => a.cells);
    const blockedStraight = cells.find((c) => !c.on && c.turn === 'straight')!;
    expect(blockedStraight.blocked).toMatch(/冲突/);
    const right = cells.find((c) => c.turn === 'right')!;
    expect(right.blocked).toMatch(/右转受灯控/);
    // 两相位里删掉任何一个相位，都有流向没有绿灯
    for (const p of info.plan!.phases) expect(p.deleteProblem).not.toBeNull();
  });

  it('?signals=off：自动装的灯按无信号显示，不能直接设标志', () => {
    const { net, j } = setup('cross');
    const info = signalEditInfo(net, j(), false, [])!;
    expect(info.plan).toBeNull();
    expect(info.autoKind).toBe('unsignalized');
    expect(info.signsBlocked).not.toBeNull();
  });

  it('打开右转受灯控把右转挂到直行的相位，关掉后去掉；方案始终合法', () => {
    const { net, node, j } = setup('cross');
    const s = j().movements.find((m) => m.turn === 'right')!.from;
    const on = ok(editPlan(j(), planOf(j()), { kind: 'controlledRight', approach: s, on: true }));
    expect(signalPlanProblems(j(), on)).toEqual([]);
    expect(on.controlledRight).toEqual([s]);
    apply(net, node, on);
    const info = signalEditInfo(net, j(), true, [])!;
    expect(info.plan!.autoPlan).toBe(false);
    expect(info.auto).toBe(false);
    expect(info.mode).toBe('signal');
    const off = ok(editPlan(j(), planOf(j()), { kind: 'controlledRight', approach: s, on: false }));
    expect(signalPlanProblems(j(), off)).toEqual([]);
    expect(off.controlledRight).toBeUndefined();
    expect(off.phases.flatMap((p) => p.movements).some((m) => m.from === s && j().movements.find((x) => x.from === m.from && x.to === m.to)!.turn === 'right')).toBe(false);
  });

  it('模板、绿灯、相位差、增删和移动相位、感应控制', () => {
    const { net, node, j } = setup('cross');
    const four = ok(editPlan(j(), planOf(j()), { kind: 'template', template: 'fourPhase' }));
    expect(four.phases).toHaveLength(4);
    expect(signalPlanProblems(j(), four)).toEqual([]);
    apply(net, node, four);

    const p = planOf(j());
    expect(ok(editPlan(j(), p, { kind: 'green', phase: 0, delta: 500 })).phases[0]!.green).toBe(120);
    expect(ok(editPlan(j(), p, { kind: 'green', phase: 0, delta: -500 })).phases[0]!.green).toBe(5);
    // 拖分界线：前一个相位加、后一个相位减，周期不变；越界或最后一个相位被拒绝
    const shifted = ok(editPlan(j(), p, { kind: 'greenShift', phase: 0, delta: 3 }));
    expect(shifted.phases[0]!.green).toBe(p.phases[0]!.green + 3);
    expect(shifted.phases[1]!.green).toBe(p.phases[1]!.green - 3);
    expect(cycleLength(shifted)).toBe(cycleLength(p));
    expect(typeof editPlan(j(), p, { kind: 'greenShift', phase: 0, delta: -500 })).toBe('string');
    expect(typeof editPlan(j(), p, { kind: 'greenShift', phase: p.phases.length - 1, delta: 1 })).toBe('string');
    // 拖条尾改周期：各相位绿灯按比例变，周期正好变 delta；绿灯到下限后拒绝
    const longer = ok(editPlan(j(), p, { kind: 'cycle', delta: 17 }));
    expect(cycleLength(longer)).toBe(cycleLength(p) + 17);
    expect(longer.phases.every((x, i) => x.green >= p.phases[i]!.green)).toBe(true);
    const shortest = ok(editPlan(j(), p, { kind: 'cycle', delta: -10000 }));
    expect(shortest.phases.every((x) => x.green === 5)).toBe(true);
    expect(typeof editPlan(j(), shortest, { kind: 'cycle', delta: -1 })).toBe('string');
    const back = ok(editPlan(j(), p, { kind: 'offset', delta: -5 }));
    expect(back.offset).toBe(cycleLength(p) - 5);

    const added = ok(editPlan(j(), p, { kind: 'addPhase' }));
    expect(added.phases).toHaveLength(5);
    expect(added.phases[4]!.movements).toEqual([]);
    expect(signalPlanProblems(j(), added)).toEqual([]);

    const moved = ok(editPlan(j(), p, { kind: 'movePhase', phase: 0, delta: 1 }));
    expect(moved.phases[1]).toEqual(p.phases[0]);
    expect(editPlan(j(), p, { kind: 'movePhase', phase: 0, delta: -1 })).toMatch(/第一个/);

    // 自动配时是感应控制，套用模板时保留这一项：先关掉，再打开、关掉，回到同一个定时方案
    expect(p.actuated).toBe(true);
    const fixed = ok(editPlan(j(), p, { kind: 'actuated', on: false }));
    expect(fixed.actuated).toBeUndefined();
    for (const ph of fixed.phases) expect(ph.minGreen).toBeUndefined();
    const act = ok(editPlan(j(), fixed, { kind: 'actuated', on: true }));
    expect(act.actuated).toBe(true);
    for (const ph of act.phases) expect(ph.minGreen).toBeLessThanOrEqual(ph.green);
    expect(ok(editPlan(j(), act, { kind: 'actuated', on: false }))).toEqual(fixed);
  });

  it('删除相位只剩 2 个时不行；把流向放进冲突的相位被 core 拒绝并说明原因', () => {
    const { net, node, j } = setup('cross');
    const p = planOf(j());
    expect(editPlan(j(), p, { kind: 'deletePhase', phase: 0 })).toMatch(/至少要 2 个相位/);
    const info = signalEditInfo(net, j(), true, [])!;
    const cell = info.plan!.phases[0]!.approaches.flatMap((a) => a.cells).find((c) => c.blocked && c.turn === 'straight')!;
    const bad = ok(editPlan(j(), p, { kind: 'movement', phase: 0, from: cell.from, to: cell.to }));
    const r = planSetJunctionControl(net, node, { kind: 'signal', plan: bad });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join('')).toMatch(/冲突/);
  });

  it('左转待转区：放得下时可以打开；路口太小时置灰并说明，已打开的给出说明', () => {
    // 四块板主干路十字放得下待转区
    const bigNet = new RoadNetwork();
    addRoad(bigNet, v(-200, 0), v(200, 0), { cs: 'arterial-4board-6' });
    addRoad(bigNet, v(0, -200), v(0, 200), { cs: 'arterial-4board-6' });
    const big = setup(bigNet);
    apply(big.net, big.node, ok(editPlan(big.j(), planOf(big.j()), { kind: 'template', template: 'fourPhase' })));
    const bigInfo = signalEditInfo(big.net, big.j(), true, [])!;
    expect(bigInfo.approaches.some((a) => a.waitingProblem === null)).toBe(true);

    // 斜交的两条支路（120°）：四相位规则上能设待转区，但左转路径太短，放不下
    const r = (120 * Math.PI) / 180;
    const { net, j: j0 } = junctionFrom([
      [-150, 0, 150, 0, 'local-2'],
      [-150 * Math.cos(r), -150 * Math.sin(r), 150 * Math.cos(r), 150 * Math.sin(r), 'local-2'],
    ]);
    const geo = new GeometryCache(net);
    const j = () => geo.getJunction(j0.nodeId)!;
    const a = armAt(j(), 180);
    const plan = signalTemplate('fourPhase', j())!;
    expect(waitingZoneProblem(j(), plan, a)).toBeNull();
    apply(net, j0.nodeId, plan);
    const info = signalEditInfo(net, j(), true, [])!;
    expect(info.approaches.find((x) => x.segmentId === a)!.waitingProblem).toBe(WAITING_TOO_SMALL);
    // 已经打开（规则上合法）但放不下：开关仍可以关，说明写在 waitingNote
    apply(net, j0.nodeId, { ...planOf(j()), waitingZones: [a] });
    const on = signalEditInfo(net, j(), true, [])!.approaches.find((x) => x.segmentId === a)!;
    expect(on.waitingZone).toBe(true);
    expect(on.waitingProblem).toBeNull();
    expect(on.waitingNote).toMatch(/放不下待转区/);
  });

  it('左转待转区：界面说"放不下"的进口，路口几何里的左转连接确实没有 waitStop（次干路（collector-4）和两块板、三块板、四块板主干路十字）', () => {
    for (const cs of ['collector-4', 'arterial-3board-6', 'arterial-3board-6', 'arterial-4board-6']) {
      const net = new RoadNetwork();
      addRoad(net, v(-200, 0), v(200, 0), { cs });
      addRoad(net, v(0, -200), v(0, 200), { cs });
      const { node, j } = setup(net);
      const four = ok(editPlan(j(), planOf(j()), { kind: 'template', template: 'fourPhase' }));
      apply(net, node, { ...four, waitingZones: [...(signalEditInfo(net, j(), true, [])!.approaches.map((a) => a.segmentId))] });
      const info = signalEditInfo(net, j(), true, [])!;
      for (const a of info.approaches) {
        const lefts = j().connections.filter((c) => c.from.segment === a.segmentId && c.turn === 'left');
        const drawn = lefts.some((c) => c.waitStop !== undefined);
        // 已全部打开：放不下的进口有说明（waitingNote），几何里没有 waitStop；没有说明的都画出来了
        expect(drawn).toBe(!a.waitingNote?.includes(WAITING_TOO_SMALL));
      }
    }
  });

  it('直行待行区：四相位、有专用直行车道时可以打开；两相位、没有专用直行车道时置灰并说明原因', () => {
    // 次干路十字路口（直行与左转、右转合用车道）：四相位规则上能设，但没有专用直行车道
    const small = setup('cross');
    apply(small.net, small.node, ok(editPlan(small.j(), planOf(small.j()), { kind: 'template', template: 'fourPhase' })));
    for (const a of signalEditInfo(small.net, small.j(), true, [])!.approaches) expect(a.straightProblem).toBe(STRAIGHT_ZONE_ISSUES.noLane);

    const { net, j: j0 } = junctionFrom([
      [-150, 0, 150, 0, 'arterial-4board-8'],
      [0, -150, 0, 150, 'arterial-4board-8'],
    ]);
    const geo = new GeometryCache(net);
    const j = () => geo.getJunction(j0.nodeId)!;
    // 自动配时是四相位，四个进口都能开
    const info = signalEditInfo(net, j(), true, [])!;
    expect(info.approaches.every((a) => a.straightProblem === null && !a.straightZone)).toBe(true);
    const a = info.approaches[0]!.segmentId;
    const on = ok(editPlan(j(), planOf(j()), { kind: 'straightWaitingZone', approach: a, on: true }));
    expect(on.straightWaitingZones).toEqual([a]);
    apply(net, j0.nodeId, on);
    const after = signalEditInfo(net, j(), true, [])!.approaches.find((x) => x.segmentId === a)!;
    expect(after.straightZone).toBe(true);
    expect(after.straightNote).toBeNull();
    expect(j().connections.some((c) => c.from.segment === a && c.turn === 'straight' && c.waitStop !== undefined)).toBe(true);
    // 关掉后不写键
    const off = ok(editPlan(j(), planOf(j()), { kind: 'straightWaitingZone', approach: a, on: false }));
    expect('straightWaitingZones' in off).toBe(false);
    // 换成两相位：直行待行区不再满足条件，套模板时去掉；两相位下置灰并说明是相位的原因
    const two = ok(editPlan(j(), planOf(j()), { kind: 'template', template: 'twoPhase' }));
    expect(two.straightWaitingZones).toBeUndefined();
    apply(net, j0.nodeId, two);
    for (const x of signalEditInfo(net, j(), true, [])!.approaches) expect(x.straightProblem).toMatch(/左转相位/);
  });

  it('主干路 × 支路：自动是无信号，可以设让行标志', () => {
    const { net, node, j } = setup('mixedClass');
    const info = signalEditInfo(net, j(), true, [])!;
    expect(info.autoKind).toBe('unsignalized');
    expect(info.plan).toBeNull();
    const side = info.approaches.find((a) => a.name === '南进口')!;
    const r = planSetApproachSign(net, node, side.segmentId, 'yield');
    expect(r.ok).toBe(true);
    if (r.ok) net.applyChangeset(r.changeset, 'forward');
    const after = signalEditInfo(net, j(), true, [])!;
    expect(after.auto).toBe(false);
    expect(after.mode).toBe('priority');
    expect(after.approaches.find((a) => a.segmentId === side.segmentId)!.sign).toBe('yield');
  });
  it('关掉自动保留当前控制：自动无信号路口的停车让行不变', () => {
    const { net, node, j } = setup('mixedClass');
    const before = signalEditInfo(net, j(), true, [])!;
    expect(before.auto).toBe(true);
    expect(before.approaches.filter((a) => a.sign === 'stop')).toHaveLength(2);
    const r = planSetJunctionControl(net, node, keepControl(j().control!));
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const after = signalEditInfo(net, j(), true, [])!;
    expect(after.auto).toBe(false);
    expect(after.mode).toBe(before.mode);
    expect(after.approaches.map((a) => [a.segmentId, a.sign])).toEqual(before.approaches.map((a) => [a.segmentId, a.sign]));
  });

  it('关掉自动保留当前控制：自动信号路口的配时不变', () => {
    const { net, node, j } = setup('cross');
    const before = signalEditInfo(net, j(), true, [])!;
    expect(before.auto).toBe(true);
    const r = planSetJunctionControl(net, node, keepControl(j().control!));
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const after = signalEditInfo(net, j(), true, [])!;
    expect(after.auto).toBe(false);
    expect(after.plan!.autoPlan).toBe(false);
    expect(after.plan!.cycle).toBe(before.plan!.cycle);
    expect(after.plan!.phases.map((p) => p.green)).toEqual(before.plan!.phases.map((p) => p.green));
    expect(after.plan!.timeline).toEqual(before.plan!.timeline);
  });

  it('主路优先：十字两条同级路取一对相对的臂做主路，另一对减速让行；主干路 × 支路丁字只有支路让行', () => {
    const cross = setup('cross');
    const cj = cross.j();
    const signs = priorityRoadSigns(cross.net, cj);
    expect(signs).toHaveLength(2);
    expect(signs.every((s) => s.sign === 'yield')).toBe(true);
    expect(cj.oppositePairs.some((p) => signs.every((s) => p.includes(s.approach)))).toBe(true);
    const tee = setup('tee');
    const side = tee.net.getNode(tee.node)!.segments.find((s) => tee.net.getSegment(s)!.crossSectionId === 'local-2')!;
    expect(priorityRoadSigns(tee.net, tee.j())).toEqual([{ approach: side, sign: 'yield' }]);
  });

  it('主路优先：三岔同级、没有相对的臂时也取两条臂做主路，第三条减速让行', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(0, 150));
    addRoad(net, v(0, 0), v(130, -75));
    addRoad(net, v(0, 0), v(-130, -75));
    const wye = setup(net);
    expect(wye.j().oppositePairs).toHaveLength(0);
    expect(priorityRoadSigns(net, wye.j())).toHaveLength(1);
  });

  it('面板高亮的控制方式按标志个数推出：都有是让行、都没有是无控制、部分有是主路优先', () => {
    expect(modeOfSigns(4, 4)).toBe('allYield');
    expect(modeOfSigns(0, 4)).toBe('none');
    expect(modeOfSigns(2, 4)).toBe('priority');
  });

  it('五岔路口：五个进口都列出、按方位命名、能设让行标志；同一进口的两个左转在时间条上分得开', () => {
    const { net, node, j } = setup('fiveWay');
    const info = signalEditInfo(net, j(), true, [])!;
    expect(info.approaches.map((a) => a.name)).toEqual(['东进口', '北进口', '西北进口', '西南进口', '南进口']);
    const names = info.plan!.timeline.map((r) => r.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain('东进口左转（往南）');
    expect(names).toContain('东进口左转（往西南）');
    const off = planSetJunctionControl(net, node, { kind: 'unsignalized', signs: [] });
    if (!off.ok) throw new Error(off.errors.join('；'));
    net.applyChangeset(off.changeset, 'forward');
    for (const a of signalEditInfo(net, j(), true, [])!.approaches) {
      const r = planSetApproachSign(net, node, a.segmentId, 'stop');
      if (!r.ok) throw new Error(r.errors.join('；'));
      net.applyChangeset(r.changeset, 'forward');
    }
    expect(signalEditInfo(net, j(), true, [])!.approaches.every((a) => a.sign === 'stop')).toBe(true);
  });
});

describe('配时编辑器里的行人', () => {
  it('行人专用相位：没有流向，绿灯 + 绿闪够最长横道过街；放行后整个方案仍然合法；没有横道时做不到', () => {
    const { net, geo, node, j } = setup('cross');
    const crosswalks = geo.getCrosswalks(node);
    const longest = Math.max(...crosswalks.map((c) => c.walkLength));
    const plan = ok(editPlan({ ...j(), crosswalks }, planOf(j()), { kind: 'addWalkPhase' }));
    const walk = plan.phases[plan.phases.length - 1]!;
    expect(walk.movements).toEqual([]);
    expect(walk.green + 3).toBeGreaterThanOrEqual(longest);
    expect(walk.green % 5).toBe(0);
    // 自动方案是感应控制：最短绿灯取满
    expect(walk.minGreen).toBe(walk.green);
    expect(signalPlanProblems(j(), plan)).toEqual([]);
    apply(net, node, plan);
    const info = signalEditInfo(net, j(), true, crosswalks)!;
    expect(info.plan!.phases[plan.phases.length - 1]!.walkOnly).toBe(true);
    expect(editPlan(j(), planOf(j()), { kind: 'addWalkPhase' })).toBe('这个路口没有要过街的行人');
  });

  it('行人灯行：每条有流量的横道一行；绿灯调短到不够时标出差多少，方案照常合法', () => {
    const { net, geo, node, j } = setup('cross');
    const crosswalks = geo.getCrosswalks(node);
    const info = signalEditInfo(net, j(), true, crosswalks)!;
    expect(info.plan!.pedestrians).toHaveLength(4);
    for (const r of info.plan!.pedestrians) {
      expect(r.short).toBeNull();
      expect(r.windows).toHaveLength(1);
    }
    // 定时控制、两个相位都调到 5 s：19 m 横道行人绿灯只有 5 + 3 = 8 s，要 5 + 19 = 24 s
    const plan: SignalPlan = { phases: planOf(j()).phases.map((p) => ({ movements: p.movements, green: 5 })), offset: 0 };
    expect(signalPlanProblems(j(), plan)).toEqual([]);
    apply(net, node, plan);
    const short = signalEditInfo(net, j(), true, crosswalks)!.plan!.pedestrians;
    for (const r of short) expect(r.short).toBe('行人绿灯 8 s（含绿闪），过街要 24 s，差 16 s');
  });

  it('模板按横道加长绿灯：感应控制的最短绿灯也满足', () => {
    const { geo, node, j } = setup('cross');
    const crosswalks = geo.getCrosswalks(node).map((c) => ({ ...c, length: 40, walkLength: 40 }));
    const plan = ok(editPlan({ ...j(), crosswalks }, planOf(j()), { kind: 'template', template: 'twoPhase' }));
    expect(plan.actuated).toBe(true);
    for (const p of plan.phases) expect(p.minGreen! + 3).toBeGreaterThanOrEqual(40);
  });
});

describe('黄灯和全红时长', () => {
  it('默认 3 s、2 s；改后周期、灯态随之变化，改回默认不写键', () => {
    const { net, j } = setup('cross');
    const base = planOf(j());
    expect(base.yellow).toBeUndefined();
    const longer = ok(editPlan(j() as never, base, { kind: 'yellow', delta: 2 }));
    expect(longer.yellow).toBe(5);
    expect(cycleLength(longer)).toBe(cycleLength(base) + 2 * base.phases.length);
    const back = ok(editPlan(j() as never, longer, { kind: 'yellow', delta: -2 }));
    expect('yellow' in back).toBe(false);
    apply(net, net.nodeIds().find((id) => net.getNode(id)!.segments.length >= 3)!, longer);
  });

  it('超出范围被拒绝；全红可以为 0', () => {
    const { j } = setup('cross');
    const base = planOf(j());
    expect(typeof editPlan(j() as never, base, { kind: 'yellow', delta: -1 })).toBe('string');
    const zero = ok(editPlan(j() as never, ok(editPlan(j() as never, base, { kind: 'allRed', delta: -1 })), { kind: 'allRed', delta: -1 }));
    expect(zero.allRed).toBe(0);
    expect(typeof editPlan(j() as never, zero, { kind: 'allRed', delta: -1 })).toBe('string');
  });

  it('存档里超出范围的黄灯被 validateNetwork 拒绝', () => {
    const { net, j, node } = setup('cross');
    const bad: SignalPlan = { ...planOf(j()), yellow: 9 };
    const r = planSetJunctionControl(net, node, { kind: 'signal', plan: bad });
    expect(r.ok).toBe(false);
  });
});
