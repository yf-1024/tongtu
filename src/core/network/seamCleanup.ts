import { type Changeset, cloneNode, cloneSegment, combineChangesets, emptyChangeset, isEmptyChangeset } from '../commands/Changeset';
import { CUTBACK_FREE_END_MARGIN } from '../geometry/constants';
import { nextAcrossNode } from '../geometry/approachChain';
import { plannedLayout } from './planLayouts';
import { alignAdvice } from './taperAdvice';
import { junctionShapeProblem } from '../geometry/junctionProblems';
import { nodeType } from '../geometry/nodeType';
import { carryJunctionSettings } from './controlLinkage';
import { type MergedRoad, isSeam, mergeRoad, replaceRecords } from './seamMerge';
import type { NodeId, RoadNode, RoadSegment, SegmentId } from './types';
import { mirrorLaneCount } from './laneLinks';
import { type NetworkView, OverlayView } from './view';

// 拆路后不留接缝；续画时合成一段、变宽点的渐变段跨过接缝时合掉接缝（docs/modules/road-planning.md"接缝和断头附近""变宽相接"）。

const fmt = (x: number) => x.toFixed(1);

/** 合成的一段和它替换掉的原有路段。 */
export interface MergeGroup {
  readonly id: SegmentId;
  readonly parts: readonly SegmentId[];
}

export interface SeamMergeResult {
  /** 在 view 上应用的变更集（可能为空）。 */
  readonly changeset: Changeset;
  readonly groups: readonly MergeGroup[];
}

/**
 * 把 seams 里能无损合成的接缝合掉，返回在 view 上应用的变更集（可能为空）。新路段 id 从 firstId 起分配。
 * 合成后两端节点出现原来没有的路口形状问题（例如另一端路口的退让上限变小、被截断）时保留这个接缝。
 */
export function mergeSeams(view: NetworkView, seams: readonly NodeId[], firstId: SegmentId): Changeset {
  return mergeSeamsDetailed(view, seams, firstId).changeset;
}

/** 同 mergeSeams，另外给出每一段合成路段替换了哪些原有路段。 */
export function mergeSeamsDetailed(view: NetworkView, seams: readonly NodeId[], firstId: SegmentId, curveTolerance?: number): SeamMergeResult {
  let acc = emptyChangeset();
  let nextId = firstId;
  const groups: MergeGroup[] = [];
  const wanted = new Set(seams);
  const done = new Set<NodeId>();
  for (const seam of [...wanted].sort((a, b) => a - b)) {
    if (done.has(seam)) continue;
    const base = new OverlayView(view, acc);
    const m = mergeRoad(base, seam, wanted, nextId, curveTolerance);
    if (!m) continue;
    for (const s of m.seams) done.add(s);
    const { step, next } = mergeStep(base, m, nextId);
    const after = new OverlayView(base, step);
    const worse = [m.segment.start, m.segment.end].some((nid) => {
      const l = plannedLayout(after, nid);
      const problem = l ? junctionShapeProblem(l) : null;
      if (!problem) return false;
      const b = plannedLayout(base, nid);
      return !b || junctionShapeProblem(b) !== problem;
    });
    if (worse) continue;
    acc = combineChangesets(acc, step);
    groups.push({ id: m.segment.id, parts: m.parts.map((p) => p.segmentId) });
    nextId = next;
  }
  return { changeset: acc, groups };
}

/**
 * 把 mergeRoad 的结果写成变更集：原有路段和接缝节点删掉、合成路段加上，两端节点的车道连接、路口控制改指合成路段，
 * 切分、合并记录按 replaceRecords。id 是合成路段的 id，临时路段 id 接在它后面；返回下一个可用的 id。
 */
function mergeStep(base: NetworkView, m: MergedRoad, id: SegmentId): { step: Changeset; next: SegmentId } {
  let temp = id + 1;
  const rec = replaceRecords(m.parts, [{ id, s0: 0, s1: m.curve.length }], () => temp++);
  const partIds = new Set(m.parts.map((p) => p.segmentId));
  const modified: { before: RoadNode; after: RoadNode }[] = [];
  for (const nid of [m.segment.start, m.segment.end]) {
    const before = cloneNode(base.getNode(nid)! as RoadNode);
    const segs = [...before.segments.filter((s) => !partIds.has(s)), id].sort((a, b) => a - b);
    const renamed = new Map<SegmentId, SegmentId>();
    const reversed = new Map<SegmentId, number>();
    for (const p of m.parts) {
      const seg = base.getSegment(p.segmentId)!;
      if (seg.start !== nid && seg.end !== nid) continue;
      renamed.set(p.segmentId, id);
      if (p.reversed) reversed.set(p.segmentId, mirrorLaneCount(base, seg));
    }
    const after: RoadNode = { ...cloneNode(before), segments: segs };
    carryJunctionSettings(before, after, renamed, { base, after: (s) => (s === id ? m.segment : base.getSegment(s)) }, reversed);
    modified.push({ before, after });
  }
  const step: Changeset = {
    nodes: {
      added: [],
      removed: m.seams.map((n) => cloneNode(base.getNode(n)! as RoadNode)),
      modified,
    },
    segments: {
      added: [m.segment],
      removed: m.parts.map((p) => cloneSegment(base.getSegment(p.segmentId)! as RoadSegment)),
      modified: [],
    },
    splits: rec.splits,
    merges: rec.merges,
    tempSegments: rec.temps,
  };
  return { step, next: temp };
}

/** 变宽点的渐变段放得下（或不是变宽点）。 */
function taperFits(view: NetworkView, nodeId: NodeId): boolean {
  const t = plannedLayout(view, nodeId)?.transition;
  return !t || t.required <= t.available + 1e-6;
}


/** 合接缝失败：error 是给玩家看的一行短句，detail 是悬停里的数值和办法。 */
export interface SeamFailure {
  readonly error: string;
  readonly detail?: string;
}

/** 沿路合接缝的回调。 */
interface SeamWalk {
  /** 合到当前这个接缝后放得下了。 */
  readonly fits: (after: NetworkView) => boolean;
  /** 合了这个接缝仍放不下，继续往远处合之前（记下最新的问题和可用长度）。 */
  readonly progress?: (after: NetworkView) => void;
  /** 接缝两侧合不成一段：d 是这个接缝离路口（变宽点）的距离。 */
  readonly blocked: (d: number) => SeamFailure;
  /** 走到路口、变宽点、分合流点、路的尽头仍放不下。 */
  readonly exhausted: () => SeamFailure;
}

/**
 * 从路口（变宽点）nodeId 的一条臂（路段 arm，在 nodeId 的一端是 end）起，沿这条路经过接缝一段一段往远处合，直到 fits。
 * 往远处走的方式是 approachChain.ts 的 nextAcrossNode，与进口道往上游排链是同一套。
 * 返回在 view 上应用的变更集（一开始就放得下时为空）；合不成或走到不是接缝的节点仍放不下时返回回调给出的错误。
 * 不做 mergeSeams 的"合成后两端形状变差"检查：结果交给规划的完整校验。
 */
function mergeAlongRoad(
  view: NetworkView,
  nodeId: NodeId,
  arm: { readonly segmentId: SegmentId; readonly end: 'start' | 'end' },
  firstId: SegmentId,
  walk: SeamWalk,
): SeamMergeResult | SeamFailure {
  const seams: NodeId[] = [];
  const first = view.getSegment(arm.segmentId)!;
  let sid = arm.segmentId;
  let towardNode: 'start' | 'end' = arm.end;
  let at = arm.end === 'start' ? first.end : first.start;
  let d = view.getCurve(sid)!.length;
  while (at !== nodeId && isSeam(view, at) && nodeType(view, at)?.kind === 'continuation') {
    seams.push(at);
    const m = mergeRoad(view, seams[0]!, new Set(seams), firstId);
    if (!m) return walk.blocked(d);
    const { step } = mergeStep(view, m, firstId);
    const after = new OverlayView(view, step);
    if (walk.fits(after)) return { changeset: step, groups: [{ id: m.segment.id, parts: m.parts.map((p) => p.segmentId) }] };
    walk.progress?.(after);
    // sid 在 at 一端的下一条路段
    const next = nextAcrossNode(view, sid, towardNode === 'start' ? 'end' : 'start');
    if (!next) break;
    sid = next.segmentId;
    const seg = view.getSegment(sid)!;
    // next.end 是 next 在 at 的一端（朝路口的一端），远端是另一头
    towardNode = next.end;
    at = next.end === 'start' ? seg.end : seg.start;
    d += view.getCurve(sid)!.length;
  }
  return walk.exhausted();
}

/**
 * 变宽点 nodeId 的渐变段在较宽路段里放不下时，沿较宽的路经过接缝一段一段往远处合，直到放得下（docs/modules/road-planning.md"变宽相接"）。
 * 渐变段画在一条路段里，所以范围内的接缝必须合掉。返回在 view 上应用的变更集（放得下时为空）；
 * 合不成或走到路口、变宽点、分合流点、路的尽头仍放不下时返回错误，写明挡住的是什么、离变宽点多远。
 */
export function mergeForTaper(view: NetworkView, nodeId: NodeId, firstId: SegmentId): SeamMergeResult | SeamFailure {
  const layout = plannedLayout(view, nodeId);
  const t = layout?.transition;
  if (!layout || !t || taperFits(view, nodeId)) return { changeset: emptyChangeset(), groups: [] };
  const wide = layout.arms[t.wide]!;
  let lastProblem = layout.problem;
  // 合到当前这个接缝为止的可用长度：接缝合不成时，换对齐方式的建议按它判断放不放得下
  let available = t.available;
  return mergeAlongRoad(view, nodeId, { segmentId: wide.segmentId, end: wide.end }, firstId, {
    fits: (after) => taperFits(after, nodeId),
    progress: (after) => {
      const next = plannedLayout(after, nodeId);
      lastProblem = next?.problem ?? lastProblem;
      available = next?.transition?.available ?? available;
    },
    blocked: (d) => {
      const need = Math.ceil(t.required + CUTBACK_FREE_END_MARGIN);
      return {
        error: '接缝无法合并，渐变段无法跨越',
        detail: `渐变段至少要 ${fmt(t.required)} m（GB 5768.3 第 7.1.2 条），较宽的路离变宽点 ${fmt(d)} m 处的接缝两侧合不成一段，可用 ${fmt(available)} m。让变宽点前 ${need} m 内的较宽的路不转弯、坡度和设置一致，${alignAdvice(layout.arms, t, available)}`,
      };
    },
    exhausted: () => ({ error: '车道变少的渐变段长度不足', detail: lastProblem ?? `渐变段至少 ${fmt(t.required)} m，较宽的路只够 ${fmt(t.available)} m` }),
  });
}

/**
 * 路口 nodeId 有臂的退让被紧挨着的接缝截断（路段太短）时，沿这条路经过接缝往远处合，直到这条臂放得下
 * （路口退让只落在紧邻的一段里，见 junctionLayout.ts 的 cutbackLimit）。只处理另一端是接缝的臂；返回在 view 上应用的变更集
 * （没有这样的臂、或一开始就放得下时为空）。合不成时返回错误，写明路口需要多少退让、挡住的接缝离路口多远。
 * 合完仍放不下（例如走到另一个路口）不报错，交给规划的完整校验。
 */
export function mergeForJunction(view: NetworkView, nodeId: NodeId, firstId: SegmentId): SeamMergeResult | SeamFailure {
  let acc = emptyChangeset();
  const groups: MergeGroup[] = [];
  let nextId = firstId;
  // 合完仍放不下的臂（走到另一个路口等）不再试，其他臂照常处理
  const skipped = new Set<string>();
  const key = (a: { segmentId: SegmentId; end: string }) => `${a.segmentId}:${a.end}`;
  for (;;) {
    const base = new OverlayView(view, acc);
    const layout = plannedLayout(base, nodeId);
    if (!layout || layout.kind !== 'junction') break;
    const i = layout.cuts.findIndex((c, k) => {
      const a = layout.arms[k]!;
      if (!c.capped || skipped.has(key(a))) return false;
      const far = a.end === 'start' ? a.segment.end : a.segment.start;
      return far !== nodeId && isSeam(base, far) && nodeType(base, far)?.kind === 'continuation';
    });
    if (i < 0) break;
    const arm = layout.arms[i]!;
    const required = layout.cuts[i]!.required;
    const mergedId = nextId;
    const r = mergeAlongRoad(base, nodeId, { segmentId: arm.segmentId, end: arm.end }, nextId, {
      // 只看这条臂：合成的路段 id 是 mergedId，别的臂被截断不算
      fits: (after) => {
        const l = plannedLayout(after, nodeId);
        const k = l ? l.arms.findIndex((x) => x.segmentId === mergedId) : -1;
        return k >= 0 && !l!.cuts[k]!.capped;
      },
      blocked: (d) => ({
        error: '接缝无法合并，路口空间不足',
        detail: `路口需要退让 ${fmt(required)} m，这条路离路口 ${fmt(d)} m 处的接缝两侧合不成一段（转弯、坡度变化或路段设置不同），路口放不下。让路口前 ${Math.ceil(required + CUTBACK_FREE_END_MARGIN)} m 内的路不转弯、坡度和设置一致`,
      }),
      exhausted: () => ({ error: '' }),
    });
    if ('error' in r) {
      if (r.error) return r;
      skipped.add(key(arm));
      continue;
    }
    if (isEmptyChangeset(r.changeset)) {
      skipped.add(key(arm));
      continue;
    }
    acc = combineChangesets(acc, r.changeset);
    groups.push(...r.groups);
    nextId = Math.max(nextId, ...r.changeset.segments.added.map((x) => x.id + 1), ...(r.changeset.tempSegments ?? []).map((x) => x + 1));
  }
  return { changeset: acc, groups };
}
