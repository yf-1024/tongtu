import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../math/types';
import { dot, normalize, rightNormal, sub } from '../math/vec';
import { distanceToSegment } from '../math/polygon';
import { planSetApproachSign } from '../network/controlOperations';
import type { RoadNetwork } from '../network/RoadNetwork';
import type { NodeId, RoadNode, SegmentId } from '../network/types';
import { cloneNode } from '../commands/Changeset';
import { armAt, junctionFrom, junctionOf } from '../testing/junctions';
import { buildScenario } from '../testing/scenarios';
import { GeometryCache } from './GeometryCache';
import { pointAt } from './controlMarkings';
import { isMotorUse, laneInfos } from '../network/crossSections';
import { junctionCrossings } from './crossings';
import { checkGeometryInvariants } from './invariants';
import { buildJunctionGeometry } from './junction';
import { computeJunctionLayout } from './junctionLayout';
import { signalTemplate } from './junctionControl';
import { waitingZoneProblem } from './signalPlanCheck';
import type { JunctionGeometry, LaneConnection, MarkingKind } from './types';
import { waitingZoneStops } from './waitingZones';

const xy = (p: { x: number; y: number }): Vec2 => ({ x: p.x, y: p.y });
/** 横道线（crossings.ts）：每个普通路口都有，这里的测试只看待转区。 */
const CROSSING_KINDS: ReadonlySet<MarkingKind> = new Set<MarkingKind>(['crosswalk', 'crosswalk-refuge']);

/** 通过变更集修改节点（绕过修改操作的校验，直接设定控制方式）。 */
function edit(net: RoadNetwork, id: NodeId, fn: (n: RoadNode) => void): void {
  const before = cloneNode(net.getNode(id)! as RoadNode);
  const after = cloneNode(before);
  fn(after);
  net.applyChangeset({ nodes: { added: [], removed: [], modified: [{ before, after }] }, segments: { added: [], removed: [], modified: [] } }, 'forward');
}

function cross(cs: string): { net: RoadNetwork; j: JunctionGeometry } {
  return junctionFrom([
    [-150, 0, 150, 0, cs],
    [0, -150, 0, 150, cs],
  ]);
}

/** 进口道 approach 的机动车左转连接（掉头、非机动车道除外）。 */
function motorLefts(net: RoadNetwork, j: JunctionGeometry, approach: SegmentId): LaneConnection[] {
  const m = j.movements.find((x) => x.from === approach && x.turn === 'left');
  return m ? m.connections.map((k) => j.connections[k]!) : [];
}

const rebuild = (net: RoadNetwork, j: JunctionGeometry) => buildJunctionGeometry(net, j.nodeId)!;

/** 丁字路口的支路进口按顺序设一串让行标志；每设一个前先读一遍各路段几何，设完后缓存里的是增量更新出来的结果。 */
function teeWithSigns(...signs: ('yield' | 'stop' | null)[]) {
  const { net, j } = junctionOf('tee');
  const cache = new GeometryCache(net);
  const side = armAt(j, 90);
  const main = armAt(j, 0);
  const kinds = (sid: SegmentId) => cache.getSegment(sid)!.markings.map((m) => m.kind);
  for (const sign of signs) {
    for (const id of net.segmentIds()) cache.getSegment(id);
    const r = planSetApproachSign(net, j.nodeId, side, sign);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
  }
  return { net, j, cache, side, main, kinds };
}

// 拆成三条用例，每条从头修一个丁字路口：合在一条里机器忙时会超过单条超时
describe('让行线', () => {
  it('无信号路口：自动方式下支路停车让行；设减速让行时停止线换成双虚线和倒三角', () => {
    const { net, j, cache, side, main, kinds } = teeWithSigns();
    // 自动方式：支路接主干路，支路默认停车让行，主路进口不画停止线
    expect(kinds(side)).toContain('stop-sign-line');
    expect(kinds(side)).not.toContain('stop-line');
    expect(kinds(main)).not.toContain('stop-line');

    // 上面已读过一次几何，下面的标线是设标志后增量更新出来的
    const r = planSetApproachSign(net, j.nodeId, side, 'yield');
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const yields = cache.getSegment(side)!.markings.filter((m) => m.kind === 'yield-line');
    expect(kinds(side)).not.toContain('stop-line');
    expect(yields.length).toBeGreaterThan(4);
    expect(yields.every((m) => m.width === 0.2 && m.color === 'white' && m.points.length === 2)).toBe(true);
    // 两条平行虚线：虚线段落在两条横线上，中心相距 0.4 m
    const rows = [...new Set(yields.map((m) => (m.points[0]!.y + m.points[1]!.y) / 2).map((y) => y.toFixed(3)))];
    expect(rows.length).toBe(2);
    expect(Math.abs(Number(rows[0]) - Number(rows[1]))).toBeCloseTo(0.4, 6);
    // 虚线段 0.6 m、间隔 0.2 m（GB 5768.3-2025 第 6.5.2.2 条）
    const row0 = yields.filter((m) => (m.points[0]!.y + m.points[1]!.y) / 2 < Math.min(...rows.map(Number)) + 0.01).sort((p, q) => p.points[0]!.x - q.points[0]!.x);
    expect(Math.abs(row0[0]!.points[1]!.x - row0[0]!.points[0]!.x)).toBeCloseTo(0.6, 6);
    expect(Math.abs(row0[1]!.points[0]!.x - row0[0]!.points[1]!.x)).toBeCloseTo(0.2, 6);
    // 主路进口是优先方向，不画停止线
    expect(kinds(main)).not.toContain('stop-line');

    // 每条驶入机动车道一个倒三角（底线和两条腰线），尖端比底线离路口远（GB 5768.3-2025 第 6.2.2 条）
    const seg = net.getSegment(side)!;
    const dir = seg.end === j.nodeId ? 'forward' : 'backward';
    const inbound = laneInfos(net.getCrossSection(seg.crossSectionId)!).filter((l) => l.direction === dir && isMotorUse(l.use));
    const tri = cache.getSegment(side)!.markings.filter((m) => m.kind === 'yield-triangle');
    expect(tri.length).toBe(3 * inbound.length);
    // 沿臂往外（上游）的距离
    const arm = j.arms.find((a) => a.segmentId === side)!;
    const far = (p: { x: number; y: number }) => (p.x - arm.portCenter.x) * arm.direction.x + (p.y - arm.portCenter.y) * arm.direction.y;
    const bases = tri.filter((m) => m.width === 0.4);
    expect(bases.length).toBe(inbound.length);
    for (const b of bases) expect(Math.hypot(b.points[1]!.x - b.points[0]!.x, b.points[1]!.y - b.points[0]!.y)).toBeCloseTo(1.2, 6);
    const sides = tri.filter((m) => m.width === 0.15);
    for (const m of sides) expect(far(m.points[1]!)).toBeGreaterThan(far(m.points[0]!) + 2.5);
    expect(Math.min(...sides.map((m) => far(m.points[0]!)))).toBeGreaterThan(Math.max(...yields.map((m) => far(m.points[0]!))) + 1.9);
    // 导向箭头在倒三角上游
    const tips = Math.max(...sides.map((m) => far(m.points[1]!)));
    for (const a of cache.getSegment(side)!.laneArrows) for (const p of a.points) expect(far(p)).toBeGreaterThan(tips);
  });

  it('减速让行改成停车让行：双虚线换成双实线，几何增量更新与全量相同', () => {
    const { net, cache, side, kinds } = teeWithSigns('yield', 'stop');
    expect(kinds(side)).not.toContain('yield-triangle');
    const stops = cache.getSegment(side)!.markings.filter((m) => m.kind === 'stop-sign-line');
    expect(stops.length).toBe(2);
    expect(kinds(side)).not.toContain('yield-line');

    const fresh = new GeometryCache(net);
    for (const id of net.segmentIds()) expect(cache.getSegment(id)).toEqual(fresh.getSegment(id));
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
  });

  it('玩家去掉了唯一的标志：无信号、没有标志，各进口都画停止线（先到先走），几何增量更新与全量相同', () => {
    const { net, side, main, kinds, cache } = teeWithSigns('yield', 'stop', null);
    expect(kinds(side)).toContain('stop-line');
    expect(kinds(side)).not.toContain('stop-sign-line');
    expect(kinds(main)).toContain('stop-line');
    for (const id of net.segmentIds()) expect(cache.getSegment(id)).toEqual(new GeometryCache(net).getSegment(id));
  });
});

describe('信号路口右转减速让行线', () => {
  it('右转不受灯控时只能右转的车道画减速让行线和倒三角，其余车道画停止线；右转受灯控时都画停止线', () => {
    const { net, j } = cross('arterial-4board-8');
    const cache = new GeometryCache(net);
    const caps = j.arms.map((a) => {
      const g = cache.getSegment(a.segmentId)!;
      return { a, g, kinds: g.markings.map((m) => m.kind) };
    });
    // 自动配时：右转都不受灯控；主干路八车道的最右车道只能右转
    for (const { kinds } of caps) {
      expect(kinds).toContain('yield-line');
      expect(kinds).toContain('yield-triangle');
      expect(kinds).toContain('stop-line');
    }
    // 只有一条车道的倒三角（3 段）
    for (const { g } of caps) expect(g.markings.filter((m) => m.kind === 'yield-triangle').length).toBe(3);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);

    const first = j.arms[0]!.segmentId;
    edit(net, j.nodeId, (n) => {
      const plan = j.control!.kind === 'signal' ? j.control!.plan : null;
      n.control = { kind: 'signal', plan: { ...plan!, controlledRight: [first] } };
    });
    const kinds = cache.getSegment(first)!.markings.map((m) => m.kind);
    expect(kinds).not.toContain('yield-line');
    expect(kinds).not.toContain('yield-triangle');
    for (const id of net.segmentIds()) expect(cache.getSegment(id)).toEqual(new GeometryCache(net).getSegment(id));
  });

  it('进口道展宽后（新车道插在同向车道中间）减速让行线仍画在最右侧的右转车道上', () => {
    const net = buildScenario('approachWidening');
    const cache = new GeometryCache(net);
    let checked = 0;
    for (const id of net.segmentIds()) {
      const g = cache.getSegment(id)!;
      for (const m of g.markings) {
        if (m.kind !== 'yield-line') continue;
        const mid = { x: (m.points[0]!.x + m.points[m.points.length - 1]!.x) / 2, y: (m.points[0]!.y + m.points[m.points.length - 1]!.y) / 2 };
        // 离让行线中点最近的车道终点所在的车道，应是同向机动车道里最靠右的一条
        const motor = g.lanes.filter((l) => isMotorUse(l.use));
        const endOf = (l: (typeof motor)[number]) => l.path.points[l.path.points.length - 1]!;
        const near = motor.reduce((a, b) => (Math.hypot(endOf(b).x - mid.x, endOf(b).y - mid.y) < Math.hypot(endOf(a).x - mid.x, endOf(a).y - mid.y) ? b : a));
        const p = near.path.points;
        const right = rightNormal(normalize(sub(p[p.length - 1]!, p[p.length - 2]!)));
        const side = (l: (typeof motor)[number]) => dot(sub(endOf(l), endOf(near)), right);
        for (const l of motor) if (l.direction === near.direction) expect(side(l)).toBeLessThan(0.1);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe('左转待转区', () => {
  function withZone(cs: string, deg = 270) {
    const { net, j } = cs.startsWith('skew') ? skewLocal() : cross(cs);
    const a = armAt(j, cs.startsWith('skew') ? 180 : deg);
    const plan = { ...signalTemplate('fourPhase', j)!, waitingZones: [a] };
    expect(waitingZoneProblem(j, plan, a)).toBeNull();
    // 同一方案不设待转区时的几何：三车道进口的自动配时本身是带待转区的四相位，不能拿 j 当"没有待转区"
    const { waitingZones: _, ...noZone } = plan;
    edit(net, j.nodeId, (n) => (n.control = { kind: 'signal', plan: noZone }));
    const bare = rebuild(net, j);
    edit(net, j.nodeId, (n) => (n.control = { kind: 'signal', plan }));
    return { net, j, bare, a, plan, g: rebuild(net, j) };
  }

  function skewLocal() {
    const r = (120 * Math.PI) / 180;
    return junctionFrom([
      [-150, 0, 150, 0, 'local-2'],
      [-150 * Math.cos(r), -150 * Math.sin(r), 150 * Math.cos(r), 150 * Math.sin(r), 'local-2'],
    ]);
  }

  it('左转路径上停在与前一相位放行的其他进口车流第一次相交处之前 4 m', () => {
    const { net, bare, a, plan, g } = withZone('arterial-4board-6');
    const lefts = motorLefts(net, g, a);
    // 额外落点的连接与默认落点共用一块待转区、一个等待点
    expect(lefts.filter((c) => !c.alternate).length).toBe(1);
    const c = lefts.find((c) => !c.alternate)!;
    for (const x of lefts.filter((x) => x.alternate)) expect(x.waitStop).toBe(c.waitStop);
    const len = c.path.lengths[c.path.lengths.length - 1]!;
    expect(c.waitStop).toBeGreaterThan(6);
    expect(c.waitStop!).toBeLessThan(len);
    // 前一个相位（第一对臂的直行）里其他进口的路径恰好经过 waitStop + 4 m 处，之前不相交
    const prev = plan.phases[plan.phases.findIndex((p) => p.movements.some((m) => m.from === a && g.movements.find((x) => x.from === m.from && x.to === m.to)?.turn === 'left')) - 1]!;
    const others = prev.movements
      .filter((m) => m.from !== a)
      .flatMap((m) => g.movements.find((x) => x.from === m.from && x.to === m.to)!.connections)
      .map((k) => g.connections[k]!.path.points.map(xy));
    const dist = (q: Vec2) => Math.min(...others.map((o) => Math.min(...o.slice(1).map((p, i) => distanceToSegment(q, o[i]!, p)))));
    expect(dist(xy(pointAt(c.path, c.waitStop! + 4)))).toBeLessThan(1e-6);
    for (let s = 0; s < c.waitStop! + 3.9; s += 0.5) expect(dist(xy(pointAt(c.path, s)))).toBeGreaterThan(1e-6);
    // 只有这条车道的左转连接（默认落点和额外落点）有待转区，其余连接与没有待转区时相同
    const zoned = lefts.filter((x) => x.waitStop !== undefined);
    g.connections.forEach((x, k) => {
      if (!zoned.includes(x)) expect(x).toEqual(bare.connections[k]);
    });
    expect(waitingZoneStops(g, plan, a).size).toBe(zoned.length);
    expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
  });

  it('次干路十字路口：人行横道占去路口里的一段，待转区不到 6 m，不生成', () => {
    const { a, plan, g } = withZone('collector-4');
    expect(waitingZoneStops(g, plan, a).size).toBe(0);
    expect(g.markings.some((m) => m.kind === 'waiting-zone')).toBe(false);
  });

  it('标线：两侧虚线边界和末端停止线，边线从人行横道远边画起；路口里没有导向线', () => {
    const { net, j, a, g } = withZone('arterial-4board-6');
    const layout = computeJunctionLayout(net, j.nodeId)!;
    const marks = g.markings.filter((m) => !CROSSING_KINDS.has(m.kind));
    expect(new Set(marks.map((m) => m.kind))).toEqual(new Set(['waiting-zone', 'waiting-zone-stop']));
    const kinds = marks.map((m) => m.kind);
    expect(kinds.filter((k) => k === 'waiting-zone-stop').length).toBe(1);
    expect(kinds.filter((k) => k === 'waiting-zone').length).toBeGreaterThan(4);
    const zoneStop = marks.find((m) => m.kind === 'waiting-zone-stop')!;
    const w = Math.hypot(zoneStop.points[1]!.x - zoneStop.points[0]!.x, zoneStop.points[1]!.y - zoneStop.points[0]!.y);
    expect(w).toBeCloseTo(3.5, 6);
    const c = motorLefts(net, g, a).find((x) => x.waitStop !== undefined)!;
    // 待转区的边线离路径中心半个车道宽
    const raw = c.path.points.map(xy);
    const nearPath = (q: Vec2) => Math.min(...raw.slice(1).map((p, i) => distanceToSegment(q, raw[i]!, p)));
    const zoneMarks = marks.filter((x) => x.kind === 'waiting-zone');
    for (const m of zoneMarks) {
      for (const q of m.points) expect(nearPath(xy(q))).toBeCloseTo(1.75, 1);
    }
    // 起始端在人行横道远边之后 0.5 m 以内（GB 5768.3-2025 第 5.5.2 条：与人行横道线或停止线间距不大于 50 cm）
    const band = junctionCrossings(layout).bands.find((b) => b.segmentId === a)!;
    const walkFar = band.far;
    const depth = (q: Vec2) => dot(sub(q, band.origin), band.inward);
    expect(depth(xy(pointAt(c.path, c.crosswalkExit!)))).toBeCloseTo(walkFar, 6);
    expect(c.waitStop! - c.crosswalkExit!).toBeGreaterThanOrEqual(6);
    const first = Math.min(...zoneMarks.flatMap((m) => m.points.map((q) => depth(xy(q)))));
    expect(first).toBeGreaterThanOrEqual(walkFar - 1e-6);
    expect(first).toBeLessThanOrEqual(walkFar + 0.5);
    // 左侧边线连黄色中心线画黄色，右侧白色（图 10）；待转区前端停止线宽 0.3 m
    // 哪一侧按离标线起点最近的路径小段的局部方向判断（边线从人行横道远边画起，那里路径已经开始转弯）
    const side = (m: (typeof zoneMarks)[number]) => {
      const q = xy(m.points[0]!);
      let k = 0;
      for (let i = 1; i + 1 < raw.length; i++) if (distanceToSegment(q, raw[i]!, raw[i + 1]!) < distanceToSegment(q, raw[k]!, raw[k + 1]!)) k = i;
      return dot(sub(q, raw[k]!), rightNormal(normalize(sub(raw[k + 1]!, raw[k]!))));
    };
    expect(zoneMarks.filter((m) => side(m) < 0).every((m) => m.color === 'yellow')).toBe(true);
    expect(zoneMarks.filter((m) => side(m) > 0).every((m) => m.color === 'white')).toBe(true);
    expect(zoneMarks.some((m) => side(m) > 0)).toBe(true);
    expect(zoneStop.width).toBe(0.3);
  });

  it('路口太小放不下（不到 6 m）时不生成', () => {
    const { net, a, plan, g } = withZone('skew');
    expect(waitingZoneStops(g, plan, a).size).toBe(0);
    expect(motorLefts(net, g, a).every((c) => c.waitStop === undefined)).toBe(true);
    expect(g.markings.some((m) => m.kind === 'waiting-zone')).toBe(false);
  });
});
