import { describe, expect, it } from 'vitest';
import { UndoStack } from '../commands/UndoStack';
import { planAddRoad, planRemoveSegment } from '../network/operations';
import { planSetSegmentTraffic, planSetTurnBan } from '../network/laneOperations';
import { RoadNetwork } from '../network/RoadNetwork';
import type { NodeId, SegmentId } from '../network/types';
import { type RoadOpts, addRoad, v } from '../testing/scenarios';
import { CHAIN_REACH } from './approachChain';
import { STOP_LINE_WIDTH } from './constants';
import { GeometryCache } from './GeometryCache';
import { CHANGE_LINE_DASH } from './transition';
import type { LaneArrow, Marking } from './types';

// M5-P3：进口道实线、导向箭头、注意车道数变少标志沿延续节点跨到上游路段。

export const nodeAt = (net: RoadNetwork, x: number, y: number): NodeId =>
  net.nodeIds().find((id) => {
    const p = net.getNode(id)!.position;
    return Math.abs(p.x - x) < 1e-6 && Math.abs(p.y - y) < 1e-6;
  })!;

/** 两个端点分别在 a、b 的路段。 */
export const segmentBetween = (net: RoadNetwork, a: NodeId, b: NodeId): SegmentId =>
  net.segmentIds().find((id) => {
    const s = net.getSegment(id)!;
    return (s.start === a && s.end === b) || (s.start === b && s.end === a);
  })!;

/**
 * 东西向次干路（分 seams.length + 1 次从西往东画，接缝在 seams 的 x 处）在 x = 0 与南北向次干路十字相交。
 * 西进口道驶向路口的是 forward 车道（y < 0 一侧）。
 */
export function seamedCross(seams: readonly number[], west: RoadOpts = {}): RoadNetwork {
  const net = new RoadNetwork();
  const xs = [-200, ...seams, 200];
  for (let i = 0; i + 1 < xs.length; i++) addRoad(net, v(xs[i]!, 0), v(xs[i + 1]!, 0), { ...(i === 0 ? west : {}), mergeSeams: false });
  addRoad(net, v(0, -200), v(0, 200));
  const cache = new GeometryCache(net);
  for (const x of seams) expect(cache.getJunction(nodeAt(net, x, 0))!.kind).toBe('continuation');
  cache.dispose();
  return net;
}

/** y = offset 的一条东西向纵向标线（kind）覆盖 x 处。 */
function covered(cache: GeometryCache, kind: Marking['kind'], offset: number, x: number): boolean {
  for (const id of cache.segmentIds()) {
    for (const m of cache.getSegment(id)!.markings) {
      if (m.kind !== kind || !m.points.every((p) => Math.abs(p.y - offset) < 1e-6)) continue;
      const lo = Math.min(...m.points.map((p) => p.x));
      const hi = Math.max(...m.points.map((p) => p.x));
      if (x >= lo - 1e-9 && x <= hi + 1e-9) return true;
    }
  }
  return false;
}

/** 西进口道停止线的上游边（x）。 */
function westStopEdge(cache: GeometryCache): number {
  for (const id of cache.segmentIds()) {
    const stop = cache.getSegment(id)!.markings.find((m) => m.kind === 'stop-line' && m.points.every((p) => p.y <= 1e-9 && p.x < 0));
    if (stop) return stop.points[0]!.x - STOP_LINE_WIDTH / 2;
  }
  throw new Error('没有西进口道的停止线');
}

/** 西进口道（驶向路口、尖端朝东）的全部箭头，带所在路段。 */
function westArrows(cache: GeometryCache): { seg: SegmentId; a: LaneArrow; tipX: number; tailX: number }[] {
  const out: { seg: SegmentId; a: LaneArrow; tipX: number; tailX: number }[] = [];
  for (const id of cache.segmentIds()) {
    for (const a of cache.getSegment(id)!.laneArrows) {
      const xs = a.points.map((p) => p.x);
      if (Math.max(...xs) > 0 || a.points.some((p) => p.y > 0 || Math.abs(p.y) > 10)) continue;
      out.push({ seg: id, a, tipX: Math.max(...xs), tailX: Math.min(...xs) });
    }
  }
  return out;
}

function sameAsFull(net: RoadNetwork, cache: GeometryCache): void {
  const full = new GeometryCache(net);
  expect(cache.segmentIds()).toEqual(full.segmentIds());
  for (const id of full.segmentIds()) expect(cache.getSegment(id)).toEqual(full.getSegment(id));
  for (const id of full.nodeIds()) expect(cache.getJunction(id)).toEqual(full.getJunction(id));
  full.dispose();
}

describe('进口道跨接缝', () => {
  it('端口外 4.8 m 有接缝：实线从停止线往上游 30 m 连续，三组箭头都在', () => {
    // 接缝不能比转角路缘弧的起点（离节点 19.5 m）更靠近路口，否则修路时被合掉；端口在 19.7 m
    const net = seamedCross([-24.5]);
    const cache = new GeometryCache(net);
    const edge = westStopEdge(cache);
    // 西进口道两条 forward 车道之间的分界线在 y = −3.5
    for (let x = edge - 30 + 0.05; x < edge; x += 0.1) expect(covered(cache, 'lane-divider', -3.5, x)).toBe(true);

    // 每条车道三组：第一组名义上尖端离停止线中心 3 m，会压到接缝，挪到接缝上游；第二组尾端离端口 30 m，第三组再往上游 30 m
    const seam = segmentBetween(net, nodeAt(net, -200, 0), nodeAt(net, -24.5, 0));
    const arrows = westArrows(cache);
    expect(arrows.length).toBe(2 * 3);
    const j = cache.getJunction(nodeAt(net, 0, 0))!;
    const westPort = j.arms.find((a) => a.portCenter.x < -1)!.portCenter.x;
    for (const { a, tipX, tailX } of arrows) {
      if (a.group === 0) expect(tipX).toBeCloseTo(-24.5, 6);
      if (a.group === 1) expect(tailX).toBeCloseTo(westPort - 30, 6);
      if (a.group === 2) expect(tailX).toBeCloseTo(westPort - 60, 6);
      // 不压接缝
      expect(tipX <= -24.5 + 1e-6 || tailX >= -24.5 - 1e-6).toBe(true);
    }
    // 接缝到路口之间的路段只有 4.8 m：箭头都在上游路段上
    expect(new Set(arrows.map((x) => x.seg))).toEqual(new Set([seam]));
    const link = cache.getSegment(seam)!.approachLinks!;
    expect(link.start).toBeUndefined();
    expect(link.end!.portDistance).toBeCloseTo(westPort + 24.5, 9);
    expect(link.end!.solidLength).toBe(30);
  });

  it('箭头压在接缝上时挪开：先往停止线一侧挪，放得下就不往上游挪', () => {
    // 第二组名义上是离端口 27～30 m；接缝放在 28.5 m 处
    const plain = seamedCross([-24.5]);
    const plainCache = new GeometryCache(plain);
    const westPort = plainCache.getJunction(nodeAt(plain, 0, 0))!.arms.find((a) => a.portCenter.x < -1)!.portCenter.x;
    const seamX = westPort - 28.5;
    const net = seamedCross([seamX, -24.5]);
    const cache = new GeometryCache(net);
    const arrows = westArrows(cache);
    expect(arrows.length).toBe(6);
    for (const { a, tipX, tailX } of arrows) {
      expect(tipX <= seamX + 1e-6 || tailX >= seamX - 1e-6).toBe(true);
      if (a.group === 1) expect(tailX).toBeCloseTo(seamX, 6);
      if (a.group === 2) expect(tailX).toBeCloseTo(westPort - 60, 6);
    }
  });

  it('上游路段有坡度：箭头高程等于所在路段的路面高程', () => {
    const net = seamedCross([-24.5], { z0: 3, z1: 0 });
    const cache = new GeometryCache(net);
    const seam = segmentBetween(net, nodeAt(net, -200, 0), nodeAt(net, -24.5, 0));
    const g = cache.getSegment(seam)!;
    expect(g.laneArrows.length).toBe(6);
    for (const a of g.laneArrows) {
      for (const p of a.points) {
        // 路段沿 x 轴从 −200 到 −24.5，两端都不是路口（退让为 0）；箭头高程等于中心线在该 x 处的高程（含 −24.5 处的竖曲线）
        const pts = g.centerline.points;
        const k = Math.max(0, pts.findIndex((q, i) => i + 1 < pts.length && q.x <= p.x + 1e-9 && p.x <= pts[i + 1]!.x + 1e-9));
        const q0 = pts[k]!;
        const q1 = pts[k + 1]!;
        const z = q0.z + ((q1.z - q0.z) * (p.x - q0.x)) / (q1.x - q0.x);
        // 采样点之间按直线插值，抛物线的弦差在毫米级
        expect(p.z).toBeCloseTo(z, 2);
      }
    }
  });

  it('上游接缝离端口超过 CHAIN_REACH：上游路段不受影响', () => {
    const seamX = -CHAIN_REACH - 20;
    const net = seamedCross([seamX]);
    const cache = new GeometryCache(net);
    const upstream = cache.getSegment(segmentBetween(net, nodeAt(net, -200, 0), nodeAt(net, seamX, 0)))!;
    expect(upstream.approachLinks).toBeUndefined();
    expect(upstream.laneArrows).toEqual([]);
    expect(westArrows(cache).length).toBe(6);
  });
});

describe('进口道链的增量重算', () => {
  it('改进口路段的实线长度、禁止左转、删掉横路、在接缝上接路：增量与全量一致，撤销恢复', () => {
    const net = seamedCross([-60, -24.5]);
    const cache = new GeometryCache(net);
    const stack = new UndoStack(net);
    const junction = nodeAt(net, 0, 0);
    const approach = segmentBetween(net, nodeAt(net, -24.5, 0), junction);

    // 实线 80 m：跨过两个接缝画到最上游一段
    const edgeBefore = westStopEdge(cache);
    const r1 = planSetSegmentTraffic(net, approach, { approachSolidLength: 80 });
    if (!r1.ok) throw new Error(r1.errors.join());
    stack.execute('实线 80 m', r1.changeset);
    sameAsFull(net, cache);
    for (let x = edgeBefore - 80 + 0.05; x < edgeBefore; x += 0.25) expect(covered(cache, 'lane-divider', -3.5, x)).toBe(true);

    // 禁止左转：上游路段上的箭头跟着变
    const r2 = planSetTurnBan(net, junction, approach, 'left', true);
    if (!r2.ok) throw new Error(r2.errors.join());
    stack.execute('禁止左转', r2.changeset);
    sameAsFull(net, cache);
    expect(westArrows(cache).some((x) => x.a.shape === 'straight-left')).toBe(false);
    expect(westArrows(cache).some((x) => x.a.shape === 'straight-uturn')).toBe(true);

    // 删掉南北向的路：不再是路口，上游路段的实线、箭头、实线区都没了
    const ns = net.getNode(junction)!.segments.filter((s) => s !== approach && net.getSegment(s)!.end !== nodeAt(net, 200, 0));
    for (const sid of ns) {
      const r = planRemoveSegment(net, sid);
      if (!r.ok) throw new Error(r.errors.join());
      stack.execute('删路', r.changeset);
      sameAsFull(net, cache);
      }
    expect(westArrows(cache)).toEqual([]);
    for (const id of cache.segmentIds()) expect(cache.getSegment(id)!.approachLinks).toBeUndefined();

    // 撤销回到有路口
    while (stack.canUndo) {
      stack.undo();
      sameAsFull(net, cache);
    }
    expect(westArrows(cache).length).toBe(6);

    // 在 x = −60 的接缝上接一条路：它变成路口，原来的链断开
    const r3 = planAddRoad(net, {
      start: { kind: 'node', nodeId: nodeAt(net, -60, 0) },
      end: { kind: 'point', position: v(-60, -150) },
      control: null,
      crossSectionId: 'collector-4',
      startElevation: 0,
      endElevation: 0,
    });
    if (!r3.ok) throw new Error(r3.errors.join());
    stack.execute('接路', r3.changeset);
    sameAsFull(net, cache);
    stack.undo();
    sameAsFull(net, cache);
  });
});

describe('注意车道数变少标志跨接缝', () => {
  /** 主干路从西往东分两次画（接缝在 x = seamX），在 x = 0 按中心对齐接次干路。 */
  function seamedTransition(seamX: number): { net: RoadNetwork; wide: SegmentId; upstream: SegmentId } {
    const net = new RoadNetwork();
    addRoad(net, v(-500, 0), v(seamX, 0), { cs: 'arterial-3board-6', mergeSeams: false });
    addRoad(net, v(seamX, 0), v(0, 0), { cs: 'arterial-3board-6', mergeSeams: false });
    const r = planAddRoad(net, {
      start: { kind: 'node', nodeId: nodeAt(net, 0, 0) },
      end: { kind: 'point', position: v(200, 0) },
      control: null,
      crossSectionId: 'collector-4',
      startElevation: 0,
      endElevation: 0,
    });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    return {
      net,
      wide: segmentBetween(net, nodeAt(net, seamX, 0), nodeAt(net, 0, 0)),
      upstream: segmentBetween(net, nodeAt(net, -500, 0), nodeAt(net, seamX, 0)),
    };
  }

  it('标志超出较宽路段时立在上游路段上，换道线从标志画起、跨过接缝虚线相位不断', () => {
    const { net, wide, upstream } = seamedTransition(-150);
    const cache = new GeometryCache(net);
    const w = cache.getSegment(wide)!;
    const t = w.tapers[0]!;
    // 渐变段 + 前置距离 50 m 超出了 150 m 的较宽路段
    expect(t.length + 50).toBeGreaterThan(150);
    expect(t.signStation).toBeNull();
    const u = cache.getSegment(upstream)!;
    expect(u.laneReductionSigns).toEqual([{ station: expect.any(Number), direction: 'forward', side: 'right' }]);
    // 上游路段从 x = −500 起：弧长 s 对应 x = s − 500
    expect(u.laneReductionSigns![0]!.station - 500).toBeCloseTo(-(t.length + 50), 6);

    // 换道线：两段合起来从标志位置画到节点，虚线段都从离节点 n × 周期处开始
    const period = CHANGE_LINE_DASH.length + CHANGE_LINE_DASH.gap;
    const dashes = [w, u].flatMap((g) => g.markings.filter((m) => m.kind === 'change-line'));
    const ds = dashes.map((m) => [Math.min(...m.points.map((p) => -p.x)), Math.max(...m.points.map((p) => -p.x))] as const);
    expect(Math.max(...ds.map((d) => d[1]))).toBeCloseTo(t.length + 50, 6);
    expect(ds.filter((d) => d[0] > 150).length).toBeGreaterThan(0);
    for (const [a, b] of ds) {
      if (b - a < CHANGE_LINE_DASH.length - 1e-6) continue; // 被标志位置截短的一段
      const k = a / period;
      expect(Math.abs(k - Math.round(k))).toBeLessThan(1e-6);
    }
    sameAsFull(net, cache);
  });

  it('标志在较宽路段以内时不变（只有较宽路段一段时的结果）', () => {
    const { net, wide, upstream } = seamedTransition(-300);
    const cache = new GeometryCache(net);
    const t = cache.getSegment(wide)!.tapers[0]!;
    expect(t.signStation).not.toBeNull();
    expect(cache.getSegment(upstream)!.laneReductionSigns).toBeUndefined();
    expect(cache.getSegment(upstream)!.markings.some((m) => m.kind === 'change-line')).toBe(false);
  });
});
