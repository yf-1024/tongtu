import { describe, expect, it } from 'vitest';
import type { CubicBezier } from '../math/bezier';
import { buildSampledCurve, frameAt } from '../math/curve';
import { isSelfIntersecting, signedArea } from '../math/polygon';
import type { Vec2 } from '../math/types';
import { distance, dot, rightNormal, sub } from '../math/vec';
import { planDualCarriageway } from '../network/parallelRoad';
import { nearestOnCurve } from '../network/seamMerge';
import { GORE_CHEVRON_WIDTH, GORE_OUTLINE_WIDTH } from '../network/rampConstants';
import { auxCenter, buildNet, divergeNet, mergeNet, outerShoulderCases } from '../network/rampTesting';
import type { RoadNetwork } from '../network/RoadNetwork';
import { RoadNetwork as Net } from '../network/RoadNetwork';
import { segmentProfile } from '../network/segmentProfile';
import type { RoadNode } from '../network/types';
import { tangentControlPoint } from '../network/view';
import { validateNetwork } from '../network/validate';
import { mulberry32 } from '../testing/fuzz';
import { shoulderProblems } from '../testing/shoulders';
import { addRampAt, addRoad, v } from '../testing/scenarios';
import { ACCEPT } from '../testing/tier';
import { GeometryCache } from './GeometryCache';
import { checkGeometryInvariants } from './invariants';
import { endCapFor } from './junctionEndCap';
import { GORE_MAIN_TOO_SHORT, GORE_RAMP_TOO_CLOSE } from './gore';
import { stripChevrons } from './goreChevrons';
import { computeJunctionLayout } from './junctionLayout';
import { junctionShapeProblem } from './junctionProblems';
import { nodeType } from './nodeType';
import { isIntersection } from './types';
import type { JunctionGeometry } from './types';

// 分合流节点、分幅点的几何（docs/modules/ramp-geometry.md"分合流节点和分幅点"）。

const xy = (p: { x: number; y: number }): Vec2 => ({ x: p.x, y: p.y });

function junction(net: RoadNetwork, nid: number): JunctionGeometry {
  return new GeometryCache(net).getJunction(nid)!;
}

function problemOf(net: RoadNetwork, nid: number): string | null {
  return junctionShapeProblem(computeJunctionLayout(net, nid)!);
}

/** 路段的有效横断面车道（含附加车道）里 laneIndex 对应的车道。 */
function laneOf(net: RoadNetwork, sid: number, laneIndex: number) {
  const seg = net.getSegment(sid)!;
  return segmentProfile(net, seg).lanes[laneIndex]!;
}

// ---------- 弯道主线 ----------

interface Arc {
  readonly R: number;
  /** 1 向左转，−1 向右转。 */
  readonly turn: 1 | -1;
}

/** 从原点向东出发、半径 R 的圆弧上弧长 s 处的点和切向。 */
function arcAt(a: Arc, s: number): { p: Vec2; t: Vec2 } {
  const th = s / a.R;
  return {
    p: { x: a.R * Math.sin(th), y: a.turn * a.R * (1 - Math.cos(th)) },
    t: { x: Math.cos(th), y: a.turn * Math.sin(th) },
  };
}

/** 圆弧上 [s0, s1] 一段的三次贝塞尔近似。 */
function arcPiece(a: Arc, s0: number, s1: number): CubicBezier {
  const A = arcAt(a, s0);
  const B = arcAt(a, s1);
  const k = (4 / 3) * Math.tan((s1 - s0) / a.R / 4) * a.R;
  return {
    p0: A.p,
    p1: { x: A.p.x + A.t.x * k, y: A.p.y + A.t.y * k },
    p2: { x: B.p.x - B.t.x * k, y: B.p.y - B.t.y * k },
    p3: B.p,
  };
}

const PIECE = 160;

export interface RampShape {
  /** 匝道长度、远端离主线的横向距离（向右为正）、两个控制点的手柄长度。 */
  readonly length: number;
  readonly lateral: number;
  readonly h1: number;
  readonly h2: number;
}

/**
 * 圆弧主线（4 段，每段 160 m，节点 1–5）上的出口或入口。
 * 出口：节点 3 是分流点，路段 2（节点 2→3）整段渐变的附加车道；匝道从 3 到节点 6。
 * 入口：节点 2 是合流点，路段 2（节点 2→3）附加车道 endTaper 70 m；匝道从节点 6 到 2。
 * 匝道远端在主线（圆弧延长）上下游 length 处、向右 lateral，远端方向与那里的主线平行。
 */
export function curvedRamp(kind: 'diverge' | 'merge', arc: Arc, shape: RampShape, z: Record<number, number> = {}): Net {
  const nodes: Record<number, Vec2> = {};
  for (let k = 0; k <= 4; k++) nodes[k + 1] = arcAt(arc, k * PIECE).p;
  const pieces = [0, 1, 2, 3].map((k) => arcPiece(arc, k * PIECE, (k + 1) * PIECE));
  const len2 = buildSampledCurve(pieces[1]!).length;
  const shift = auxCenter();
  const at = kind === 'diverge' ? 2 * PIECE : PIECE;
  const node = arcAt(arc, at);
  const far = arcAt(arc, kind === 'diverge' ? at + shape.length : at - shape.length);
  const farP = { x: far.p.x + rightNormal(far.t).x * shape.lateral, y: far.p.y + rightNormal(far.t).y * shape.lateral };
  nodes[6] = farP;
  const ramp =
    kind === 'diverge'
      ? {
          id: 5,
          from: 3,
          to: 6,
          c1: tangentControlPoint(node.p, node.t, shift, shape.h1, 'start'),
          c2: { x: farP.x - far.t.x * shape.h2, y: farP.y - far.t.y * shape.h2 },
          startShift: shift,
        }
      : {
          id: 5,
          from: 6,
          to: 2,
          c1: { x: farP.x + far.t.x * shape.h2, y: farP.y + far.t.y * shape.h2 },
          c2: tangentControlPoint(node.p, node.t, shift, shape.h1, 'end'),
          endShift: shift,
        };
  const aux = kind === 'diverge' ? [{ width: 4, startTaper: len2 }] : [{ width: 4, endTaper: 70 }];
  const net = buildNet(
    nodes,
    [
      ...pieces.map((c, k) => ({ id: k + 1, from: k + 1, to: k + 2, c1: c.p1, c2: c.p2, ...(k === 1 ? { aux } : {}) })),
      { ...ramp, cs: 'ramp-1' },
    ],
    Object.fromEntries(Object.entries(z).map(([k, e]) => [k, { elevation: e }])),
  );
  return net;
}

function randomShape(rnd: () => number): RampShape {
  const length = 150 + rnd() * 150;
  return { length, lateral: 30 + rnd() * 90, h1: length * (0.2 + rnd() * 0.4), h2: length * (0.2 + rnd() * 0.3) };
}

const STRAIGHT: Arc = { R: 1e9, turn: 1 };
const SHAPE: RampShape = { length: 200, lateral: 60, h1: 80, h2: 60 };

describe('分合流节点的判定', () => {
  it('出口是分流、入口是合流：不是路口，没有控制方式、流向', () => {
    for (const [net, nid, kind] of [
      [divergeNet(), 3, 'diverge'],
      [mergeNet(), 2, 'merge'],
    ] as const) {
      expect(validateNetwork(net)).toEqual([]);
      expect(nodeType(net, nid)?.kind).toBe(kind);
      const j = junction(net, nid);
      expect(j.kind).toBe(kind);
      expect(isIntersection(j)).toBe(false);
      expect(j.control).toBeNull();
      expect(j.movements).toEqual([]);
      expect(j.approachBans).toEqual([]);
      expect(j.pier).toBeNull();
      expect(j.arms.every((a) => a.cutback === 0)).toBe(true);
      expect(problemOf(net, nid)).toBeNull();
    }
  });

  it('弯道主线（左转、右转）上的出口、入口都判对，三角区做得出来', () => {
    for (const turn of [1, -1] as const) {
      for (const kind of ['diverge', 'merge'] as const) {
        const net = curvedRamp(kind, { R: 400, turn }, SHAPE);
        expect(validateNetwork(net)).toEqual([]);
        const nid = kind === 'diverge' ? 3 : 2;
        expect(nodeType(net, nid)?.kind).toBe(kind);
        expect(problemOf(net, nid)).toBeNull();
        expect(junction(net, nid).gore).not.toBeNull();
      }
    }
  });

  it('匝道端点偏移在主线左侧、却向右离开主线：仍按结构认作分流，三角区报交叉', () => {
    const left = divergeNet({ shift: -auxCenter() });
    expect(nodeType(left, 3)?.kind).toBe('diverge');
    expect(problemOf(left, 3)).toBe('匝道与主线交叉');
    expect(junction(left, 3).gore).toBeNull();
  });

  it('匝道与主线近平行（0°、手柄很长）：三角区更长，仍然做得出来', () => {
    const net = curvedRamp('diverge', STRAIGHT, { length: 300, lateral: 40, h1: 150, h2: 100 });
    expect(problemOf(net, 3)).toBeNull();
    const steep = curvedRamp('diverge', STRAIGHT, { length: 300, lateral: 40, h1: 40, h2: 100 });
    expect(junction(net, 3).gore!.mainClip).toBeGreaterThan(junction(steep, 3).gore!.mainClip);
  });

  it('很平缓的出口：鼻端在匝道后半段（原来只找前半段，报"太短"）', () => {
    const net = curvedRamp('diverge', STRAIGHT, { length: 180, lateral: 20, h1: 100, h2: 60 });
    expect(problemOf(net, 3)).toBeNull();
    const gore = junction(net, 3).gore!;
    expect(gore.rampClip).toBeGreaterThan(net.getCurve(5)!.length / 2);
    expect(gore.rampClip).toBeLessThanOrEqual(net.getCurve(5)!.length - 8);
  });

  it('匝道一直与主线平行（离不开主线）：报匝道离主线不够远，不说主线太短', () => {
    const net = curvedRamp('diverge', STRAIGHT, { length: 120, lateral: auxCenter(), h1: 40, h2: 40 });
    expect(problemOf(net, 3)).toBe(GORE_RAMP_TOO_CLOSE);
  });

  it('匝道先向左切进主线：报"匝道与主线交叉"', () => {
    const net = divergeNet({ turnDeg: 0 });
    // 把匝道控制点拉到主线左侧
    const seg = net.getSegment(4)!;
    const moved = buildNet(
      { 1: { x: 0, y: 0 }, 2: { x: 300, y: 0 }, 3: { x: 380, y: 0 }, 4: { x: 800, y: 0 }, 5: { x: 560, y: -150 } },
      [
        { id: 1, from: 1, to: 2 },
        { id: 2, from: 2, to: 3, aux: [{ width: 4, startTaper: 80 }] },
        { id: 3, from: 3, to: 4 },
        { id: 4, from: 3, to: 5, cs: 'ramp-1', c1: seg.c1, c2: { x: 450, y: 40 }, startShift: seg.startShift },
      ],
    );
    expect(problemOf(moved, 3)).toBe('匝道与主线交叉');
  });

  it('鼻端超出主线路段（留 8 m）：报主线太短', () => {
    const net = divergeNet({ otherEnd: { x: 420, y: 0 } });
    expect(problemOf(net, 3)).toBe(GORE_MAIN_TOO_SHORT);
  });

  it('主线两臂横断面不同或折角 ≥ 10°：不是分合流节点', () => {
    expect(nodeType(divergeNet({ otherCs: 'expressway-1way-4-20m' }), 3)?.kind).toBe('junction');
    expect(nodeType(divergeNet({ otherEnd: { x: 800, y: 80 } }), 3)?.kind).toBe('junction');
  });
});

describe('车道连接', () => {
  for (const [name, make, nid] of [
    ['出口', () => divergeNet(), 3],
    ['入口', () => mergeNet(), 2],
    ['弯道出口', () => curvedRamp('diverge', { R: 300, turn: -1 }, SHAPE), 3],
    ['弯道入口', () => curvedRamp('merge', { R: 300, turn: 1 }, SHAPE), 2],
  ] as const) {
    it(`${name}：主线基本车道 k → k，附加车道 ↔ 匝道车道，都是零长度直连`, () => {
      const net = make();
      const j = junction(net, nid);
      const layout = computeJunctionLayout(net, nid)!;
      const ramp = layout.arms[layout.ramp!.ramp]!.segmentId;
      const up = layout.arms[layout.ramp!.up]!.segmentId;
      const down = layout.arms[layout.ramp!.down]!.segmentId;
      const pairs = j.connections.map((c) => `${c.from.segment}.${c.from.laneIndex}>${c.to.segment}.${c.to.laneIndex}`);
      const main = [0, 1, 2].map((k) => `${up}.${k}>${down}.${k}`);
      const link = layout.ramp!.kind === 'diverge' ? `${up}.3>${ramp}.0` : `${ramp}.0>${down}.3`;
      expect(pairs.sort()).toEqual([...main, link].sort());
      for (const c of j.connections) {
        expect(c.turn).toBe('straight');
        expect(c.path.points).toHaveLength(2);
        expect(distance(xy(c.path.points[0]!), xy(c.path.points[1]!))).toBeLessThan(1e-6);
      }
      // 路段几何里的车道端点：进口车道终点与出口车道起点重合（主线基本车道两侧、附加车道与匝道车道）
      const cache = new GeometryCache(net);
      for (const c of j.connections) {
        const a = cache.getSegment(c.from.segment)!.lanes.find((l) => l.laneIndex === c.from.laneIndex)!.path.points;
        const b = cache.getSegment(c.to.segment)!.lanes.find((l) => l.laneIndex === c.to.laneIndex)!.path.points;
        expect(distance(xy(a[a.length - 1]!), xy(b[0]!))).toBeLessThan(1e-6);
      }
      // 附加车道端点在附加车道中线上（离主线中心线 auxCenter）
      const auxConn = j.connections.find((c) => c.from.laneIndex === 3 || c.to.laneIndex === 3)!;
      const center = layout.node.position;
      expect(Math.abs(distance(xy(auxConn.path.points[0]!), center) - laneOf(net, layout.ramp!.kind === 'diverge' ? up : down, 3).offset)).toBeLessThan(1e-6);
    });
  }

  it('渐变到 0 的延续节点上附加车道没有前后连接', () => {
    const net = divergeNet();
    const j = junction(net, 2);
    expect(j.kind).toBe('continuation');
    expect(j.connections.map((c) => [c.from.laneIndex, c.to.laneIndex])).toEqual([
      [0, 0],
      [1, 1],
      [2, 2],
    ]);
  });
});

describe('三角区', () => {
  it('多边形逆时针、简单；直线主线上鼻端处两侧外缘正好相接', () => {
    for (const [net, nid] of [
      [curvedRamp('diverge', STRAIGHT, SHAPE), 3],
      [curvedRamp('merge', STRAIGHT, SHAPE), 2],
    ] as const) {
      const j = junction(net, nid);
      const g = j.gore!;
      const poly = j.polygon.map(xy);
      expect(signedArea(poly)).toBeGreaterThan(0);
      expect(isSelfIntersecting(poly)).toBe(false);
      // 主线右车行道边缘 y = −4.5，右侧路肩加护栏 3.5 m，匝道左侧 2 m：鼻端在 y = −10；
      // 出口匝道侧再加偏置加宽 0.6 m（表 10.9.1-1），入口不设偏置（第 10.9.4 条）
      expect(g.nose.y).toBeCloseTo(nid === 3 ? -10.6 : -10, 3);
      expect(validateNetwork(net)).toEqual([]);
      expect(g.mainClip).toBeGreaterThan(0);
      expect(Math.abs(g.mainClip - g.rampClip)).toBeLessThan(0.5);
      // 端口外缘点（街坊用）取鼻端处
      const mainArm = j.arms[g.mainArm]!;
      const rampArm = j.arms[g.rampArm]!;
      const mainOuter = mainArm.end === 'start' ? mainArm.portRight : mainArm.portLeft;
      const rampOuter = rampArm.end === 'start' ? rampArm.portLeft : rampArm.portRight;
      expect(mainOuter.y).toBeCloseTo(-8, 3);
      // 两个外缘点都在鼻端附近（匝道在鼻端斜着离开，匝道一侧的裁剪线垂直于匝道，相差 匝道左侧宽 × sin 夹角）
      expect(distance(xy(mainOuter), xy(rampOuter))).toBeLessThan(1);
    }
  });

  it('路段端口：三角区一侧的裁剪长度、平坡、附加车道相连的标记', () => {
    const net = divergeNet();
    const layout = computeJunctionLayout(net, 3)!;
    const g = junction(net, 3).gore!;
    expect(endCapFor(layout, 3, 'start').goreClip).toEqual({ side: 'right', length: g.mainClip });
    expect(endCapFor(layout, 4, 'start').goreClip).toEqual({ side: 'left', length: g.rampClip });
    expect(endCapFor(layout, 2, 'end').auxLink).toBe(true);
    expect(endCapFor(layout, 2, 'end').goreClip).toBeUndefined();
    for (const [sid, end] of [
      [2, 'end'],
      [3, 'start'],
      [4, 'start'],
    ] as const) {
      const cap = endCapFor(layout, sid, end);
      expect(cap.kind).toBe('diverge');
      expect(cap.cutback).toBe(0);
      expect(cap.sign).toBeUndefined();
      expect(cap.noStopLine).toBeUndefined();
    }
  });

  it('坡道上（弯道主线 R = 250 m、纵坡 3.75%）：三角区边界上匝道路面与主线投影点高差 < 1 cm', () => {
    for (const turn of [1, -1] as const) {
      for (const kind of ['diverge', 'merge'] as const) {
        const z = { 1: 0, 2: 6, 3: 12, 4: 18, 5: 24, 6: kind === 'diverge' ? 12 : 6 };
        const net = curvedRamp(kind, { R: 250, turn }, { length: 220, lateral: 50, h1: 100, h2: 70 }, z);
        const nid = kind === 'diverge' ? 3 : 2;
        const layout = computeJunctionLayout(net, nid)!;
        const g = layout.gore!;
        const M = layout.arms[g.mainArm]!;
        // 主线臂的平坡就是它自己的坡度（两端节点高差 / 曲线长），沿离开节点方向
        expect(g.mainGrade).toBeCloseTo((kind === 'diverge' ? 6 : -6) / M.curve.length, 12);
        for (const p of g.rampEdge) {
          const near = nearestOnCurve(M.curve, p);
          const u = M.end === 'start' ? near.s : M.curve.length - near.s;
          expect(Math.abs(p.z - (layout.node.elevation + g.mainGrade * u))).toBeLessThan(0.01);
        }
        const poly = junction(net, nid).polygon;
        expect(poly.some((p) => p.z === layout.node.elevation)).toBe(true);
      }
    }
  });

  it('外侧路肩加宽：主线外侧路肩加护栏 3.5 m、匝道 2 m，匝道右侧路肩在节点处加宽 1.5 m，保持到鼻端', () => {
    const net = curvedRamp('diverge', STRAIGHT, SHAPE);
    const layout = computeJunctionLayout(net, 3)!;
    const outer = layout.gore!.shoulders.filter((x) => x.widening.side === 'right');
    expect(outer).toHaveLength(1);
    expect(outer[0]!.arm).toBe(layout.gore!.rampArm);
    expect(outer[0]!.widening.width).toBeCloseTo(1.5, 9);
    expect(outer[0]!.widening.hold).toBeGreaterThan(0);
    expect(outer[0]!.widening.taper).toBeGreaterThanOrEqual(10);
    expect(shoulderProblems(net, new GeometryCache(net))).toEqual([]);
  });
});

describe('外侧路肩加宽的走向', () => {
  for (const [name, net, nid] of outerShoulderCases()) {
    it(`${name}：加宽在预期的路段上，外缘连续、过渡不陡于规范渐变率`, () => {
      expect(validateNetwork(net)).toEqual([]);
      const cache = new GeometryCache(net);
      const layout = computeJunctionLayout(net, nid)!;
      const outer = layout.gore!.shoulders.filter((x) => x.widening.side === 'right');
      expect(outer).toHaveLength(1);
      expect(layout.arms[outer[0]!.arm]!.segmentId === 4).toBe(name.endsWith('沿匝道'));
      expect(shoulderProblems(net, cache)).toEqual([]);
      expect(checkGeometryInvariants(net, cache)).toEqual([]);
    });
  }
});

describe('三角区标线', () => {
  for (const [name, net, nid] of [
    ['出口', curvedRamp('diverge', STRAIGHT, SHAPE), 3],
    ['入口', curvedRamp('merge', STRAIGHT, SHAPE), 2],
  ] as const) {
    it(`${name}：边缘线 20 cm，V 形线 45 cm、与边缘线夹 45°、尖端迎向来车，都在三角区里`, () => {
      const j = junction(net, nid);
      const outlines = j.markings.filter((m) => m.kind === 'gore-outline');
      const chevrons = j.markings.filter((m) => m.kind === 'gore-chevron');
      expect(outlines).toHaveLength(3);
      expect(outlines.every((m) => m.width === GORE_OUTLINE_WIDTH && m.color === 'white')).toBe(true);
      expect(chevrons.length).toBeGreaterThan(5);
      expect(chevrons.every((m) => m.width === GORE_CHEVRON_WIDTH)).toBe(true);
      expect(j.markings.some((m) => m.kind === 'stop-line' || m.kind === 'yield-line' || m.kind === 'stop-sign-line')).toBe(false);
      const poly = j.polygon.map(xy);
      const travel = { x: 1, y: 0 };
      const angle = (a: Vec2, b: Vec2) => (Math.atan2(Math.abs(b.y - a.y), Math.abs(b.x - a.x)) * 180) / Math.PI;
      let full = 0;
      for (const m of chevrons) {
        // 完整的 V（主线一侧端点、中点、尖端、中点、匝道一侧端点）：主线一侧与主线边缘（x 方向）夹 45°，
        // 匝道一侧与匝道边缘夹 45°：匝道边缘顺着车流方向，出口向外偏开、入口向主线收拢，
        // 所以相对 x 方向出口略大于 45°、入口略小于 45°；尖端在两端的上游
        if (m.points.length === 5) {
          full++;
          const [a, , tip, , b] = m.points.map(xy) as [Vec2, Vec2, Vec2, Vec2, Vec2];
          expect(angle(tip, a)).toBeCloseTo(45, 3);
          const off = (angle(tip, b) - 45) * (name === '出口' ? 1 : -1);
          expect(off).toBeGreaterThan(0);
          expect(off).toBeLessThan(20);
          expect(dot(sub(a, tip), travel)).toBeGreaterThan(0);
          expect(dot(sub(b, tip), travel)).toBeGreaterThan(0);
        }
        for (const p of m.points) expect(insideOrOn(xy(p), poly)).toBe(true);
      }
      expect(full).toBeGreaterThan(5);
    });
  }

  it('相邻 V 形线沿主线相隔 (0.45 + 1) / sin 45° ≈ 2.05 m（垂直净距 1 m）', () => {
    const j = junction(curvedRamp('diverge', STRAIGHT, SHAPE), 3);
    const tips = j.markings
      .filter((m) => m.kind === 'gore-chevron' && m.points.length === 5)
      .map((m) => m.points[2]!.x)
      .sort((a, b) => a - b);
    expect(tips.length).toBeGreaterThan(3);
    for (let k = 1; k < tips.length; k++) expect(tips[k]! - tips[k - 1]!).toBeCloseTo(1.45 * Math.SQRT2, 1);
  });
});

function insideOrOn(p: Vec2, poly: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, k = poly.length - 1; i < poly.length; k = i++) {
    const a = poly[i]!;
    const b = poly[k]!;
    const t = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / ((b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1);
    const u = Math.min(1, Math.max(0, t));
    if (Math.hypot(p.x - a.x - (b.x - a.x) * u, p.y - a.y - (b.y - a.y) * u) < 1e-6) return true;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

describe('几何不变量（路段几何认附加车道和三角区裁剪）', () => {
  it('手工出口、入口：几何不变量全部满足', () => {
    for (const net of [divergeNet(), mergeNet()]) expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
  });

  it('弯道主线的模糊测试：随机半径 ≥ 250 m、随机匝道形状，不变量全部通过或在规划时被拒', () => {
    const rnd = mulberry32(20261030);
    const n = ACCEPT ? 200 : 30;
    let accepted = 0;
    for (let i = 0; i < n; i++) {
      const arc: Arc = { R: 250 + rnd() * 1750, turn: rnd() < 0.5 ? 1 : -1 };
      const kind = rnd() < 0.5 ? 'diverge' : 'merge';
      const net = curvedRamp(kind, arc, randomShape(rnd));
      const nid = kind === 'diverge' ? 3 : 2;
      if (problemOf(net, nid) !== null) continue;
      accepted++;
      const errors = checkGeometryInvariants(net, new GeometryCache(net));
      expect(errors, `第 ${i} 例 ${kind} R=${arc.R.toFixed(0)} ${arc.turn > 0 ? '左转' : '右转'}`).toEqual([]);
    }
    expect(accepted).toBeGreaterThan(n / 2);
  });

  it('增量缓存与全量重算相同：改匝道远端节点高程', () => {
    const net = mergeNet();
    const cache = new GeometryCache(net);
    const before = JSON.parse(JSON.stringify(net.getNode(5)!)) as RoadNode;
    const after = { ...before, segments: [...before.segments], elevation: 6 };
    net.applyChangeset({ nodes: { added: [], removed: [], modified: [{ before, after }] }, segments: { added: [], removed: [], modified: [] } }, 'forward');
    const fresh = new GeometryCache(net);
    for (const id of net.segmentIds()) expect(cache.getSegment(id)).toEqual(fresh.getSegment(id));
    for (const id of net.nodeIds()) expect(cache.getJunction(id)).toEqual(fresh.getJunction(id));
  });
});

// ---------- 分幅点 ----------

/**
 * 双向快速路 expressway-6（节点 1→2，向东）在节点 2 分成两幅 expressway-1way-3：
 * 驶出的一幅（路段 2，2→3）在南侧，驶入的一幅（路段 3，4→2）在北侧，偏移都是单幅宽的一半 8 m，与双向路相切。
 */
function splitNet(o: { shiftOut?: number; shiftIn?: number; turnDeg?: number; twoWay?: string } = {}): Net {
  const so = o.shiftOut ?? 8;
  const si = o.shiftIn ?? 8;
  const r = ((o.turnDeg ?? 0) * Math.PI) / 180;
  const east = { x: Math.cos(r), y: Math.sin(r) };
  const west = { x: -east.x, y: -east.y };
  const N = { x: 300, y: 0 };
  return buildNet(
    { 1: { x: 0, y: 0 }, 2: N, 3: { x: 700, y: -8 }, 4: { x: 700, y: 8 } },
    [
      { id: 1, from: 1, to: 2, cs: o.twoWay ?? 'expressway-6' },
      { id: 2, from: 2, to: 3, c1: tangentControlPoint(N, east, so, 100, 'start'), c2: { x: 550, y: -8 }, startShift: so },
      { id: 3, from: 4, to: 2, c1: { x: 550, y: 8 }, c2: tangentControlPoint(N, west, si, 100, 'end'), endShift: si },
    ],
  );
}

describe('分幅点', () => {
  it('双向路分成两幅：判为分幅点，车道零长度一一相连，没有路口多边形、停止线、控制方式', () => {
    const net = splitNet();
    expect(nodeType(net, 2)?.kind).toBe('dual-split');
    expect(problemOf(net, 2)).toBeNull();
    const j = junction(net, 2);
    expect(j.kind).toBe('dual-split');
    expect(isIntersection(j)).toBe(false);
    expect(j.polygon).toEqual([]);
    expect(j.control).toBeNull();
    expect(j.movements).toEqual([]);
    const pairs = j.connections.map((c) => `${c.from.segment}.${c.from.laneIndex}>${c.to.segment}.${c.to.laneIndex}`);
    // expressway-6 的 forward 车道 3、4、5 → 驶出幅 0、1、2；驶入幅 0、1、2 → backward 车道 2、1、0
    expect(pairs.sort()).toEqual(['1.3>2.0', '1.4>2.1', '1.5>2.2', '3.0>1.2', '3.1>1.1', '3.2>1.0'].sort());
    for (const c of j.connections) {
      expect(c.turn).toBe('straight');
      expect(distance(xy(c.path.points[0]!), xy(c.path.points[1]!))).toBeLessThan(1e-6);
    }
    const cache = new GeometryCache(net);
    for (const sid of [1, 2, 3]) {
      const g = cache.getSegment(sid)!;
      expect(g.markings.some((m) => m.kind === 'stop-line' || m.kind === 'yield-line' || m.kind === 'stop-sign-line')).toBe(false);
      expect(g.laneArrows).toEqual([]);
    }
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
  });

  it('车道对不上（条数或用途）、偏移为负：不是分幅点', () => {
    expect(nodeType(splitNet({ twoWay: 'arterial-3board-6' }), 2)?.kind).toBe('junction');
    // collector-4 每个方向 2 条机动车道加 1 条非机动车道，条数与单幅 3 车道相同但用途不同
    expect(nodeType(splitNet({ twoWay: 'collector-4' }), 2)?.kind).toBe('junction');
    expect(nodeType(splitNet({ shiftOut: -8 }), 2)?.kind).toBe('junction');
  });

  it('方向偏差超过 0.5°、两幅重叠：规划时拒绝', () => {
    expect(problemOf(splitNet({ turnDeg: 3 }), 2)).toBe('分幅点处各幅与主干方向不一致（必须相切）');
    expect(problemOf(splitNet({ shiftOut: 4, shiftIn: 4 }), 2)).toBe('分幅点处相邻两幅路面重叠（偏移太小）');
  });
});

// ---------- 护栏贴合豁免 ----------

describe('几何不变量的护栏贴合豁免', () => {
  it('弧线双幅路两幅护栏贴合：不报路面重叠；普通道路平行贴合不报、真重叠照常报', () => {
    const net = new Net();
    const a = { x: 0, y: 0 };
    const b = { x: 400 * Math.sin(1), y: 400 * (1 - Math.cos(1)) };
    const r = planDualCarriageway(net, { start: a, end: b, control: { x: 400 * Math.tan(0.5), y: 0 }, crossSectionId: 'expressway-1way-3', startElevation: 0, endElevation: 0 });
    if (!r.ok) throw new Error(r.errors.join());
    net.applyChangeset(r.changeset, 'forward');
    expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
    // 两条 collector-4（总宽 24 m，最外侧是人行道）平行重叠 3 cm 算贴合；重叠 20 cm 报重叠
    const touch = buildNet({ 1: { x: 0, y: 0 }, 2: { x: 200, y: 0 }, 3: { x: 0, y: 23.97 }, 4: { x: 200, y: 23.97 } }, [
      { id: 1, from: 1, to: 2, cs: 'collector-4' },
      { id: 2, from: 3, to: 4, cs: 'collector-4' },
    ]);
    expect(checkGeometryInvariants(touch, new GeometryCache(touch))).toEqual([]);
    const plain = buildNet({ 1: { x: 0, y: 0 }, 2: { x: 200, y: 0 }, 3: { x: 0, y: 23.8 }, 4: { x: 200, y: 23.8 } }, [
      { id: 1, from: 1, to: 2, cs: 'collector-4' },
      { id: 2, from: 3, to: 4, cs: 'collector-4' },
    ]);
    expect(checkGeometryInvariants(plain, new GeometryCache(plain)).some((e) => e.includes('路面重叠'))).toBe(true);
  });
});


describe('臂的顺序', () => {
  /** 把路段编号按 map 换掉（节点的 segments 跟着换），其余不变。 */
  function renumber(net: RoadNetwork, map: Record<number, number>): RoadNetwork {
    const json = structuredClone(net.toJSON()) as unknown as { nodes: { segments: number[] }[]; segments: { id: number }[]; nextSegmentId: number };
    const to = (id: number) => map[id] ?? id;
    for (const n of json.nodes) n.segments = n.segments.map(to);
    for (const sg of json.segments) sg.id = to(sg.id);
    json.nextSegmentId = Math.max(json.nextSegmentId, ...json.segments.map((sg) => sg.id + 1));
    return Net.fromJSON(json);
  }

  /** 各臂离节点 20 m 处的中心线点绕节点的方位角，逆时针排出的路段编号（从编号最小的一条读起）。 */
  function planeOrder(net: RoadNetwork, nid: number): string[] {
    const node = net.getNode(nid)!;
    const items = node.segments.map((sid) => {
      const seg = net.getSegment(sid)!;
      const c = net.getCurve(sid)!;
      const p = frameAt(c, seg.start === nid ? 20 : c.length - 20).point;
      return { key: `${sid}${seg.start === nid ? 's' : 'e'}`, a: Math.atan2(p.y - node.position.y, p.x - node.position.x) };
    });
    items.sort((x, y) => x.a - y.a);
    return fromSmallest(items.map((i) => i.key));
  }

  function fromSmallest(keys: string[]): string[] {
    const k = keys.indexOf([...keys].sort((x, y) => parseInt(x) - parseInt(y))[0]!);
    return [...keys.slice(k), ...keys.slice(0, k)];
  }

  const cases: [string, () => RoadNetwork, number, Record<number, number>][] = [
    ['分流', () => divergeNet(), 3, { 3: 4, 4: 3 }],
    ['合流', () => mergeNet(), 2, { 1: 4, 4: 1 }],
    ['分幅点', () => splitNet(), 2, { 2: 3, 3: 2 }],
  ];
  for (const [name, make, nid, swap] of cases) {
    it(`${name}：切向相同的两条臂按端口左右排，路段编号反过来时 arms 的顺序仍与平面位置一致`, () => {
      for (const net of [make(), renumber(make(), swap)]) {
        const j = junction(net, nid);
        expect(j.kind).toBe(name === '分流' ? 'diverge' : name === '合流' ? 'merge' : 'dual-split');
        expect(fromSmallest(j.arms.map((a) => `${a.segmentId}${a.end === 'start' ? 's' : 'e'}`))).toEqual(planeOrder(net, nid));
        expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
      }
    });
  }
});

describe('单车道匝道 ramp-1-8m（车道 3.75 m，路肩 1.625 m）', () => {
  it('单幅 3 车道上修出口：附加车道与匝道车道同宽，匝道右侧路肩加宽 3.5 − 2.125 = 1.375 m 并保持到鼻端', () => {
    const net = new Net();
    addRoad(net, v(-600, 0), v(600, 0), { cs: 'expressway-1way-3' });
    const r = addRampAt(net, 'exit', v(0, 0), v(400, -120), { cs: 'ramp-1-8m' });
    expect(validateNetwork(net)).toEqual([]);
    const cache = new GeometryCache(net);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
    const aux = net.segmentIds().flatMap((id) => net.getSegment(id)!.auxLanes ?? []);
    expect(aux.length).toBeGreaterThan(0);
    for (const a of aux) expect(a.width).toBe(3.75);
    const layout = computeJunctionLayout(net, r.nodeId)!;
    const outer = layout.gore!.shoulders.filter((x) => x.widening.side === 'right');
    expect(outer).toHaveLength(1);
    expect(layout.arms[outer[0]!.arm]!.segmentId).toBe(r.rampSegmentIds[0]);
    expect(outer[0]!.widening.width).toBeCloseTo(1.375, 9);
    expect(shoulderProblems(net, cache)).toEqual([]);
  });
});

describe('画线分隔的分隔带条带（#438）', () => {
  const strip = (width: number) => {
    const xs = [0, 40, 80];
    return stripChevrons(
      xs.map((x) => ({ x, y: 0, z: 0 })),
      xs.map((x) => ({ x, y: width, z: 0 })),
      xs,
      true,
    );
  };

  it('条带宽 1.3 m 画 V 形线，宽 1.0 m 放不下不画', () => {
    expect(strip(1.3).length).toBeGreaterThan(10);
    expect(strip(1.0)).toEqual([]);
  });
});
