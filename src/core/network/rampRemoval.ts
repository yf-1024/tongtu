import { type Changeset, cloneNode, cloneSegment, combineChangesets, emptyChangeset } from '../commands/Changeset';
import type { SegmentEnd } from '../geometry/types';
import { type PlanBase, extendBase, toPlanBase } from './planBase';
import { AUX_TAPER_MIN } from './rampConstants';
import { auxTaperAt, dualSplitNode, isShiftedTransition, rampFork, rampJunction, rampProblems } from './rampRules';
import type { RoadNetwork } from './RoadNetwork';
import type { AuxLane, NodeId, RoadNode, RoadSegment, SegmentId } from './types';
import { type NetworkView, OverlayView, type ReadonlyRoadSegment } from './view';
import { type RampKind } from './rampTypes';
import { PlanError } from './rampDraft';
import { auxRuns, walkChain } from './rampChain';
import { laneLengthsOn, laneSeams, mainDraft, siteStage } from './rampStage';

// 拆匝道、拆主线时的修补：匝道脱钩，附加车道跟着去掉或恢复成变速车道。纯规划函数，返回变更集。

/** 拆除时附加车道补渐变的长度：按主线限速查表（摘要表 2.3；父匝道按表 10.4.3，见 laneLengthsOn），不超过路段长度。 */
function taperFor(view: NetworkView, seg: ReadonlyRoadSegment, kind: RampKind, length: number): number {
  const t = laneLengthsOn(view, seg, kind, 0, seg.auxLanes?.length === 2 ? 2 : 1).taper;
  return Math.min(t, length);
}

export type RampRemovalFix = { readonly ok: true; readonly changeset: Changeset; readonly seams: NodeId[] } | { readonly ok: false; readonly error: string };

/**
 * 删路之后匝道和附加车道的善后（planRemoveSegment 调用）。removal 是删路本身的变更集（在 net 上应用）。
 * - 分合流节点、分幅点、匝道分岔节点少了臂：还挂在上面、带偏移的路段脱钩，在原偏移端点处新建断头节点、清掉偏移，曲线不变。
 * - 附加车道一端失去匝道：另一端还接着匝道时恢复成那个匝道自己的变速车道（拆贯通辅助车道一端的出口，变回上游入口
 *   的加速车道；放不下时在开口一端补渐变），否则整段去掉。
 * 返回叠加在 removal 之后的变更集，以及应当尝试合掉的接缝（去掉附加车道的那段路的节点）。
 */
export function rampRemovalFix(net: RoadNetwork | PlanBase, removal: Changeset): RampRemovalFix {
  const after = new OverlayView(net, removal);
  const ends = new Set<NodeId>();
  for (const s of removal.segments.removed) {
    ends.add(s.start);
    ends.add(s.end);
  }
  let nextNode = net.peekNextNodeId();
  for (const n of removal.nodes.added) nextNode = Math.max(nextNode, n.id + 1);

  // ---- 脱钩 ----
  const nodeAdded: RoadNode[] = [];
  const nodeRemoved: RoadNode[] = [];
  const nodeModified: { before: RoadNode; after: RoadNode }[] = [];
  const segModified: { before: RoadSegment; after: RoadSegment }[] = [];
  const affected = new Set<NodeId>(ends);
  for (const nid of [...ends].sort((a, b) => a - b)) {
    // 边缘对齐的变宽点（较窄一条带偏移）少了较宽的一条时，较窄一条同样脱钩成断头、清掉偏移
    const wasRamp = rampJunction(net, nid) !== null || dualSplitNode(net, nid) !== null || rampFork(net, nid) !== null || isShiftedTransition(net, nid);
    const node = after.getNode(nid);
    // 少了任何一条臂就不再是原来的分合流节点、分幅点（分幅点的各幅车道要合起来正好是主干的车道）：带偏移的都脱钩
    if (!wasRamp || !node || node.segments.length === net.getNode(nid)!.segments.length) continue;
    const before = cloneNode(node as RoadNode);
    const keep: SegmentId[] = [];
    for (const sid of node.segments) {
      const seg = after.getSegment(sid)!;
      const end: SegmentEnd | null = seg.start === nid && seg.startShift !== undefined ? 'start' : seg.end === nid && seg.endShift !== undefined ? 'end' : null;
      if (!end) {
        keep.push(sid);
        continue;
      }
      const bez = after.getCurve(sid)!.bezier;
      const p = end === 'start' ? bez.p0 : bez.p3;
      const id = nextNode++;
      nodeAdded.push({ id, position: { x: p.x, y: p.y }, elevation: node.elevation, segments: [sid] });
      // 脱钩的较窄一条可能带着满宽到变宽点的附加车道（主线车道数增减），下面要按断头重新处理
      affected.add(id);
      const s2 = cloneSegment(seg as RoadSegment);
      if (end === 'start') {
        s2.start = id;
        delete s2.startShift;
      } else {
        s2.end = id;
        delete s2.endShift;
      }
      segModified.push({ before: cloneSegment(seg as RoadSegment), after: s2 });
    }
    if (keep.length === node.segments.length) continue;
    if (keep.length === 0) nodeRemoved.push(before);
    else nodeModified.push({ before, after: { ...cloneNode(before), segments: keep } });
  }
  const detach: Changeset = {
    nodes: { added: nodeAdded, removed: nodeRemoved, modified: nodeModified },
    segments: { added: [], removed: [], modified: segModified },
  };
  const v2 = new OverlayView(after, detach);

  // ---- 附加车道 ----
  const candidates = new Set<SegmentId>();
  for (const nid of affected) for (const sid of v2.getNode(nid)?.segments ?? []) if (v2.getSegment(sid)?.auxLanes) candidates.add(sid);
  const auxModified = new Map<SegmentId, { before: RoadSegment; after: RoadSegment }>();
  const seams = new Set<NodeId>();
  const done = new Set<SegmentId>();
  const restores: SegmentId[] = [];
  for (const sid of [...candidates].sort((a, b) => a - b)) {
    if (done.has(sid)) continue;
    const chain = walkChain(v2, sid, Infinity);
    const run = auxRuns(v2, chain).find((r) => chain.pieces.slice(r.first, r.last + 1).some((p) => p.seg.id === sid))!;
    const segs = chain.pieces.slice(run.first, run.last + 1).map((p) => p.seg);
    for (const s of segs) done.add(s.id);
    if (run.startKind !== 'open' && run.endKind !== 'open') continue;
    // 一端还接着匝道：恢复成它自己的变速车道（下面在去掉整段的附加车道之后做）
    if (run.startKind === 'ramp' || run.endKind === 'ramp') {
      restores.push(sid);
      continue;
    }
    // 两端都不接匝道：整段去掉，节点作为接缝合回去
    for (const s of segs) {
      const m = auxModified.get(s.id) ?? { before: cloneSegment(s as RoadSegment), after: cloneSegment(s as RoadSegment) };
      delete m.after.auxLanes;
      auxModified.set(s.id, m);
    }
    seams.add(segs[0]!.start);
    for (const s of segs) seams.add(s.end);
  }
  const auxCs: Changeset = {
    nodes: { added: [], removed: [], modified: [] },
    segments: { added: [], removed: [], modified: [...auxModified.values()].sort((a, b) => a.after.id - b.after.id) },
  };
  let fix = combineChangesets(detach, auxCs);
  for (const sid of restores) {
    const r = restoreSpeedChangeLane(net, removal, fix, sid);
    if (!r.ok) return r;
    fix = combineChangesets(fix, r.changeset);
    for (const n of r.seams) seams.add(n);
  }
  const final = new OverlayView(after, fix);
  const segIds = [
    ...new Set([...fix.segments.added.map((s) => s.id), ...fix.segments.modified.map((m) => m.after.id), ...[...affected].flatMap((n) => final.getNode(n)?.segments ?? [])]),
  ].filter((s) => final.getSegment(s));
  const problems = rampProblems(final, segIds, [...affected].filter((n) => final.getNode(n)));
  if (problems.length) return { ok: false, error: `拆除后匝道或附加车道不合法：${problems[0]}` };
  for (const nid of [...seams]) if (final.getNode(nid)?.segments.length !== 2) seams.delete(nid);
  return { ok: true, changeset: fix, seams: [...seams].sort((a, b) => a - b) };
}

/**
 * 附加车道一端失去匝道、另一端还接着匝道（拆贯通辅助车道一端的匝道，或拆掉中间的主线）：剩下的匝道恢复成自己的变速车道
 * （M5-T15）。去掉整段附加车道，再按修这个匝道时的规则（siteStage、mainDraft，分合流节点已存在）重新放变速车道，
 * 所以结果与只修过这一个匝道时相同；附近还有能贯通的匝道时照样贯通。放不下时（例如主线被拆短了）退回在开口的一端补渐变。
 * 返回叠加在 fix 之后的变更集，以及应当尝试合掉的接缝（原附加车道范围里的节点、新变速车道范围里的节点）。
 */
function restoreSpeedChangeLane(
  net: RoadNetwork | PlanBase,
  removal: Changeset,
  fix: Changeset,
  sid: SegmentId,
): { ok: true; changeset: Changeset; seams: NodeId[] } | { ok: false; error: string } {
  const empty = { ok: true as const, changeset: emptyChangeset(), seams: [] };
  const view = new OverlayView(new OverlayView(net, removal), fix);
  if (!view.getSegment(sid)?.auxLanes) return empty;
  const chain = walkChain(view, sid, Infinity);
  const run = auxRuns(view, chain).find((r) => chain.pieces.slice(r.first, r.last + 1).some((p) => p.seg.id === sid));
  if (!run || (run.startKind === 'open') === (run.endKind === 'open')) return empty;
  const segs = chain.pieces.slice(run.first, run.last + 1).map((p) => p.seg);
  const entry = run.startKind === 'ramp';
  const nodeId = entry ? segs[0]!.start : segs[segs.length - 1]!.end;
  const j = rampJunction(view, nodeId)!;
  const strip: Changeset = {
    nodes: { added: [], removed: [], modified: [] },
    segments: {
      added: [],
      removed: [],
      modified: segs.map((s) => {
        const after = cloneSegment(s as RoadSegment);
        delete after.auxLanes;
        return { before: cloneSegment(s as RoadSegment), after };
      }),
    },
  };
  const runNodes = [segs[0]!.start, ...segs.map((s) => s.end)].filter((n) => n !== nodeId);
  try {
    const base = extendBase(toPlanBase(net), combineChangesets(combineChangesets(removal, fix), strip));
    const nearCs = base.getCrossSection(base.getSegment(j.ramp)!.crossSectionId)!;
    const st = siteStage(base, { kind: entry ? 'entry' : 'exit', segmentId: j.auxSide, s: 0, side: segs[0]!.auxLanes?.[0]?.left ? 'left' : 'right' }, nearCs, [], nodeId);
    const { draft } = mainDraft(base, st);
    const inner = laneSeams(st);
    return { ok: true, changeset: combineChangesets(strip, draft.changeset()), seams: [...new Set([...runNodes, ...inner])] };
  } catch (e) {
    if (!(e instanceof PlanError)) throw e;
  }
  // 放不下：开口的一端补渐变
  const seg = entry ? segs[segs.length - 1]! : segs[0]!;
  const len = view.getCurve(seg.id)!.length;
  const t = taperFor(view, seg, entry ? 'entry' : 'exit', len);
  const lane = seg.auxLanes![0]!;
  const laneCount = seg.auxLanes!.length;
  const other = entry ? auxTaperAt(lane, 'start') : auxTaperAt(lane, 'end');
  if (t < AUX_TAPER_MIN || (other > 0 && t + other > len)) {
    return { ok: false, error: '拆掉以后剩下的附加车道太短，放不下渐变段；请先拆掉另一端的匝道' };
  }
  const after = cloneSegment(seg as RoadSegment);
  after.auxLanes = Array.from({ length: laneCount }, () => (entry ? { ...cloneLane(lane), endTaper: t } : { ...cloneLane(lane), startTaper: t }));
  const patch: Changeset = {
    nodes: { added: [], removed: [], modified: [] },
    segments: { added: [], removed: [], modified: [{ before: cloneSegment(seg as RoadSegment), after }] },
  };
  return { ok: true, changeset: patch, seams: [] };
}

function cloneLane(a: AuxLane): { width: number; startTaper?: number; endTaper?: number; left?: true; part?: number } {
  const o: { width: number; startTaper?: number; endTaper?: number; left?: true; part?: number } = { width: a.width };
  if (a.part !== undefined) o.part = a.part;
  if (a.startTaper !== undefined) o.startTaper = a.startTaper;
  if (a.endTaper !== undefined) o.endTaper = a.endTaper;
  if (a.left) o.left = true;
  return o;
}
