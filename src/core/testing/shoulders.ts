import type { Vec2, Vec3 } from '../math/types';
import type { GeometryCache } from '../geometry/GeometryCache';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { shoulderElements } from '../geometry/segment';
import type { ArmShoulder } from '../geometry/gore';
import type { ArmContext } from '../geometry/junctionArms';
import type { JunctionArm } from '../geometry/types';
import { NOSE_OFFSET, NOSE_OFFSET_WIDENING, noseTransitionRatio } from '../network/rampConstants';
import { nearestOnCurve } from '../network/seamMerge';
import type { RoadNetwork } from '../network/RoadNetwork';

// 出入口路肩的规范检查（M5-P172）：分合流节点、匝道分岔节点相连路段的护栏外缘。依据 JTG/T D21-2014 第 10.2.2 条第 3 款、
// 第 10.9.1 条（表 10.9.1-1、10.9.1-2），见 docs/modules/ramp-geometry.md"路肩加宽"。

/** 端口处两条外缘点视为重合的距离。 */
const PORT_TOLERANCE = 0.01;
/** 宽度变化率的容差（弯道上条带两侧点不严格在同一条法线上）。 */
const RATE_TOLERANCE = 0.005;

const RAMP_KINDS = new Set(['diverge', 'merge', 'ramp-fork']);

/** 路网里所有分合流节点、匝道分岔节点上的问题；没有问题时为空。 */
export function shoulderProblems(net: RoadNetwork, cache: GeometryCache): string[] {
  const out: string[] = [];
  const checked = new Set<number>();
  for (const nid of net.nodeIds()) {
    const j = cache.getJunction(nid);
    if (!j || !RAMP_KINDS.has(j.kind)) continue;
    const layout = computeJunctionLayout(net, nid)!;
    out.push(...portProblems(cache, nid, layout.arms, j.arms, layout.gore?.shoulders ?? []));
    if (layout.gore) out.push(...noseProblems(cache, nid, layout.arms, layout.gore));
    if (layout.gore && layout.ramp) out.push(...holdProblems(cache, nid, layout.arms, layout.ramp.aux, layout.gore));
    for (const arm of layout.arms) {
      if (checked.has(arm.segmentId)) continue;
      checked.add(arm.segmentId);
      out.push(...rateProblems(net, cache, arm.segmentId));
    }
  }
  return out;
}

/** 节点处每条伸到端口的外缘条带，外缘端点都与另一条臂的外缘端点重合（外缘在节点处不跳）。 */
function portProblems(
  cache: GeometryCache,
  nid: number,
  arms: readonly ArmContext[],
  ports: readonly JunctionArm[],
  shoulders: readonly ArmShoulder[],
): string[] {
  const ends: { arm: number; side: 'left' | 'right'; p: Vec3 }[] = [];
  arms.forEach((arm, k) => {
    const g = cache.getSegment(arm.segmentId)!;
    const node = arm.end === 'start' ? g.stations[0]! : g.stations[g.stations.length - 1]!;
    // 条带这一端的点投影回中心线离端口不到 1 m 才算伸到端口（端点带斜接，不在法线上；三角区一侧被裁的条带从鼻端开始）
    const reach = (pts: readonly Vec3[]) => {
      const p = arm.end === 'start' ? pts[0]! : pts[pts.length - 1]!;
      return Math.abs(nearestOnCurve(arm.curve, p).s - node) < 1 ? p : null;
    };
    const l = reach(g.surfaces[0]!.left);
    const r = reach(g.surfaces[g.surfaces.length - 1]!.right);
    if (l) ends.push({ arm: k, side: 'left', p: l });
    if (r) ends.push({ arm: k, side: 'right', p: r });
  });
  const out: string[] = [];
  for (const e of ends) {
    const ok = ends.some((o) => o.arm !== e.arm && Math.hypot(o.p.x - e.p.x, o.p.y - e.p.y) < PORT_TOLERANCE);
    if (!ok) out.push(`节点 ${nid} 路段 ${arms[e.arm]!.segmentId} ${e.side === 'left' ? '左' : '右'}侧外缘在端口处没有接上另一条臂`);
    // 外侧路肩加宽的臂：路口几何的端口外缘点（街坊红线用）与路段外缘端点相同；end 端离开方向与路段方向相反，左右互换
    if (!shoulders.some((x) => x.arm === e.arm && x.widening.side === e.side)) continue;
    const port = ports[e.arm]!;
    const q = (e.side === 'left') === (arms[e.arm]!.end === 'start') ? port.portLeft : port.portRight;
    if (Math.hypot(q.x - e.p.x, q.y - e.p.y) >= PORT_TOLERANCE) out.push(`节点 ${nid} 路段 ${arms[e.arm]!.segmentId} ${e.side === 'left' ? '左' : '右'}侧端口外缘点与路段外缘端点不同`);
  }
  return out;
}

/** 路段两侧加宽的路肩条带（车行道外侧、从外往里第一个不是护栏的条带），宽度沿路的变化率不超过表 10.9.1-2（按路段限速）。 */
function rateProblems(net: RoadNetwork, cache: GeometryCache, sid: number): string[] {
  const seg = net.getSegment(sid)!;
  const speed = seg.speedLimitKmh ?? net.getCrossSection(seg.crossSectionId)!.speedLimitKmh;
  const limit = 1 / noseTransitionRatio(speed) + RATE_TOLERANCE;
  const curve = net.getCurve(sid)!;
  const strips = cache.getSegment(sid)!.surfaces;
  const lanes = strips.flatMap((st, k) => (st.element.kind === 'lane' ? [k] : []));
  const isBarrier = (k: number) => strips[k]!.element.kind === 'median' && strips[k]!.element.style === 'barrier';
  let r = strips.length - 1;
  while (r > lanes[lanes.length - 1]! && isBarrier(r)) r--;
  let l = 0;
  while (l < lanes[0]! && isBarrier(l)) l++;
  const out: string[] = [];
  for (const [name, k] of [
    ['左', l],
    ['右', r],
  ] as const) {
    if (strips[k]!.element.kind === 'lane') continue;
    const { left, right } = strips[k]!;
    const at = left.map((p, i) => ({ s: nearestOnCurve(curve, p as Vec2).s, w: Math.hypot(right[i]!.x - p.x, right[i]!.y - p.y) }));
    // 两端的点带斜接（不在法线上），跳过两端各一段
    let worst = 0;
    for (let i = 1; i + 2 < at.length; i++) {
      const ds = Math.abs(at[i + 1]!.s - at[i]!.s);
      if (ds <= 1e-6) continue;
      worst = Math.max(worst, Math.abs(at[i + 1]!.w - at[i]!.w) / ds);
    }
    if (worst > limit) out.push(`路段 ${sid} ${name}侧路肩宽度变化率 1/${(1 / worst).toFixed(1)}，超过 1/${noseTransitionRatio(speed)}`);
  }
  return out;
}

/** 路段 side 一侧加宽的路肩条带（车行道外侧、从外往里第一个不是护栏的条带）。 */
function shoulderStrip(cache: GeometryCache, arm: ArmContext, side: 'left' | 'right') {
  const e = shoulderElements(arm.spans)[side]!;
  return { base: arm.spans[e]!.right - arm.spans[e]!.left, strip: cache.getSegment(arm.segmentId)!.surfaces.find((st) => st.elementIndex === e)! };
}

const widthAt = (strip: { left: readonly Vec3[]; right: readonly Vec3[] }, k: number) =>
  Math.hypot(strip.right[k]!.x - strip.left[k]!.x, strip.right[k]!.y - strip.left[k]!.y);

/**
 * 匝道外侧（三角区对面）路肩在鼻端处不窄于带附加车道的主线臂在节点处的外侧路肩（变速车道右侧硬路肩取较宽者，
 * 一直到鼻端，JTG/T D21 第 10.2.2 条第 3 款）。鼻端处取三角区一侧被裁条带起点投影到匝道中心线的位置。
 */
function holdProblems(cache: GeometryCache, nid: number, arms: readonly ArmContext[], aux: number, gore: { rampArm: number; left?: boolean }): string[] {
  const A = arms[aux]!;
  const R = arms[gore.rampArm]!;
  const outer = gore.left ? 'left' : 'right';
  const inner = gore.left ? 'right' : 'left';
  const a = shoulderStrip(cache, A, outer).strip;
  const wide = widthAt(a, A.end === 'start' ? 0 : a.left.length - 1);
  const goreSide = shoulderStrip(cache, R, inner).strip;
  const noseP = R.end === 'start' ? goreSide.left[0]! : goreSide.left[goreSide.left.length - 1]!;
  const sNose = nearestOnCurve(R.curve, noseP).s;
  const r = shoulderStrip(cache, R, outer).strip;
  // 外侧条带上离鼻端最近的采样点
  let k = 0;
  let best = Infinity;
  r.left.forEach((p, i) => {
    const d = Math.abs(nearestOnCurve(R.curve, p).s - sNose);
    if (d < best) {
      best = d;
      k = i;
    }
  });
  const w = widthAt(r, k);
  return w < wide - 0.01 ? [`节点 ${nid} 鼻端处匝道外侧路肩 ${w.toFixed(3)} m，窄于主线外侧路肩 ${wide.toFixed(3)} m`] : [];
}

/**
 * 分流鼻端两侧路肩（鼻端处三角区一侧被裁条带起点的路肩元素宽）：主线侧不小于偏置值 C1（路肩本来更宽时按路肩），
 * 匝道侧比断面宽出不小于偏置加宽值 C2；主线相互分流两侧都不小于 C1。分类同 gore.ts 的 noseExtras。
 */
function noseProblems(
  cache: GeometryCache,
  nid: number,
  arms: readonly ArmContext[],
  gore: { kind: 'merge' | 'diverge'; mainArm: number; rampArm: number; left?: boolean },
): string[] {
  if (gore.kind !== 'diverge') return [];
  const M = arms[gore.mainArm]!;
  const R = arms[gore.rampArm]!;
  const kind = M.crossSection.roadClass === 'ramp' ? 'ramp' : R.crossSection.roadClass === 'ramp' ? 'decel' : 'mainline';
  const c1 = NOSE_OFFSET[kind];
  const mainSide = gore.left ? 'left' : 'right';
  const rampSide = gore.left ? 'right' : 'left';
  const out: string[] = [];
  const check = (arm: ArmContext, side: 'left' | 'right', need: (base: number) => number, label: string) => {
    const { base, strip } = shoulderStrip(cache, arm, side);
    const w = widthAt(strip, arm.end === 'start' ? 0 : strip.left.length - 1);
    if (w < need(base) - 1e-6) out.push(`节点 ${nid} 鼻端${label}路肩 ${w.toFixed(3)} m，应不小于 ${need(base).toFixed(3)} m`);
  };
  check(M, mainSide, (base) => Math.max(base, c1), '主线侧');
  check(R, rampSide, (base) => (kind === 'mainline' ? Math.max(base, c1) : base + NOSE_OFFSET_WIDENING), '匝道侧');
  return out;
}
