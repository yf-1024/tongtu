import { describe, expect, it } from 'vitest';
import { UndoStack } from '../commands/UndoStack';
import { addRoad, buildScenario, v } from '../testing/scenarios';
import { approachOptions, approachProblems, defaultLength, defaultTaper } from './approachRules';
import { armMotorLanes } from './laneLinks';
import { type LaneEditResult, planApproachWidening, planSetTurnBan } from './laneOperations';
import { mainSplitSite } from './mainCrossSite';
import { planRemoveSegment } from './operations';
import { approachLaneAt } from './laneLinks';
import { RoadNetwork } from './RoadNetwork';
import { approachFits, segmentProfile } from './segmentProfile';
import type { NodeId, SegmentId } from './types';
import { validateNetwork } from './validate';

function ok(r: LaneEditResult): Extract<LaneEditResult, { ok: true }> {
  if (!r.ok) throw new Error(r.errors.join('；'));
  return r;
}

/** 十字路口中心节点和驶向它的一条路段（中心节点在这条路段的 end 一端）。 */
function crossArm(net: RoadNetwork): { nid: NodeId; sid: SegmentId } {
  const nid = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 4)!;
  const sid = net.getNode(nid)!.segments.find((s) => net.getSegment(s)!.end === nid)!;
  return { nid, sid };
}

describe('可行性表（任务说明"可行性计算规则和结果"）', () => {
  const net = new RoadNetwork();
  const fit = (id: string) => approachFits(net.getCrossSection(id)!, 'end');
  it.each([
    ['collector-4', 'shift', 3.5, null, 2, 1],
    ['collector-3board-4', 'shift', 3.5, null, 2, 1],
    ['arterial-3board-6-barrier', 'shift', 3.5, null, 3, 2],
    ['arterial-4board-6', 'median', 3.375, 2, 3, 3],
    ['arterial-4board-8', 'median', 3.5, 2.5, 4, 4],
  ] as const)('%s：%s，进口车道 %s m，分隔带 %s m，出口道 %s→%s 条', (id, method, w, median, before, after) => {
    const r = fit(id);
    if (!r.ok) throw new Error(r.reasons.join('；'));
    expect(r.layout).toMatchObject({ method, laneWidth: w, medianWidth: median, exitBefore: before, exitAfter: after });
  });

  it('支路、单行道放不下，原因逐种给出', () => {
    const r = fit('local-2');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reasons).toEqual(['没有中央分隔带', '出口道只有 1 条车道，缩到 3.25 m 后进口车道每条只有 1.88 m，低于 3.25 m', '缩窄后进口车道每条只有 1.75 m，低于 3 m']);
    expect(fit('local-oneway-2').ok).toBe(false);
    expect(approachFits(net.getCrossSection('local-oneway-2')!, 'start')).toEqual({ ok: false, reasons: ['这一端没有驶入路口的机动车道'] });
  });

  it('多条新车道、出口道展宽只能压缩中央分隔带', () => {
    const cs = net.getCrossSection('arterial-4board-8')!;
    const r = approachFits(cs, 'end', 'shift', { lanes: 2 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reasons).toEqual(['多条新车道和出口道展宽只能压缩中央分隔带']);
    expect(approachFits(cs, 'end', 'narrow', { exitLanes: 1 }).ok).toBe(false);
  });

  it('起点一端与终点一端左右镜像', () => {
    const cs = net.getCrossSection('collector-4')!;
    const a = approachFits(cs, 'end');
    const b = approachFits(cs, 'start');
    if (!a.ok || !b.ok) throw new Error('放不下');
    expect([...b.layout.widths].reverse()).toEqual(a.layout.widths);
  });
});

describe('默认长度', () => {
  it('渐变段：70% 限速 3 s 横移，不短于等级最小值', () => {
    expect(defaultTaper('local', 30)).toBe(20);
    expect(defaultTaper('collector', 40)).toBe(25);
    expect(defaultTaper('collector', 50)).toBe(30);
    expect(defaultTaper('arterial', 50)).toBe(30);
    expect(defaultTaper('arterial', 60)).toBe(35);
  });
  it('展宽段：相交道路是支路取下限、次干路取中值、主干路取上限', () => {
    expect(defaultLength('collector', 'local')).toBe(50);
    expect(defaultLength('collector', 'collector')).toBe(60);
    expect(defaultLength('arterial', 'arterial')).toBe(90);
  });
});

describe('planApproachWidening', () => {
  it('collector-4 十字路口加左转：中线偏移，新车道编号接在基本车道之后，可以撤销重做，存档往返不变', () => {
    const net = buildScenario('cross');
    const { nid, sid } = crossArm(net);
    const options = approachOptions(net, net.getSegment(sid)!, 'end')!;
    const left = options.find((o) => o.turn === 'left')!;
    expect(left.reasons).toEqual([]);
    expect(left.layout!.method).toBe('shift');
    const r = ok(planApproachWidening(net, sid, 'end', { turn: 'left', length: 50, taper: left.taper }));
    const stack = new UndoStack(net);
    const before = JSON.stringify(net.contentJSON());
    stack.execute('进口道展宽', r.changeset);
    const after = JSON.stringify(net.contentJSON());
    expect(net.getSegment(sid)!.endApproach).toEqual({ turn: 'left', length: 50, taper: 25 });
    const p = segmentProfile(net, net.getSegment(sid)!);
    expect(p.approaches.end!.newLanes[0]).toBe(net.getCrossSection('collector-4')!.elements.filter((e) => e.kind === 'lane').length);
    expect(validateNetwork(net)).toEqual([]);
    // 驶入路口的车道多了新车道，对向出口道少了减掉的那条
    const arm = armMotorLanes(net, nid).find((a) => a.segmentId === sid)!;
    expect(arm.inbound).toHaveLength(3);
    expect(arm.inbound[2]).toBe(p.approaches.end!.newLanes[0]);
    expect(arm.outbound).toHaveLength(1);
    expect(RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON()))).getSegment(sid)!.endApproach).toEqual(net.getSegment(sid)!.endApproach);
    stack.undo();
    expect(JSON.stringify(net.contentJSON())).toBe(before);
    stack.redo();
    expect(JSON.stringify(net.contentJSON())).toBe(after);
  });

  it('放不下时拒绝并说明原因：支路、展宽段短于下限、路段太短', () => {
    const net = buildScenario('cross');
    const { sid } = crossArm(net);
    const r1 = planApproachWidening(net, sid, 'end', { turn: 'left', length: 40, taper: 25 });
    expect(r1.ok ? '' : r1.errors.join('；')).toMatch(/展宽段不能短于 50 m/);
    const r2 = planApproachWidening(net, sid, 'end', { turn: 'left', length: 200, taper: 25 });
    expect(r2.ok ? '' : r2.errors.join('；')).toMatch(/路段太短/);
    const tee = buildScenario('tee');
    const branch = tee.segmentIds().find((s) => tee.getCrossSection(tee.getSegment(s)!.crossSectionId)!.id === 'local-2')!;
    const end = tee.getNode(tee.getSegment(branch)!.start)!.segments.length === 3 ? 'start' : 'end';
    const opts = approachOptions(tee, tee.getSegment(branch)!, end)!;
    expect(opts.every((o) => o.reasons.length > 0)).toBe(true);
  });

  it('删掉一条相交道路后节点不再是路口：展宽在同一个变更集里清掉并提示', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-150, 0), v(150, 0), { cs: 'arterial-4board-6' });
    addRoad(net, v(0, 0), v(0, 120), { cs: 'collector-4' });
    const nid = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 3)!;
    const sid = net.getNode(nid)!.segments.find((s) => net.getSegment(s)!.end === nid && net.getCrossSection(net.getSegment(s)!.crossSectionId)!.id === 'arterial-4board-6')!;
    net.applyChangeset(ok(planApproachWidening(net, sid, 'end', { turn: 'left', length: 70, taper: 35 })).changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    const branch = net.getNode(nid)!.segments.find((s) => net.getCrossSection(net.getSegment(s)!.crossSectionId)!.id === 'collector-4')!;
    const r = planRemoveSegment(net, branch);
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.warnings.join('；')).toMatch(/进口道展宽已取消/);
    net.applyChangeset(r.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    expect(net.segmentIds().every((s) => !net.getSegment(s)!.endApproach && !net.getSegment(s)!.startApproach)).toBe(true);
  });

  it('在展宽段内接一条新路：展宽取消并提示', () => {
    const net = buildScenario('cross');
    const { sid } = crossArm(net);
    net.applyChangeset(ok(planApproachWidening(net, sid, 'end', { turn: 'left', length: 50, taper: 25 })).changeset, 'forward');
    const seg = net.getSegment(sid)!;
    const a = net.getNode(seg.start)!.position;
    const b = net.getNode(seg.end)!.position;
    const mid = { x: b.x + (a.x - b.x) * 0.5, y: b.y + (a.y - b.y) * 0.5 };
    const dx = b.y - a.y;
    const dy = a.x - b.x;
    const n = Math.hypot(dx, dy);
    const r = addRoad(net, mid, { x: mid.x + (dx / n) * 80, y: mid.y + (dy / n) * 80 }, { cs: 'local-2' });
    expect(r.warnings.join('；')).toMatch(/进口道展宽/);
    expect(validateNetwork(net)).toEqual([]);
  });

  it('两端都有展宽的路段被切开再合回：终点节点车道连接里新车道的编号跟着改', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-400, 0), v(400, 0), { cs: 'arterial-4board-6' });
    addRoad(net, v(-200, -150), v(-200, 150), { cs: 'collector-4' });
    addRoad(net, v(200, -150), v(200, 150), { cs: 'collector-4' });
    const at = (x: number) => net.nodeIds().find((id) => Math.hypot(net.getNode(id)!.position.x - x, net.getNode(id)!.position.y) < 1)!;
    const sid = net.segmentIds().find((s) => {
      const g = net.getSegment(s)!;
      return new Set([g.start, g.end]).has(at(-200)) && new Set([g.start, g.end]).has(at(200));
    })!;
    const seg0 = net.getSegment(sid)!;
    net.applyChangeset(ok(planApproachWidening(net, sid, 'start', { turn: 'left', length: 70, taper: 35 })).changeset, 'forward');
    net.applyChangeset(ok(planApproachWidening(net, sid, 'end', { turn: 'left', length: 70, taper: 35 })).changeset, 'forward');
    // 终点节点改过车道连接：禁止另一条臂掉头，连接覆盖里含这条路段终点一端的新车道
    const far = seg0.end;
    const other = net.getNode(far)!.segments.find((s) => s !== sid)!;
    net.applyChangeset(ok(planSetTurnBan(net, far, other, 'uturn', true)).changeset, 'forward');
    const newLane = approachLaneAt(net, net.getSegment(sid)!, far)[0];
    expect(net.getNode(far)!.laneLinks!.some((l) => l.from.segment === sid && l.from.laneIndex === newLane)).toBe(true);

    // 只改长度不动车道连接；换转向时这条臂的连接恢复默认并提示
    const longer = ok(planApproachWidening(net, sid, 'end', { turn: 'left', length: 80, taper: 35 }));
    expect(longer.warnings).toEqual([]);
    expect(longer.changeset.nodes.modified).toEqual([]);
    expect(ok(planApproachWidening(net, sid, 'end', { turn: 'right', length: 70, taper: 35 })).warnings.join('；')).toMatch(/恢复默认/);

    const check = () => {
      expect(validateNetwork(net)).toEqual([]);
      const links = net.getNode(far)!.laneLinks!;
      const arm = net.getNode(far)!.segments.find((s) => approachLaneAt(net, net.getSegment(s)!, far).length > 0)!;
      const lane = approachLaneAt(net, net.getSegment(arm)!, far)[0];
      expect(links.some((l) => l.from.segment === arm && l.from.laneIndex === lane)).toBe(true);
    };
    const branch = addRoad(net, v(0, 0), v(0, 120), { cs: 'local-2' });
    check();
    const added = branch.changeset.segments.added.find((s) => net.getCrossSection(s.crossSectionId)!.id === 'local-2')!;
    const r = planRemoveSegment(net, added.id);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    check();
  });
});

/** 两条 arterial-4board-6 垂直相交的十字路口（中央有分隔带，三种做法都可能放得下）。 */
function arterialCross(): RoadNetwork {
  const net = new RoadNetwork();
  addRoad(net, v(-200, 0), v(200, 0), { cs: 'arterial-4board-6' });
  addRoad(net, v(0, -200), v(0, 200), { cs: 'arterial-4board-6' });
  return net;
}

describe('玩家选做法和渐变段长度', () => {
  it('三种做法各自给出放不放得下；collector-4 没有中央分隔带不能压缩，进口车道缩到 2.33 m 不能缩窄', () => {
    const net = buildScenario('cross');
    const { sid } = crossArm(net);
    const left = approachOptions(net, net.getSegment(sid)!, 'end')!.find((o) => o.turn === 'left')!;
    const by = Object.fromEntries(left.methods.map((m) => [m.method, m.reasons]));
    expect(by['median']!.length).toBeGreaterThan(0);
    expect(by['shift']).toEqual([]);
    expect(by['narrow']!.join('；')).toContain('低于 3 m');
    expect(left.method).toBeUndefined();
    expect(left.minTaper).toBe(25);
    expect(left.maxTaper).toBeGreaterThanOrEqual(left.taper);
  });

  it('选中线偏移：存下做法，车道布置按它算，存档往返不变，改回自动后与默认一致', () => {
    const net = arterialCross();
    const { sid } = crossArm(net);
    const auto = ok(planApproachWidening(net, sid, 'end', { turn: 'left', length: 90, taper: 35 }));
    const autoNet = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    autoNet.applyChangeset(auto.changeset, 'forward');
    expect(autoNet.getSegment(sid)!.endApproach).toEqual({ turn: 'left', length: 90, taper: 35 });
    expect(segmentProfile(autoNet, autoNet.getSegment(sid)!).approaches.end!.layout.method).toBe('median');
    net.applyChangeset(ok(planApproachWidening(net, sid, 'end', { turn: 'left', length: 90, taper: 35, method: 'shift' })).changeset, 'forward');
    expect(net.getSegment(sid)!.endApproach).toEqual({ turn: 'left', length: 90, taper: 35, method: 'shift' });
    expect(segmentProfile(net, net.getSegment(sid)!).approaches.end!.layout.method).toBe('shift');
    expect(validateNetwork(net)).toEqual([]);
    const back = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    expect(back.getSegment(sid)!.endApproach).toEqual(net.getSegment(sid)!.endApproach);
    net.applyChangeset(ok(planApproachWidening(net, sid, 'end', { turn: 'left', length: 90, taper: 35 })).changeset, 'forward');
    expect(net.getSegment(sid)!.endApproach).toEqual({ turn: 'left', length: 90, taper: 35 });
  });

  it('选的做法放不下时拒绝', () => {
    const net = buildScenario('cross');
    const { sid } = crossArm(net);
    const r = planApproachWidening(net, sid, 'end', { turn: 'left', length: 50, taper: 25, method: 'median' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join('；')).toContain('中央分隔带');
  });

  it('渐变段长度：不短于等级最小值，不长于上限；合法值保存', () => {
    const net = buildScenario('cross');
    const { sid } = crossArm(net);
    const short = planApproachWidening(net, sid, 'end', { turn: 'left', length: 50, taper: 20 });
    expect(short.ok).toBe(false);
    if (!short.ok) expect(short.errors.join('；')).toContain('不能短于 25 m');
    expect(planApproachWidening(net, sid, 'end', { turn: 'left', length: 50, taper: 85 }).ok).toBe(false);
    net.applyChangeset(ok(planApproachWidening(net, sid, 'end', { turn: 'left', length: 50, taper: 30 })).changeset, 'forward');
    expect(net.getSegment(sid)!.endApproach!.taper).toBe(30);
  });

  it('换做法时车道位置变了：这个进口的车道连接恢复默认并提示', () => {
    const net = arterialCross();
    const { nid, sid } = crossArm(net);
    net.applyChangeset(ok(planApproachWidening(net, sid, 'end', { turn: 'left', length: 90, taper: 35 })).changeset, 'forward');
    net.applyChangeset(ok(planSetTurnBan(net, nid, sid, 'uturn', true)).changeset, 'forward');
    expect(net.getNode(nid)!.laneLinks).toBeDefined();
    const r = ok(planApproachWidening(net, sid, 'end', { turn: 'left', length: 90, taper: 35, method: 'shift' }));
    expect(r.warnings.join('；')).toContain('恢复默认');
  });
});

describe('主路下穿段的展宽（#267）', () => {
  const net = buildScenario('mainSideUnderpass');
  const junction = net.nodeIds().find((id) => mainSplitSite(net, id))!;
  const seg = net.getSegment(mainSplitSite(net, junction)!.inSeg)!;
  const w = seg.endApproach!;

  it('自动展宽压完中分带还放得下槽和护栏带；压到槽墙以内或换别的做法时置灰并说明原因', () => {
    // 中分带 44 m 压掉两侧各 2 条 3.625 m 的新车道和出口道（余宽 0.75 m 并进车道，共 14.5 m），剩 29.5 m = 槽 27.5 m 加两侧墙厚、净宽 2 m
    expect(segmentProfile(net, seg).approaches.end!.layout.medianWidth).toBeCloseTo(29.5, 9);
    expect(approachProblems(net, seg, 'end', w)).toEqual([]);
    expect(approachProblems(net, seg, 'end', { ...w, lanes: 3, exitLanes: 3 })).toContain(
      '压缩后中央分隔带只剩 22.3 m，槽和护栏带要 29.5 m',
    );
    expect(approachProblems(net, seg, 'end', { ...w, lanes: 1, exitLanes: 0, method: 'shift' })).toContain(
      '主路下穿段只能压缩中央分隔带',
    );
    const option = approachOptions(net, seg, 'end')!.find((o) => o.turn === 'right')!;
    expect(option.methods.find((m) => m.method === 'shift')!.reasons).toContain('主路下穿段只能压缩中央分隔带');
  });
});
