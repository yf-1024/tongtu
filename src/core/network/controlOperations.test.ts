import { describe, expect, it } from 'vitest';
import { UndoStack } from '../commands/UndoStack';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { buildJunctionGeometry } from '../geometry/junction';
import { signalTemplate } from '../geometry/junctionControl';
import type { JunctionGeometry } from '../geometry/types';
import { armAt, junctionOf, mv } from '../testing/junctions';
import { type ControlEditResult, planSetApproachSign, planSetJunctionControl } from './controlOperations';
import type { RoadNetwork } from './RoadNetwork';
import type { ApproachSign, JunctionControl, SignalPlan } from './types';
import { validateNetwork } from './validate';

function ok(r: ControlEditResult): Extract<ControlEditResult, { ok: true }> {
  if (!r.ok) throw new Error(r.errors.join('；'));
  return r;
}

function errorsOf(r: ControlEditResult): string {
  expect(r.ok).toBe(false);
  return r.ok ? '' : r.errors.join('；');
}

/** 执行、撤销、重做：撤销后与执行前逐字相同，重做后与执行后逐字相同。 */
function checkUndoRedo(net: RoadNetwork, r: ControlEditResult): void {
  const stack = new UndoStack(net);
  const before = JSON.stringify(net.contentJSON());
  stack.execute('编辑', ok(r).changeset);
  const after = JSON.stringify(net.contentJSON());
  expect(after).not.toBe(before);
  stack.undo();
  expect(JSON.stringify(net.contentJSON())).toBe(before);
  stack.redo();
  expect(JSON.stringify(net.contentJSON())).toBe(after);
  expect(validateNetwork(net)).toEqual([]);
  expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
}

function crossArms(j: JunctionGeometry) {
  const [e, n, w, s] = [0, 90, 180, 270].map((d) => armAt(j, d)) as [number, number, number, number];
  return { e, n, w, s };
}

const signal = (plan: SignalPlan): JunctionControl => ({ kind: 'signal', plan });

describe('planSetJunctionControl', () => {
  it('设定配时方案、改成无信号、恢复自动；撤销重做逐字相同', () => {
    const { net, j } = junctionOf('cross');
    const plan = signalTemplate('fourPhase', j)!;
    const r = planSetJunctionControl(net, j.nodeId, signal(plan));
    checkUndoRedo(net, r);
    expect(net.getNode(j.nodeId)!.control).toEqual(signal(plan));
    expect(buildJunctionGeometry(net, j.nodeId)!.control).toEqual({ kind: 'signal', plan, auto: false, autoPlan: false });

    checkUndoRedo(net, planSetJunctionControl(net, j.nodeId, { kind: 'unsignalized', signs: [] }));
    expect(buildJunctionGeometry(net, j.nodeId)!.control!.kind).toBe('unsignalized');

    checkUndoRedo(net, planSetJunctionControl(net, j.nodeId, null));
    expect(net.getNode(j.nodeId)!.control).toBeUndefined();
    expect(buildJunctionGeometry(net, j.nodeId)!.control!.auto).toBe(true);
    // 没有变化时是空变更集
    expect(ok(planSetJunctionControl(net, j.nodeId, null)).changeset.nodes.modified).toHaveLength(0);
  });

  it('信号灯不带方案：自动配时', () => {
    const { net, j } = junctionOf('mixedClass');
    checkUndoRedo(net, planSetJunctionControl(net, j.nodeId, { kind: 'signal' }));
    const c = buildJunctionGeometry(net, j.nodeId)!.control!;
    expect(c.kind === 'signal' && c.autoPlan && !c.auto).toBe(true);
  });

  it('冲突拒绝并说明原因；相对臂的冲突允许', () => {
    const { net, j } = junctionOf('cross');
    const { e, n, w, s } = crossArms(j);
    const bad: SignalPlan = {
      phases: [
        { movements: [mv(j, e, 'straight'), mv(j, n, 'straight'), mv(j, e, 'left'), mv(j, n, 'left')], green: 20 },
        { movements: [mv(j, w, 'straight'), mv(j, w, 'left'), mv(j, s, 'straight'), mv(j, s, 'left')], green: 20 },
      ],
      offset: 0,
    };
    const msg = errorsOf(planSetJunctionControl(net, j.nodeId, signal(bad)));
    expect(msg).toContain('第 1 个相位里东进口直行与北进口直行冲突');
    expect(msg).toContain('西进口直行与南进口直行冲突');
    // 两相位里左转与对向直行冲突，来自相对的臂，允许
    ok(planSetJunctionControl(net, j.nodeId, signal(signalTemplate('twoPhase', j)!)));
  });

  it('每个受灯控的流向至少在一个相位里亮绿灯；掉头、不受灯控的右转不能放进相位', () => {
    const { net, j } = junctionOf('cross');
    const { e, n } = crossArms(j);
    const two = signalTemplate('twoPhase', j)!;
    const missing: SignalPlan = { ...two, phases: [{ ...two.phases[0]!, movements: two.phases[0]!.movements.slice(1) }, two.phases[1]!] };
    expect(errorsOf(planSetJunctionControl(net, j.nodeId, signal(missing)))).toMatch(/没有任何相位亮绿灯/);
    const withRight: SignalPlan = { ...two, phases: [{ ...two.phases[0]!, movements: [...two.phases[0]!.movements, mv(j, e, 'right')] }, two.phases[1]!] };
    expect(errorsOf(planSetJunctionControl(net, j.nodeId, signal(withRight)))).toContain('东进口右转不受灯控，不能放进相位');
    const withU: SignalPlan = { ...two, phases: [{ ...two.phases[0]!, movements: [...two.phases[0]!.movements, { from: n, to: n }] }, two.phases[1]!] };
    expect(errorsOf(planSetJunctionControl(net, j.nodeId, signal(withU)))).toMatch(/掉头/);
  });

  it('受灯控右转：有右转的进口才能设，右转要在相位里', () => {
    const { net, j } = junctionOf('cross');
    const { e } = crossArms(j);
    checkUndoRedo(net, planSetJunctionControl(net, j.nodeId, signal(signalTemplate('fourPhase', j, { controlledRight: [e] })!)));
    const noRightInPhase = { ...signalTemplate('fourPhase', j)!, controlledRight: [e] };
    expect(errorsOf(planSetJunctionControl(net, j.nodeId, signal(noRightInPhase)))).toContain('东进口右转没有任何相位亮绿灯');
    const tee = junctionOf('tee');
    const w = armAt(tee.j, 180);
    const plan = { ...signalTemplate('tee', tee.j)!, controlledRight: [w] };
    expect(errorsOf(planSetJunctionControl(tee.net, tee.j.nodeId, signal(plan)))).toContain('这个方向没有右转，不能设右转灯控');
  });

  it('待转区：前一个相位里同一进口道直行亮绿灯、左转不亮', () => {
    const { net, j } = junctionOf('cross');
    const { e } = crossArms(j);
    checkUndoRedo(net, planSetJunctionControl(net, j.nodeId, signal({ ...signalTemplate('fourPhase', j)!, waitingZones: [e] })));
    const two = { ...signalTemplate('twoPhase', j)!, waitingZones: [e] };
    expect(errorsOf(planSetJunctionControl(net, j.nodeId, signal(two)))).toContain('前一个相位没有先放行直行');
    // 左转在前、直行在后：前一个相位（循环意义上是最后一个）没有东进口直行
    const four = signalTemplate('fourPhase', j)!;
    const leftFirst = { ...four, phases: [four.phases[1]!, four.phases[0]!, four.phases[2]!, four.phases[3]!], waitingZones: [e] };
    expect(errorsOf(planSetJunctionControl(net, j.nodeId, signal(leftFirst)))).toContain('前一个相位没有先放行直行');
  });

  it('结构规则：相位数、绿灯、最短绿灯、相位差、重复', () => {
    const { net, j } = junctionOf('cross');
    const four = signalTemplate('fourPhase', j)!;
    const check = (plan: SignalPlan, re: RegExp) => expect(errorsOf(planSetJunctionControl(net, j.nodeId, signal(plan)))).toMatch(re);
    check({ ...four, phases: [four.phases[0]!] }, /至少要 2 个相位/);
    check({ ...four, phases: [{ ...four.phases[0]!, green: 4 }, ...four.phases.slice(1)] }, /绿灯 4 s 不在 5–120 s/);
    check({ ...four, phases: [{ ...four.phases[0]!, minGreen: 30 }, ...four.phases.slice(1)] }, /最短绿灯 30 s/);
    check({ ...four, offset: 86 }, /相位差 86 s 不在 0 到周期 86 s/);
    check({ ...four, offset: -1 }, /相位差/);
    check({ ...four, phases: [{ ...four.phases[0]!, movements: [...four.phases[0]!.movements, four.phases[0]!.movements[0]!] }, ...four.phases.slice(1)] }, /重复/);
    ok(planSetJunctionControl(net, j.nodeId, signal({ ...four, offset: 85, actuated: true })));
  });

  it('不是路口的节点拒绝', () => {
    const { net } = junctionOf('cross');
    const end = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 1)!;
    expect(errorsOf(planSetJunctionControl(net, end, { kind: 'signal' }))).toMatch(/不是路口/);
  });
});

describe('planSetApproachSign', () => {
  const sorted = (signs: ApproachSign[]) => [...signs].sort((a, b) => a.approach - b.approach);

  it('无信号路口增删标志；自动方式下以生效的标志为基础建出无信号；撤销重做逐字相同', () => {
    const { net, j } = junctionOf('mixedClass');
    const n = armAt(j, 90);
    const s = armAt(j, 270);
    checkUndoRedo(net, planSetApproachSign(net, j.nodeId, n, 'yield'));
    expect(net.getNode(j.nodeId)!.control).toEqual({
      kind: 'unsignalized',
      signs: sorted([
        { approach: n, sign: 'yield' },
        { approach: s, sign: 'stop' },
      ]),
    });
    checkUndoRedo(net, planSetApproachSign(net, j.nodeId, s, 'yield'));
    checkUndoRedo(net, planSetApproachSign(net, j.nodeId, n, 'stop'));
    checkUndoRedo(net, planSetApproachSign(net, j.nodeId, s, null));
    expect(net.getNode(j.nodeId)!.control).toEqual({ kind: 'unsignalized', signs: [{ approach: n, sign: 'stop' }] });
    expect(buildJunctionGeometry(net, j.nodeId)!.control).toEqual({ kind: 'unsignalized', signs: [{ approach: n, sign: 'stop' }], auto: false });
  });

  it('自动方式下只改一个支路的标志，另一个支路的默认停车让行还在；去掉一个进口的标志，其他进口的保留', () => {
    const changed = junctionOf('mixedClass');
    const n = armAt(changed.j, 90);
    const s = armAt(changed.j, 270);
    expect(changed.j.control).toEqual({
      kind: 'unsignalized',
      signs: sorted([
        { approach: n, sign: 'stop' },
        { approach: s, sign: 'stop' },
      ]),
      auto: true,
    });
    new UndoStack(changed.net).execute('北进口减速让行', ok(planSetApproachSign(changed.net, changed.j.nodeId, n, 'yield')).changeset);
    expect(buildJunctionGeometry(changed.net, changed.j.nodeId)!.control).toEqual({
      kind: 'unsignalized',
      signs: sorted([
        { approach: n, sign: 'yield' },
        { approach: s, sign: 'stop' },
      ]),
      auto: false,
    });

    const removed = junctionOf('mixedClass');
    new UndoStack(removed.net).execute('去掉南进口的标志', ok(planSetApproachSign(removed.net, removed.j.nodeId, s, null)).changeset);
    expect(removed.net.getNode(removed.j.nodeId)!.control).toEqual({ kind: 'unsignalized', signs: [{ approach: n, sign: 'stop' }] });
    expect(buildJunctionGeometry(removed.net, removed.j.nodeId)!.control).toEqual({
      kind: 'unsignalized',
      signs: [{ approach: n, sign: 'stop' }],
      auto: false,
    });
  });

  it('信号灯路口拒绝；自动方式下生效的标志没有变化时不改节点', () => {
    const cross = junctionOf('cross');
    expect(errorsOf(planSetApproachSign(cross.net, cross.j.nodeId, armAt(cross.j, 0), 'yield'))).toMatch(/信号灯路口/);
    const mixed = junctionOf('mixedClass');
    expect(ok(planSetApproachSign(mixed.net, mixed.j.nodeId, armAt(mixed.j, 0), null)).changeset.nodes.modified).toHaveLength(0);
    expect(ok(planSetApproachSign(mixed.net, mixed.j.nodeId, armAt(mixed.j, 90), 'stop')).changeset.nodes.modified).toHaveLength(0);
    expect(errorsOf(planSetApproachSign(mixed.net, mixed.j.nodeId, 99999, 'yield'))).toMatch(/没有驶入/);
  });
});
