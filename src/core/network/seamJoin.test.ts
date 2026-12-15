import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../math/types';
import { UndoStack } from '../commands/UndoStack';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { addRoad, planRoad, roadRequest, v } from '../testing/scenarios';
import { totalWidth } from './crossSections';
import { planSetSegmentTraffic } from './laneOperations';
import { type AddRoadRequest, type PlanResult, planAddRoad, planRemoveSegment } from './operations';
import { RoadNetwork } from './RoadNetwork';
import type { NodeId } from './types';
import { validateNetwork } from './validate';

// 笔直续画自动合成一段、变宽相接按整条路量长度（docs/modules/road-planning.md"接缝和断头附近""变宽相接"）。

const content = (net: RoadNetwork) => JSON.stringify(net.contentJSON());

function nodeAt(net: RoadNetwork, p: Vec2): NodeId | undefined {
  return net.nodeIds().find((id) => {
    const n = net.getNode(id)!.position;
    return Math.hypot(n.x - p.x, n.y - p.y) < 0.5;
  });
}

/** 规划结果按撤销栈执行，检查撤销、重做逐字相同。 */
function executeWithUndo(net: RoadNetwork, r: PlanResult): void {
  if (!r.ok) throw new Error(r.errors.join('；'));
  const undo = new UndoStack(net);
  const before = content(net);
  undo.execute('修路', r.changeset);
  const after = content(net);
  expect(validateNetwork(net)).toEqual([]);
  undo.undo();
  expect(content(net)).toBe(before);
  undo.redo();
  expect(content(net)).toBe(after);
}

function expectValid(net: RoadNetwork): void {
  expect(validateNetwork(net)).toEqual([]);
  expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
}

describe('续画自动合成一段', () => {
  it('笔直分三次画：只剩一段，曲线就是整条直线；撤销一次撤回一次续画', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    addRoad(net, v(100, 0), v(250, 0));
    executeWithUndo(net, planRoad(net, v(250, 0), v(400, 0)));
    expect(net.segmentCount).toBe(1);
    expect(net.nodeIds().length).toBe(2);
    const id = net.segmentIds()[0]!;
    expect(net.getCurve(id)!.length).toBeCloseTo(400, 9);
    expectValid(net);
  });

  it('反方向从起点续画、终点落在另一条路的断头上：三段合成一段', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    addRoad(net, v(300, 0), v(200, 0));
    const r = planRoad(net, v(100, 0), v(200, 0));
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.newSegmentIds).toHaveLength(1);
    net.applyChangeset(r.changeset, 'forward');
    expect(net.segmentCount).toBe(1);
    expect(r.newSegmentIds[0]).toBe(net.segmentIds()[0]);
    expect(net.getNode(r.startNodeId)).toBeUndefined();
    expectValid(net);
  });

  it('沿弯道相切续画：两段是同一条曲线时合成一段，还原出原曲线', () => {
    // 二次曲线 (0,0)–(200,40)–(400,0) 在 t = 0.5 处分成两段，各自仍是二次曲线
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 20), { control: v(100, 20) });
    addRoad(net, v(200, 20), v(400, 0), { control: v(300, 20) });
    expect(net.segmentCount).toBe(1);
    const whole = new RoadNetwork();
    addRoad(whole, v(0, 0), v(400, 0), { control: v(200, 40) });
    const a = net.getCurve(net.segmentIds()[0]!)!;
    const b = whole.getCurve(whole.segmentIds()[0]!)!;
    expect(a.length).toBeCloseTo(b.length, 6);
  });

  it('折角、坡度变化、横断面或按段设置不同时保留节点', () => {
    // 2° 折角
    const bend = new RoadNetwork();
    addRoad(bend, v(0, 0), v(100, 0));
    addRoad(bend, v(100, 0), v(200, 100 * Math.tan((2 * Math.PI) / 180)));
    expect(bend.segmentCount).toBe(2);
    // 坡度变化：0 → 2 m → 2 m
    const grade = new RoadNetwork();
    addRoad(grade, v(0, 0), v(100, 0), { z0: 0, z1: 2 });
    addRoad(grade, v(100, 0), v(200, 0), { z0: 2, z1: 2 });
    expect(grade.segmentCount).toBe(2);
    // 坡度不变：0 → 2 → 4 合成一段
    const even = new RoadNetwork();
    addRoad(even, v(0, 0), v(100, 0), { z0: 0, z1: 2 });
    addRoad(even, v(100, 0), v(200, 0), { z0: 2, z1: 4 });
    expect(even.segmentCount).toBe(1);
    // 横断面不同：变宽点
    const cs = new RoadNetwork();
    addRoad(cs, v(0, 0), v(200, 0), { cs: 'arterial-3board-6' });
    addRoad(cs, v(200, 0), v(300, 0));
    expect(cs.segmentCount).toBe(2);
    // 已有路段单独设了限速
    const speed = new RoadNetwork();
    addRoad(speed, v(0, 0), v(100, 0));
    const set = planSetSegmentTraffic(speed, speed.segmentIds()[0]!, { speedLimitKmh: 30 });
    if (!set.ok) throw new Error(set.errors.join('；'));
    speed.applyChangeset(set.changeset, 'forward');
    addRoad(speed, v(100, 0), v(200, 0));
    expect(speed.segmentCount).toBe(2);
  });

  it('mergeSeams: false 时保留接缝', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    addRoad(net, v(100, 0), v(200, 0), { mergeSeams: false });
    expect(net.segmentCount).toBe(2);
    expect(net.getNode(nodeAt(net, v(100, 0))!)!.segments.length).toBe(2);
  });

  it('从断头接出成丁字路口、从路口接出：不合成', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(100, 0));
    addRoad(net, v(0, 0), v(0, 100));
    addRoad(net, v(0, 100), v(0, 200));
    // 竖路是从断头 (0,100) 续画的：合成一段；横路被竖路切开的两段在路口处不动
    expect(net.segmentCount).toBe(3);
    expect(net.getNode(nodeAt(net, v(0, 0))!)!.segments.length).toBe(3);
  });
});

describe('变宽相接按整条路量长度', () => {
  const wideCs = 'arterial-4board-6';
  /** 分两次画的 933 m arterial-4board-6（−933 → −466 → 0），mergeSeams 控制第二次是否自动合成。 */
  function wideRoad(mergeSeams: boolean): RoadNetwork {
    const net = new RoadNetwork();
    addRoad(net, v(-933, 0), v(-466, 0), { cs: wideCs });
    addRoad(net, v(-466, 0), v(0, 0), { cs: wideCs, mergeSeams });
    return net;
  }

  /** 从 (0, 0) 的路端按右侧红线对齐向东接 collector-4。 */
  function narrowRequest(net: RoadNetwork): AddRoadRequest {
    const node = nodeAt(net, v(0, 0))!;
    const half = (totalWidth(net.getCrossSection(wideCs)!) - totalWidth(net.getCrossSection('collector-4')!)) / 2;
    return { start: { kind: 'node', nodeId: node }, end: { kind: 'point', position: v(200, -half) }, crossSectionId: 'collector-4', startElevation: 0, endElevation: 0, startAlign: 'right' };
  }

  for (const merge of [true, false]) {
    it(`933 m 主干路分两次画（${merge ? '已合成一段' : '保留接缝，规划时合掉'}），按右侧红线对齐接 collector-4：渐变段 499.4 m`, () => {
      const net = wideRoad(merge);
      expect(net.segmentCount).toBe(merge ? 1 : 2);
      const r = planAddRoad(net, narrowRequest(net));
      executeWithUndo(net, r);
      const t = computeJunctionLayout(net, nodeAt(net, v(0, 0))!)!.transition!;
      expect(t.required).toBeCloseTo(499.355, 3);
      expect(t.taper).toBeCloseTo(499.355, 3);
      expect(net.segmentCount).toBe(2);
      expect(nodeAt(net, v(-466, 0))).toBeUndefined();
      expectValid(net);
    });
  }

  it('渐变段范围内有路口：报错写明是路口、离变宽点多远、退让和可用长度', () => {
    const net = wideRoad(true);
    addRoad(net, v(-300, -100), v(-300, 100));
    const r = planAddRoad(net, narrowRequest(net));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual(['车道变少的渐变段长度不足']);
    expect(r.blocker?.detail ?? '').toMatch(/^车道变少的渐变段至少要 499\.4 m（GB 5768\.3 第 7\.1\.2 条），较宽的路从变宽点到路口只有 300\.0 m，路口（到转角路缘弧起点）占去 [\d.]+ m，只够 [\d.]+ m。办法：把路口挪到离变宽点 \d+ m 以外，或改用中心对齐（渐变段 221 m）$/);
  });

  it('渐变段范围内的接缝合不成一段（折角）：报错写明接缝离变宽点多远', () => {
    const net = new RoadNetwork();
    const a = v(-600 * Math.cos((2 * Math.PI) / 180), -600 * Math.sin((2 * Math.PI) / 180) - 300 * Math.sin((2 * Math.PI) / 180) * 0);
    addRoad(net, a, v(-300, 0), { cs: wideCs });
    addRoad(net, v(-300, 0), v(0, 0), { cs: wideCs });
    expect(net.segmentCount).toBe(2);
    const r = planAddRoad(net, narrowRequest(net));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual(['接缝无法合并，渐变段无法跨越']);
    const detail = r.blocker?.detail ?? '';
    expect(detail).toContain('较宽的路离变宽点 300.0 m 处的接缝两侧合不成一段');
    // 渐变段 499.4 m 加端头余量 1 m 落在一段顺直的路上；接缝之前只有约 299 m，中心对齐的 221 m 放得下
    expect(detail).toMatch(/让变宽点前 501 m 内的较宽的路不转弯、坡度和设置一致，或改用中心对齐（渐变段 221 m）$/);
  });

  it('接缝之外是路口：合掉接缝后仍按那个路口的实际退让量', () => {
    const net = wideRoad(false);
    addRoad(net, v(-700, -100), v(-700, 100));
    const r = planAddRoad(net, narrowRequest(net));
    executeWithUndo(net, r);
    expect(nodeAt(net, v(-466, 0))).toBeUndefined();
    expectValid(net);
  });

  /** 主干路 (−length, 0) → (0, 0)，西端是接 local-2 的丁字路口，东端接 collector-4（变宽点）。 */
  function farJunction(length: number): { net: RoadNetwork; node: NodeId } {
    const net = new RoadNetwork();
    addRoad(net, v(-length, 0), v(0, 0), { cs: 'arterial-3board-6' });
    addRoad(net, v(-length, 0), v(-length, 100), { cs: 'local-2' });
    addRoad(net, v(0, 0), v(150, 0));
    return { net, node: nodeAt(net, v(0, 0))! };
  }
  /** 从西端路口向东南斜着接一条 local-2：主干路这条臂的退让变大，路口类型不变。 */
  const diagonal = (net: RoadNetwork, x: number, deg: number) =>
    planAddRoad(net, roadRequest(net, v(x, 0), v(x + 150 * Math.cos((deg * Math.PI) / 180), -150 * Math.sin((deg * Math.PI) / 180)), { cs: 'local-2' }));

  it('另一端的路口多接一条路、退让变大：可用长度跟着变，增量几何与全量相同', () => {
    const { net, node } = farJunction(300);
    const cache = new GeometryCache(net);
    expect(cache.getJunction(node)!.kind).toBe('transition');
    const before = computeJunctionLayout(net, node)!.transition!;
    const r = diagonal(net, -300, 45);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const after = computeJunctionLayout(net, node)!.transition!;
    expect(after.farUsed).toBeGreaterThan(before.farUsed + 10);
    expect(after.available).toBeCloseTo(300 - after.farUsed - 1, 9);
    const full = new GeometryCache(net);
    const sid = net.getNode(node)!.segments.find((s) => net.getSegment(s)!.crossSectionId === 'arterial-3board-6')!;
    expect(JSON.stringify(cache.getSegment(sid))).toBe(JSON.stringify(full.getSegment(sid)));
    expect(JSON.stringify(cache.getJunction(node))).toBe(JSON.stringify(full.getJunction(node)));
  });

  it('旧存档里截短的渐变段：另一端路口的退让变小（类型不变）时增量几何跟着重算，与全量相同', () => {
    // 主干路 130 m，西端路口接北向 local-2 和东南斜向 local-2（主干路这条臂退让 60.7 m）
    const net = new RoadNetwork();
    addRoad(net, v(-130, 0), v(0, 0), { cs: 'arterial-3board-6' });
    addRoad(net, v(-130, 0), v(-130, 100), { cs: 'local-2' });
    const diag = diagonal(net, -130, 45);
    if (!diag.ok) throw new Error(diag.errors.join('；'));
    net.applyChangeset(diag.changeset, 'forward');
    // 绕过规划在存档里接上次干路（旧存档可能有的数据）：渐变段只够 68.3 m，截短
    type Json = { nodes: { id: number; x: number; y: number; elevation: number; segments: number[] }[]; segments: Record<string, unknown>[]; nextNodeId: number; nextSegmentId: number };
    const json = JSON.parse(JSON.stringify(net.toJSON())) as Json;
    const end = json.nodes.find((n) => n.x === 0)!;
    const sid = json.nextSegmentId;
    json.nodes.push({ id: json.nextNodeId, x: 150, y: 0, elevation: 0, segments: [sid] });
    end.segments.push(sid);
    json.segments.push({ id: sid, start: end.id, end: json.nextNodeId, c1: v(50, 0), c2: v(100, 0), crossSectionId: 'collector-4' });
    json.nextNodeId += 1;
    json.nextSegmentId = sid + 1;
    const re = RoadNetwork.fromJSON(json);
    const cache = new GeometryCache(re);
    expect(computeJunctionLayout(re, end.id)!.transition!.taper).toBeCloseTo(68.3, 1);
    // 拆掉斜向的路：西端仍是"路口"（两条臂、成直角），主干路这条臂的退让变小，渐变段放得下了
    const diagSeg = diag.newSegmentIds[0]!;
    const rm = planRemoveSegment(re, diagSeg);
    if (!rm.ok) throw new Error(rm.errors.join('；'));
    re.applyChangeset(rm.changeset, 'forward');
    expect(computeJunctionLayout(re, end.id)!.transition!.taper).toBeCloseTo(104.839, 3);
    const full = new GeometryCache(re);
    const wide = re.getNode(end.id)!.segments.find((s) => re.getSegment(s)!.crossSectionId === 'arterial-3board-6')!;
    expect(JSON.stringify(cache.getSegment(wide))).toBe(JSON.stringify(full.getSegment(wide)));
    expect(JSON.stringify(cache.getJunction(end.id))).toBe(JSON.stringify(full.getJunction(end.id)));
  });

  it('另一端的路口退让变大到放不下渐变段：拒绝，报错写明路口占去的长度', () => {
    const { net } = farJunction(130);
    const r = diagonal(net, -130, 45);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual(['车道变少的渐变段长度不足']);
    expect(r.blocker?.detail ?? '').toMatch(/较宽的路从变宽点到路口只有 130\.0 m，路口（到转角路缘弧起点）占去 60\.7 m，只够 68\.3 m/);
  });
});
