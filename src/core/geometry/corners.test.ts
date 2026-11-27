import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../math/types';
import { dot, sub } from '../math/vec';
import { planSetJunctionControl } from '../network/controlOperations';
import { surfaceProfile } from '../network/planBase';
import { RoadNetwork } from '../network/RoadNetwork';
import { junctionFrom } from '../testing/junctions';
import { addRoad, planRoad, v } from '../testing/scenarios';
import { GeometryCache } from './GeometryCache';
import { checkGeometryInvariants } from './invariants';
import { CORNER_MIN_LENGTH, CROSSWALK_SETBACK, CROSSWALK_SETBACK_STEP, STOP_LINE_TO_CROSSWALK, STOP_LINE_WIDTH } from './constants';
import { junctionCrossings } from './crossings';
import { cornerLength, crosswalkSetbacks } from './corners';
import { endFrame, lateralPoint } from './frames';
import { junctionCornerShapes } from './junctionCorners';
import { computeJunctionLayout } from './junctionLayout';

// 转角路缘弧和人行横道位置（GB 50647-2011 表 3.5.2-2、第 7.1.4 条；docs/modules/junction-markings.md）。

const xy = (p: { x: number; y: number }): Vec2 => ({ x: p.x, y: p.y });

/** 两条 60 km/h、有非机动车道（机非分隔）的主干路十字相交。 */
function arterialCross() {
  return junctionFrom([
    [-200, 0, 200, 0, 'arterial-4board-6'],
    [0, -200, 0, 200, 'arterial-4board-6'],
  ]);
}

describe('转角路缘弧', () => {
  it('60 km/h、有非机动车道的主干路十字：半径 20 m，弧上各点到圆心 20 m', () => {
    const { net, j } = arterialCross();
    const layout = computeJunctionLayout(net, j.nodeId)!;
    const shapes = junctionCornerShapes(layout);
    expect(layout.curbs).toHaveLength(4);
    layout.arms.forEach((a, c) => {
      const curb = layout.curbs[c]!;
      expect(curb.radius).toBe(20);
      const b = layout.arms[(c + 1) % 4]!;
      // 弧两端在车行道边缘上，圆心在两端法线（指向转角里面）的交点
      const fa = endFrame(a.curve, a.end, curb.from);
      const fb = endFrame(b.curve, b.end, curb.to);
      const p = lateralPoint(fa, a.carriageLeftOffset, null);
      const q = lateralPoint(fb, b.carriageRightOffset, null);
      const outA = a.end === 'start' ? fa.tangent : { x: -fa.tangent.x, y: -fa.tangent.y };
      // 十字路口两条臂正交：圆心 = p 沿 b 的离开方向退回半径
      const outB = b.end === 'start' ? fb.tangent : { x: -fb.tangent.x, y: -fb.tangent.y };
      const center = { x: p.x + outB.x * 20, y: p.y + outB.y * 20 };
      expect(Math.hypot(q.x - center.x, q.y - center.y)).toBeCloseTo(20, 6);
      expect(Math.abs(dot(outA, outB))).toBeLessThan(1e-9);
      // inner 是 端口 → 沿臂到 p → 弧 → q → 沿臂到端口，取 p、q 之间的点
      const inner = shapes[c]!.inner;
      const at = (r: Vec2) => inner.findIndex((x) => Math.hypot(x.x - r.x, x.y - r.y) < 1e-6);
      const arc = inner.slice(at(p), at(q) + 1);
      expect(arc.length).toBeGreaterThan(5);
      for (const x of arc) expect(Math.abs(Math.hypot(x.x - center.x, x.y - center.y) - 20)).toBeLessThan(0.01);
    });
  });

  it('弧起点超过退让上限的路口放不下：两个主干路十字相距 50 m 被拒', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(200, 0), { cs: 'arterial-4board-6' });
    addRoad(net, v(0, -200), v(0, 200), { cs: 'arterial-4board-6' });
    // 车行道半宽 19 m + 半径 20 m：弧起点离节点 39 m，相距 50 m 的路段上限只有 22.5 m
    const r = planRoad(net, v(50, -200), v(50, 200), { cs: 'arterial-4board-6' });
    expect(r.ok).toBe(false);
    const ok = planRoad(net, v(90, -200), v(90, 200), { cs: 'arterial-4board-6' });
    expect(ok.ok).toBe(true);
  });
});

describe('人行横道位置', () => {
  // 主干路相交时路面不重叠所需的退让比横道反推的端口大，端口取前者，人行横道离延长线更远；这里用端口由横道反推的路口
  it('横道带远边离相交道路路缘石延长线 2 m（转角不足 6 m 时按 0.25 m 一步加大），停止线下游边到人行横道近边 1.5 m（十字、T 形）', () => {
    for (const roads of [
      [
        [-200, 0, 200, 0, 'collector-4'],
        [0, -200, 0, 200, 'collector-4'],
      ],
      [
        [-200, 0, 200, 0, 'collector-4'],
        [0, 0, 0, 200, 'local-2'],
      ],
    ] as const) {
      const { net, j } = junctionFrom(roads);
      // 装信号灯：每条进口都画停止线
      const signal = planSetJunctionControl(net, j.nodeId, { kind: 'signal' });
      if (!signal.ok) throw new Error(signal.errors.join('；'));
      net.applyChangeset(signal.changeset, 'forward');
      const layout = computeJunctionLayout(net, j.nodeId)!;
      const { bands } = junctionCrossings(layout);
      expect(bands.length).toBe(layout.arms.length);
      const cache = new GeometryCache(net);
      let stops = 0;
      for (const b of bands) {
        const arm = layout.arms[b.arm]!;
        const n = layout.arms.length;
        // 相交道路朝向本臂一侧的车行道边缘：这几条路都沿坐标轴，延长线就是 x 或 y = 常数
        const extensions: number[] = [];
        for (const [k, side] of [
          [(b.arm + 1) % n, 'right'],
          [(b.arm + n - 1) % n, 'left'],
        ] as const) {
          const o = layout.arms[k]!;
          if (Math.abs(Math.cos(o.angle - arm.angle)) > 0.5) continue;
          const f = endFrame(o.curve, o.end, 0);
          const e = lateralPoint(f, side === 'left' ? o.carriageLeftOffset : o.carriageRightOffset, null);
          // 延长线离节点沿本臂方向的距离
          extensions.push(Math.abs(dot(sub(e, layout.node.position), { x: Math.cos(arm.angle), y: Math.sin(arm.angle) })));
        }
        expect(extensions.length).toBeGreaterThan(0);
        const line = Math.max(...extensions);
        // 横道带远边离节点 = 端口 − far；它离延长线 2 m，再加上转角不足 6 m 时的整数步
        const cut = layout.cuts[b.arm]!.cutback;
        const extra = cut - b.far - (line + CROSSWALK_SETBACK);
        expect(extra, `臂 ${b.arm}`).toBeGreaterThan(-1e-6);
        expect(extra / CROSSWALK_SETBACK_STEP, `臂 ${b.arm}`).toBeCloseTo(Math.round(extra / CROSSWALK_SETBACK_STEP), 6);
        // 停止线（路段上，中心在端口外 STOP_LINE_SETBACK）下游边到人行横道近边
        const seg = cache.getSegment(arm.segmentId)!;
        const stop = seg.markings.filter((m) => m.kind === 'stop-line');
        stops += stop.length;
        for (const m of stop) {
          const depth = Math.max(...m.points.map((p) => dot(sub(xy(p), b.origin), b.inward)));
          expect(b.near - (depth + STOP_LINE_WIDTH / 2)).toBeCloseTo(STOP_LINE_TO_CROSSWALK, 6);
        }
      }
      expect(stops).toBe(layout.arms.length);
    }
  });

  it('支路十字（R = 5 m）转角部分不足 6 m 时加大后退，加大后不小于 6 m', () => {
    const { net, j } = junctionFrom([
      [-200, 0, 200, 0, 'local-2'],
      [0, -200, 0, 200, 'local-2'],
    ]);
    const layout = computeJunctionLayout(net, j.nodeId)!;
    const shapes = junctionCornerShapes(layout);
    const { bands } = junctionCrossings(layout);
    expect(bands).toHaveLength(4);
    // 只按延长线 + 2 m 的后退距离（路段够长，上限不起作用）
    const base = crosswalkSetbacks(layout.arms, layout.arms.map(() => 1000), layout.curbs);
    layout.arms.forEach((a, c) => {
      expect(layout.curbs[c]!.radius).toBe(5);
      const k = (c + 1) % 4;
      const sa = layout.cuts[c]!.cutback - bands.find((x) => x.arm === c)!.far;
      const sb = layout.cuts[k]!.cutback - bands.find((x) => x.arm === k)!.far;
      expect(sa).toBeGreaterThan(base[c]! + 0.2);
      expect(cornerLength(a, base[c]!, layout.arms[k]!, base[k]!, shapes[c]!)).toBeLessThan(CORNER_MIN_LENGTH);
      const len = cornerLength(a, sa, layout.arms[k]!, sb, shapes[c]!);
      expect(len).toBeGreaterThanOrEqual(CORNER_MIN_LENGTH - 1e-9);
    });
  });

  // 三块板主干路相交、主干路接支路：只按延长线 + 2 m 时相邻横道在转角处交叉，靠分界线截出斜的碎块
  it('三块板主干路十字、主干路接支路：每个转角不小于 6 m，横道带不被分界线截断', () => {
    for (const cross of ['arterial-3board-6', 'local-2']) {
      const { net, j } = junctionFrom([
        [-200, 0, 200, 0, 'arterial-3board-6'],
        [0, -200, 0, 200, cross],
      ]);
      const layout = computeJunctionLayout(net, j.nodeId)!;
      const shapes = junctionCornerShapes(layout);
      const { bands } = junctionCrossings(layout);
      expect(bands).toHaveLength(4);
      layout.arms.forEach((a, c) => {
        const k = (c + 1) % 4;
        const setback = (i: number) => layout.cuts[i]!.cutback - bands.find((x) => x.arm === i)!.far;
        expect(cornerLength(a, setback(c), layout.arms[k]!, setback(k), shapes[c]!), `${cross} 转角 ${c}`).toBeGreaterThanOrEqual(CORNER_MIN_LENGTH - 1e-9);
        // 加大是最小的：两条臂各少加一步就不足 6 m（这两个路口四个转角对称，每个转角都是触发最后一步的那个）
        expect(cornerLength(a, setback(c) - CROSSWALK_SETBACK_STEP, layout.arms[k]!, setback(k) - CROSSWALK_SETBACK_STEP, shapes[c]!)).toBeLessThan(CORNER_MIN_LENGTH);
      });
      for (const b of bands) {
        for (const cut of b.cuts) {
          for (const p of b.outline) expect(dot(sub(p, cut.point), cut.normal), `${cross} 臂 ${b.arm}`).toBeGreaterThan(1e-6);
        }
      }
    }
  });
});

describe('人行道裁剪和街坊红线', () => {
  it('弧起点在端口外：路段人行道从弧起点开始，路口外缘转角两端就是相邻两条臂的人行道起点', () => {
    const { net, j } = arterialCross();
    const layout = computeJunctionLayout(net, j.nodeId)!;
    const cache = new GeometryCache(net);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
    const g = cache.getJunction(j.nodeId)!;
    const near = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y) < 1e-6;
    g.arms.forEach((arm, c) => {
      const cut = layout.cuts[c]!.cutback;
      const curb = layout.curbs[c]!;
      expect(curb.from).toBeGreaterThan(cut);
      const node = layout.node.position;
      expect(Math.hypot(arm.sidewalkStartLeft.inner.x - node.x, arm.sidewalkStartLeft.inner.y - node.y)).toBeGreaterThan(cut);
      const edge = g.cornerEdges[c]!;
      const next = g.arms[(c + 1) % 4]!;
      expect(near(xy(edge[0]!), xy(arm.sidewalkStartLeft.outer))).toBe(true);
      expect(near(xy(edge[edge.length - 1]!), xy(next.sidewalkStartRight.outer))).toBe(true);
      // 路段最外侧人行道条带在这一端的第一点就是人行道起点
      const seg = cache.getSegment(arm.segmentId)!;
      const walks = seg.surfaces.filter((s) => s.element.kind === 'sidewalk');
      const ends = walks.flatMap((s) => {
        const pick = (ps: readonly { x: number; y: number }[]) => xy(layout.arms[c]!.end === 'start' ? ps[0]! : ps[ps.length - 1]!);
        return [pick(s.left), pick(s.right)];
      });
      for (const p of [arm.sidewalkStartLeft.outer, arm.sidewalkStartRight.outer]) expect(ends.some((e) => near(e, xy(p)))).toBe(true);
    });
  });
});

describe('弧起点以内的平坡段', () => {
  it('有坡度的臂：路段路面高程与规划用的高程剖面一致，弧起点以内是节点高程', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(200, 0), { cs: 'arterial-4board-6' });
    addRoad(net, v(0, 0), v(0, 200), { cs: 'arterial-4board-6', z1: 4 });
    const cache = new GeometryCache(net);
    const node = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 3)!;
    const layout = computeJunctionLayout(net, node)!;
    const i = layout.arms.findIndex((a) => Math.abs(a.angle - Math.PI / 2) < 1e-6);
    const arm = layout.arms[i]!;
    const reach = Math.max(layout.curbs[i]!.from, layout.curbs[(i + layout.arms.length - 1) % layout.arms.length]!.to);
    expect(reach).toBeGreaterThan(layout.cuts[i]!.cutback);
    const g = cache.getSegment(arm.segmentId)!;
    const profile = surfaceProfile(net, arm.segmentId, (id) => computeJunctionLayout(net, id));
    const start = arm.end === 'start';
    g.centerline.points.forEach((p, k) => {
      const s = g.stations[k]!;
      expect(profile(s), `弧长 ${s}`).toBeCloseTo(p.z, 6);
      const fromNode = start ? s : g.length - s;
      if (fromNode <= reach) expect(p.z).toBeCloseTo(net.getNode(node)!.elevation, 6);
    });
  });
});
