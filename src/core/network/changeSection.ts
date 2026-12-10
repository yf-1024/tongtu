import { type Changeset, cloneNode, cloneSegment, sameNode } from '../commands/Changeset';
import { midCrossingArmProblem, openingArmProblem } from '../geometry/nodeType';
import { controlResetBy, reconcileControl } from './controlLinkage';
import { junctionSettingsProblems } from './controlRules';
import { defaultOtherSpeedLimit, isExpresswayOrHighway, isSingleCarriageway, laneInfos } from './crossSections';
import { laneLinksResetBy } from './laneLinks';
import { type PlanBase, checkPlannedChange } from './planBase';
import { rampProblems } from './rampRules';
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
