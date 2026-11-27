import { describe, expect, it } from 'vitest';
import { UndoStack } from '../commands/UndoStack';
import { UTURN_OPENING_HALF, UTURN_OPENING_ZONE_GAP, UTURN_ZONE_FAR } from '../geometry/constants';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { buildJunctionGeometry } from '../geometry/junction';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { nodeType } from '../geometry/nodeType';
import { distanceToPolygonBoundary, pointInPolygon } from '../math/polygon';
import { addRoad, v } from '../testing/scenarios';
import { type LaneEditResult, planSetSegmentTraffic } from './laneOperations';
import { planRemoveSegment } from './operations';
import { RoadNetwork } from './RoadNetwork';
import { isSeam } from './seamMerge';
import type { NodeId, SegmentId } from './types';
import { planAddUturnOpening, planRemoveUturnOpening, planSetUturnOpening } from './uturnOpenings';
import { validateNetwork } from './validate';

function ok(r: LaneEditResult): Extract<LaneEditResult, { ok: true }> {
  if (!r.ok) throw new Error(r.errors.join('；'));
  return r;
}

/** 一条东西向的路（两端断头），在 x 处放开口；返回开口节点。 */
function withOpening(cs: string, x = 0, len = 200): { net: RoadNetwork; node: NodeId; seg: SegmentId } {
  const net = new RoadNetwork();
  addRoad(net, v(-len / 2, 0), v(len / 2, 0), { cs });
  const seg = net.segmentIds()[0]!;
  const r = ok(planAddUturnOpening(net, seg, x + len / 2));
  net.applyChangeset(r.changeset, 'forward');
  const node = net.nodeIds().find((id) => net.getNode(id)!.uturnOpening)!;
  return { net, node, seg };
}

describe('掉头开口：放置', () => {
  it('切成两段，新节点带两个方向的开口，交通属性沿用', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(100, 0), { cs: 'arterial-3board-6' });
    const seg = net.segmentIds()[0]!;
    net.applyChangeset(ok(planSetSegmentTraffic(net, seg, { speedLimitKmh: 40, bannedVehicleTypes: 4 })).changeset, 'forward');
    net.applyChangeset(ok(planAddUturnOpening(net, seg, 100)).changeset, 'forward');
    expect(net.segmentIds()).toHaveLength(2);
    for (const id of net.segmentIds()) {
      expect(net.getSegment(id)!.speedLimitKmh).toBe(40);
      expect(net.getSegment(id)!.bannedVehicleTypes).toBe(4);
    }
    const node = net.nodeIds().find((id) => net.getNode(id)!.uturnOpening)!;
    const opening = net.getNode(node)!;
    expect(opening.uturnOpening!.from).toEqual([...opening.segments].sort((a, b) => a - b));
    expect(opening.position.x).toBeCloseTo(0, 6);
    for (const id of net.nodeIds()) {
      const segs = [...net.getNode(id)!.segments];
      expect(segs).toEqual([...segs].sort((x, y) => x - y));
    }
    expect(validateNetwork(net)).toEqual([]);
    expect(nodeType(net, node)?.kind).toBe('junction');
    expect(isSeam(net, node)).toBe(false);
  });

  it('快速路、单向路、离端点太近被拒绝', () => {
    const fails = (cs: string, s: number) => {
      const net = new RoadNetwork();
      addRoad(net, v(-100, 0), v(100, 0), { cs });
      const r = planAddUturnOpening(net, net.segmentIds()[0]!, s);
      expect(r.ok).toBe(false);
      return r.ok ? '' : r.errors.join('；');
    };
    expect(fails('expressway-6', 100)).toContain('快速路');
    expect(fails('local-oneway-2', 100)).toContain('单向路');
    expect(fails('arterial-3board-6', 2)).toContain('太近');
  });

  it('桥上被拒绝', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-150, 0), v(150, 0), { cs: 'arterial-3board-6', z0: 8, z1: 8 });
    const r = planAddUturnOpening(net, net.segmentIds()[0]!, 150);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join('；')).toContain('桥上');
  });

  it('离路口太近被拒绝', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(250, 0), { cs: 'arterial-3board-6' });
    addRoad(net, v(0, -100), v(0, 100), { cs: 'arterial-3board-6' });
    const east = net.segmentIds().find((id) => {
      const s = net.getSegment(id)!;
      const a = net.getNode(s.start)!.position;
      const b = net.getNode(s.end)!.position;
      return Math.min(a.x, b.x) > -1 && Math.abs(a.y) < 1 && Math.abs(b.y) < 1;
    })!;
    const seg = net.getSegment(east)!;
    const atStart = net.getNode(seg.start)!.position.x < 1;
    const L = net.getCurve(east)!.length;
    const at = (d: number) => (atStart ? d : L - d);
    // 路口这条臂有掉头段：开口离掉头段上游端不到 50 m 时拒绝，先于退让放不下的检查
    const r = planAddUturnOpening(net, east, at(12));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join('；')).toContain('离路口掉头段不到 50 m，不能设掉头开口');
    const nid = atStart ? seg.start : seg.end;
    const layout = computeJunctionLayout(net, nid)!;
    const i = layout.arms.findIndex((a) => a.segmentId === east);
    expect(layout.zones[i]).not.toBeNull();
    const far = layout.cuts[i]!.cutback + UTURN_ZONE_FAR;
    const near = planAddUturnOpening(net, east, at(far + UTURN_OPENING_ZONE_GAP - 1));
    expect(near.ok).toBe(false);
    if (!near.ok) expect(near.errors).toContain('离路口掉头段不到 50 m，不能设掉头开口');
    expect(planAddUturnOpening(net, east, at(far + UTURN_OPENING_ZONE_GAP + 1)).ok).toBe(true);
  });
});

describe('掉头开口：几何', () => {
  it('两臂退让 10 m，每条机动车道直通，两个方向各一条掉头，路径在机动车道范围里', () => {
    const { net, node } = withOpening('arterial-4board-6');
    const j = buildJunctionGeometry(net, node)!;
    expect(j.arms.map((a) => a.cutback)).toEqual([UTURN_OPENING_HALF, UTURN_OPENING_HALF]);
    const straight = j.connections.filter((c) => c.turn === 'straight');
    const uturns = j.connections.filter((c) => c.turn === 'uturn');
    // 6 条机动车道 + 2 条非机动车道直通
    expect(straight).toHaveLength(8);
    expect(uturns).toHaveLength(2);
    for (const u of uturns) expect(u.uturnRadius).toBeGreaterThanOrEqual(3);
    expect(j.control).toBeNull();
    expect(j.bend).not.toBeNull();
    // 中央绿化带在开口里换成路面，两侧机非分隔带不变
    const mids = j.bend!.surfaces.filter((s) => s.element.kind === 'median');
    expect(mids.map((s) => (s.element.kind === 'median' ? s.element.style : ''))).toEqual([
      'paint', 'green', 'paint', 'paint', 'paint', 'paint', 'paint', 'green', 'paint',
    ]);
  });

  it('掉头路径落在开口里的机动车道范围内（双向两车道用灯泡形）', () => {
    const { net, node } = withOpening('local-2');
    const j = buildJunctionGeometry(net, node)!;
    const uturns = j.connections.filter((c) => c.turn === 'uturn');
    expect(uturns).toHaveLength(2);
    // 开口在 x ∈ [−10, 10]，车行道机动车部分 y ∈ [−3.5, 3.5]
    for (const u of uturns) {
      for (const p of u.path.points) {
        expect(Math.abs(p.x)).toBeLessThanOrEqual(UTURN_OPENING_HALF + 1e-6);
        expect(Math.abs(p.y)).toBeLessThanOrEqual(3.5 + 1e-6);
      }
    }
  });

  it('没有实体分隔带：两个方向单虚线，一个方向虚实线、虚线靠能掉头的车流', () => {
    const { net, node } = withOpening('collector-4');
    const centers = () =>
      buildJunctionGeometry(net, node)!
        .markings.filter((m) => m.kind === 'center-line')
        .map((m) => m.points[0]!.y);
    // 两个方向：单虚线（几段虚线在同一条线上）
    expect(new Set(centers().map((y) => y.toFixed(3))).size).toBe(1);
    // 只留从西边驶来（向东行驶、在路段右侧 y < 0）的车流掉头：靠它的一条（y < 0）是虚线，另一条是实线
    const west = net.getNode(node)!.segments.find((s) => net.getNode(net.getSegment(s)!.start)!.position.x < 0)!;
    net.applyChangeset(ok(planSetUturnOpening(net, node, [west])).changeset, 'forward');
    const marks = buildJunctionGeometry(net, node)!.markings.filter((m) => m.kind === 'center-line');
    const lines = new Map<string, number>();
    for (const m of marks) lines.set(m.points[0]!.y.toFixed(3), (lines.get(m.points[0]!.y.toFixed(3)) ?? 0) + 1);
    expect(lines.size).toBe(2);
    const [lo, hi] = [...lines.keys()].map(Number).sort((a, b) => a - b) as [number, number];
    expect(lines.get(lo.toFixed(3))!).toBeGreaterThan(1);
    expect(lines.get(hi.toFixed(3))!).toBe(1);
    const uturns = buildJunctionGeometry(net, node)!.connections.filter((c) => c.turn === 'uturn');
    expect(uturns.map((c) => c.from.segment)).toEqual([west]);
  });

  it('有绿化带：开口里分隔带两侧各一条黄线，两个方向都能掉头时都是虚线，只有一个方向时另一侧是实线', () => {
    const { net, node } = withOpening('arterial-4board-6');
    const lines = () => buildJunctionGeometry(net, node)!.markings.filter((m) => m.kind === 'center-line');
    const ys = (ms: ReturnType<typeof lines>) => [...new Set(ms.map((m) => m.points[0]!.y.toFixed(3)))].sort();
    // 6 车道三块分隔带里只有两侧机动车道相邻的绿化带是开口：两条线
    expect(ys(lines())).toHaveLength(2);
    const [lo, hi] = ys(lines()).map(Number) as [number, number];
    expect(hi - lo).toBeGreaterThan(1);
    expect(lines().every((m) => m.color === 'yellow' && m.points.length >= 2)).toBe(true);
    const count = (y: number) => lines().filter((m) => Math.abs(m.points[0]!.y - y) < 1e-3).length;
    expect(count(lo)).toBeGreaterThan(1);
    expect(count(hi)).toBeGreaterThan(1);
    const west = net.getNode(node)!.segments.find((s) => net.getNode(net.getSegment(s)!.start)!.position.x < 0)!;
    net.applyChangeset(ok(planSetUturnOpening(net, node, [west])).changeset, 'forward');
    // 向东行驶的车流在路段右侧（y 较小）一侧：那条是虚线，另一条是一整条实线
    expect(count(lo)).toBeGreaterThan(1);
    expect(count(hi)).toBe(1);
  });

  it('掉头路径在开口多边形里', () => {
    const { net, node } = withOpening('collector-4');
    const j = buildJunctionGeometry(net, node)!;
    const poly = j.polygon.map((p) => ({ x: p.x, y: p.y }));
    for (const c of j.connections) {
      for (const p of c.path.points.slice(1, -1)) {
        expect(pointInPolygon(p, poly) || distanceToPolygonBoundary(p, poly) < 1e-6).toBe(true);
      }
    }
  });

  it('几何不变量成立', () => {
    for (const cs of ['local-2', 'collector-4', 'arterial-3board-6', 'arterial-4board-8', 'collector-3board-4']) {
      const { net } = withOpening(cs);
      const cache = new GeometryCache(net);
      expect(checkGeometryInvariants(net, cache), cs).toEqual([]);
      cache.dispose();
    }
  });
});

describe('掉头开口：修改与联动', () => {
  it('删除后合回一段，撤销恢复开口', () => {
    const { net, node } = withOpening('arterial-3board-6');
    const undo = new UndoStack(net);
    undo.execute('删除开口', ok(planRemoveUturnOpening(net, node)).changeset);
    expect(net.segmentIds()).toHaveLength(1);
    expect(net.getNode(node)).toBeUndefined();
    undo.undo();
    expect(net.getNode(node)!.uturnOpening).toBeDefined();
    expect(validateNetwork(net)).toEqual([]);
  });

  it('不能把方向全关掉', () => {
    const { net, node } = withOpening('arterial-3board-6');
    expect(planSetUturnOpening(net, node, []).ok).toBe(false);
  });

  it('接上新路成为路口后开口清掉', () => {
    const { net, node } = withOpening('arterial-3board-6');
    addRoad(net, v(0, 0), v(0, -150), { cs: 'collector-4' });
    expect(net.getNode(node)!.segments).toHaveLength(3);
    expect(net.getNode(node)!.uturnOpening).toBeUndefined();
    expect(validateNetwork(net)).toEqual([]);
  });

  it('删掉一侧的路后开口清掉', () => {
    const { net, node } = withOpening('arterial-3board-6');
    const side = net.getNode(node)!.segments[0]!;
    const rm = planRemoveSegment(net, side);
    expect(rm.ok).toBe(true);
    if (rm.ok) net.applyChangeset(rm.changeset, 'forward');
    expect(net.getNode(node)?.uturnOpening).toBeUndefined();
    expect(validateNetwork(net)).toEqual([]);
  });

  it('切分相邻路段时开口改指新路段；修路不会合掉开口', () => {
    const { net, node } = withOpening('arterial-3board-6', 0, 400);
    // 在开口以东 100 m 处横穿一条路：东侧路段被切开，开口那一臂换成新路段
    addRoad(net, v(100, -100), v(100, 100), { cs: 'collector-4' });
    const n = net.getNode(node)!;
    expect(n.uturnOpening).toBeDefined();
    expect([...n.uturnOpening!.from]).toEqual([...n.segments].sort((a, b) => a - b));
    expect(validateNetwork(net)).toEqual([]);
  });
});
