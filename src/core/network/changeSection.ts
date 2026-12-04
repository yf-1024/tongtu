import { type Changeset, cloneNode, cloneSegment, sameNode } from '../commands/Changeset';
import { midCrossingArmProblem, openingArmProblem } from '../geometry/nodeType';
import { isCombinedSectionId } from './combinedSection';
import { controlResetBy, reconcileControl } from './controlLinkage';
import { junctionSettingsProblems } from './controlRules';
import { defaultOtherSpeedLimit, isExpresswayOrHighway, isMotorUse, isSingleCarriageway, laneInfos } from './crossSections';
import { laneLinksResetBy } from './laneLinks';
import { pairedCarriageway } from './moveNode';
import { type PlanBase, checkPlannedChange, toPlanBase } from './planBase';
import { dualSplitNode, rampFork, rampJunction, rampProblems } from './rampRules';
import type { RoadNetwork } from './RoadNetwork';
import { findRoadChain } from './roadChain';
import { segmentProfile } from './segmentProfile';
import type { CrossSection, NodeId, RoadNode, RoadSegment, SegmentId } from './types';
import { OverlayView } from './view';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { SIDE_OPENING_NAMES, sideOpeningKind } from './sideOpenings';

// 调整工具里的改横断面（升级、降级、改单行）和反转单向路的方向（docs/modules/road-planning.md"改横断面、反转方向"）。
// 只修改路段和节点，id 不变；路口的玩家设定臂不变时保留，这条路的车道列表变了的一端恢复默认。

export type SectionEditResult =
  | {
      readonly ok: true;
      readonly changeset: Changeset;
      readonly warnings: string[];
      /** 改动的路段，升序。 */
      readonly segmentIds: SegmentId[];
      /** 车道连接被恢复默认的节点（laneLinksResetBy），升序。 */
      readonly laneLinksReset: NodeId[];
      /** 路口控制被恢复默认的节点（controlResetBy），升序。 */
      readonly controlReset: NodeId[];
    }
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[] };

/** 可以互相换的横断面分组：城市道路、单幅快速路（含高速公路单向幅，宽度相同）、匝道；双向快速路（旧存档专用）不能换。 */
export type SectionGroup = 'city' | 'expressway' | 'ramp';

export function sectionGroup(cs: CrossSection): SectionGroup | null {
  if (cs.roadClass === 'ramp') return 'ramp';
  if (isExpresswayOrHighway(cs.roadClass)) return isSingleCarriageway(cs) ? 'expressway' : null;
  return 'city';
}

/** 全部机动车道同向（单行道、单幅快速路、匝道）。 */
export function isOneWay(cs: CrossSection): boolean {
  const dirs = new Set(laneInfos(cs).filter((l) => isMotorUse(l.use)).map((l) => l.direction));
  return dirs.size === 1;
}

/** 两个横断面的车道列表（条数、方向、用途）相同：车道连接里的车道号仍然指向同样的车道。 */
export function sameLanes(a: CrossSection, b: CrossSection): boolean {
  const la = laneInfos(a);
  const lb = laneInfos(b);
  return la.length === lb.length && la.every((l, i) => l.direction === lb[i]!.direction && l.use === lb[i]!.use);
}

function fail(errors: string[], warnings: string[] = []): SectionEditResult {
  return { ok: false, errors, warnings };
}

/** 路段反过来：start ↔ end、控制点对调，进口道展宽跟着节点走（两端节点都按车道变了处理，由 finishSectionEdit 取消）。调用方先排除了附加车道和端点偏移。 */
export function reversed(s: RoadSegment): RoadSegment {
  const after = cloneSegment(s);
  after.start = s.end;
  after.end = s.start;
  after.c1 = { x: s.c2.x, y: s.c2.y };
  after.c2 = { x: s.c1.x, y: s.c1.y };
  delete after.startApproach;
  delete after.endApproach;
  if (s.endApproach) after.startApproach = { ...s.endApproach };
  if (s.startApproach) after.endApproach = { ...s.startApproach };
  return after;
}

export interface SectionEdit {
  /** 改动后的路段（只含改动的）。 */
  readonly segments: Map<SegmentId, RoadSegment>;
  /** 这条路经过的节点（含两端）。 */
  readonly nodes: readonly NodeId[];
  /** 这条路的车道列表变了的节点：车道连接恢复默认，信号配时重新整理。 */
  readonly lanesChanged: ReadonlySet<NodeId>;
}

/**
 * 把路段改动合成变更集：车道列表变了的节点清掉车道连接和这一端的进口道展宽，整理控制方式；
 * 放不下的掉头开口取消；再查匝道规则和修路规则（重叠、路口形状、展宽长度）。
 */
export function finishSectionEdit(base: PlanBase, edit: SectionEdit): SectionEditResult {
  const warnings: string[] = [];
  const segIds = [...edit.segments.keys()].sort((a, b) => a - b);
  // 车道变了的一端：进口道展宽取消
  for (const sid of segIds) {
    const after = edit.segments.get(sid)!;
    for (const end of ['start', 'end'] as const) {
      const key = end === 'start' ? 'startApproach' : 'endApproach';
      if (after[key] && edit.lanesChanged.has(after[end])) {
        delete after[key];
        warnings.push('车道变了，这一端的进口道展宽已取消');
      }
    }
  }
  const segmentMods = segIds.map((sid) => ({ before: cloneSegment(base.getSegment(sid)! as RoadSegment), after: edit.segments.get(sid)! }));
  const nodeAfter = new Map<NodeId, RoadNode>();
  for (const nid of edit.nodes) {
    const node = base.getNode(nid)! as RoadNode;
    const after = cloneNode(node);
    if (edit.lanesChanged.has(nid)) delete after.laneLinks;
    nodeAfter.set(nid, after);
  }
  const build = (): Changeset => ({
    nodes: {
      added: [],
      removed: [],
      modified: [...nodeAfter.values()]
        .filter((n) => !sameNode(n, base.getNode(n.id)! as RoadNode))
        .sort((a, b) => a.id - b.id)
        .map((after) => ({ before: cloneNode(base.getNode(after.id)! as RoadNode), after: cloneNode(after) })),
    },
    segments: { added: [], removed: [], modified: segmentMods },
  });
  // 掉头开口：这条路改成单向路、快速路后放不下
  let view = new OverlayView(base, build());
  for (const after of nodeAfter.values()) {
    if (!after.uturnOpening) continue;
    const problem = view
      .getNode(after.id)!
      .segments.map((sid) => {
        const s = view.getSegment(sid)!;
        return openingArmProblem(s, view.getCrossSection(s.crossSectionId)!, segmentProfile(view, s));
      })
      .find((p) => p !== null);
    if (problem) {
      delete after.uturnOpening;
      warnings.push(`掉头开口已取消：${problem}`);
    }
  }
  // 路段人行横道：这条路改成单向路、快速路后放不下
  view = new OverlayView(base, build());
  for (const after of nodeAfter.values()) {
    if (!after.midCrossing) continue;
    const problem = view
      .getNode(after.id)!
      .segments.map((sid) => {
        const s = view.getSegment(sid)!;
        return midCrossingArmProblem(s, view.getCrossSection(s.crossSectionId)!, segmentProfile(view, s));
      })
      .find((p) => p !== null);
    if (problem) {
      delete after.midCrossing;
      warnings.push(`路段人行横道已取消：${problem}`);
    }
  }
  // 主辅路进出口：换横断面后两幅不再相邻、没有同向车道等
  view = new OverlayView(base, build());
  for (const after of nodeAfter.values()) {
    if (!after.sideOpening || computeJunctionLayout(view, after.id)?.side) continue;
    const before = base.getNode(after.id)!;
    const s = base.getSegment(before.segments[0]!)!;
    const what = SIDE_OPENING_NAMES[sideOpeningKind((id) => base.getCrossSection(id), base.getCrossSection(s.crossSectionId)!, after.sideOpening)];
    delete after.sideOpening;
    warnings.push(`${what}已取消：这里不能再设${what}`);
  }
  // 控制方式：车道连接恢复默认后，配时方案按新的车道整理，让行标志不再合法时恢复默认
  view = new OverlayView(base, build());
  for (const nid of edit.lanesChanged) {
    const after = nodeAfter.get(nid)!;
    if (!after.control) continue;
    const control = reconcileControl(view, nid, after.control);
    if (control && junctionSettingsProblems(view, nid, control).length === 0) after.control = control;
    else delete after.control;
  }
  const changeset = build();
  view = new OverlayView(base, changeset);
  const nearby = new Set<SegmentId>(segIds);
  for (const nid of edit.nodes) for (const sid of view.getNode(nid)!.segments) nearby.add(sid);
  const ramp = rampProblems(view, [...nearby].sort((a, b) => a - b), edit.nodes);
  if (ramp.length > 0) return fail([`匝道或变速车道接不上：${ramp[0]}`], warnings);
  const errors: string[] = [];
  checkPlannedChange(base, changeset, segIds, errors, warnings);
  if (errors.length > 0) return fail(errors, warnings);
  return {
    ok: true,
    changeset,
    warnings: [...new Set(warnings)],
    segmentIds: segIds,
    laneLinksReset: laneLinksResetBy(changeset),
    controlReset: controlResetBy(changeset),
  };
}

/** 路段 after 的横断面从 from 换成 to（就地改）。 */
export function setSection(after: RoadSegment, from: CrossSection, to: CrossSection): void {
  after.crossSectionId = to.id;
  // 快速路和高速公路互换时限速回到新预设的默认值，免得高速公路留着快速路的限速
  if (from.roadClass !== to.roadClass && (from.roadClass === 'highway' || to.roadClass === 'highway')) {
    delete after.speedLimitKmh;
    const other = defaultOtherSpeedLimit(to);
    if (other === undefined) delete after.otherSpeedLimitKmh;
    else after.otherSpeedLimitKmh = other;
  }
}

/**
 * 把 segmentId 所在的路链（findRoadChain）换成横断面 crossSectionId：升级、降级、改单行。
 * 只能在同一分组（sectionGroup）里换。换成单行时整条路链的方向取 segmentId 的 start → end，方向相反的路段一起反过来。
 */
export function planChangeCrossSection(network: RoadNetwork | PlanBase, req: { readonly segmentId: SegmentId; readonly crossSectionId: string }): SectionEditResult {
  const base = toPlanBase(network);
  const seed = base.getSegment(req.segmentId);
  if (!seed) return fail(['路段不存在']);
  const from = base.getCrossSection(seed.crossSectionId)!;
  const to = base.getCrossSection(req.crossSectionId);
  if (!to) return fail(['没有这种道路']);
  if (to.id === from.id) return fail(['已经是这种道路']);
  const group = sectionGroup(from);
  if (group === null || group !== sectionGroup(to)) return fail(['只能在城市道路之间、单幅快速路和高速公路之间、匝道之间换（换别的类别拆了重修）']);
  const chain = findRoadChain(base, req.segmentId)!;
  // 组合横断面由各幅拼成，合幅点按各幅宽度放偏移：组合路段和接在合幅点上的各幅都不能单独换
  if (isCombinedSectionId(from.id) || chain.nodes.some((nid) => dualSplitNode(base, nid))) {
    return fail(['主辅路合幅的路段和接在合幅点上的路不能整条换横断面（单选组合路段，再选其中一幅换）']);
  }
  const oneWay = isOneWay(to);
  const segments = new Map<SegmentId, RoadSegment>();
  const flipped = new Set<NodeId>();
  chain.segments.forEach((sid, i) => {
    const s = base.getSegment(sid)! as RoadSegment;
    const flip = oneWay && !chain.forward[i];
    if (flip && (s.auxLanes?.length || s.startShift !== undefined || s.endShift !== undefined)) return;
    const after = flip ? reversed(s) : cloneSegment(s);
    setSection(after, from, to);
    segments.set(sid, after);
    if (flip) {
      flipped.add(s.start);
      flipped.add(s.end);
    }
  });
  if (segments.size < chain.segments.length) return fail(['路链里有方向相反、带变速车道或匝道偏移的路段，改不成单行（拆了重修）']);
  const ends = [chain.nodes[0]!, chain.nodes[chain.nodes.length - 1]!];
  const lanesChanged = new Set<NodeId>(sameLanes(from, to) ? ends.filter((n) => flipped.has(n)) : ends);
  return finishSectionEdit(base, { segments, nodes: [...new Set(chain.nodes)], lanesChanged });
}

/**
 * 沿两条臂的节点从 seed 向两端走，收集连着的单向路段（不要求横断面相同、切向连续），整条一起反转才不会在中途对头。
 * 返回路段和经过的节点（含两端）、两端节点。
 */
function oneWayRun(base: PlanBase, seed: SegmentId): { segments: SegmentId[]; nodes: NodeId[]; ends: NodeId[] } {
  const segs = new Set<SegmentId>([seed]);
  const s0 = base.getSegment(seed)!;
  const nodes = new Set<NodeId>([s0.start, s0.end]);
  const ends: NodeId[] = [];
  for (const startNode of [s0.end, s0.start]) {
    let nid = startNode;
    let from = seed;
    for (;;) {
      const node = base.getNode(nid)!;
      const next = node.segments.length === 2 ? node.segments.find((s) => s !== from) : undefined;
      if (next === undefined || segs.has(next) || !isOneWay(base.getCrossSection(base.getSegment(next)!.crossSectionId)!)) {
        // 回到自己（环形单行路）时没有端点
        if (!(next !== undefined && segs.has(next))) ends.push(nid);
        break;
      }
      segs.add(next);
      const seg = base.getSegment(next)!;
      nid = seg.start === nid ? seg.end : seg.start;
      nodes.add(nid);
      from = next;
    }
  }
  return { segments: [...segs].sort((a, b) => a - b), nodes: [...nodes].sort((a, b) => a - b), ends };
}

/** 反转 segmentId 所在的整条单向路。接在分合流点、匝道分岔点、分幅点上的，带附加车道或端点偏移的，双幅成对的不能反转。 */
export function planReverseRoad(network: RoadNetwork | PlanBase, req: { readonly segmentId: SegmentId }): SectionEditResult {
  const base = toPlanBase(network);
  const seed = base.getSegment(req.segmentId);
  if (!seed) return fail(['路段不存在']);
  if (!isOneWay(base.getCrossSection(seed.crossSectionId)!)) return fail(['只有单向路能反转方向']);
  const run = oneWayRun(base, req.segmentId);
  for (const nid of run.ends) {
    if (rampJunction(base, nid) || rampFork(base, nid) || dualSplitNode(base, nid)) {
      return fail(['这条路接在分合流点、匝道分岔点或分幅点上，反转后与主线方向不符（拆了重修）']);
    }
  }
  const segments = new Map<SegmentId, RoadSegment>();
  for (const sid of run.segments) {
    const s = base.getSegment(sid)! as RoadSegment;
    if (s.auxLanes?.length || s.startShift !== undefined || s.endShift !== undefined) return fail(['带变速车道、匝道偏移或接在变宽点上的路段不能反转（拆了重修）']);
    if (pairedCarriageway(base, sid) !== null) return fail(['双幅成对的路段不能反转（拆了重修）']);
    segments.set(sid, reversed(s));
  }
  return finishSectionEdit(base, { segments, nodes: run.nodes, lanesChanged: new Set(run.ends) });
}
