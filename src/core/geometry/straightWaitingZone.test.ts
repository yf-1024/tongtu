import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../math/types';
import { distanceToSegment } from '../math/polygon';
import { dot, normalize, rightNormal, sub } from '../math/vec';
import { cloneNode } from '../commands/Changeset';
import { UndoStack } from '../commands/UndoStack';
import { planSetJunctionControl, straightZoneIssueIfSet } from '../network/controlOperations';
import { planResetLaneLinks, planSetTurnBan } from '../network/laneOperations';
import { RoadNetwork } from '../network/RoadNetwork';
import type { NodeId, RoadNode, SegmentId, SignalPlan } from '../network/types';
import { validateNetwork } from '../network/validate';
import { armAt, junctionFrom, mv } from '../testing/junctions';
import { MARKING_WIDTH, WAITING_ZONE_DASH, WAITING_ZONE_DASH_GAP } from './constants';
import { pointAt } from './controlMarkings';
import { GeometryCache } from './GeometryCache';
import { checkGeometryInvariants } from './invariants';
import { buildJunctionGeometry } from './junction';
import { signalTemplate } from './junctionControl';
import { signalPlanProblems, straightWaitingZoneProblem } from './signalPlanCheck';
import type { JunctionGeometry, LaneConnection } from './types';

// 直行待行区（docs/modules/junction-markings.md"待转区和直行待行区"）：条件、长度、太小不生成、交叉不生成、标线、联动、存档、撤销重做。

const xy = (p: { x: number; y: number }): Vec2 => ({ x: p.x, y: p.y });

function cross(cs: string, cs2 = cs): { net: RoadNetwork; j: JunctionGeometry } {
  return junctionFrom([
    [-150, 0, 150, 0, cs],
    [0, -150, 0, 150, cs2],
  ]);
}

/** 直接改节点的控制方式（绕过修改操作的校验）后重建路口几何。 */
function setPlan(net: RoadNetwork, id: NodeId, plan: SignalPlan): JunctionGeometry {
  const before = cloneNode(net.getNode(id)! as RoadNode);
  const after = cloneNode(before);
  after.control = { kind: 'signal', plan };
  net.applyChangeset({ nodes: { added: [], removed: [], modified: [{ before, after }] }, segments: { added: [], removed: [], modified: [] } }, 'forward');
  return buildJunctionGeometry(net, id)!;
}

const arms = (j: JunctionGeometry) => [0, 90, 180, 270].map((d) => armAt(j, d)) as [SegmentId, SegmentId, SegmentId, SegmentId];
const straightOf = (j: JunctionGeometry, s: SegmentId): LaneConnection[] =>
  j.connections.filter((c) => c.from.segment === s && c.turn === 'straight' && c.waitStop !== undefined);

describe('直行待行区的条件', () => {
  it('四相位（横向左转之后放本方向直行）的四个进口都能设，两相位都不能设', () => {
    const { j } = cross('arterial-4board-8');
    const four = signalTemplate('fourPhase', j)!;
    const two = signalTemplate('twoPhase', j)!;
    for (const a of arms(j)) {
      expect(straightWaitingZoneProblem(j, four, a)).toBeNull();
      expect(straightWaitingZoneProblem(j, two, a)).toMatch(/前一个相位/);
    }
    // 直行在左转之后（前一个相位是同一进口的左转）不能设；e 是第一对臂（模板的第一、二个相位）的进口
    const e = four.phases[0]!.movements[0]!.from;
    const leftFirst = { ...four, phases: [four.phases[1]!, four.phases[0]!, four.phases[2]!, four.phases[3]!] };
    expect(straightWaitingZoneProblem(j, leftFirst, e)).toMatch(/左转相位/);
    expect(signalPlanProblems(j, { ...two, straightWaitingZones: [e] })).toEqual([expect.stringContaining('前一个相位不是左转相位')]);
  });
});

describe('直行待行区的几何', () => {
  it('只给专用直行车道，停在前一个相位（横向左转）的路径第一次相交处之前 4 m；其余连接不变', () => {
    const { net, j } = cross('arterial-4board-8');
    const [e] = arms(j);
    const base = signalTemplate('fourPhase', j)!;
    const plain = setPlan(net, j.nodeId, base);
    const plan = { ...base, straightWaitingZones: [e] };
    const g = setPlan(net, j.nodeId, plan);
    const zone = straightOf(g, e);
    // 东进口两条专用直行车道；最外侧的直行、右转、左转合用的车道（非机动车道）不给
    expect(zone).toHaveLength(2);
    const dedicated = new Set(zone.map((c) => c.from.laneIndex));
    for (const c of g.connections.filter((x) => x.from.segment === e && dedicated.has(x.from.laneIndex))) expect(c.turn).toBe('straight');
    const prev = plan.phases[plan.phases.length - 1]!;
    const others = prev.movements
      .flatMap((m) => g.movements.find((x) => x.from === m.from && x.to === m.to)!.connections)
      .map((k) => g.connections[k]!.path.points.map(xy));
    expect(prev.movements.every((m) => g.movements.find((x) => x.from === m.from && x.to === m.to)!.turn === 'left')).toBe(true);
    const dist = (q: Vec2) => Math.min(...others.map((o) => Math.min(...o.slice(1).map((p, i) => distanceToSegment(q, o[i]!, p)))));
    for (const c of zone) {
      expect(c.waitStop!).toBeGreaterThan(20);
      expect(dist(xy(pointAt(c.path, c.waitStop! + 4)))).toBeLessThan(1e-6);
      for (let s = 0; s < c.waitStop! + 3.9; s += 0.5) expect(dist(xy(pointAt(c.path, s)))).toBeGreaterThan(1e-6);
    }
    // 东直行驶入的出口车道不再接横向左转的额外落点（laneConnections.ts 的 leftAlternates），其余连接不变
    const exits = new Set(zone.map((c) => `${c.to.segment}:${c.to.laneIndex}`));
    const key = (c: LaneConnection) => `${c.from.segment}:${c.from.laneIndex}>${c.to.segment}:${c.to.laneIndex}`;
    const dropped = plain.connections.filter((c) => !g.connections.some((x) => key(x) === key(c)));
    expect(dropped.length).toBeGreaterThan(0);
    for (const c of dropped) expect(c.alternate && exits.has(`${c.to.segment}:${c.to.laneIndex}`)).toBe(true);
    for (const c of g.connections) if (!zone.includes(c)) expect(c).toEqual(plain.connections.find((x) => key(x) === key(c)));
    expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
  });

  it('没有专用直行车道、路口太小（不到 WAITING_ZONE_MIN_LENGTH）、与其他待行区交叉时不生成，并给出原因', () => {
    // 次干路四车道：直行和左转、右转合用车道
    const small = cross('collector-4');
    const four = signalTemplate('fourPhase', small.j)!;
    expect(straightZoneIssueIfSet(small.net, small.j.nodeId, four, arms(small.j)[0])).toBe('noLane');

    const { net, j } = cross('arterial-4board-8');
    const [e, n, w, s] = arms(j);
    const ph = (...ms: { from: number; to: number }[]) => ({ movements: ms, green: 20 });
    // 东直行的前一个相位是南进口左转：它在路口东侧就穿过西行车道，待行区不到最短长度
    const tight: SignalPlan = {
      phases: [ph(mv(j, e, 'straight'), mv(j, w, 'straight')), ph(mv(j, e, 'left')), ph(mv(j, n, 'straight'), mv(j, s, 'straight')), ph(mv(j, n, 'left'), mv(j, s, 'left')), ph(mv(j, s, 'left'))],
      offset: 0,
      straightWaitingZones: [e],
    };
    expect(straightWaitingZoneProblem(j, tight, e)).toBeNull();
    // 还没设时按设上算，与设上后生成的结果一致
    expect(straightZoneIssueIfSet(net, j.nodeId, { ...tight, straightWaitingZones: [] }, e)).toBe('tooSmall');
    const plainTight = setPlan(net, j.nodeId, { ...tight, straightWaitingZones: [] });
    const gt = setPlan(net, j.nodeId, tight);
    expect(gt.straightZoneIssues).toEqual([{ approach: e, issue: 'tooSmall' }]);
    expect(straightOf(gt, e)).toHaveLength(0);
    // 放不出来的直行待行区不生效：横向左转驶入东直行出口车道的额外落点不去掉，连接与没设时相同
    expect(gt.connections.some((c) => c.alternate)).toBe(true);
    expect(gt.connections).toEqual(plainTight.connections);

    // 北左转待转区（前一个相位是南北直行）伸到路口中部；东直行的前一个相位只有西左转，它在路口西侧才穿过西行车道，
    // 东直行待行区伸过路口中部，与北左转待转区交叉
    const crossing: SignalPlan = {
      phases: [ph(mv(j, n, 'straight'), mv(j, s, 'straight')), ph(mv(j, n, 'left')), ph(mv(j, w, 'left')), ph(mv(j, e, 'straight'), mv(j, w, 'straight')), ph(mv(j, e, 'left'), mv(j, s, 'left'))],
      offset: 0,
      waitingZones: [n],
      straightWaitingZones: [e],
    };
    expect(straightWaitingZoneProblem(j, crossing, e)).toBeNull();
    const gc = setPlan(net, j.nodeId, crossing);
    expect(gc.straightZoneIssues).toEqual([{ approach: e, issue: 'crossing' }]);
    const waiting = gc.connections.filter((c) => c.waitStop !== undefined);
    expect(waiting.length).toBeGreaterThan(0);
    expect(waiting.every((c) => c.turn === 'left')).toBe(true);
    // 不设北待转区时放得下
    expect(straightZoneIssueIfSet(net, j.nodeId, { ...crossing, waitingZones: [], straightWaitingZones: [] }, e)).toBeNull();
  });

  it('标线：两侧白色虚线（15 cm，0.5 m / 0.5 m），前端停止线 0.3 m', () => {
    const { net, j } = cross('arterial-4board-8');
    const [e] = arms(j);
    const g = setPlan(net, j.nodeId, { ...signalTemplate('fourPhase', j)!, straightWaitingZones: [e] });
    const zone = straightOf(g, e);
    const raw = zone[0]!.path.points.map(xy);
    const d = normalize(sub(raw[1]!, raw[0]!));
    // 只看东进口直行待行区的标线：起点在东进口的停止线附近、沿直行方向
    const mine = g.markings.filter((m) => {
      if (m.kind !== 'waiting-zone' && m.kind !== 'waiting-zone-stop') return false;
      const q = xy(m.points[0]!);
      return Math.abs(dot(sub(q, raw[0]!), rightNormal(d))) < 6 && dot(sub(q, raw[0]!), d) > -1;
    });
    const edges = mine.filter((m) => m.kind === 'waiting-zone');
    const stops = mine.filter((m) => m.kind === 'waiting-zone-stop');
    expect(stops).toHaveLength(2);
    for (const m of stops) {
      expect(m.color).toBe('white');
      expect(m.width).toBe(0.3);
    }
    expect(edges.length).toBeGreaterThan(20);
    for (const m of edges) {
      expect(m.color).toBe('white');
      expect(m.width).toBe(MARKING_WIDTH);
      expect(MARKING_WIDTH).toBe(0.15);
      const len = Math.hypot(m.points[m.points.length - 1]!.x - m.points[0]!.x, m.points[m.points.length - 1]!.y - m.points[0]!.y);
      expect(len).toBeLessThanOrEqual(WAITING_ZONE_DASH + 1e-6);
    }
    expect(WAITING_ZONE_DASH).toBe(0.5);
    expect(WAITING_ZONE_DASH_GAP).toBe(0.5);
    // 两条相邻专用直行车道：三条边线（中间一条共用），边线横向离开路径中心 0、±1 个车道宽
    const sides = new Set(edges.map((m) => Math.round(dot(sub(xy(m.points[0]!), raw[0]!), rightNormal(d)) * 4) / 4));
    expect(sides.size).toBe(3);
  });
});

describe('直行待行区的联动、存档和撤销', () => {
  function configured() {
    const { net, j } = cross('arterial-4board-8');
    const [e, n, w, s] = arms(j);
    const plan = { ...signalTemplate('fourPhase', j)!, straightWaitingZones: [e, w] };
    const r = planSetJunctionControl(net, j.nodeId, { kind: 'signal', plan });
    if (!r.ok) throw new Error(r.errors.join('；'));
    return { net, j, e, n, w, s, r };
  }
  const planOf = (net: RoadNetwork, id: NodeId) => {
    const c = net.getNode(id)!.control;
    return c?.kind === 'signal' ? c.plan : undefined;
  };

  it('设直行待行区可以撤销重做，前后逐字相同；存档往返逐字相同', () => {
    const { net, j, r } = configured();
    if (!r.ok) return;
    const stack = new UndoStack(net);
    const before = JSON.stringify(net.contentJSON());
    stack.execute('直行待行区', r.changeset);
    const after = JSON.stringify(net.contentJSON());
    expect(after).toContain('straightWaitingZones');
    stack.undo();
    expect(JSON.stringify(net.contentJSON())).toBe(before);
    stack.redo();
    expect(JSON.stringify(net.contentJSON())).toBe(after);
    expect(validateNetwork(net)).toEqual([]);
    expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
    expect(buildJunctionGeometry(net, j.nodeId)!.connections.some((c) => c.turn === 'straight' && c.waitStop !== undefined)).toBe(true);
    const json = JSON.stringify(net.toJSON());
    expect(JSON.stringify(RoadNetwork.fromJSON(JSON.parse(json)).toJSON())).toBe(json);
  });

  it('设了直行待行区时一键禁止左转，存下的车道连接不含额外落点；之后去掉直行待行区，额外落点回来', () => {
    const { net, j, e, n, r } = configured();
    net.applyChangeset(r.changeset, 'forward');
    const ban = planSetTurnBan(net, j.nodeId, n, 'left', true);
    if (!ban.ok) throw new Error(ban.errors.join('；'));
    net.applyChangeset(ban.changeset, 'forward');
    const key = (l: { from: LaneConnection['from']; to: LaneConnection['to'] }) => `${l.from.segment}:${l.from.laneIndex}>${l.to.segment}:${l.to.laneIndex}`;
    const primary = new Set(buildJunctionGeometry(net, j.nodeId)!.connections.filter((c) => !c.alternate).map(key));
    const stored = net.getNode(j.nodeId)!.laneLinks!;
    expect(stored.length).toBeGreaterThan(0);
    for (const l of stored) expect(primary.has(key(l))).toBe(true);
    // 去掉直行待行区：南进口左转驶入东进口直行出口车道的额外落点回来
    const plan = planOf(net, j.nodeId)!;
    const off = planSetJunctionControl(net, j.nodeId, { kind: 'signal', plan: { ...plan, straightWaitingZones: [] } });
    if (!off.ok) throw new Error(off.errors.join('；'));
    net.applyChangeset(off.changeset, 'forward');
    const g = buildJunctionGeometry(net, j.nodeId)!;
    const exits = new Set(g.connections.filter((c) => c.from.segment === e && c.turn === 'straight').map((c) => `${c.to.segment}:${c.to.laneIndex}`));
    expect(g.connections.some((c) => c.alternate && exits.has(`${c.to.segment}:${c.to.laneIndex}`))).toBe(true);
  });

  it('结构规则：不是进口道、重复时报错', () => {
    const { net, j, e, r } = configured();
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    const plan = planOf(net, j.nodeId)!;
    const bad = planSetJunctionControl(net, j.nodeId, { kind: 'signal', plan: { ...plan, straightWaitingZones: [e, e] } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.join('；')).toContain('直行待行区里进口道');
  });

  it('车道连接变了、不再满足条件时同一变更集里去掉', () => {
    const { net, j, e, n, w, s, r } = configured();
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    // 北进口禁止左转：东西直行的前一个相位里还有南左转，保留
    const banN = planSetTurnBan(net, j.nodeId, n, 'left', true);
    if (!banN.ok) throw new Error(banN.errors.join('；'));
    net.applyChangeset(banN.changeset, 'forward');
    expect(planOf(net, j.nodeId)!.straightWaitingZones).toEqual([e, w]);
    // 南进口也禁止左转：南北左转的相位空了、删掉，东西直行的前一个相位变成南北直行，去掉
    const banS = planSetTurnBan(net, j.nodeId, s, 'left', true);
    if (!banS.ok) throw new Error(banS.errors.join('；'));
    net.applyChangeset(banS.changeset, 'forward');
    const plan = planOf(net, j.nodeId)!;
    expect(plan.phases).toHaveLength(3);
    expect(plan.straightWaitingZones).toBeUndefined();
    expect(validateNetwork(net)).toEqual([]);
    expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
    const reset = planResetLaneLinks(net, j.nodeId);
    expect(reset.ok).toBe(true);
  });
});
