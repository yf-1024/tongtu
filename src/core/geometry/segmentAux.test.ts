import { describe, expect, it } from 'vitest';
import type { Vec2, Vec3 } from '../math/types';
import { isSelfIntersecting } from '../math/polygon';
import { buildSampledCurve } from '../math/curve';
import { elementSpans } from '../network/crossSections';
import {
  DECEL_ENTRY_FROM,
  END_STOP_FRACTION,
  ENTRY_SOLID_FRACTION,
  RAMP_DASH,
  RAMP_DASH_GAP,
  RAMP_DIVIDER_WIDTH,
  RAMP_SOLID_MIN,
} from '../network/rampConstants';
import { type SegSpec, auxCenter, buildNet, divergeNet, mergeNet } from '../network/rampTesting';
import type { RoadNetwork } from '../network/RoadNetwork';
import { auxWidthAt, segmentProfile } from '../network/segmentProfile';
import type { AuxLane, RoadNode, RoadSegment } from '../network/types';
import { tangentControlPoint } from '../network/view';
import { GeometryCache } from './GeometryCache';
import { segmentOutline } from './invariants';
import { FREE_END, type SegmentGeometryInput, buildSegmentGeometry } from './segment';
import { auxLaneRoles, auxLayoutOnSegment } from './segmentAux';
import type { Marking, Polyline3, SegmentEndCap, SegmentGeometry } from './types';

// M5-T2a：附加车道的路段几何（渐变、条带裁剪、分段高程、出入口标线、变道窗口）。
// 分合流节点的端口（auxLink、goreClip、flat）由 M5-T2b 的路口布局给出；这里直接构造端口测试路段几何本身。

const CS = 'expressway-1way-3';
/** expressway-1way-3 基本车行道右缘（最右车道的右边缘）离中心线的距离：护栏 0.5 + 路缘带 0.75 + 3 × 3.75 − 8。 */
const BASE_RIGHT = 4.5;

const straightMiter = { normal: { x: 0, y: -1 }, scale: 1 };
const CONT: SegmentEndCap = { cutback: 0, kind: 'continuation', armCount: 2, miter: straightMiter };
const LINK: SegmentEndCap = { cutback: 0, kind: 'diverge', armCount: 3, miter: straightMiter, auxLink: true };

function geo(net: RoadNetwork, sid: number, startCap: SegmentEndCap, endCap: SegmentEndCap, extra: Partial<SegmentGeometryInput> = {}): SegmentGeometry {
  const seg = net.getSegment(sid)!;
  return buildSegmentGeometry({
    segmentId: sid,
    curve: net.getCurve(sid)!,
    crossSection: net.getCrossSection(seg.crossSectionId)!,
    startElevation: net.getNode(seg.start)!.elevation,
    endElevation: net.getNode(seg.end)!.elevation,
    startCap,
    endCap,
    ...(seg.auxLanes ? { auxLanes: seg.auxLanes, profile: segmentProfile(net, seg), auxRoles: auxLaneRoles(net, seg) } : {}),
    ...extra,
  });
}

/** 路径上离起点 d 处的点。 */
function pointAt(path: Polyline3, d: number): Vec3 {
  const { points, lengths } = path;
  for (let i = 1; i < points.length; i++) {
    if (lengths[i]! >= d) {
      const u = (d - lengths[i - 1]!) / (lengths[i]! - lengths[i - 1]!);
      const a = points[i - 1]!;
      const b = points[i]!;
      return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, z: a.z + (b.z - a.z) * u };
    }
  }
  return points[points.length - 1]!;
}

const kindOf = (g: SegmentGeometry, kind: Marking['kind']) => g.markings.filter((m) => m.kind === kind);
const len2 = (m: Marking) => {
  let d = 0;
  for (let i = 1; i < m.points.length; i++) d += Math.hypot(m.points[i]!.x - m.points[i - 1]!.x, m.points[i]!.y - m.points[i - 1]!.y);
  return d;
};
const same = (p: Vec3, q: Vec3) => Object.is(p.x, q.x) && Object.is(p.y, q.y) && Object.is(p.z, q.z);

describe('附加车道的段内渐变', () => {
  it('出口渐变段（startTaper = 整段）：起点宽 0、终点满宽，中间线性；右侧元素整体右移 w(s)', () => {
    const net = divergeNet();
    const g = geo(net, 2, CONT, LINK);
    const L = g.length;
    const aux = g.surfaces.find((s) => s.elementIndex === 5)!;
    expect(aux.element).toMatchObject({ kind: 'lane', width: 4 });
    const width = (i: number) => Math.hypot(aux.right[i]!.x - aux.left[i]!.x, aux.right[i]!.y - aux.left[i]!.y);
    expect(width(0)).toBe(0);
    expect(width(aux.left.length - 1)).toBeCloseTo(4, 12);
    g.stations.forEach((s, i) => {
      expect(width(i)).toBeCloseTo((4 * s) / L, 9);
      // 附加车道左缘是基本车行道右缘，右缘与右路肩左缘逐位相同
      expect(aux.left[i]!.y).toBeCloseTo(-BASE_RIGHT, 9);
      expect(same(aux.right[i]!, g.surfaces[6]!.left[i]!)).toBe(true);
      expect(g.surfaces[7]!.right[i]!.y).toBeCloseTo(-(8 + (4 * s) / L), 9);
    });
  });

  it('入口：起点满宽，渐变段 [L − 70, L] 线性到 0；渐变段起点是采样点', () => {
    const net = mergeNet();
    const g = geo(net, 2, LINK, CONT, { startGoreLength: 60 });
    const L = g.length;
    expect(g.stations).toContain(L - 70);
    const aux = g.surfaces.find((s) => s.elementIndex === 5)!;
    const last = aux.left.length - 1;
    g.stations.forEach((s, i) => {
      const w = Math.hypot(aux.right[i]!.x - aux.left[i]!.x, aux.right[i]!.y - aux.left[i]!.y);
      expect(w).toBeCloseTo(s <= L - 70 ? 4 : (4 * (L - s)) / 70, 9);
    });
    expect(aux.left[last]!.x).toBe(aux.right[last]!.x);
    expect(aux.left[last]!.y).toBe(aux.right[last]!.y);
  });

  it('车道路径：基本车道不动；附加车道在 基本右缘 + w/2，跳过宽度为 0 的采样点', () => {
    const net = divergeNet();
    const g = geo(net, 2, CONT, LINK);
    const plain = geo(divergeNet({ aux: null }), 2, CONT, LINK);
    expect(g.lanes.length).toBe(4);
    for (let k = 0; k < 3; k++) {
      expect(g.lanes[k]!.offset).toBe(plain.lanes[k]!.offset);
      for (const p of g.lanes[k]!.path.points) expect(p.y).toBeCloseTo(-plain.lanes[k]!.offset, 9);
    }
    const lane = g.lanes[3]!;
    expect(lane.laneIndex).toBe(3);
    expect(lane.offset).toBeCloseTo(auxCenter(), 12);
    expect(lane.path.points.length).toBe(g.stations.length - 1);
    expect(lane.path.points[0]!.x).toBeCloseTo(300 + g.stations[1]!, 9);
    const end = lane.path.points[lane.path.points.length - 1]!;
    expect(end.y).toBeCloseTo(-auxCenter(), 9);
  });

  it('曲线主线（半径约 300 m，两端渐变）：轮廓不自相交，每条条带左右点数相同', () => {
    for (const sign of [1, -1]) {
      const R = 300;
      const th = 0.6;
      const a = { x: 0, y: 0 };
      const b = { x: R * Math.sin(th), y: sign * R * (1 - Math.cos(th)) };
      const h = (4 / 3) * Math.tan(th / 4) * R;
      const net = buildNet({ 1: a, 2: b }, [
        {
          id: 1,
          from: 1,
          to: 2,
          c1: { x: h, y: 0 },
          c2: { x: b.x - h * Math.cos(th), y: b.y - sign * h * Math.sin(th) },
          aux: [{ width: 4, startTaper: 60, endTaper: 50 }],
        },
      ]);
      const g = geo(net, 1, FREE_END, FREE_END);
      for (const s of g.surfaces) expect(s.left.length).toBe(s.right.length);
      expect(isSelfIntersecting(segmentOutline(g).map((p) => ({ x: p.x, y: p.y })))).toBe(false);
      expect(g.stations).toContain(60);
      expect(g.stations).toContain(g.length - 50);
    }
  });

  it('渐变端在延续节点上与相邻路段的每条条带端点逐位相同（直线与 4° 折角）', () => {
    for (const bend of [0, 4]) {
      const r = (bend * Math.PI) / 180;
      const p3 = { x: 650, y: 0 };
      const p4 = { x: 650 + 250 * Math.cos(r), y: 250 * Math.sin(r) };
      const shift = auxCenter();
      const M = { x: 400, y: 0 };
      const net = buildNet({ 1: { x: 0, y: 0 }, 2: M, 3: p3, 4: p4, 5: { x: 200, y: -150 } }, [
        { id: 1, from: 1, to: 2 },
        { id: 2, from: 2, to: 3, aux: [{ width: 4, endTaper: 70 }] },
        { id: 3, from: 3, to: 4 },
        { id: 4, from: 5, to: 2, cs: 'ramp-1', c1: { x: 250, y: -60 }, c2: tangentControlPoint(M, { x: 1, y: 0 }, shift, 60, 'end'), endShift: shift },
      ]);
      const cache = new GeometryCache(net);
      expect(cache.getJunction(3)!.kind).toBe('continuation');
      const a = cache.getSegment(2)!;
      const b = cache.getSegment(3)!;
      expect(a.endKind).toBe('continuation');
      expect(a.surfaces.length).toBe(b.surfaces.length + 1);
      for (const sb of b.surfaces) {
        const sa = a.surfaces.find((s) => s.elementIndex === (sb.elementIndex < 5 ? sb.elementIndex : sb.elementIndex + 1))!;
        expect(same(sa.left[sa.left.length - 1]!, sb.left[0]!)).toBe(true);
        expect(same(sa.right[sa.right.length - 1]!, sb.right[0]!)).toBe(true);
      }
      // 宽度为 0 的附加车道条带端点落在基本车行道右缘上
      const auxStrip = a.surfaces.find((s) => s.elementIndex === 5)!;
      expect(same(auxStrip.left[auxStrip.left.length - 1]!, b.surfaces[4]!.right[0]!)).toBe(true);
      expect(same(auxStrip.right[auxStrip.right.length - 1]!, b.surfaces[5]!.left[0]!)).toBe(true);
    }
  });

  it('满宽贯通（附加车道被切成两段）：延续节点两侧每条条带端点逐位相同，两段都是加速车道', () => {
    const shift = auxCenter();
    const M = { x: 400, y: 0 };
    const net = buildNet({ 1: { x: 0, y: 0 }, 2: M, 3: { x: 520, y: 0 }, 4: { x: 650, y: 0 }, 5: { x: 200, y: -150 }, 6: { x: 900, y: 0 } }, [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 2, to: 3, aux: [{ width: 4 }] },
      { id: 3, from: 3, to: 4, aux: [{ width: 4, endTaper: 70 }] },
      { id: 4, from: 5, to: 2, cs: 'ramp-1', c1: { x: 250, y: -60 }, c2: tangentControlPoint(M, { x: 1, y: 0 }, shift, 60, 'end'), endShift: shift },
      { id: 5, from: 4, to: 6 },
    ]);
    const cache = new GeometryCache(net);
    const a = cache.getSegment(2)!;
    const b = cache.getSegment(3)!;
    expect(a.surfaces.length).toBe(b.surfaces.length);
    for (let k = 0; k < a.surfaces.length; k++) {
      const sa = a.surfaces[k]!;
      const sb = b.surfaces[k]!;
      expect(same(sa.left[sa.left.length - 1]!, sb.left[0]!)).toBe(true);
      expect(same(sa.right[sa.right.length - 1]!, sb.right[0]!)).toBe(true);
    }
    expect(a.aux[0]!.role).toBe('accel');
    expect(b.aux[0]!.role).toBe('accel');
    expect(a.aux[0]!.endStop).toBeNull();
    expect(b.aux[0]!.endStop).not.toBeNull();
  });
});

describe('三角区裁剪和平坡段', () => {
  /** 主线以 3% 上坡穿过分流点 3(380, 0)，匝道下坡到地面。 */
  function slopedDiverge(): RoadNetwork {
    const shift = auxCenter();
    const D = { x: 380, y: 0 };
    const net = buildNet(
      { 1: { x: 0, y: 0 }, 2: { x: 300, y: 0 }, 3: D, 4: { x: 800, y: 0 }, 5: { x: 560, y: -150 } },
      [
        { id: 1, from: 1, to: 2 },
        { id: 2, from: 2, to: 3, aux: [{ width: 4, startTaper: 80 }] },
        { id: 3, from: 3, to: 4 },
        { id: 4, from: 3, to: 5, cs: 'ramp-1', c1: tangentControlPoint(D, { x: 1, y: 0 }, shift, 60, 'start'), c2: { x: 530, y: -60 }, startShift: shift },
      ],
      { 1: { elevation: 0 }, 2: { elevation: 9 }, 3: { elevation: 11.4 }, 4: { elevation: 24 }, 5: { elevation: 0 } },
    );
    return net;
  }
  /**
   * 鼻端离节点的匝道弧长（取整到米）：匝道车行道左缘离主线车行道右缘 5.5 m（主线右路肩加护栏 3.5 + 匝道左路肩加护栏 2）处，
   * 按 M5-T2b 的鼻端规则粗算，三角区和平坡段都取这个长度。
   */
  const GORE = (() => {
    const g = geo(slopedDiverge(), 4, FREE_END, FREE_END);
    const lane = g.surfaces[2]!;
    const i = lane.left.findIndex((p) => p.y <= -(BASE_RIGHT + 5.5));
    return Math.ceil(g.stations[i]!);
  })();
  const mainCap: SegmentEndCap = { ...LINK, auxLink: undefined, goreClip: { side: 'right', length: GORE }, flat: { length: GORE, grade: 0.03 } };
  const rampCap: SegmentEndCap = { ...LINK, auxLink: undefined, miter: null, goreClip: { side: 'left', length: GORE }, flat: { length: GORE, grade: 0.03 } };

  it('三角区内匝道路面（匝道车行道左缘，三角区的边界）与主线投影点高程差 < 1 cm；没有平坡段时差得多', () => {
    const net = slopedDiverge();
    const ramp = geo(net, 4, rampCap, FREE_END);
    const main = geo(net, 3, mainCap, FREE_END);
    // 主线是 x 轴上的直线，投影点就是同一个 x
    const mainZ = (x: number) => {
      const pts = main.centerline.points;
      for (let i = 1; i < pts.length; i++) {
        if (pts[i]!.x >= x) return pts[i - 1]!.z + ((pts[i]!.z - pts[i - 1]!.z) * (x - pts[i - 1]!.x)) / (pts[i]!.x - pts[i - 1]!.x);
      }
      return pts[pts.length - 1]!.z;
    };
    const edge = ramp.surfaces.find((s) => s.elementIndex === 2)!.left;
    let checked = 0;
    edge.forEach((p, i) => {
      if (ramp.stations[i]! > GORE) return;
      expect(Math.abs(p.z - mainZ(p.x))).toBeLessThan(0.01);
      checked++;
    });
    expect(GORE).toBeGreaterThan(30);
    expect(checked).toBeGreaterThan(15);
    const plain = geo(net, 4, { ...rampCap, flat: undefined }, FREE_END);
    const i = plain.stations.findIndex((s) => s >= GORE);
    const p = plain.surfaces[2]!.left[i]!;
    expect(Math.abs(p.z - mainZ(p.x))).toBeGreaterThan(1);
  });

  it('平坡段之后在平坡段末端与远端节点之间线性过渡，端点等于节点高程', () => {
    const net = slopedDiverge();
    const ramp = geo(net, 4, rampCap, FREE_END);
    const zs = ramp.centerline.points.map((p) => p.z);
    expect(zs[0]).toBe(11.4);
    expect(zs[zs.length - 1]).toBe(0);
    expect(ramp.stations).toContain(GORE);
    const iG = ramp.stations.indexOf(GORE);
    expect(zs[iG]).toBeCloseTo(11.4 + 0.03 * GORE, 12);
    const L = ramp.length;
    ramp.stations.forEach((s, i) => {
      if (i === 0 || i === zs.length - 1) return;
      const want = s <= GORE ? 11.4 + 0.03 * s : 11.4 + 0.03 * GORE + ((0 - (11.4 + 0.03 * GORE)) * (s - GORE)) / (L - GORE);
      expect(zs[i]).toBeCloseTo(want, 9);
    });
  });

  it('goreClip：三角区一侧车行道以外的条带从裁剪点开始，左右点数相同；边缘线也从裁剪点画起', () => {
    const net = slopedDiverge();
    const main = geo(net, 3, mainCap, FREE_END);
    const iG = main.stations.indexOf(GORE);
    expect(iG).toBeGreaterThan(0);
    const n = main.stations.length;
    for (const s of main.surfaces) {
      expect(s.left.length).toBe(s.right.length);
      // 主线右侧（路肩、护栏）被裁，左侧和车道不裁
      expect(s.left.length).toBe(s.elementIndex >= 5 ? n - iG : n);
      if (s.elementIndex >= 5) expect(s.left[0]!.x).toBeCloseTo(380 + GORE, 9);
    }
    const rightEdge = kindOf(main, 'edge-line').find((m) => m.points[0]!.y < 0)!;
    expect(rightEdge.points[0]!.x).toBeCloseTo(380 + GORE, 9);
    const leftEdge = kindOf(main, 'edge-line').find((m) => m.points[0]!.y > 0)!;
    expect(leftEdge.points[0]!.x).toBeCloseTo(380, 9);

    const ramp = geo(net, 4, rampCap, FREE_END);
    const iR = ramp.stations.indexOf(GORE);
    for (const s of ramp.surfaces) {
      expect(s.left.length).toBe(s.right.length);
      expect(s.left.length).toBe(s.elementIndex <= 1 ? ramp.stations.length - iR : ramp.stations.length);
    }
  });
});

describe('出入口纵向标线和变道窗口', () => {
  it('出口：从渐变起点画 3 m/3 m 粗虚线，节点前 2 m 粗实线，实线前恰好一个间隔；宽 45 cm', () => {
    const net = divergeNet();
    const g = geo(net, 2, CONT, LINK);
    const L = g.length;
    const lines = kindOf(g, 'ramp-divider');
    for (const m of lines) {
      expect(m.width).toBe(RAMP_DIVIDER_WIDTH);
      expect(m.color).toBe('white');
      for (const p of m.points) expect(p.y).toBeCloseTo(-BASE_RIGHT, 9);
    }
    const byStart = [...lines].sort((p, q) => p.points[0]!.x - q.points[0]!.x);
    const solid = byStart[byStart.length - 1]!;
    expect(len2(solid)).toBeCloseTo(RAMP_SOLID_MIN, 9);
    expect(solid.points[solid.points.length - 1]!.x).toBeCloseTo(300 + L, 9);
    const dashes = byStart.slice(0, -1);
    expect(dashes.length).toBe(Math.floor(L / (RAMP_DASH + RAMP_DASH_GAP)));
    for (const d of dashes) expect(len2(d)).toBeCloseTo(RAMP_DASH, 9);
    expect(dashes[0]!.points[0]!.x).toBeCloseTo(300, 9);
    for (let k = 0; k < dashes.length; k++) {
      const next = k + 1 < dashes.length ? dashes[k + 1]! : solid;
      expect(next.points[0]!.x - dashes[k]!.points[dashes[k]!.points.length - 1]!.x).toBeCloseTo(RAMP_DASH_GAP, 9);
    }
    // 外侧边缘线跟着渐变：s = 40 处在 基本右缘 + 2 m
    const edge = kindOf(g, 'edge-line').find((m) => m.points[0]!.y < 0)!;
    const p = edge.points.find((q) => Math.abs(q.x - 340) < 1.01)!;
    expect(p.y).toBeCloseTo(-(BASE_RIGHT + (4 * (p.x - 300)) / L), 9);
    // 没有普通的同向分界线画在附加车道左边
    expect(g.markings.some((m) => m.kind === 'lane-divider' && Math.abs(m.points[0]!.y + BASE_RIGHT) < 1e-6)).toBe(false);
  });

  it('出口的变道窗口：从渐变段 DECEL_ENTRY_FROM 处起，到粗实线起点止；没有车道尽头；角色是减速车道', () => {
    const net = divergeNet();
    const g = geo(net, 2, CONT, LINK);
    const L = g.length;
    const a = g.aux[0]!;
    expect(a.laneIndex).toBe(3);
    expect(a.role).toBe('decel');
    expect(a.endStop).toBeNull();
    const path = g.lanes[3]!.path;
    expect(pointAt(path, a.changeFrom).x).toBeCloseTo(300 + L * DECEL_ENTRY_FROM, 9);
    const solid = [...kindOf(g, 'ramp-divider')].sort((p, q) => p.points[0]!.x - q.points[0]!.x).pop()!;
    expect(pointAt(path, a.changeTo).x).toBeCloseTo(solid.points[0]!.x, 9);
  });

  it('入口：节点起粗实线，三角区长 + 实线长 = 出入口段总长的 1/3（≥ 2 m），隔一个间隔起画粗虚线到渐变段末端', () => {
    const net = mergeNet();
    const G = 60;
    const g = geo(net, 2, LINK, CONT, { startGoreLength: G });
    const L = g.length;
    const lines = [...kindOf(g, 'ramp-divider')].sort((p, q) => p.points[0]!.x - q.points[0]!.x);
    const solid = lines[0]!;
    const S = len2(solid);
    expect(solid.points[0]!.x).toBeCloseTo(400, 9);
    expect((G + S) / (G + L)).toBeCloseTo(ENTRY_SOLID_FRACTION, 9);
    expect(S).toBeGreaterThanOrEqual(RAMP_SOLID_MIN);
    const dashes = lines.slice(1);
    expect(dashes[0]!.points[0]!.x - (400 + S)).toBeCloseTo(RAMP_DASH_GAP, 9);
    for (const d of dashes.slice(0, -1)) expect(len2(d)).toBeCloseTo(RAMP_DASH, 9);
    const lastDash = dashes[dashes.length - 1]!;
    expect(lastDash.points[lastDash.points.length - 1]!.x).toBeGreaterThan(400 + L - RAMP_DASH - RAMP_DASH_GAP);

    const a = g.aux[0]!;
    expect(a.role).toBe('accel');
    const path = g.lanes[3]!.path;
    expect(pointAt(path, a.changeFrom).x).toBeCloseTo(400 + S, 9);
    expect(a.changeTo).toBe(path.lengths[path.lengths.length - 1]);
    expect(pointAt(path, a.endStop!).x).toBeCloseTo(400 + L - 70 + END_STOP_FRACTION * 70, 9);
    expect(a.endStop!).toBeLessThan(a.changeTo);
  });

  it('入口粗实线长度：三角区很长时取最短 2 m；没有三角区长度时取总长的 1/3', () => {
    const base = { aux: { width: 4, endTaper: 70 } as AuxLane, length: 250, s0: 0, s1: 250, startKind: 'link', endKind: 'taper' } as const;
    expect(auxLayoutOnSegment({ ...base, startGoreLength: 200 }).solids[0]).toEqual([0, RAMP_SOLID_MIN]);
    expect(auxLayoutOnSegment(base).solids[0]![1]).toBeCloseTo(250 / 3, 12);
  });

  it('两端都接匝道（辅助车道）：入口实线、出口实线都在，窗口在两段实线之间', () => {
    const r = auxLayoutOnSegment({ aux: { width: 4 }, length: 400, s0: 0, s1: 400, startKind: 'link', endKind: 'link', startGoreLength: 60 });
    expect(r.solids.length).toBe(2);
    expect(r.changeFrom).toBe(r.solids[0]![1]);
    expect(r.changeTo).toBe(r.solids[1]![0]);
    expect(400 - r.changeTo).toBeGreaterThanOrEqual(RAMP_SOLID_MIN);
    for (const [a, b] of r.dashes) {
      expect(a).toBeGreaterThan(r.changeFrom);
      expect(b).toBeLessThan(r.changeTo);
    }
  });
});

describe('几何缓存', () => {
  /** 节点快照（变更集里的完整对象）。 */
  const snap = (net: RoadNetwork, id: number, patch: Partial<RoadNode> = {}): RoadNode => {
    const n = net.getNode(id)! as RoadNode;
    return { ...n, segments: [...n.segments], ...patch };
  };
  function dump(net: RoadNetwork, c: GeometryCache) {
    return JSON.stringify({ s: net.segmentIds().map((id) => c.getSegment(id)), n: net.nodeIds().map((id) => c.getJunction(id)) });
  }

  it('修改主线远端节点高程后，增量缓存与全量重算逐字段相同', () => {
    for (const make of [() => divergeNet(), () => mergeNet()]) {
      const net = make();
      const cache = new GeometryCache(net);
      net.applyChangeset(
        {
          nodes: { added: [], removed: [], modified: [{ before: snap(net, 4), after: snap(net, 4, { elevation: 6 }) }] },
          segments: { added: [], removed: [], modified: [] },
        },
        'forward',
      );
      expect(dump(net, cache)).toBe(dump(net, new GeometryCache(net)));
    }
  });

  it('附加车道切成四段：拆掉出口匝道后，不与匝道相邻的中间段角色也随之更新，增量与全量相同', () => {
    const shift = auxCenter();
    const M = { x: 400, y: 0 };
    const N = { x: 800, y: 0 };
    const specs: SegSpec[] = [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 2, to: 3, aux: [{ width: 4 }] },
      { id: 3, from: 3, to: 4, aux: [{ width: 4 }] },
      { id: 4, from: 4, to: 5, aux: [{ width: 4 }] },
      { id: 5, from: 5, to: 6, aux: [{ width: 4 }] },
      { id: 6, from: 6, to: 7 },
      { id: 7, from: 8, to: 2, cs: 'ramp-1', c1: { x: 250, y: -60 }, c2: tangentControlPoint(M, { x: 1, y: 0 }, shift, 60, 'end'), endShift: shift },
      { id: 8, from: 6, to: 9, cs: 'ramp-1', c1: tangentControlPoint(N, { x: 1, y: 0 }, shift, 60, 'start'), c2: { x: 950, y: -60 }, startShift: shift },
    ];
    const net = buildNet(
      { 1: { x: 0, y: 0 }, 2: M, 3: { x: 500, y: 0 }, 4: { x: 600, y: 0 }, 5: { x: 700, y: 0 }, 6: N, 7: { x: 1100, y: 0 }, 8: { x: 200, y: -150 }, 9: { x: 1000, y: -150 } },
      specs,
    );
    const cache = new GeometryCache(net);
    for (const sid of [2, 3, 4, 5]) expect(cache.getSegment(sid)!.aux[0]!.role).toBe('auxiliary');
    const ramp = net.getSegment(8)! as RoadSegment;
    const n6 = net.getNode(6)!;
    net.applyChangeset(
      {
        nodes: {
          added: [],
          removed: [snap(net, 9)],
          modified: [{ before: snap(net, 6), after: snap(net, 6, { segments: n6.segments.filter((s) => s !== 8) }) }],
        },
        segments: { added: [], removed: [{ ...ramp }], modified: [] },
      },
      'forward',
    );
    for (const sid of [2, 3, 4, 5]) expect(cache.getSegment(sid)!.aux[0]!.role).toBe('accel');
    expect(dump(net, cache)).toBe(dump(net, new GeometryCache(net)));
  });

  it('没有附加车道的路段：给不给有效横断面，几何逐位相同', () => {
    const net = divergeNet({ aux: null });
    const seg = net.getSegment(2)!;
    const a = geo(net, 2, CONT, FREE_END);
    const b = buildSegmentGeometry({
      segmentId: 2,
      curve: buildSampledCurve(net.getCurve(2)!.bezier),
      crossSection: net.getCrossSection(CS)!,
      startElevation: 0,
      endElevation: 0,
      startCap: CONT,
      endCap: FREE_END,
      profile: segmentProfile(net, seg),
    });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.aux).toEqual([]);
    expect(a.surfaces.map((s) => [s.elementIndex, s.left.length])).toEqual(elementSpans(net.getCrossSection(CS)!).map((s) => [s.elementIndex, a.stations.length]));
  });

  it('auxWidthAt 与条带宽度一致（附加车道在任意采样点）', () => {
    const net = mergeNet();
    const seg = net.getSegment(2)!;
    const g = geo(net, 2, LINK, CONT);
    const aux = g.surfaces.find((s) => s.elementIndex === 5)!;
    g.stations.forEach((s, i) => {
      const w: Vec2 = { x: aux.right[i]!.x - aux.left[i]!.x, y: aux.right[i]!.y - aux.left[i]!.y };
      expect(Math.hypot(w.x, w.y)).toBeCloseTo(auxWidthAt(seg.auxLanes![0]!, s, g.length), 9);
    });
  });
});

describe('双车道变速车道：外侧一条', () => {
  it('终点渐变时外侧车道尽头在渐变段起点，内侧在渐变段起点之后 END_STOP_FRACTION', () => {
    const aux: AuxLane = { width: 3.75, endTaper: 100 };
    const base = { aux, length: 400, s0: 0, s1: 400, startKind: 'link', endKind: 'taper' } as const;
    const inner = auxLayoutOnSegment(base);
    const outer = auxLayoutOnSegment({ ...base, outer: true });
    expect(inner.endStop).toBeCloseTo(300 + END_STOP_FRACTION * 100, 9);
    expect(outer.endStop).toBeCloseTo(300, 9);
    expect(outer.changeFrom).toBe(inner.changeFrom);
  });
});
