import type { Changeset } from '../commands/Changeset';
import { cloneNode, cloneSegment } from '../commands/Changeset';
import { collectArms } from '../geometry/junctionArms';
import { endCapFor } from '../geometry/junctionEndCap';
import { plannedLayout } from './planLayouts';
import { classify } from '../geometry/laneConnections';
import type { SegmentEnd } from '../geometry/types';
import { neg, signedAngle } from '../math/vec';
import type { WideningChoice, WideningLayout, WideningMethod } from './approachLayout';
import { trunkGrowRoom } from './autoCombine';
import { mainCrossTrench } from './mainCrossTrench';
import { isMotorUse, laneInfos } from './crossSections';
import { isIntersectionNode } from './laneLinks';
import { approachFits } from './segmentProfile';
import type { ApproachWidening, NodeId, RoadClass, RoadNode, RoadSegment } from './types';
import { laneRoadClass, laneRoadClassesOf, speedOf } from './segmentSpeed';
import type { NetworkView, ReadonlyRoadSegment } from './view';

// 进口道展宽（docs/modules/approach-widening.md）的合法性、默认长度和路网修改时的联动。validateNetwork、规划和界面共用。
// 长度规格：CJJ 152-2010 第 4.2.13 条。出口道展宽与进口道共用长度，GB 50647-2011 第 4.2.3 条的出口道下限不超过进口道下限，不另查。

/** 展宽段长度的调整步长（米）。 */
export const APPROACH_STEP = 10;

/** 渐变段最短长度（第 4.2.13 条第 2 款）。快速路、高速公路、匝道不会有平面路口，取值只为类型完整。 */
const TAPER_MIN: Readonly<Record<RoadClass, number>> = { local: 20, collector: 25, arterial: 30, expressway: 30, highway: 30, ramp: 20 };

/** 渐变段长度的调整步长（米）和上限（米）。下限按道路等级（TAPER_MIN）。 */
export const TAPER_STEP = 5;
export const TAPER_MAX = 80;

/** 玩家设渐变段长度的范围：下限是规范最小值，上限 TAPER_MAX。 */
export function taperRange(roadClass: RoadClass): readonly [number, number] {
  return [TAPER_MIN[roadClass], TAPER_MAX];
}

/** 展宽段长度范围（第 4.2.13 条第 1 款）。 */
const LENGTH_RANGE: Readonly<Record<RoadClass, readonly [number, number]>> = {
  local: [30, 40],
  collector: [50, 70],
  arterial: [70, 90],
  expressway: [70, 90],
  highway: [70, 90],
  ramp: [30, 40],
};

export const RANK: Readonly<Record<RoadClass, number>> = { local: 0, ramp: 0, collector: 1, arterial: 2, expressway: 2, highway: 2 };

export const TURN_NAMES: Readonly<Record<ApproachWidening['turn'], string>> = { left: '左转', right: '右转' };

/** 渐变段默认长度：按 70% 限速 3 s 横移一条车道，不短于本路等级的最小值，向上取整到 1 m。 */
export function defaultTaper(roadClass: RoadClass, speedKmh: number): number {
  // 0.7 × v / 3.6 × 3 = 7v / 12；减一点余量，免得整除的值因浮点误差多取 1 m
  return Math.max(TAPER_MIN[roadClass], Math.ceil((speedKmh * 7) / 12 - 1e-9));
}

/** 展宽段长度的规范范围。 */
export function lengthRange(roadClass: RoadClass): readonly [number, number] {
  return LENGTH_RANGE[roadClass];
}

/** 展宽段默认长度：相交道路最高等级是支路取下限、次干路取中值、主干路取上限。 */
export function defaultLength(roadClass: RoadClass, crossClass: RoadClass): number {
  const [lo, hi] = LENGTH_RANGE[roadClass];
  const r = RANK[crossClass];
  return r === 0 ? lo : r === 1 ? (lo + hi) / 2 : hi;
}

const endNode = (seg: ReadonlyRoadSegment, end: SegmentEnd): NodeId => (end === 'start' ? seg.start : seg.end);
const otherEnd = (end: SegmentEnd): SegmentEnd => (end === 'start' ? 'end' : 'start');
export const approachOf = (seg: ReadonlyRoadSegment, end: SegmentEnd): ApproachWidening | undefined => (end === 'start' ? seg.startApproach : seg.endApproach);

/** 节点在路段这一端占用的长度：路口退让，变宽点再加较宽一条的渐变段。 */
export function endUsed(view: NetworkView, seg: ReadonlyRoadSegment, end: SegmentEnd): number {
  const layout = plannedLayout(view, endNode(seg, end));
  if (!layout) return 0;
  const cap = endCapFor(layout, seg.id, end);
  return cap.cutback + (cap.transition?.role === 'wide' ? cap.transition.taper : 0);
}

/** 这一端的展宽段 + 渐变段最多能有多长：路段长减去两端节点占用和另一端的展宽。 */
export function approachRoom(view: NetworkView, seg: ReadonlyRoadSegment, end: SegmentEnd): number {
  const curve = view.getCurve(seg.id)!;
  const other = approachOf(seg, otherEnd(end));
  return curve.length - endUsed(view, seg, 'start') - endUsed(view, seg, 'end') - (other ? other.length + other.taper : 0);
}

/** 这一端的路口有哪些转向的出口（看驶离路口的机动车道，不看车道连接的设定）。 */
export function turnExits(view: NetworkView, seg: ReadonlyRoadSegment, end: SegmentEnd): Set<ApproachWidening['turn']> {
  const out = new Set<ApproachWidening['turn']>();
  const node = view.getNode(endNode(seg, end));
  if (!node) return out;
  const arms = collectArms(view, node);
  const src = arms.find((a) => a.segmentId === seg.id && a.end === end);
  if (!src) return out;
  for (const dst of arms) {
    if (dst === src) continue;
    const outDir = dst.end === 'start' ? 'forward' : 'backward';
    if (!dst.endElements.some((e) => e.kind === 'lane' && isMotorUse(e.use) && e.direction === outDir)) continue;
    const t = classify(signedAngle(neg(src.outward), dst.outward));
    if (t === 'left' || t === 'right') out.add(t);
  }
  return out;
}

/** 相交道路（这个路口的其他臂）的最高等级。 */
function crossClass(view: NetworkView, seg: ReadonlyRoadSegment, end: SegmentEnd): RoadClass {
  let best: RoadClass = 'local';
  for (const sid of view.getNode(endNode(seg, end))?.segments ?? []) {
    if (sid === seg.id) continue;
    const s = view.getSegment(sid);
    const cs = s && view.getCrossSection(s.crossSectionId);
    if (cs && RANK[cs.roadClass] > RANK[best]) best = cs.roadClass;
  }
  return best;
}

/**
 * 进口道展宽按哪个道路等级取规范：新车道加在左转（最左）或右转（最右）的驶入车道旁，取那条车道所在幅的等级；
 * 不是组合路段时取横断面的等级。
 */
export function approachRoadClass(view: NetworkView, seg: ReadonlyRoadSegment, end: SegmentEnd, turn: ApproachWidening['turn']): RoadClass {
  const cs = view.getCrossSection(seg.crossSectionId)!;
  const classes = laneRoadClassesOf(view, seg);
  if (!classes) return cs.roadClass;
  const inDir = end === 'end' ? 'forward' : 'backward';
  const lanes = laneInfos(cs).filter((l) => isMotorUse(l.use) && l.direction === inDir);
  if (lanes.length === 0) return cs.roadClass;
  // 元素从左到右排：forward 车道驾驶员的左侧是序号小的，backward 相反
  const leftFirst = inDir === 'forward';
  const lane = (turn === 'left') === leftFirst ? lanes[0]! : lanes[lanes.length - 1]!;
  return laneRoadClass(classes, cs, lane.laneIndex);
}

const fmt = (x: number): string => String(Math.round(x));
const fmt1 = (x: number): string => (Math.round(x * 10) / 10).toFixed(1);

/**
 * 主路下穿后的辅路组合路段上进口道展宽的额外限制（#267）：槽墙不能动，新车道只能靠压缩中央分隔带让出来，
 * 压完还要放得下槽和两侧的墙厚、护栏带（`medianMin`）。不是这种路段时为 null。
 */
function trenchProblem(view: NetworkView, seg: ReadonlyRoadSegment, end: SegmentEnd, fit: WideningChoice): string | null {
  const trench = mainCrossTrench(view, endNode(seg, end), seg.id);
  if (!trench || !fit.ok) return null;
  if (fit.layout.method !== 'median') return '主路下穿段只能压缩中央分隔带';
  const left = fit.layout.medianWidth;
  if (left !== null && left < trench.medianMin - 1e-6) {
    return `压缩后中央分隔带只剩 ${fmt1(left)} m，槽和护栏带要 ${fmt1(trench.medianMin)} m`;
  }
  return null;
}

/** 路段的这一端能不能有进口道展宽（不看转向和长度）；不能时给出原因。 */
function siteProblem(view: NetworkView, seg: ReadonlyRoadSegment, end: SegmentEnd): string | null {
  if (seg.auxLanes?.length || seg.startShift || seg.endShift) return '有附加车道或端点偏移的路段不能设进口道展宽';
  if (!isIntersectionNode(view, endNode(seg, end))) return '这一端不是平面路口';
  return null;
}

/**
 * 进口道展宽 w 放在路段 seg 的 end 一端违反了哪些规则（中文），空数组表示合法。
 * seg 是带着这个设置之后的路段（另一端的设置也按 seg 算）。
 */
export function approachProblems(view: NetworkView, seg: ReadonlyRoadSegment, end: SegmentEnd, w: ApproachWidening): string[] {
  const cs = view.getCrossSection(seg.crossSectionId)!;
  const site = siteProblem(view, seg, end);
  if (site) return [site];
  const out: string[] = [];
  const fit = approachFits(cs, end, w.method, w);
  if (!fit.ok) out.push(fit.reasons.join('；'));
  else {
    const trench = trenchProblem(view, seg, end, fit);
    if (trench) out.push(trench);
  }
  if ((w.lanes ?? 1) > 1 && w.turn !== 'left') out.push('多条新车道只用于左转');
  if (!turnExits(view, seg, end).has(w.turn)) out.push(`这个路口没有${TURN_NAMES[w.turn]}出口`);
  const [lo] = lengthRange(approachRoadClass(view, seg, end, w.turn));
  if (!(w.length >= lo)) out.push(`展宽段不能短于 ${lo} m`);
  if (!(w.taper > 0)) out.push('渐变段长度必须大于 0');
  else if (w.taper > TAPER_MAX) out.push(`渐变段不能长于 ${TAPER_MAX} m`);
  const room = approachRoom(view, seg, end);
  if (w.length + w.taper > room + 1e-6) out.push(`路段太短：可用 ${fmt(room)} m，需要 ${fmt(w.length + w.taper)} m`);
  return out;
}

/** 路段面板上一端的一个选项（加左转或加右转）。 */
export interface ApproachOption {
  readonly turn: ApproachWidening['turn'];
  /** 放不下时的原因；为空表示可选。 */
  readonly reasons: readonly string[];
  /** 可选时的布置。 */
  readonly layout: WideningLayout | null;
  /** 新设置时用的长度：已有同一转向的设置时沿用它。 */
  readonly length: number;
  readonly taper: number;
  /** 展宽段可调范围：下限是规范下限，上限是路段放得下的长度（按 APPROACH_STEP 取整）。 */
  readonly minLength: number;
  readonly maxLength: number;
  /** 渐变段可调范围：下限是规范最小值，上限是 TAPER_MAX 和路段放得下的长度中小的一个。 */
  readonly minTaper: number;
  readonly maxTaper: number;
  /** 三种做法各自放不放得下：reasons 为空可选；玩家没选做法（method 没有值）时按优先次序自动选。 */
  readonly methods: readonly { readonly method: WideningMethod; readonly reasons: readonly string[]; readonly layout: WideningLayout | null }[];
  /** 当前设定的做法；没选（自动）或没有这个转向的设置时为 undefined。 */
  readonly method?: WideningMethod;
  /** 新车道和出口道展宽车道条数：已有同一转向的设置时沿用它，否则 1 和 0。 */
  readonly lanes: number;
  readonly exitLanes: number;
}

/** 路段这一端的进口道展宽选项；这一端不能设（不是平面路口、没有驶入车道、有附加车道等）时为 null，界面不显示这一行。 */
export function approachOptions(view: NetworkView, seg: ReadonlyRoadSegment, end: SegmentEnd): ApproachOption[] | null {
  if (siteProblem(view, seg, end)) return null;
  const cs = view.getCrossSection(seg.crossSectionId)!;
  const inDir = end === 'end' ? 'forward' : 'backward';
  if (!cs.elements.some((e) => e.kind === 'lane' && isMotorUse(e.use) && e.direction === inDir)) return null;
  const current = approachOf(seg, end);
  const exits = turnExits(view, seg, end);
  // 组合路段另一端是合幅点时可以把合幅点往外推（planApproachWidening），可调上限按推开后的长度给
  const room = approachRoom(view, seg, end) + trunkGrowRoom(view, seg.id, end);
  return (['left', 'right'] as const).map((turn) => {
    const same = current?.turn === turn ? current : undefined;
    // 沿用原设置时带上新车道、出口道的固定宽度，放不放得下按实际布置算
    const counts = {
      lanes: same?.lanes ?? 1,
      exitLanes: same?.exitLanes ?? 0,
      ...(same?.newLaneWidth !== undefined ? { newLaneWidth: same.newLaneWidth } : {}),
      ...(same?.exitLaneWidth !== undefined ? { exitLaneWidth: same.exitLaneWidth } : {}),
    };
    const methods = (['median', 'shift', 'narrow'] as const).map((method) => {
      const f = approachFits(cs, end, method, counts);
      const reasons = f.ok ? [] : [...f.reasons];
      if (f.ok) {
        const trench = trenchProblem(view, seg, end, f);
        if (trench) reasons.push(trench);
      }
      return { method, reasons, layout: f.ok ? f.layout : null };
    });
    const cls = approachRoadClass(view, seg, end, turn);
    const [lo] = lengthRange(cls);
    const method = same?.method;
    const fit = approachFits(cs, end, method, counts);
    const taper = same ? same.taper : defaultTaper(cls, speedOf(view, seg));
    const [minTaper, taperCap] = taperRange(cls);
    const length = same ? same.length : defaultLength(cls, crossClass(view, seg, end));
    const maxLength = Math.floor((room - taper) / APPROACH_STEP + 1e-9) * APPROACH_STEP;
    const reasons: string[] = [];
    if (!fit.ok) reasons.push(fit.reasons.join('；'));
    else {
      const trench = trenchProblem(view, seg, end, fit);
      if (trench) reasons.push(trench);
    }
    if (!exits.has(turn)) reasons.push(`这个路口没有${TURN_NAMES[turn]}出口`);
    if (lo + taper > room + 1e-6) reasons.push(`路段太短：可用 ${fmt(room)} m，需要 ${fmt(lo + taper)} m`);
    return {
      turn,
      reasons,
      layout: fit.ok ? fit.layout : null,
      length: Math.max(lo, Math.min(length, maxLength)),
      taper,
      minLength: lo,
      maxLength: Math.max(lo, maxLength),
      minTaper,
      maxTaper: Math.max(taper, Math.min(taperCap, Math.floor((room - lo) / TAPER_STEP + 1e-9) * TAPER_STEP)),
      methods,
      ...(method ? { method } : {}),
      lanes: counts.lanes,
      exitLanes: counts.exitLanes,
    };
  });
}

/**
 * 路网修改之后（view 是修改后的路网），节点 nodeIds 上不再合法的进口道展宽（节点不再是平面路口、转向出口没了、长度放不下）
 * 清掉的变更集和提示。有展宽被清掉的节点（起点一端被清掉时还有终点一端的节点）车道连接恢复默认。
 */
export function approachFixes(view: NetworkView, nodeIds: Iterable<NodeId>): { changeset: Changeset; warnings: string[] } {
  const segs = new Map<number, { before: RoadSegment; after: RoadSegment }>();
  const nodes = new Map<NodeId, { before: RoadNode; after: RoadNode }>();
  const warnings: string[] = [];
  for (const nid of new Set(nodeIds)) {
    for (const sid of view.getNode(nid)?.segments ?? []) {
      const seg = view.getSegment(sid)!;
      for (const end of ['start', 'end'] as const) {
        const w = approachOf(seg, end);
        if (!w || endNode(seg, end) !== nid) continue;
        const problems = approachProblems(view, segs.get(sid)?.after ?? seg, end, w);
        if (problems.length === 0) continue;
        const entry = segs.get(sid) ?? { before: cloneSegment(seg as RoadSegment), after: cloneSegment(seg as RoadSegment) };
        delete entry.after[end === 'start' ? 'startApproach' : 'endApproach'];
        segs.set(sid, entry);
        warnings.push(`路段 ${sid} 的进口道展宽已取消：${problems[0]}`);
        // 起点一端的新车道没了，终点一端新车道的编号跟着变
        const linked = end === 'start' && seg.endApproach ? [nid, seg.end] : [nid];
        for (const id of linked) {
          const node = view.getNode(id)!;
          if (!node.laneLinks || nodes.has(id)) continue;
          const before = cloneNode(node as RoadNode);
          const after = cloneNode(before);
          delete after.laneLinks;
          nodes.set(id, { before, after });
        }
      }
    }
  }
  return {
    changeset: {
      nodes: { added: [], removed: [], modified: [...nodes.values()] },
      segments: { added: [], removed: [], modified: [...segs.values()] },
    },
    warnings,
  };
}
