import { describe, expect, it } from 'vitest';
import { type Changeset, cloneNode } from '../commands/Changeset';
import { UndoStack } from '../commands/UndoStack';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { buildJunctionGeometry } from '../geometry/junction';
import { signalTemplate } from '../geometry/junctionControl';
import { signalPlanProblems } from '../geometry/signalPlanCheck';
import type { JunctionGeometry } from '../geometry/types';
import { armAt, junctionOf, mv } from '../testing/junctions';
import { planRoad, v } from '../testing/scenarios';
import { planSetJunctionControl } from './controlOperations';
import { planResetLaneLinks, planSetTurnBan } from './laneOperations';
import { planRemoveSegment } from './operations';
import { RoadNetwork } from './RoadNetwork';
import type { JunctionControl, NodeId, RoadNode, SegmentId, SignalPlan } from './types';
import { validateNetwork } from './validate';

function apply(net: RoadNetwork, r: { ok: true; changeset: Changeset } | { ok: false; errors: string[] }): void {
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
}

/** 直接改节点的 control（值为 undefined 时删掉）。 */
function setNode(net: RoadNetwork, id: NodeId, patch: Partial<Pick<RoadNode, 'control'>>): void {
  const before = cloneNode(net.getNode(id)! as RoadNode);
  const after: RoadNode = { ...cloneNode(before), ...patch };
  if (after.control === undefined) delete after.control;
  net.applyChangeset({ nodes: { added: [], removed: [], modified: [{ before, after }] }, segments: { added: [], removed: [], modified: [] } }, 'forward');
}

function nodeAt(net: RoadNetwork, x: number, y: number): NodeId {
  return net.nodeIds().find((id) => {
    const p = net.getNode(id)!.position;
    return Math.hypot(p.x - x, p.y - y) < 0.5;
  })!;
}

/** control 里引用的全部路段。 */
function referenced(c: JunctionControl | undefined): SegmentId[] {
  const out: SegmentId[] = [];
  if (c?.kind === 'unsignalized') out.push(...c.signs.map((s) => s.approach));
  if (c?.kind === 'signal' && c.plan) {
    for (const p of c.plan.phases) for (const m of p.movements) out.push(m.from, m.to);
    out.push(...(c.plan.controlledRight ?? []), ...(c.plan.waitingZones ?? []));
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

function expectValid(net: RoadNetwork): void {
  expect(validateNetwork(net)).toEqual([]);
  expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
}

const planOf = (net: RoadNetwork, id: NodeId): SignalPlan | undefined => {
  const c = net.getNode(id)!.control;
  return c?.kind === 'signal' ? c.plan : undefined;
};

/** 十字路口设好四相位（东进口受灯控右转、待转区）。 */
function configuredCross(): { net: RoadNetwork; j: JunctionGeometry; e: SegmentId } {
  const { net, j } = junctionOf('cross');
  const e = armAt(j, 0);
  const plan = { ...signalTemplate('fourPhase', j, { controlledRight: [e] })!, waitingZones: [e], offset: 7 };
  apply(net, planSetJunctionControl(net, j.nodeId, { kind: 'signal', plan }));
  expectValid(net);
  return { net, j, e };
}

describe('臂变了：保留还有效的设定', () => {
  it('接上新路：原有相位保留，新路的流向加一个新相位并提示', () => {
    const { net, j, e } = configuredCross();
    const old = planOf(net, j.nodeId)!;
    const r = planRoad(net, v(0, 0), v(80, -80));
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.controlReset).toEqual([]);
    expect(r.warnings).toContain('路口接上新路，信号配时里加了一个新路的相位');
    net.applyChangeset(r.changeset, 'forward');
    const plan = planOf(net, j.nodeId)!;
    expect(plan.offset).toBe(old.offset);
    expect(plan.controlledRight).toEqual([e]);
    // 原有相位的绿灯时间不变，新相位排在最后
    expect(plan.phases.slice(0, old.phases.length).map((p) => p.green)).toEqual(old.phases.map((p) => p.green));
    expect(plan.phases.length).toBe(old.phases.length + 1);
    expectValid(net);
  });

  it('删掉一条臂：相位里去掉这条臂的流向，其余保留；撤销后恢复', () => {
    const { net, j } = configuredCross();
    const before = JSON.stringify(net.contentJSON());
    const gone = armAt(j, 90);
    const r = planRemoveSegment(net, gone);
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.controlReset).toEqual([]);
    const stack = new UndoStack(net);
    stack.execute('拆路', r.changeset);
    const plan = planOf(net, j.nodeId)!;
    expect(referenced(net.getNode(j.nodeId)!.control)).not.toContain(gone);
    expect(referenced(net.getNode(j.nodeId)!.control).length).toBeGreaterThan(0);
    expect(plan.offset).toBeLessThan(plan.phases.length * 200);
    expectValid(net);
    stack.undo();
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });
});

describe('切分、接缝合并：引用改指新路段', () => {
  it('修路切分东臂，再拆掉这条路合回接缝', () => {
    const { net, j, e } = configuredCross();
    const original = net.getNode(j.nodeId)!.control!;
    const r = planRoad(net, v(50, -60), v(50, 60));
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.controlReset).toEqual([]);
    net.applyChangeset(r.changeset, 'forward');
    const node = net.getNode(j.nodeId)!;
    expect(node.segments).not.toContain(e);
    const newE = armAt(buildJunctionGeometry(net, j.nodeId)!, 0);
    expect(referenced(node.control)).toEqual([...node.segments].sort((a, b) => a - b));
    const ren = (s: SegmentId) => (s === e ? newE : s);
    expect(JSON.stringify(node.control)).toBe(
      JSON.stringify(original).replace(new RegExp(`(?<=[:\\[,])${e}(?=[,}\\]])`, 'g'), String(newE)),
    );
    expect(planOf(net, j.nodeId)!.waitingZones).toEqual([ren(e)]);
    expect(signalPlanProblems(buildJunctionGeometry(net, j.nodeId)!, planOf(net, j.nodeId)!)).toEqual([]);
    expectValid(net);

    // 拆掉穿过东臂的路（两段），(50, 0) 成为接缝被合掉，中心路口的引用改指合成的路段
    const mid = nodeAt(net, 50, 0);
    const crossing = net.getNode(mid)!.segments.filter((s) => {
      const seg = net.getSegment(s)!;
      return Math.abs(net.getNode(seg.start)!.position.x - net.getNode(seg.end)!.position.x) < 1;
    });
    expect(crossing).toHaveLength(2);
    for (const sid of crossing) {
      const rr = planRemoveSegment(net, sid);
      if (!rr.ok) throw new Error(rr.errors.join('；'));
      expect(rr.controlReset).toEqual([]);
      net.applyChangeset(rr.changeset, 'forward');
    }
    expect(net.getNode(mid)).toBeUndefined();
    const after = net.getNode(j.nodeId)!;
    const mergedE = armAt(buildJunctionGeometry(net, j.nodeId)!, 0);
    expect(mergedE).not.toBe(newE);
    expect(referenced(after.control)).toEqual([...after.segments].sort((a, b) => a - b));
    expect(signalPlanProblems(buildJunctionGeometry(net, j.nodeId)!, planOf(net, j.nodeId)!)).toEqual([]);
    expectValid(net);
  });
});

describe('车道连接变了：整理配时方案', () => {
  it('禁止左转后左转流向从相位里去掉、待转区去掉、空相位删掉；恢复后左转跟直行放行', () => {
    const { net, j, e } = configuredCross();
    const w = armAt(j, 180);
    const banE = planSetTurnBan(net, j.nodeId, e, 'left', true);
    if (!banE.ok) throw new Error(banE.errors.join('；'));
    expect(banE.controlReset).toEqual([]);
    net.applyChangeset(banE.changeset, 'forward');
    let plan = planOf(net, j.nodeId)!;
    expect(plan.phases).toHaveLength(4);
    expect(plan.phases[1]!.movements).toEqual([mv(j, w, 'left')]);
    expect(plan.waitingZones).toBeUndefined();
    expect(plan.controlledRight).toEqual([e]);
    expect(plan.offset).toBe(7);
    expectValid(net);

    apply(net, planSetTurnBan(net, j.nodeId, w, 'left', true));
    plan = planOf(net, j.nodeId)!;
    expect(plan.phases).toHaveLength(3);
    expect(signalPlanProblems(buildJunctionGeometry(net, j.nodeId)!, plan)).toEqual([]);

    // 恢复：左转回到同一进口道直行亮绿灯的相位（与对向直行冲突，来自相对的臂，允许）
    apply(net, planResetLaneLinks(net, j.nodeId));
    plan = planOf(net, j.nodeId)!;
    expect(plan.phases).toHaveLength(3);
    expect(plan.phases[0]!.movements).toContainEqual(mv(j, e, 'left'));
    expect(plan.phases[0]!.movements).toContainEqual(mv(j, w, 'left'));
    expectValid(net);
  });

  it('剩下不到 2 个相位时恢复自动配时', () => {
    const { net, j } = junctionOf('tee');
    const [e, n, w] = [0, 90, 180].map((d) => armAt(j, d)) as [SegmentId, SegmentId, SegmentId];
    const plan: SignalPlan = {
      phases: [
        { movements: [mv(j, e, 'straight'), mv(j, w, 'straight'), mv(j, w, 'left')], green: 30 },
        { movements: [mv(j, n, 'left')], green: 20 },
      ],
      offset: 0,
    };
    apply(net, planSetJunctionControl(net, j.nodeId, { kind: 'signal', plan }));
    const r = planSetTurnBan(net, j.nodeId, n, 'left', true);
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.controlReset).toEqual([j.nodeId]);
    net.applyChangeset(r.changeset, 'forward');
    expect(net.getNode(j.nodeId)!.control).toEqual({ kind: 'signal' });
    const c = buildJunctionGeometry(net, j.nodeId)!.control!;
    expect(c.kind === 'signal' && c.autoPlan).toBe(true);
    expectValid(net);
  });
});

describe('存档', () => {
  it('带路口控制的路网存取前后相同；不带新字段的旧存档照常读取', () => {
    const { net, j } = configuredCross();
    const mixed = junctionOf('mixedClass');
    const json = JSON.stringify(net.toJSON());
    const back = RoadNetwork.fromJSON(JSON.parse(json));
    expect(JSON.stringify(back.toJSON())).toBe(json);
    expect(back.getNode(j.nodeId)!.control).toEqual(net.getNode(j.nodeId)!.control);

    apply(mixed.net, planSetJunctionControl(mixed.net, mixed.j.nodeId, { kind: 'unsignalized', signs: [{ approach: armAt(mixed.j, 90), sign: 'stop' }] }));
    const text = JSON.stringify(mixed.net.toJSON());
    expect(JSON.stringify(RoadNetwork.fromJSON(JSON.parse(text)).toJSON())).toBe(text);

    const oldText = JSON.stringify(junctionOf('cross').net.toJSON());
    expect(oldText).not.toMatch(/control/);
    const loaded = RoadNetwork.fromJSON(JSON.parse(oldText));
    expect(JSON.stringify(loaded.toJSON())).toBe(oldText);
    expect(validateNetwork(loaded)).toEqual([]);
  });

  it('类型不对时报中文错误', () => {
    const { net, j } = junctionOf('cross');
    const bad = (patch: Record<string, unknown>) => {
      const data = JSON.parse(JSON.stringify(net.toJSON()));
      Object.assign(data.nodes.find((n: { id: number }) => n.id === j.nodeId), patch);
      return () => RoadNetwork.fromJSON(data);
    };
    expect(bad({ control: { kind: 'roundabout' } })).toThrow(/路口控制的种类/);
    expect(bad({ control: { kind: 'signal', plan: { phases: 'x', offset: 0 } } })).toThrow(/plan.phases 不是数组/);
    expect(bad({ control: { kind: 'unsignalized', signs: [{ approach: 1, sign: 'give-way' }] } })).toThrow(/让行标志的种类/);
  });

  it('旧存档里的 guideLines（已删掉的左转导向线设置）读入时忽略', () => {
    const { net, j } = junctionOf('cross');
    const text = JSON.stringify(net.toJSON());
    const data = JSON.parse(text);
    Object.assign(data.nodes.find((n: { id: number }) => n.id === j.nodeId), { guideLines: [{ approach: armAt(j, 0), bulge: 2 }] });
    const loaded = RoadNetwork.fromJSON(data);
    expect(JSON.stringify(loaded.toJSON())).toBe(text);
    expect(validateNetwork(loaded)).toEqual([]);
  });
});

describe('validateNetwork：路口控制的结构', () => {
  it('只在路口上、引用这个路口的臂、不重复', () => {
    const { net, j } = junctionOf('cross');
    const e = armAt(j, 0);
    const end = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 1)!;
    setNode(net, end, { control: { kind: 'signal' } });
    expect(validateNetwork(net).join('；')).toMatch(/不是路口/);
    setNode(net, end, { control: undefined });
    expect(validateNetwork(net)).toEqual([]);

    setNode(net, j.nodeId, {
      control: { kind: 'unsignalized', signs: [{ approach: e, sign: 'yield' }, { approach: e, sign: 'stop' }, { approach: 99999, sign: 'stop' }] },
    });
    const msg = validateNetwork(net).join('；');
    expect(msg).toMatch(/让行标志里进口道 \d+ 出现了两次/);
    expect(msg).toMatch(/路段 99999 不是这个路口的臂/);
  });
});

describe('臂变了：无信号标志和掉头开口', () => {
  it('接上新路：无信号路口的让行标志保留，删掉被拆臂的标志', () => {
    const { net, j } = junctionOf('cross');
    const signs = [armAt(j, 0), armAt(j, 90)].map((approach) => ({ approach, sign: 'stop' as const }));
    apply(net, planSetJunctionControl(net, j.nodeId, { kind: 'unsignalized', signs }));
    const gone = armAt(j, 90);
    const r = planRemoveSegment(net, gone);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const c = net.getNode(j.nodeId)!.control;
    expect(c?.kind === 'unsignalized' && c.signs.map((s) => s.approach)).toEqual([armAt(j, 0)]);
    expectValid(net);
  });
});
