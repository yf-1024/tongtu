import { describe, expect, it } from 'vitest';
import { defaultTaper, lengthRange } from '../network/approachRules';
import { planApproachWidening } from '../network/laneOperations';
import { RoadNetwork } from '../network/RoadNetwork';
import { segmentProfile } from '../network/segmentProfile';
import { addRoad, buildScenario, v } from '../testing/scenarios';
import { UTURN_ZONE_FAR } from './constants';
import { GeometryCache } from './GeometryCache';
import { checkGeometryInvariants } from './invariants';

// 进口道展宽的路段标线（docs/modules/approach-widening.md"标线"）。

describe('进口道展宽的标线', () => {
  it('collector-4 两端都中线偏移加左转：路段中部只有一条中心线，没有压在中心线上的白色分界线', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-400, 0), v(400, 0), { cs: 'collector-4' });
    addRoad(net, v(-200, -150), v(-200, 150), { cs: 'collector-4' });
    addRoad(net, v(200, -150), v(200, 150), { cs: 'collector-4' });
    const near = (id: number, x: number) => Math.hypot(net.getNode(id)!.position.x - x, net.getNode(id)!.position.y) < 1;
    const sid = net.segmentIds().find((s) => {
      const g = net.getSegment(s)!;
      return (near(g.start, -200) && near(g.end, 200)) || (near(g.start, 200) && near(g.end, -200));
    })!;
    for (const end of ['start', 'end'] as const) {
      const r = planApproachWidening(net, sid, end, { turn: 'left', length: 50, taper: 25 });
      if (!r.ok) throw new Error(r.errors.join('；'));
      net.applyChangeset(r.changeset, 'forward');
    }
    const geom = new GeometryCache(net).getSegment(sid)!;
    // 路段中部 |x| < 20 m 内各条标线的横向位置（y）
    const ys = (color: string) => {
      const out: number[] = [];
      for (const m of geom.markings) {
        if (m.color !== color) continue;
        for (const p of m.points) if (Math.abs(p.x) < 20) out.push(p.y);
      }
      return out;
    };
    const yellow = ys('yellow');
    expect(yellow.length).toBeGreaterThan(0);
    const center = yellow[0]!;
    expect(yellow.every((y) => Math.abs(y - center) < 0.5)).toBe(true);
    expect(ys('white').filter((y) => Math.abs(y - center) < 1)).toEqual([]);
  });
});

/** 路段 sid 在路口 node 那一端：along 为离端口沿路段的距离（路口外为负），lateral 为面向路口时向右的横向偏移。 */
function portFrame(net: RoadNetwork, cache: GeometryCache, sid: number, node: number) {
  const atEnd = net.getSegment(sid)!.end === node;
  const pts = cache.getSegment(sid)!.centerline.points;
  const port = atEnd ? pts[pts.length - 1]! : pts[0]!;
  const prev = atEnd ? pts[pts.length - 2]! : pts[1]!;
  const len = Math.hypot(port.x - prev.x, port.y - prev.y);
  const d = { x: (port.x - prev.x) / len, y: (port.y - prev.y) / len };
  return {
    end: atEnd ? ('end' as const) : ('start' as const),
    along: (p: { x: number; y: number }) => (p.x - port.x) * d.x + (p.y - port.y) * d.y,
    lateral: (p: { x: number; y: number }) => (p.x - port.x) * d.y - (p.y - port.y) * d.x,
  };
}

describe('进口道展宽的掉头段', () => {
  it('approachWidening 场景：四条臂都有掉头段，有展宽的臂从新车道掉头；几何不变量成立', () => {
    const net = buildScenario('approachWidening');
    const cache = new GeometryCache(net);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
    const node = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 4)!;
    const j = cache.getJunction(node)!;
    let widened = 0;
    for (const sid of net.getNode(node)!.segments) {
      const { end, along, lateral } = portFrame(net, cache, sid, node);
      const g = cache.getSegment(sid)!;
      expect(g.uturnZones.map((z) => z.end)).toEqual([end]);
      const uturns = j.connections.filter((c) => c.turn === 'uturn' && c.from.segment === sid);
      expect(uturns).toHaveLength(1);
      expect(uturns[0]!.uturnZone).toBe(true);
      const a = segmentProfile(net, net.getSegment(sid)!).approaches[end];
      if (!a) continue;
      widened++;
      // 掉头从新车道（最左一条进口车道）出发
      expect(uturns[0]!.from.laneIndex).toBe(a.newLane);
      // 掉头段上游端在离端口约 21.2 m 处，落在满宽的展宽段里
      expect(along(uturns[0]!.path.points[0]!)).toBeCloseTo(-UTURN_ZONE_FAR, 1);
      const zoneCenters = g.markings.filter((m) => m.kind === 'center-line' && m.points.every((p) => along(p) > -UTURN_ZONE_FAR - 1e-6));
      expect(zoneCenters.length).toBeGreaterThan(0);
      // 进口一侧的黄线在新车道左边缘以左（不压新车道）
      const newLeft = Math.min(...g.lanes.find((l) => l.laneIndex === a.newLane)!.path.points.filter((p) => along(p) > -UTURN_ZONE_FAR && along(p) < -2).map(lateral));
      for (const m of zoneCenters) for (const p of m.points) expect(lateral(p)).toBeLessThan(newLeft - 1);
      if (a.layout.method === 'median') expect(g.uturnZones[0]!.openedStrips.length).toBeGreaterThan(0);
    }
    expect(widened).toBe(3);
  });
});

describe('另一端有进口道展宽时的掉头段', () => {
  /** 两个路口之间一段 arterial-4board-6（东西向，长 L），西端路口的进口加左转（展宽段 length、渐变段 30 m）。 */
  function corridor(L: number, length: number) {
    const net = new RoadNetwork();
    const cache = new GeometryCache(net);
    addRoad(net, v(-L / 2 - 150, 0), v(L / 2 + 150, 0), { cs: 'arterial-4board-6' });
    addRoad(net, v(-L / 2, -120), v(-L / 2, 120), { cs: 'local-2' });
    addRoad(net, v(L / 2, -120), v(L / 2, 120), { cs: 'local-2' });
    const at = (x: number) => net.nodeIds().find((id) => Math.hypot(net.getNode(id)!.position.x - x, net.getNode(id)!.position.y) < 1)!;
    const west = at(-L / 2);
    const east = at(L / 2);
    const sid = net.getNode(west)!.segments.find((s) => net.getNode(east)!.segments.includes(s))!;
    const end = net.getSegment(sid)!.end === west ? 'end' : 'start';
    const r = planApproachWidening(net, sid, end, { turn: 'left', length, taper: 30 });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    return { net, cache, sid, end };
  }

  it('另一端是路口：两端都有掉头段；增量 = 全量', () => {
    const { net, cache, sid } = corridor(300, 70);
    expect(cache.getSegment(sid)!.uturnZones).toHaveLength(2);
    const fresh = new GeometryCache(net);
    for (const id of net.nodeIds()) expect(cache.getJunction(id)).toEqual(fresh.getJunction(id));
    for (const id of net.segmentIds()) expect(cache.getSegment(id)).toEqual(fresh.getSegment(id));
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
  });

  it('展宽段和渐变段压到另一端的掉头段时，另一端不设掉头段，展宽的一端照样有', () => {
    const { net, cache, sid, end } = corridor(150, 70);
    expect(cache.getSegment(sid)!.uturnZones.map((z) => z.end)).toEqual([end]);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
    // 同样长的路段不加展宽时两端都有
    const plain = new RoadNetwork();
    addRoad(plain, v(-225, 0), v(225, 0), { cs: 'arterial-4board-6' });
    addRoad(plain, v(-75, -120), v(-75, 120), { cs: 'local-2' });
    addRoad(plain, v(75, -120), v(75, 120), { cs: 'local-2' });
    const pc = new GeometryCache(plain);
    expect(plain.segmentIds().some((s) => pc.getSegment(s)!.uturnZones.length === 2)).toBe(true);
  });
});

describe('进口道展宽与自动配时', () => {
  // P31：展宽新增的车道算进进口车道数时，三车道进口加左转后变成四车道，自动配时从两相位换成四相位（周期约 2 倍、直行绿灯只剩一半），
  // 同型路口完成次数降 4%～16%
  it('三车道进口加左转展宽后自动配时仍是两相位', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-400, 0), v(400, 0), { cs: 'arterial-4board-6' });
    addRoad(net, v(0, -300), v(0, 300), { cs: 'collector-4' });
    const center = net.nodeIds().find((n) => net.getNode(n)!.segments.length === 4)!;
    const phases = () => {
      const c = new GeometryCache(net).getJunction(center)!.control;
      if (c?.kind !== 'signal') throw new Error('不是信号路口');
      return c.plan.phases.length;
    };
    expect(phases()).toBe(2);
    for (const sid of net.getNode(center)!.segments) {
      const seg = net.getSegment(sid)!;
      const end = seg.end === center ? 'end' : 'start';
      const cs = net.getCrossSection(seg.crossSectionId)!;
      const taper = defaultTaper(cs.roadClass, seg.speedLimitKmh ?? cs.speedLimitKmh);
      const r = planApproachWidening(net, sid, end, { turn: 'left', length: lengthRange(cs.roadClass)[0], taper });
      if (!r.ok) throw new Error(r.errors.join('；'));
      net.applyChangeset(r.changeset, 'forward');
    }
    expect(phases()).toBe(2);
  });
});
