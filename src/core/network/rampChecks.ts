import { computeJunctionLayout } from '../geometry/junctionLayout';
import { bezierCurvature, tAtLength } from '../math/bezier';
import type { SegmentEnd } from '../geometry/types';
import { isCollectorSection, isMotorUse, laneInfos } from './crossSections';
import { COLLECTOR_MAX_LENGTH, COLLECTOR_MERGE_GAP, RAMP_DIVERGE_GAP, SPEED_STEP_MAX, collectorGap, LANE_REDUCTION_AFTER_ACCEL, LANE_REDUCTION_AFTER_NOSE, RAMP_GAP_FACTOR, WEAVE_MIN_LENGTH, mainRadiusAtSpeedChange, rampGap, rampSpacing, speedSteps } from './rampConstants';
import { type RampJunction, fullAuxCountAt, rampJunction } from './rampRules';
import type { NodeId, SegmentId } from './types';
import { type NetworkView, type ReadonlyRoadSegment } from './view';
import { U_EPS, fmt } from './rampTypes';
import { type ChainNode, auxRuns, isRampClass, walkChain } from './rampChain';
import { speedOf } from './segmentSpeed';

// 规划后的检查和提示：出入口间距警告、车道平衡校验、收掉车道的渐变段警告。只读路网视图，不产生变更集。

/**
 * 分合流节点与主线上相邻出入口的间距警告（只警告，摘要 3.3 节，按主线限速分档）。
 * 间距取两个分合流点之间的主线弧长；限速取两点之间主线各段限速的最大值。
 */
export function rampSpacingWarnings(view: NetworkView, nodeId: NodeId): string[] {
  const j = rampJunction(view, nodeId);
  if (!j) return [];
  if (isRampClass(view, view.getSegment(j.downstream)!)) return branchSpacingWarnings(view, j);
  const chain = walkChain(view, j.downstream, WEAVE_MIN_LENGTH + 10);
  const here = chain.nodes.find((n) => n.id === nodeId);
  if (!here) return [];
  const ramps = chain.nodes.filter((n) => n.kind === 'merge' || n.kind === 'diverge');
  const i = ramps.findIndex((n) => n.id === nodeId);
  const out: string[] = [];
  const name = (k: ChainNode['kind']) => (k === 'diverge' ? '出口' : '入口');
  const speedBetween = (u0: number, u1: number) =>
    Math.max(...chain.pieces.filter((p) => p.u0 < u1 - U_EPS && p.u0 + p.length > u0 + U_EPS).map((p) => speedOf(view, p.seg)));
  const pair = (a: ChainNode, b: ChainNode) => {
    const d = b.u - a.u;
    const at = `${fmt(d, 0)} m`;
    const speed = speedBetween(a.u, b.u);
    const row = rampSpacing(speed);
    const src = `（主线 ${speed} km/h）`;
    if (a.kind === b.kind) {
      if (d < row.sameType.min) out.push(`与相邻${name(a.kind)}间距 ${at}，小于最小值 ${row.sameType.min} m${src}`);
      else if (d < row.sameType.normal) out.push(`与相邻${name(a.kind)}间距 ${at}，小于一般值 ${row.sameType.normal} m${src}`);
    } else if (a.kind === 'diverge') {
      if (d < row.exitToEntry.min) out.push(`出口到下游入口间距 ${at}，小于最小值 ${row.exitToEntry.min} m${src}`);
      else if (d < row.exitToEntry.normal) out.push(`出口到下游入口间距 ${at}，小于一般值 ${row.exitToEntry.normal} m${src}`);
    } else {
      // 不足 JTG/T D21 表 10.6.3 的距离时修匝道已经自动贯通（M5-T15），不再提示"应贯通辅助车道"
      if (d < WEAVE_MIN_LENGTH) out.push(`交织段过短（入口到下游出口 ${at}，建议不小于 ${WEAVE_MIN_LENGTH} m）`);
    }
  };
  if (i > 0) pair(ramps[i - 1]!, ramps[i]!);
  if (i >= 0 && i + 1 < ramps.length) pair(ramps[i]!, ramps[i + 1]!);
  return out;
}

/** 匝道上间距警告往两侧走的距离：覆盖表 5.3.5-4 最大的 1.25 × 330 m。 */
const BRANCH_SPACING_REACH = 450;

/**
 * 父匝道上分合流节点的间距警告（只警告，CJJ 152-2010 第 5.3.5 条第 6 款，表 5.3.5-4、图 5.3.5-4）。L 按"干道"设计速度查：
 * 父匝道上相邻的两个分合流点按父匝道限速；父匝道接主线（或它自己的父匝道）的分合流点与父匝道上第一个分流点、最后一个合流点
 * 之间（图 (a) 干道分合与匝道分合）按那条主线的限速。距离取沿父匝道的弧长。
 * 能找到所接主线时，相邻两个分流点按 JTG/T D21 表 10.5.1（按主线速度）比较；父匝道是集散车道时，相邻两个合流点按表 10.5.2 比较。
 */
function branchSpacingWarnings(view: NetworkView, j: RampJunction): string[] {
  const chain = walkChain(view, j.downstream, BRANCH_SPACING_REACH);
  const ramps = chain.nodes.filter((n) => n.kind === 'merge' || n.kind === 'diverge');
  const i = ramps.findIndex((n) => n.id === j.node);
  if (i < 0) return [];
  const here = ramps[i]!;
  const out: string[] = [];
  const src = '（CJJ 152-2010 表 5.3.5-4）';
  const twoLevel = (what: string, d: number, factor: number, gap: { limit: number; normal: number }) => {
    const at = `${fmt(d, 0)} m`;
    const min = Math.round(factor * gap.limit);
    const normal = Math.round(factor * gap.normal);
    if (d < min) out.push(`${what} ${at}，小于最小值 ${min} m${src}`);
    else if (d < normal) out.push(`${what} ${at}，小于一般值 ${normal} m${src}`);
  };
  const parent = view.getSegment(j.downstream)!;
  const parentSpeed = speedOf(view, parent);
  const L = rampGap(parentSpeed);
  const first = chain.pieces[0]!;
  const last = chain.pieces[chain.pieces.length - 1]!;
  const js = chain.truncatedStart ? null : rampJunction(view, first.seg.start);
  const je = chain.truncatedEnd ? null : rampJunction(view, last.seg.end);
  const main = rampMain(view, j.downstream);
  const collector = isCollectorSection(parent.crossSectionId);
  const name = (k: ChainNode['kind']) => (k === 'diverge' ? '分流点' : '合流点');
  const pair = (a: ChainNode, b: ChainNode) => {
    const d = b.u - a.u;
    if (a.kind === b.kind && a.kind === 'diverge' && main) {
      // 匝道上相邻分流鼻端（JTG/T D21 表 10.5.1，集散车道见第 10.7.2 条第 2 款）：按主线设计速度
      const need = collectorGap(RAMP_DIVERGE_GAP, main.mainSpeed);
      const where = collector ? '集散车道上' : '匝道上';
      if (d < need) out.push(`${where}与相邻${name(a.kind)}间距 ${fmt(d, 0)} m，小于 ${need} m（JTG/T D21 表 10.5.1）`);
    } else if (a.kind === b.kind && a.kind === 'merge' && collector) {
      // 集散车道上相邻合流鼻端：按集散车道设计速度查表 10.5.2
      const need = collectorGap(COLLECTOR_MERGE_GAP, parentSpeed);
      if (d < need) out.push(`集散车道上与相邻${name(a.kind)}间距 ${fmt(d, 0)} m，小于 ${need} m（JTG/T D21 表 10.5.2）`);
    } else if (a.kind === b.kind) {
      // 图 (b) 连续驶入或驶出：不宜用极限值，只比一般值
      const normal = Math.round(RAMP_GAP_FACTOR.sameType * L.normal);
      if (d < normal) out.push(`匝道上与相邻${name(a.kind)}间距 ${fmt(d, 0)} m，小于一般值 ${normal} m${src}`);
    } else if (a.kind === 'diverge') {
      twoLevel('匝道上分流点到下游合流点间距', d, RAMP_GAP_FACTOR.exitToEntry, L);
    } else {
      // 图 (d) 先驶入后驶出：不宜用极限值，一般立交取下限 1.25L
      const need = Math.round(RAMP_GAP_FACTOR.weave * L.normal);
      if (d < need) out.push(`交织段过短（匝道上合流点到下游分流点 ${fmt(d, 0)} m，建议不小于 ${need} m${src}）`);
    }
  };
  if (i > 0) pair(ramps[i - 1]!, here);
  if (i + 1 < ramps.length) pair(here, ramps[i + 1]!);
  // 图 (a)：父匝道起点是它分出来的分流节点、这是父匝道上第一个分流点；终点是它汇入的合流节点、这是父匝道上最后一个合流点
  if (here.kind === 'diverge' && ramps.findIndex((n) => n.kind === 'diverge') === i && js && js.kind === 'diverge' && js.ramp === first.seg.id) {
    const gap = rampGap(speedOf(view, view.getSegment(js.upstream)!));
    twoLevel('离上游分流点（匝道从这里分出）', here.u - first.u0, RAMP_GAP_FACTOR.mainToRamp, gap);
  }
  if (here.kind === 'merge' && ramps.findLastIndex((n) => n.kind === 'merge') === i && je && je.kind === 'merge' && je.ramp === last.seg.id) {
    const gap = rampGap(speedOf(view, view.getSegment(je.downstream)!));
    twoLevel('离下游合流点（匝道在那里汇入）', last.u0 + last.length - here.u, RAMP_GAP_FACTOR.mainToRamp, gap);
  }
  return out;
}

/**
 * 匝道（含集散车道）所接主线的设计速度：取它分出处的上游主线，没有时取汇入处的下游主线；都找不到时返回 null（按 CJJ 152 比）。
 * 2 车道集散车道两端默认是单车道段，中间隔着变宽节点（walkChain 在那里停），所以两端各越过一个只接两条路段的节点再找。
 */
function rampMain(view: NetworkView, segmentId: SegmentId): { mainSpeed: number } | null {
  const chain = walkChain(view, segmentId, COLLECTOR_MAX_LENGTH);
  const fromStart = (seg: ReadonlyRoadSegment, more: boolean): SegmentId | null => {
    const j = rampJunction(view, seg.start);
    if (j) return j.ramp === seg.id && j.kind === 'diverge' ? j.upstream : null;
    const node = view.getNode(seg.start)!;
    if (!more || node.segments.length !== 2) return null;
    const prev = view.getSegment(node.segments[0] === seg.id ? node.segments[1]! : node.segments[0]!)!;
    return prev.end === seg.start ? fromStart(walkChain(view, prev.id, COLLECTOR_MAX_LENGTH).pieces[0]!.seg, false) : null;
  };
  const fromEnd = (seg: ReadonlyRoadSegment, more: boolean): SegmentId | null => {
    const j = rampJunction(view, seg.end);
    if (j) return j.ramp === seg.id && j.kind === 'merge' ? j.downstream : null;
    const node = view.getNode(seg.end)!;
    if (!more || node.segments.length !== 2) return null;
    const next = view.getSegment(node.segments[0] === seg.id ? node.segments[1]! : node.segments[0]!)!;
    if (next.start !== seg.end) return null;
    const c = walkChain(view, next.id, COLLECTOR_MAX_LENGTH);
    return fromEnd(c.pieces[c.pieces.length - 1]!.seg, false);
  };
  const main =
    (chain.truncatedStart ? null : fromStart(chain.pieces[0]!.seg, true)) ??
    (chain.truncatedEnd ? null : fromEnd(chain.pieces[chain.pieces.length - 1]!.seg, true));
  if (main === null) return null;
  // 从另一条匝道上分出（汇入另一条匝道）的匝道：那条不是主线，按 CJJ 152 比
  const seg = view.getSegment(main)!;
  return isRampClass(view, seg) ? null : { mainSpeed: speedOf(view, seg) };
}

/**
 * 车道平衡（JTG/T D21 第 5.8.2、5.8.3 条）：分流前（合流后）主线车道数 ≥ 分流后（合流前）主线车道数 + 匝道车道数 − 1。
 * 主线车道数含节点这一端满宽的附加车道：双车道出入口不增减基本车道时用辅助车道满足平衡（JTG D20 第 11.4.3 条）。
 */
export function laneBalanceProblem(view: NetworkView, nodeId: NodeId): string | null {
  const j = rampJunction(view, nodeId);
  if (!j) return null;
  const lanes = (sid: SegmentId, end: SegmentEnd | null) => {
    const seg = view.getSegment(sid)!;
    const cs = view.getCrossSection(seg.crossSectionId);
    const basic = cs ? laneInfos(cs).filter((l) => isMotorUse(l.use)).length : 0;
    return basic + (end ? fullAuxCountAt(seg, end) : 0);
  };
  const up = lanes(j.upstream, 'end');
  const down = lanes(j.downstream, 'start');
  const ramp = lanes(j.ramp, null);
  const [wide, narrow] = j.kind === 'diverge' ? [up, down] : [down, up];
  if (wide >= narrow + ramp - 1) return null;
  return `车道不平衡：${j.kind === 'diverge' ? '分流前' : '合流后'}主线 ${wide} 条车道，少于${j.kind === 'diverge' ? '分流后' : '合流前'}主线 ${narrow} 条加匝道 ${ramp} 条减 1`;
}

/**
 * 主线基本车道数减少的位置（只警告，JTG/T D21-2014 第 10.6.4 条，公路规范，城市快速路参照）：这个分合流节点是主线上收掉车道的
 * 变宽点之前的最后一个匝道时，入口的加速车道终点到渐变段起点宜 ≥ LANE_REDUCTION_AFTER_ACCEL，出口的分流鼻端到渐变段起点
 * 宜 ≥ LANE_REDUCTION_AFTER_NOSE。收掉的车道延续成出口减速车道的变宽点（主线车道数增减）不是渐变减少，不查。
 */
export function laneReductionWarnings(view: NetworkView, nodeId: NodeId): string[] {
  const j = rampJunction(view, nodeId);
  if (!j || isRampClass(view, view.getSegment(j.downstream)!)) return [];
  const chain = walkChain(view, j.downstream);
  if (chain.truncatedEnd) return [];
  const end = chain.nodes[chain.nodes.length - 1]!;
  const here = chain.nodes.find((n) => n.id === nodeId);
  if (!here || chain.nodes.some((n) => (n.kind === 'merge' || n.kind === 'diverge') && n.u > here.u + U_EPS)) return [];
  const layout = computeJunctionLayout(view, end.id);
  const t = layout?.transition;
  if (!layout || layout.kind !== 'transition' || !t || !t.lanes.some((l) => l.kind === 'drop')) return [];
  const taperStart = end.u - t.taper;
  if (j.kind === 'merge') {
    const run = auxRuns(view, chain).find((r) => Math.abs(r.u0 - here.u) < U_EPS);
    const accelEnd = run ? run.u1 : here.u;
    const d = taperStart - accelEnd;
    if (d < LANE_REDUCTION_AFTER_ACCEL) {
      return [`主线车道数减少的渐变段起点离加速车道终点 ${fmt(Math.max(0, d), 0)} m，宜不小于 ${LANE_REDUCTION_AFTER_ACCEL} m（参照公路规范 JTG/T D21 第 10.6.4 条）`];
    }
    return [];
  }
  const nose = here.u + (computeJunctionLayout(view, nodeId)?.gore?.mainClip ?? 0);
  const d = taperStart - nose;
  if (d < LANE_REDUCTION_AFTER_NOSE) {
    return [`主线车道数减少的渐变段起点离分流鼻端 ${fmt(Math.max(0, d), 0)} m，宜不小于 ${LANE_REDUCTION_AFTER_NOSE} m（参照公路规范 JTG/T D21 第 10.6.4 条）`];
  }
  return [];
}

/** 逐级限速检查沿匝道最多看几段。 */
const SPEED_STEP_REACH = 6;

/**
 * 出口主线与匝道的限速差（只警告，GB 5768.5-2017 第 6.13 条）：从主线经分流节点沿匝道往远端，相邻两段限速下降超过 30 km/h、
 * 中间还能插进不高于 80 km/h 的一档（speedSteps 不为空）时警告。主线 120 km/h 接 80 km/h 的匝道不警告（匝道已到上限）。
 * 入口和匝道之间的分合流不查（入口不设逐级限速，见 rampPlan.ts 的 speedStepPlan）。
 */
export function speedStepWarnings(view: NetworkView, nodeId: NodeId): string[] {
  const j = rampJunction(view, nodeId);
  if (!j || j.kind !== 'diverge') return [];
  const main = view.getSegment(j.upstream)!;
  if (isRampClass(view, main)) return [];
  let prev = speedOf(view, main);
  let seg: ReadonlyRoadSegment | null = view.getSegment(j.ramp)!;
  for (let k = 0; seg && k < SPEED_STEP_REACH; k++) {
    const v = speedOf(view, seg);
    if (v >= prev) return [];
    if (speedSteps(prev, v).length) {
      return [`${k === 0 ? '主线' : '匝道'}限速 ${prev} km/h 到匝道 ${v} km/h，差超过 ${SPEED_STEP_MAX} km/h，宜逐级限速（GB 5768.5-2017 第 6.13 条）`];
    }
    prev = v;
    seg = nextOnRamp(view, seg);
  }
  return [];
}

/** 匝道沿行车方向的下一段：只穿过只接两条路段的节点。 */
function nextOnRamp(view: NetworkView, seg: ReadonlyRoadSegment): ReadonlyRoadSegment | null {
  const node = view.getNode(seg.end)!;
  if (node.segments.length !== 2 || rampJunction(view, seg.end)) return null;
  const other = view.getSegment(node.segments[0] === seg.id ? node.segments[1]! : node.segments[0]!)!;
  return other.start === seg.end ? other : null;
}

/** 主线半径检查沿弧长的采样间距（米）。 */
const RADIUS_SAMPLE_STEP = 5;

/**
 * 设变速车道路段的主线圆曲线半径（只警告，JTG/T D21-2014 表 5.5.1）：这个分合流节点的变速车道（含贯通的辅助车道）
 * 所在主线范围内的最小半径，小于主线限速对应的一般值、极限值时警告。主线限速低于 100 km/h 不查。
 */
export function mainRadiusWarnings(view: NetworkView, nodeId: NodeId): string[] {
  const j = rampJunction(view, nodeId);
  if (!j) return [];
  const exit = j.kind === 'diverge';
  const main = view.getSegment(exit ? j.upstream : j.downstream)!;
  if (isRampClass(view, main)) return [];
  const chain = walkChain(view, main.id);
  const here = chain.nodes.find((n) => n.id === nodeId);
  if (!here) return [];
  const run = auxRuns(view, chain).find((r) => Math.abs((exit ? r.u1 : r.u0) - here.u) < U_EPS);
  if (!run) return [];
  const pieces = chain.pieces.slice(run.first, run.last + 1);
  const speed = Math.max(...pieces.map((p) => speedOf(view, p.seg)));
  const need = mainRadiusAtSpeedChange(speed);
  if (!need) return [];
  let maxK = 0;
  for (const p of pieces) {
    const curve = view.getCurve(p.seg.id)!;
    const n = Math.max(1, Math.ceil(curve.length / RADIUS_SAMPLE_STEP));
    for (let i = 0; i <= n; i++) maxK = Math.max(maxK, Math.abs(bezierCurvature(curve.bezier, tAtLength(curve.table, (curve.length * i) / n))));
  }
  if (maxK <= 1e-9) return [];
  const r = 1 / maxK;
  const src = `（主线 ${speed} km/h，JTG/T D21 表 5.5.1）`;
  if (r < need.limit) return [`${exit ? '减速' : '加速'}车道所在主线圆曲线半径 ${fmt(r, 0)} m，小于极限值 ${need.limit} m${src}`];
  if (r < need.normal) return [`${exit ? '减速' : '加速'}车道所在主线圆曲线半径 ${fmt(r, 0)} m，小于一般值 ${need.normal} m${src}`];
  return [];
}
