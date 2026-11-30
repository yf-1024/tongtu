import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import type { Vec2 } from '../math/types';
import { pointInPolygon } from '../math/polygon';
import { isMotorUse, laneInfos } from '../network/crossSections';
import { armMotorLanes } from '../network/laneLinks';
import { planSetLaneLinks, planSetSegmentTraffic } from '../network/laneOperations';
import { RoadNetwork } from '../network/RoadNetwork';
import type { NodeId } from '../network/types';
import { addRoad, buildScenario, v } from '../testing/scenarios';
import { STOP_LINE_SETBACK, STOP_LINE_WIDTH, laneDash, uturnSetting } from './constants';
import { GeometryCache } from './GeometryCache';
import { junctionLaneData } from './junction';
import { checkGeometryInvariants } from './invariants';
import type { JunctionGeometry, LaneConnection, Marking } from './types';
import { uturnPath, uturnRoute, uturnRouteUnchecked } from './uturn';

function centerNode(net: RoadNetwork): NodeId {
  return net.nodeIds().reduce((a, b) => (net.getNode(b)!.segments.length > net.getNode(a)!.segments.length ? b : a));
}

function isMotor(net: RoadNetwork, c: LaneConnection): boolean {
  const cs = net.getCrossSection(net.getSegment(c.from.segment)!.crossSectionId)!;
  return isMotorUse(laneInfos(cs)[c.from.laneIndex]!.use);
}

/** 三个相邻点的外接圆半径（共线时为无穷大）。 */
function radius(a: Vec2, b: Vec2, c: Vec2): number {
  const ab = Math.hypot(b.x - a.x, b.y - a.y);
  const bc = Math.hypot(c.x - b.x, c.y - b.y);
  const ca = Math.hypot(a.x - c.x, a.y - c.y);
  const area2 = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  return area2 < 1e-9 ? Infinity : (ab * bc * ca) / (2 * area2);
}

function uturns(j: JunctionGeometry): LaneConnection[] {
  return j.connections.filter((c) => c.turn === 'uturn');
}

describe('默认掉头', () => {
  it('开关关闭时不生成掉头', () => {
    const saved = uturnSetting.defaultEnabled;
    uturnSetting.defaultEnabled = false;
    try {
      const net = buildScenario('cross');
      const cache = new GeometryCache(net);
      for (const nid of net.nodeIds()) expect(uturns(cache.getJunction(nid)!)).toEqual([]);
    } finally {
      uturnSetting.defaultEnabled = saved;
    }
  });

  describe('开关打开', () => {
    let saved = true;
    beforeEach(() => {
      saved = uturnSetting.defaultEnabled;
      uturnSetting.defaultEnabled = true;
    });
    afterEach(() => {
      uturnSetting.defaultEnabled = saved;
    });

    // 各场景在开关打开时的几何不变量就是 geometryScenarios.test.ts（开关默认打开）

    it('十字路口：每条臂一条掉头段里的掉头，从最左侧驶入车道到半径最大的驶出车道；半径 ≥ 3 m、切线连续、在掉头段多边形内', () => {
      const net = buildScenario('cross');
      const nid = centerNode(net);
      const j = new GeometryCache(net).getJunction(nid)!;
      const data = junctionLaneData(net, nid)!;
      const us = uturns(j);
      expect(us).toHaveLength(4);
      for (const arm of armMotorLanes(net, nid)) {
        const u = us.find((c) => c.from.segment === arm.segmentId)!;
        expect(u.to.segment).toBe(arm.segmentId);
        expect(u.uturnZone).toBe(true);
        // 最左侧 = 离中心线最近：start 端驶入的是 backward 车道（laneIndex 降序为从左到右），end 端是 forward（升序）；
        // 两条驶出车道时半径最大的是最外侧一条
        const atEnd = net.getSegment(arm.segmentId)!.end === nid;
        expect(u.from.laneIndex).toBe(atEnd ? Math.min(...arm.inbound) : Math.max(...arm.inbound));
        expect(u.to.laneIndex).toBe(atEnd ? Math.min(...arm.outbound) : Math.max(...arm.outbound));
        const polygon = data.zones[j.arms.findIndex((a) => a.segmentId === arm.segmentId)]!.polygon;
        const pts = u.path.points;
        for (let i = 1; i + 1 < pts.length; i++) {
          expect(radius(pts[i - 1]!, pts[i]!, pts[i + 1]!)).toBeGreaterThan(3 - 1e-6);
          expect(pointInPolygon(pts[i]!, polygon)).toBe(true);
        }
        // 切线连续：相邻两段的方向变化不超过一个采样步长（5°）
        for (let i = 1; i + 1 < pts.length; i++) {
          const a = Math.atan2(pts[i]!.y - pts[i - 1]!.y, pts[i]!.x - pts[i - 1]!.x);
          const b = Math.atan2(pts[i + 1]!.y - pts[i]!.y, pts[i + 1]!.x - pts[i]!.x);
          const d = Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));
          expect(d).toBeLessThan((5.01 * Math.PI) / 180);
        }
      }
    });

    it('快速路的臂、单行道的臂不生成掉头', () => {
      const net = new RoadNetwork();
      addRoad(net, v(-200, 0), v(200, 0), { cs: 'expressway-6' });
      addRoad(net, v(0, 0), v(0, 150));
      const nid = centerNode(net);
      const us = uturns(new GeometryCache(net).getJunction(nid)!);
      expect(us).toHaveLength(1);
      expect(net.getCrossSection(net.getSegment(us[0]!.from.segment)!.crossSectionId)!.roadClass).not.toBe('expressway');

      const one = buildScenario('oneway');
      const oj = new GeometryCache(one).getJunction(centerNode(one))!;
      const onewaySeg = one.segmentIds().find((sid) => one.getSegment(sid)!.crossSectionId === 'local-oneway-2')!;
      expect(uturns(oj).some((c) => c.from.segment === onewaySeg)).toBe(false);
      expect(uturns(oj)).toHaveLength(2);
    });

    it('断头和延续节点不生成掉头', () => {
      const net = buildScenario('continuation');
      const cache = new GeometryCache(net);
      for (const nid of net.nodeIds()) expect(uturns(cache.getJunction(nid)!)).toEqual([]);
    });
  });

  it('放不下时返回 null：多边形太小', () => {
    const start = v(0, 0);
    const end = v(0, 3.5);
    const tiny = [v(0, -1), v(2, -1), v(2, 4.5), v(0, 4.5)];
    expect(uturnPath(start, v(1, 0), end, tiny)).toBeNull();
    const big = [v(0, -20), v(40, -20), v(40, 20), v(0, 20)];
    const pts = uturnPath(start, v(1, 0), end, big)!;
    expect(pts[0]).toEqual(start);
    expect(pts[pts.length - 1]).toEqual(end);
    // 驶出车道在右侧（数据异常）时不生成
    expect(uturnPath(start, v(1, 0), v(0, -3.5), big)).toBeNull();
  });

  it('掉头记下用的转弯半径（M5-P61）：横向 3.5 m 放得下时用最大候选 6 m 的灯泡形；不检查的路径用最小候选 3 m；半圆的半径记录不超过 6 m，车型范围不变（#120）', () => {
    const big = [v(0, -20), v(40, -20), v(40, 20), v(0, 20)];
    expect(uturnRoute(v(0, 0), v(1, 0), v(0, 3.5), big)!.radius).toBe(6);
    // 横向 10 m：先试半圆 r = 5
    expect(uturnRoute(v(0, 0), v(1, 0), v(0, 10), big)!.radius).toBe(5);
    expect(uturnRouteUnchecked(v(0, 0), v(1, 0), v(0, 3.5)).radius).toBe(3);
    // 横向 20.8 m（宽中央分隔带）：整条是半圆，不是 3 m 弧夹 15 m 直线的方盒形（#120）
    const wide = uturnRouteUnchecked(v(0, 0), v(1, 0), v(0, 20.8));
    expect(wide.radius).toBeCloseTo(6);
    expect(Math.max(...wide.points.map((p) => p.x))).toBeCloseTo(10.4, 1);
    expect(uturnRoute(v(0, 0), v(1, 0), v(0, 14), [v(0, -20), v(40, -20), v(40, 40), v(0, 40)])!.radius).toBe(6);
  });
});

describe('按覆盖生成连接', () => {
  it('只生成覆盖里的机动车道连接，转向由几何算出；非机动车道仍按默认；增量缓存与全量重算相同', () => {
    // 关掉默认掉头：下面手动加一条掉头，并检查只有禁止左转的标记
    const saved = uturnSetting.defaultEnabled;
    uturnSetting.defaultEnabled = false;
    onTestFinished(() => {
      uturnSetting.defaultEnabled = saved;
    });
    const net = buildScenario('cross');
    const cache = new GeometryCache(net);
    const nid = centerNode(net);
    const before = cache.getJunction(nid)!;
    const motor = before.connections.filter((c) => isMotor(net, c));
    const bike = before.connections.filter((c) => !isMotor(net, c));
    expect(bike.length).toBeGreaterThan(0);
    const keep = motor.filter((c) => c.turn !== 'left');
    // 再加一条掉头（玩家手动加，不受默认掉头开关影响）
    const arm = armMotorLanes(net, nid)[0]!;
    const atEnd = net.getSegment(arm.segmentId)!.end === nid;
    const u = {
      from: { segment: arm.segmentId, laneIndex: atEnd ? Math.min(...arm.inbound) : Math.max(...arm.inbound) },
      to: { segment: arm.segmentId, laneIndex: atEnd ? Math.max(...arm.outbound) : Math.min(...arm.outbound) },
    };
    const r = planSetLaneLinks(net, nid, [...keep.map((c) => ({ from: c.from, to: c.to })), u]);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const after = cache.getJunction(nid)!;
    const motorAfter = after.connections.filter((c) => isMotor(net, c));
    expect(motorAfter).toHaveLength(keep.length + 1);
    expect(motorAfter.filter((c) => c.turn === 'uturn')).toHaveLength(1);
    expect(motorAfter.some((c) => c.turn === 'left')).toBe(false);
    expect(after.connections.filter((c) => !isMotor(net, c))).toEqual(bike);
    // 默认没有掉头（开关关闭），所以只有禁止左转的标记
    expect(after.approachBans.every((b) => b.noLeft && !b.noUturn)).toBe(true);
    expect(after.approachBans).toHaveLength(4);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
    const fresh = new GeometryCache(net);
    for (const id of net.nodeIds()) expect(cache.getJunction(id)).toEqual(fresh.getJunction(id));
    for (const id of net.segmentIds()) expect(cache.getSegment(id)).toEqual(fresh.getSegment(id));
  });

  it('没有编辑过的路口：禁行标记都为假；断头、延续节点没有标记', () => {
    const net = buildScenario('tee');
    const cache = new GeometryCache(net);
    for (const nid of net.nodeIds()) {
      const j = cache.getJunction(nid)!;
      if (j.arms.length >= 3) {
        expect(j.approachBans.length).toBe(3);
        expect(j.approachBans.every((b) => !b.noLeft && !b.noUturn)).toBe(true);
      } else {
        expect(j.approachBans).toEqual([]);
      }
    }
  });
});

describe('实线标线', () => {
  /** 西臂（(-100,0) → 路口，forward 车道驶入路口）同向机动车道分界线里最长的一段。 */
  function westDividers(net: RoadNetwork, cache: GeometryCache): { sid: number; longest: number; pieces: Marking[] } {
    const sid = net.segmentIds().find((id) => net.getCurve(id)!.bounds.minX < -90)!;
    const g = cache.getSegment(sid)!;
    // forward 侧的两条机动车道之间（中心线右侧）
    const pieces = g.markings.filter((m) => m.kind === 'lane-divider' && m.points[0]!.y < -0.5);
    const len = (m: Marking) => {
      let s = 0;
      for (let i = 1; i < m.points.length; i++) s += Math.hypot(m.points[i]!.x - m.points[i - 1]!.x, m.points[i]!.y - m.points[i - 1]!.y);
      return s;
    };
    return { sid, longest: Math.max(...pieces.map(len)), pieces };
  }

  it('进口道实线长度：默认 30 m，可以改成 70 m 或 0；整段禁止变道时全程一条实线', () => {
    const net = buildScenario('cross');
    const cache = new GeometryCache(net);
    const base = westDividers(net, cache);
    const DASH_LENGTH = laneDash(net.getCrossSection(net.getSegment(base.sid)!.crossSectionId)!.speedLimitKmh).length;
    expect(base.longest).toBeGreaterThanOrEqual(30 - 1e-6);
    expect(base.longest).toBeLessThan(30 + DASH_LENGTH + 1e-6);

    const apply = (patch: Parameters<typeof planSetSegmentTraffic>[2]) => {
      const r = planSetSegmentTraffic(net, base.sid, patch);
      if (!r.ok) throw new Error(r.errors.join('；'));
      net.applyChangeset(r.changeset, 'forward');
    };
    // 西臂 100 m，端口 19.1 m：停止线上游放得下 70 m
    apply({ approachSolidLength: 70 });
    const long = westDividers(net, cache);
    expect(long.longest).toBeGreaterThanOrEqual(70 - 1e-6);
    expect(long.longest).toBeLessThan(70 + DASH_LENGTH + 1e-6);

    apply({ approachSolidLength: 0 });
    expect(westDividers(net, cache).longest).toBeLessThanOrEqual(DASH_LENGTH + 1e-6);

    apply({ approachSolidLength: null, noLaneChange: true });
    const solid = westDividers(net, cache);
    expect(solid.pieces).toHaveLength(1);
    const g = cache.getSegment(base.sid)!;
    // 进口那一端截到停止线上游边（中心离端口 1 m、宽 0.4 m），另一端是断头
    expect(solid.longest).toBeCloseTo(g.length - g.startCutback - g.endCutback - (STOP_LINE_SETBACK + STOP_LINE_WIDTH / 2), 3);
    // 每个方向都只剩一条全程的分界线
    expect(g.markings.filter((m) => m.kind === 'lane-divider')).toHaveLength(2);

    const fresh = new GeometryCache(net);
    for (const id of net.segmentIds()) expect(cache.getSegment(id)).toEqual(fresh.getSegment(id));
  });
});
