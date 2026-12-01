import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../math/types';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { auxLaneRoles } from '../geometry/segmentAux';
import { LANE_REDUCTION_TAPER_RATE } from '../geometry/transition';
import { roadRequest, v } from '../testing/scenarios';
import { planAddRoad, planRemoveSegment } from './operations';
import { laneDropMarkingLength } from './rampConstants';
import { type RampRequest } from './rampTypes';
import { findRampSite } from './rampSite';
import { laneBalanceProblem } from './rampChecks';
import { planRamp } from './rampPlan';
import { rampLaneLengths } from './rampStage';
import { RoadNetwork } from './RoadNetwork';
import { validateNetwork } from './validate';
import type { NodeId, SegmentId } from './types';

// 主线车道数增减（M5-P28）：入口的附加车道延伸成变宽点新增的车道，变宽点收掉的车道延续成出口的减速车道。

const ONE_WAY_3 = 'expressway-1way-3';
const ONE_WAY_4 = 'expressway-1way-4-20m';
const ONE_WAY_2 = 'expressway-1way-2-12m';

/** 修一段单幅快速路；align 给出时从 a 处已有的路端按这种对齐续画。 */
function road(net: RoadNetwork, a: Vec2, b: Vec2, cs: string, align?: 'left' | 'right' | 'center', speedLimitKmh?: number): void {
  const req = { ...roadRequest(net, a, b, { cs }), ...(align ? { startAlign: align } : {}) };
  const r = planAddRoad(net, req);
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  if (speedLimitKmh !== undefined) {
    for (const sid of r.changeset.segments.added.map((s) => s.id)) {
      const seg = net.getSegment(sid);
      if (seg) (seg as { speedLimitKmh?: number }).speedLimitKmh = speedLimitKmh;
    }
  }
}

/**
 * 向东的单幅快速路，x = 0 处车道数变化（左红线对齐：较窄一条带偏移 −两条路总宽之差的一半）。
 * 先修上游、再从它的终点续画下游，节点落在后修那条的中心线上。
 */
function lanesChange(up: string, down: string, align: 'left' | 'right' | 'center' = 'left', downLength = 1000, upLength = 1000): { net: RoadNetwork; node: NodeId } {
  const net = new RoadNetwork();
  road(net, v(-upLength, 0), v(0, 0), up);
  road(net, v(0, 0), v(downLength, 0), down, align);
  const node = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
  // 后修的一条按对齐方式把节点挪到了自己的中心线上：终点也挪到同一条直线上，主线保持直线
  const seg = net.getSegment(net.getNode(node)!.segments.find((s) => net.getSegment(s)!.start === node)!)!;
  const y = net.getNode(node)!.position.y;
  const endNode = net.getNode(seg.end)!;
  (endNode as { position: Vec2 }).position = { x: endNode.position.x, y };
  (seg as { c1: Vec2 }).c1 = { x: downLength / 3, y };
  (seg as { c2: Vec2 }).c2 = { x: (2 * downLength) / 3, y };
  return { net: RoadNetwork.fromJSON(net.toJSON()), node };
}

function rampReq(net: RoadNetwork, kind: 'exit' | 'entry', x: number, extra: Partial<RampRequest> = {}): RampRequest {
  const site = findRampSite(net, v(x, 0), 4);
  if (!site) throw new Error(`x = ${x} 处找不到主线`);
  const far = kind === 'exit' ? v(x + 250, -150) : v(x - 250, -150);
  return { kind, segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: far }, farElevation: 0, crossSectionId: 'ramp-1', ...extra };
}

function apply(net: RoadNetwork, r: RampRequest) {
  const p = planRamp(net, r);
  if (!p.ok) throw new Error(p.errors.join('；'));
  net.applyChangeset(p.changeset, 'forward');
  return p;
}

function healthy(net: RoadNetwork): GeometryCache {
  expect(validateNetwork(net)).toEqual([]);
  const geo = new GeometryCache(net);
  expect(checkGeometryInvariants(net, geo)).toEqual([]);
  return geo;
}

/** 节点上从 a 到 b 的车道连接。 */
function links(geo: GeometryCache, node: NodeId): string[] {
  return geo
    .getJunction(node)!
    .connections.map((c) => `${c.from.segment}:${c.from.laneIndex}>${c.to.segment}:${c.to.laneIndex}`)
    .sort();
}

function segAt(net: RoadNetwork, node: NodeId, end: 'start' | 'end'): SegmentId {
  return net.getNode(node)!.segments.find((s) => (end === 'start' ? net.getSegment(s)!.start : net.getSegment(s)!.end) === node)!;
}

/** 路段几何里某种标线离点 p 最远、最近的距离。 */
function markingExtent(geo: GeometryCache, sid: SegmentId, kind: string, p: Vec2): { near: number; far: number } | null {
  const ms = geo.getSegment(sid)!.markings.filter((m) => m.kind === kind);
  if (!ms.length) return null;
  const ds = ms.flatMap((m) => m.points.map((q) => Math.hypot(q.x - p.x, q.y - p.y)));
  return { near: Math.min(...ds), far: Math.max(...ds) };
}

describe('入口处主线增加一条车道', () => {
  it('单车道入口：加速车道满宽延伸到变宽点，接上新增的第 4 条车道', () => {
    const { net, node } = lanesChange(ONE_WAY_3, ONE_WAY_4);
    const p = apply(net, rampReq(net, 'entry', -380));
    expect(p.laneChange).toBe('add');
    const narrow = segAt(net, node, 'end');
    const wide = segAt(net, node, 'start');
    expect(net.getSegment(narrow)!.auxLanes).toEqual([{ width: 4 }]);
    expect(net.getSegment(narrow)!.endShift).toBe(-2);
    const geo = healthy(net);
    const layout = computeJunctionLayout(net, node)!;
    expect(layout.kind).toBe('transition');
    expect(layout.transition!.lanes).toEqual([]);
    expect(links(geo, node)).toEqual([0, 1, 2, 3].map((k) => `${narrow}:${k}>${wide}:${k}`).sort());
    expect(auxLaneRoles(net, net.getSegment(narrow)!)).toEqual(['auxiliary']);
    // 入口粗实线之后是同向车行道分界线，不再有粗虚线
    const m = geo.getSegment(narrow)!.markings;
    expect(m.some((x) => x.kind === 'ramp-divider')).toBe(true);
    const merge = net.getNode(p.nodeId)!.position;
    const ramp = markingExtent(geo, narrow, 'ramp-divider', merge)!;
    expect(ramp.far).toBeLessThan(150);
    // 车道图：附加车道没有车道尽头
    expect(geo.getSegment(narrow)!.aux[0]!.endStop).toBeNull();
    expect(laneBalanceProblem(net, p.nodeId)).toBeNull();
  });

  it('双车道入口：内侧满宽接新增车道，外侧在变宽点处渐变到 0', () => {
    const { net, node } = lanesChange(ONE_WAY_3, ONE_WAY_4);
    const p = apply(net, rampReq(net, 'entry', -600, { crossSectionId: 'ramp-2-12m', junctionLanes: 'double' }));
    expect(p.laneChange).toBe('add');
    const narrow = segAt(net, node, 'end');
    const aux = net.getSegment(narrow)!.auxLanes!;
    expect(aux).toHaveLength(2);
    expect(aux[0]!.endTaper).toBeUndefined();
    expect(aux[1]!.endTaper).toBeCloseTo(150, 6);
    healthy(net);
    expect(computeJunctionLayout(net, node)!.transition!.lanes).toEqual([]);
    expect(auxLaneRoles(net, net.getSegment(narrow)!)).toEqual(['auxiliary', 'accel']);
    expect(laneBalanceProblem(net, p.nodeId)).toBeNull();
  });

  it('外侧渐变段范围内有接缝：合掉接缝后照常延伸（变宽点上的偏移留在接变宽点的那一段）', () => {
    const net = new RoadNetwork();
    const first = planAddRoad(net, roadRequest(net, v(-1000, 0), v(-100, 0), { cs: ONE_WAY_3 }));
    if (!first.ok) throw new Error(first.errors.join('；'));
    net.applyChangeset(first.changeset, 'forward');
    const seam = planAddRoad(net, { ...roadRequest(net, v(-100, 0), v(0, 0), { cs: ONE_WAY_3 }), mergeSeams: false });
    if (!seam.ok) throw new Error(seam.errors.join('；'));
    net.applyChangeset(seam.changeset, 'forward');
    road(net, v(0, 0), v(1000, -2), ONE_WAY_4, 'left');
    const p = apply(net, rampReq(net, 'entry', -700, { crossSectionId: 'ramp-2-12m', junctionLanes: 'double' }));
    expect(p.laneChange).toBe('add');
    healthy(net);
  });

  it('双车道入口离变宽点不够外侧加速车道的 L1 + L2 时拒绝，写明需要多长', () => {
    const { net } = lanesChange(ONE_WAY_3, ONE_WAY_4);
    const p = planRamp(net, rampReq(net, 'entry', -300, { crossSectionId: 'ramp-2-12m', junctionLanes: 'double' }));
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.errors[0]).toMatch(/外侧的加速车道要 460 m.*只有 300 m/);
  });

  it('拆掉入口：附加车道整段去掉，变宽点恢复成普通的加宽；撤销逐位回到原样', () => {
    const { net, node } = lanesChange(ONE_WAY_3, ONE_WAY_4);
    const before = JSON.stringify(net.contentJSON());
    const p = apply(net, rampReq(net, 'entry', -380));
    const withRamp = JSON.stringify(net.contentJSON());
    const r = planRemoveSegment(net, p.rampSegmentIds[0]!);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expect(net.getSegment(segAt(net, node, 'end'))!.auxLanes).toBeUndefined();
    expect(computeJunctionLayout(net, node)!.transition!.lanes.map((l) => l.kind)).toEqual(['add']);
    healthy(net);
    net.applyChangeset(r.changeset, 'backward');
    expect(JSON.stringify(net.contentJSON())).toBe(withRamp);
    net.applyChangeset(p.changeset, 'backward');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('拆掉变宽点下游的较宽路段：加速车道恢复成普通的变速车道', () => {
    const { net, node } = lanesChange(ONE_WAY_3, ONE_WAY_4);
    apply(net, rampReq(net, 'entry', -400));
    const r = planRemoveSegment(net, segAt(net, node, 'start'));
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    healthy(net);
    const aux = net
      .segmentIds()
      .map((id) => net.getSegment(id)!)
      .filter((s) => s.auxLanes);
    expect(aux.length).toBeGreaterThan(0);
    expect(aux.some((s) => s.auxLanes!.some((a) => a.endTaper !== undefined))).toBe(true);
  });

  it('不延伸：中心或右红线对齐、超过 throughAuxLength、变宽点在上游', () => {
    for (const align of ['center', 'right'] as const) {
      const { net } = lanesChange(ONE_WAY_3, ONE_WAY_4, align);
      const p = planRamp(net, rampReq(net, 'entry', -600));
      expect(p.ok && p.laneChange).toBe(null);
    }
    const far = lanesChange(ONE_WAY_3, ONE_WAY_4, 'left', 1000, 2500);
    const p = planRamp(far.net, rampReq(far.net, 'entry', -1500));
    expect(p.ok && p.laneChange).toBe(null);
    // 下游是收掉车道的变宽点：入口不延伸，放不下规范长度时拒绝并写明还差多少
    const drop = lanesChange(ONE_WAY_4, ONE_WAY_3);
    const q = planRamp(drop.net, rampReq(drop.net, 'entry', -100));
    expect(q.ok).toBe(false);
    if (!q.ok) expect(q.errors[0]).toMatch(/还差 \d+ m：把合流点往上游挪至少 \d+ m/);
  });
});

describe('出口处主线减少一条车道', () => {
  it('单车道出口：收掉的车道满宽延续成减速车道，粗虚线只在出口前 D 米内', () => {
    const { net, node } = lanesChange(ONE_WAY_4, ONE_WAY_3);
    const p = apply(net, rampReq(net, 'exit', 500));
    expect(p.laneChange).toBe('drop');
    const narrow = segAt(net, node, 'start');
    const wide = segAt(net, node, 'end');
    expect(net.getSegment(narrow)!.auxLanes).toEqual([{ width: 4 }]);
    expect(net.getSegment(narrow)!.startShift).toBe(-2);
    const geo = healthy(net);
    expect(computeJunctionLayout(net, node)!.transition!.lanes).toEqual([]);
    expect(links(geo, node)).toEqual([0, 1, 2, 3].map((k) => `${wide}:${k}>${narrow}:${k}`).sort());
    expect(auxLaneRoles(net, net.getSegment(narrow)!)).toEqual(['auxiliary']);
    const D = laneDropMarkingLength(80);
    expect(D).toBe(190);
    const diverge = net.getNode(p.nodeId)!.position;
    const ramp = markingExtent(geo, narrow, 'ramp-divider', diverge)!;
    expect(ramp.far).toBeLessThan(D + 1);
    expect(ramp.far).toBeGreaterThan(D - 7);
    // 收掉车道的普通渐变（换道线、注意车道数变少）没有了
    expect(geo.getSegment(wide)!.transitionLanes).toEqual([]);
    expect(geo.getSegment(wide)!.markings.some((m) => m.kind === 'change-line')).toBe(false);
  });

  it('双车道出口：内侧是收掉的车道，外侧减速车道在变宽点处从 0 渐变出来', () => {
    const { net, node } = lanesChange(ONE_WAY_4, ONE_WAY_3);
    const p = apply(net, rampReq(net, 'exit', 500, { crossSectionId: 'ramp-2-12m', junctionLanes: 'double' }));
    expect(p.laneChange).toBe('drop');
    const narrow = segAt(net, node, 'start');
    const aux = net.getSegment(narrow)!.auxLanes!;
    expect(aux[0]!.startTaper).toBeUndefined();
    expect(aux[1]!.startTaper).toBeCloseTo(rampLaneLengths('exit', 80, 0, 2).taper, 6);
    healthy(net);
    expect(auxLaneRoles(net, net.getSegment(narrow)!)).toEqual(['auxiliary', 'decel']);
  });

  it('拆掉出口：附加车道去掉，变宽点恢复成普通的收掉车道', () => {
    const { net, node } = lanesChange(ONE_WAY_4, ONE_WAY_3);
    const p = apply(net, rampReq(net, 'exit', 500));
    const r = planRemoveSegment(net, p.rampSegmentIds[0]!);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expect(computeJunctionLayout(net, node)!.transition!.lanes.map((l) => l.kind)).toEqual(['drop']);
    expect(validateNetwork(net)).toEqual([]);
  });
});

describe('基本车道数的渐变和步长', () => {
  it('单幅快速路收掉车道：渐变段不短于 50 × 横向变化量', () => {
    // 4 → 3 车道左红线对齐：车行道右缘向里收 4 m（车道 3.75 m 加左侧路缘带差 0.25 m）。80 km/h 时 0.625VW 与 50W 相等
    const { net, node } = lanesChange(ONE_WAY_4, ONE_WAY_3, 'left');
    expect(computeJunctionLayout(net, node)!.transition!.required).toBeCloseTo(LANE_REDUCTION_TAPER_RATE * 4, 6);
    // 60 km/h：GB 5768.3 公式 V²W/155 ≈ 93 m，按 1/50 取 200 m
    const first = new RoadNetwork();
    road(first, v(-1000, 0), v(0, 0), ONE_WAY_4, undefined, 60);
    const slow = RoadNetwork.fromJSON(first.toJSON());
    road(slow, v(0, 0), v(1000, 0), ONE_WAY_3, 'left');
    const n = slow.nodeIds().find((id) => slow.getNode(id)!.segments.length === 2)!;
    expect(computeJunctionLayout(slow, n)!.transition!.required).toBeCloseTo(200, 6);
  });

  it('两条单幅快速路车道数差 2 时规划拒绝', () => {
    const net = new RoadNetwork();
    road(net, v(-1000, 0), v(0, 0), ONE_WAY_2);
    const r = planAddRoad(net, { ...roadRequest(net, v(0, 0), v(1000, 0), { cs: ONE_WAY_4 }), startAlign: 'left' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join('；')).toMatch(/每次只能增减 1 条/);
  });
});

describe('旧存档和拆除', () => {
  it('旧存档里已有车道数差 2 的变宽点：在它旁边修匝道不被步长检查挡住', () => {
    const net = new RoadNetwork();
    road(net, v(-1000, 0), v(0, 0), ONE_WAY_4);
    road(net, v(0, 0), v(1000, 0), ONE_WAY_3, 'left');
    // 把较窄一条换成 2 车道，模拟规则之前的存档（偏移按新宽度的左红线对齐）
    const json = net.toJSON();
    const narrow = json.segments.find((s) => s.crossSectionId === ONE_WAY_3)!;
    (narrow as { crossSectionId: string }).crossSectionId = ONE_WAY_2;
    (narrow as { startShift?: number }).startShift = -4;
    const old = RoadNetwork.fromJSON(json);
    expect(validateNetwork(old)).toEqual([]);
    const p = planRamp(old, rampReq(old, 'exit', 600));
    expect(p.ok).toBe(true);
  });

  it('上游入口把较宽路段切短后拆掉收掉车道的出口：路网仍合法', () => {
    const { net } = lanesChange(ONE_WAY_4, ONE_WAY_3);
    const exit = apply(net, rampReq(net, 'exit', 400));
    expect(exit.laneChange).toBe('drop');
    // 上游入口的加速车道终点在 x ≈ −130：较宽路段在变宽点前只剩约 130 m，够车道数增减的 85 m，不够普通收掉车道的 200 m
    apply(net, rampReq(net, 'entry', -380));
    expect(validateNetwork(net)).toEqual([]);
    const r = planRemoveSegment(net, exit.rampSegmentIds[0]!);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
  });
});

describe('警告', () => {
  it('入口加速车道终点到下游收掉车道的渐变段不足 500 m', () => {
    const { net } = lanesChange(ONE_WAY_4, ONE_WAY_3, 'left', 1000, 2000);
    const near = planRamp(net, rampReq(net, 'entry', -800));
    expect(near.ok && near.warnings.some((w) => /渐变段起点离加速车道终点 .* m，宜不小于 500 m/.test(w))).toBe(true);
    const far = planRamp(net, rampReq(net, 'entry', -1500));
    expect(far.ok && far.warnings.some((w) => /宜不小于 500 m/.test(w))).toBe(false);
  });

  it('出口分流鼻端到下游收掉车道的渐变段不足 150 m', () => {
    const { net } = lanesChange(ONE_WAY_4, ONE_WAY_3, 'left', 1000, 2000);
    const near = planRamp(net, rampReq(net, 'exit', -280));
    expect(near.ok && near.warnings.some((w) => /离分流鼻端 .* m，宜不小于 150 m/.test(w))).toBe(true);
    const far = planRamp(net, rampReq(net, 'exit', -700));
    expect(far.ok && far.warnings.some((w) => /宜不小于 150 m/.test(w))).toBe(false);
  });

  it('双车道出入口（不增减车道）不报车道不平衡', () => {
    const net = new RoadNetwork();
    road(net, v(-2000, 0), v(2000, 0), ONE_WAY_3);
    const a = apply(net, rampReq(net, 'entry', -1200, { crossSectionId: 'ramp-2-12m', junctionLanes: 'double' }));
    expect(a.warnings.filter((w) => w.startsWith('车道不平衡'))).toEqual([]);
    const b = apply(net, rampReq(net, 'exit', 1500, { crossSectionId: 'ramp-2-12m', junctionLanes: 'double' }));
    expect(b.warnings.filter((w) => w.startsWith('车道不平衡'))).toEqual([]);
  });
});

describe('laneBalance 场景', () => {
  it('入口处增加、出口处减少各一处，合法、几何不变量通过', async () => {
    const { buildScenario } = await import('../testing/scenarios');
    const net = buildScenario('laneBalance');
    const geo = healthy(net);
    const transitions = net.nodeIds().filter((id) => geo.getJunction(id)!.kind === 'transition');
    expect(transitions).toHaveLength(2);
    for (const id of transitions) expect(computeJunctionLayout(net, id)!.transition!.lanes).toEqual([]);
  });
});
