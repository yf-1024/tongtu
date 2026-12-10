import { type Changeset, cloneSegment, combineChangesets } from '../commands/Changeset';
import { isCombinedSectionId } from './combinedSection';
import { type SectionEditResult, finishSectionEdit, reversed, sameLanes, sectionGroup, setSection } from './changeSection';
import { isOneWay } from './crossSections';
import { wholeRoad } from './mainSideRange';
import { pairedCarriageway } from './moveNode';
import { type PlanBase, extendBase, toPlanBase } from './planBase';
import { dualSplitNode, rampFork, rampJunction } from './rampRules';
import type { RoadNetwork } from './RoadNetwork';
import type { NodeId, RoadSegment, SegmentId } from './types';
import { type NetworkView, OverlayView } from './view';

// 拖动升级（docs/design/roads.md"编辑辅助"）：沿一条路径（segmentPath）批量改横断面或反转单向路，合成一个变更集。
// 只改路径上的段，不像调整工具那样扩到整条路链；不能改的段跳过并给原因，规则与单段改横断面相同（finishSectionEdit）。

export type SectionBatchOp = { readonly kind: 'section'; readonly crossSectionId: string } | { readonly kind: 'reverse' };

export interface SkippedSegment {
  readonly segmentId: SegmentId;
  readonly reason: string;
}

export interface SectionBatchPlan {
  /** 会改的段，沿路径顺序。 */
  readonly changed: readonly SegmentId[];
  /** 已经是目标（横断面相同、方向相同）的段。 */
  readonly unchanged: readonly SegmentId[];
  readonly skipped: readonly SkippedSegment[];
  /** changed 非空时的规划结果；逐段都能改、合在一起不合法时 ok 为 false，整批不改。 */
  readonly result: SectionEditResult | null;
}

/** path 上第 i 段的 start → end 是否沿路径方向；单段、与相邻段不连通（拖到不连通的路上）时按自身方向算沿路径。 */
function pathForward(base: PlanBase, path: readonly SegmentId[]): boolean[] {
  const touches = (s: RoadSegment, n: NodeId) => s.start === n || s.end === n;
  return path.map((sid, i) => {
    const s = base.getSegment(sid)! as RoadSegment;
    const next = path[i + 1];
    if (next !== undefined) {
      const n = base.getSegment(next)! as RoadSegment;
      if (touches(n, s.end)) return true;
      if (touches(n, s.start)) return false;
    }
    const prev = path[i - 1];
    if (prev !== undefined) {
      const p = base.getSegment(prev)! as RoadSegment;
      if (touches(p, s.start)) return true;
      if (touches(p, s.end)) return false;
    }
    return true;
  });
}

const NOT_ONE_WAY = '不是单向路';
const OTHER_GROUP = '类别不同（城市道路、单幅快速路和高速公路、匝道之间不能互换，拆了重修）';
const COMBINED = '主辅路合幅或接在合幅点上（单选其中一幅再换）';
const SHIFTED = '带变速车道、匝道偏移或接在变宽点上，不能改方向（拆了重修）';
const PAIRED = '双幅成对，不能反转（拆了重修）';
const GORE = '接在分合流点、匝道分岔点或分幅点上，反转后与主线方向不符（拆了重修）';

/** 一段要怎么改：null = 已经是目标。 */
interface SegmentPlan {
  readonly flip: boolean;
  readonly crossSectionId: string;
}

/**
 * 沿路径 path（相邻两段共用节点，通常来自 segmentPath）批量改横断面或反转单向路。
 * 单行方向：改成单向横断面时，起点段已是单向路就沿它的行车方向，否则沿路径方向（拖动方向）；反转时统一成第一条单向段反过来的方向。
 * 路径上方向相反的段一起反过来，整条一致，不按每段各自翻转。
 */
export function planSectionBatch(network: RoadNetwork | PlanBase, path: readonly SegmentId[], op: SectionBatchOp): SectionBatchPlan {
  const base = toPlanBase(network);
  const forward = pathForward(base, path);
  const csOf = (sid: SegmentId) => base.getCrossSection(base.getSegment(sid)!.crossSectionId)!;
  const target = op.kind === 'section' ? base.getCrossSection(op.crossSectionId)! : null;
  // 单向路沿路径方向行驶（start → end 与路径同向）为 true
  let along = true;
  if (op.kind === 'reverse') {
    const k = path.findIndex((sid) => isOneWay(csOf(sid)));
    along = k < 0 ? true : !forward[k]!;
  } else if (isOneWay(csOf(path[0]!))) {
    along = forward[0]!;
  }
  const unchanged: SegmentId[] = [];
  const skipped: SkippedSegment[] = [];
  const plans = new Map<SegmentId, SegmentPlan>();
  path.forEach((sid, i) => {
    const s = base.getSegment(sid)!;
    const from = csOf(sid);
    const to = target ?? from;
    const skip = (reason: string) => skipped.push({ segmentId: sid, reason });
    if (op.kind === 'reverse' && !isOneWay(from)) return skip(NOT_ONE_WAY);
    const flip = isOneWay(to) && forward[i] !== along;
    if (to.id === from.id && !flip) return void unchanged.push(sid);
    const group = sectionGroup(from);
    if (group === null || group !== sectionGroup(to)) return skip(OTHER_GROUP);
    if (isCombinedSectionId(from.id) || dualSplitNode(base, s.start) || dualSplitNode(base, s.end)) return skip(COMBINED);
    if (flip && (s.auxLanes?.length || s.startShift !== undefined || s.endShift !== undefined)) return skip(SHIFTED);
    if (op.kind === 'reverse') {
      if (pairedCarriageway(base, sid) !== null) return skip(PAIRED);
      if ([s.start, s.end].some((n) => rampJunction(base, n) || rampFork(base, n))) return skip(GORE);
    }
    plans.set(sid, { flip, crossSectionId: to.id });
  });
  let changed = path.filter((sid) => plans.has(sid));
  let result = changed.length > 0 ? plan(base, changed, plans) : null;
  if (result && !result.ok && changed.length > 1) {
    // 合在一起不合法：逐段试，不合法的跳过，剩下的再合一次
    for (const sid of changed) {
      const one = plan(base, [sid], plans);
      if (!one.ok) skipped.push({ segmentId: sid, reason: one.errors[0]! });
    }
    const bad = new Set(skipped.map((x) => x.segmentId));
    changed = changed.filter((sid) => !bad.has(sid));
    result = changed.length > 0 ? plan(base, changed, plans) : null;
  }
  if (result?.ok) {
    const headOn = newHeadOnNodes(base, result);
    if (headOn > 0) result.warnings.push(`有 ${headOn} 处方向相反的单向路对头`);
  }
  skipped.sort((a, b) => path.indexOf(a.segmentId) - path.indexOf(b.segmentId));
  return { changed, unchanged, skipped, result };
}

function plan(base: PlanBase, ids: readonly SegmentId[], plans: ReadonlyMap<SegmentId, SegmentPlan>): SectionEditResult {
  const segments = new Map<SegmentId, RoadSegment>();
  const nodes = new Set<NodeId>();
  const lanesChanged = new Set<NodeId>();
  for (const sid of ids) {
    const s = base.getSegment(sid)! as RoadSegment;
    const p = plans.get(sid)!;
    const from = base.getCrossSection(s.crossSectionId)!;
    const to = base.getCrossSection(p.crossSectionId)!;
    const after = p.flip ? reversed(s) : cloneSegment(s);
    setSection(after, from, to);
    segments.set(sid, after);
    nodes.add(s.start);
    nodes.add(s.end);
    if (p.flip || !sameLanes(from, to)) {
      lanesChanged.add(s.start);
      lanesChanged.add(s.end);
    }
  }
  return finishSectionEdit(base, { segments, nodes: [...nodes].sort((a, b) => a - b), lanesChanged });
}

/**
 * 把横断面套用到多条互不相连的路（issue #457"所有用了某预设的路"）：每条路径分别规划，沿前一条的结果再规划下一条，
 * 变更集合成一个变更集，撤销一次全部退回。一条路径不合法时整批不改（与单条路径的规则相同）。
 * 分路径规划而不是合成一条 path：单向横断面的行车方向按各自那条路的现有方向确定，互不牵连。
 */
export function planSectionApply(network: RoadNetwork, targetCrossSectionId: string, paths: readonly (readonly SegmentId[])[]): SectionBatchPlan {
  const changed: SegmentId[] = [];
  const unchanged: SegmentId[] = [];
  const skipped: SkippedSegment[] = [];
  const warnings: string[] = [];
  const laneLinksReset = new Set<NodeId>();
  const controlReset = new Set<NodeId>();
  let base: PlanBase = toPlanBase(network);
  let combined: Changeset | null = null;
  for (const path of paths) {
    if (path.length === 0) continue;
    const p = planSectionBatch(base, path, { kind: 'section', crossSectionId: targetCrossSectionId });
    changed.push(...p.changed);
    unchanged.push(...p.unchanged);
    skipped.push(...p.skipped);
    const r = p.result;
    if (!r) continue;
    warnings.push(...r.warnings);
    // 一条不合法整批不改；前面路径攒下的段数也不作数，免得确认框里显示"会改 N 段"
    if (!r.ok) return { changed: [], unchanged: [], skipped: [], result: { ok: false, errors: r.errors, warnings: [] } };
    combined = combined === null ? r.changeset : combineChangesets(combined, r.changeset);
    for (const nid of r.laneLinksReset) laneLinksReset.add(nid);
    for (const nid of r.controlReset) controlReset.add(nid);
    base = extendBase(base, r.changeset);
  }
  if (combined === null) return { changed, unchanged, skipped, result: null };
  return {
    changed,
    unchanged,
    skipped,
    result: {
      ok: true,
      changeset: combined,
      warnings: [...new Set(warnings)],
      segmentIds: [...changed].sort((a, b) => a - b),
      laneLinksReset: [...laneLinksReset].sort((a, b) => a - b),
      controlReset: [...controlReset].sort((a, b) => a - b),
    },
  };
}

/** 所有用了 crossSectionId 的路：按整条路（路链）分组，组内只留用了它的段，组内按路链顺序；空组不返回。 */
export function pathsUsingSection(network: RoadNetwork, crossSectionId: string): SegmentId[][] {
  const seen = new Set<SegmentId>();
  const paths: SegmentId[][] = [];
  for (const id of network.segmentIds()) {
    if (seen.has(id)) continue;
    const chain = wholeRoad(network, id);
    for (const sid of chain) seen.add(sid);
    const path = chain.filter((sid) => network.getSegment(sid)!.crossSectionId === crossSectionId);
    if (path.length > 0) paths.push(path);
  }
  return paths;
}

/** 节点 nid 上"两条单向路对头"：度数 2，两段都驶入或都驶出。 */
function headOn(view: NetworkView, nid: NodeId): boolean {
  const segs = view.getNode(nid)!.segments;
  if (segs.length !== 2) return false;
  const [a, b] = segs.map((sid) => view.getSegment(sid)!);
  if (!isOneWay(view.getCrossSection(a!.crossSectionId)!) || !isOneWay(view.getCrossSection(b!.crossSectionId)!)) return false;
  return (a!.end === nid) === (b!.end === nid);
}

/** 改动段端点上本来不对头、改完对头的处数（原来就对头的不算这次造成的）。 */
function newHeadOnNodes(base: PlanBase, result: Extract<SectionEditResult, { ok: true }>): number {
  const view = new OverlayView(base, result.changeset);
  const nodes = new Set<NodeId>();
  for (const sid of result.segmentIds) {
    const s = view.getSegment(sid)!;
    nodes.add(s.start);
    nodes.add(s.end);
  }
  return [...nodes].filter((nid) => headOn(view, nid) && !headOn(base, nid)).length;
}
