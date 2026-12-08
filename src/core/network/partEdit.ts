import { type Changeset, cloneSegment, combineChangesets, sameTrafficFields } from '../commands/Changeset';
import { projectOnPolyline } from '../math/polyline';
import type { Vec2 } from '../math/types';
import { dot, normalize, rightNormal, sub } from '../math/vec';
import { COMBINE_MIN_RUN, combineRun, groupAt, junctionReach, partEnds, trunkEndKind, uncombineRange } from './autoCombine';
import { type SectionEditResult, finishSectionEdit, sameLanes, sectionGroup, setSection } from './changeSection';
import { isOneWay } from './crossSections';
import { canCombine, combinedSectionId, isCombinedSectionId, oppositeShift, parseCombinedSectionId, partOffsets } from './combinedSection';
import { type PlanBase, extendBase, toPlanBase } from './planBase';
import { dualSplitNode } from './rampRules';
import type { RoadNetwork } from './RoadNetwork';
import { findRoadChain } from './roadChain';
import { type PartPiece, partRange } from './mainSideRange';
import { partBansOf, partNoLaneChangeOf, partSpeedsOf, storePartBans, storePartNoLaneChange } from './segmentSpeed';
import { segmentTrafficProblems } from './validate';
import type { NodeId, RoadSegment, SegmentId } from './types';

// 组合路段分幅编辑：改其中一幅的限速、限行、禁止变道、横断面，把一段分开或合成一条（docs/modules/road-planning-combine.md"分幅编辑"）。
// 幅序是组合横断面从左到右（面向组合路段 start → end）。

export type PartEditResult =
  | { readonly ok: true; readonly changeset: Changeset; readonly segmentIds: SegmentId[] }
  | { readonly ok: false; readonly errors: string[] };

const fail = (...errors: string[]): { readonly ok: false; readonly errors: string[] } => ({ ok: false, errors });

/** 一幅上要改的交通属性：限速（km/h）、限行车型掩码、整段禁止变道。 */
export interface PartTrafficPatch {
  readonly speedLimitKmh?: number;
  readonly bannedVehicleTypes?: number;
  readonly noLaneChange?: boolean;
}

/**
 * 把 patch 设到同一幅的各段 pieces（mainSideRange.ts 的 partRange）：组合路段上只改这一幅，
 * 各幅的值都相同时存成整段字段（限速等于各幅预设时不存），不同时存分幅数组；普通路段直接设整段字段，限速等于预设时不存。
 */
export function planSetPartTraffic(network: RoadNetwork | PlanBase, pieces: readonly PartPiece[], patch: PartTrafficPatch): PartEditResult {
  const base = toPlanBase(network);
  const problems = segmentTrafficProblems({
    ...(patch.speedLimitKmh !== undefined ? { speedLimitKmh: patch.speedLimitKmh } : {}),
    ...(patch.bannedVehicleTypes ? { bannedVehicleTypes: patch.bannedVehicleTypes } : {}),
  });
  if (problems.length > 0) return fail(...problems);
  const modified: { before: RoadSegment; after: RoadSegment }[] = [];
  for (const { segmentId, part } of pieces) {
    const before = base.getSegment(segmentId)! as RoadSegment;
    const after = cloneSegment(before);
    if (part === null) {
      const preset = base.getCrossSection(before.crossSectionId)!.speedLimitKmh;
      if (patch.speedLimitKmh !== undefined) {
        if (patch.speedLimitKmh === preset) delete after.speedLimitKmh;
        else after.speedLimitKmh = patch.speedLimitKmh;
      }
      if (patch.bannedVehicleTypes !== undefined) {
        if (patch.bannedVehicleTypes === 0) delete after.bannedVehicleTypes;
        else after.bannedVehicleTypes = patch.bannedVehicleTypes;
      }
      if (patch.noLaneChange !== undefined) {
        if (patch.noLaneChange) after.noLaneChange = true;
        else delete after.noLaneChange;
      }
    } else {
      if (patch.speedLimitKmh !== undefined) {
        const presets = parseCombinedSectionId(before.crossSectionId)!.parts.map((p) => base.getCrossSection(p.crossSectionId)!.speedLimitKmh);
        const speeds = partSpeedsOf(base, before)!;
        speeds[part] = patch.speedLimitKmh;
        delete after.speedLimitKmh;
        delete after.partSpeedsKmh;
        if (!speeds.every((v, i) => v === presets[i])) after.partSpeedsKmh = speeds;
      }
      if (patch.bannedVehicleTypes !== undefined) {
        const bans = partBansOf(before)!;
        bans[part] = patch.bannedVehicleTypes;
        storePartBans(after, bans);
      }
      if (patch.noLaneChange !== undefined) {
        const flags = partNoLaneChangeOf(before)!;
        flags[part] = patch.noLaneChange;
        storePartNoLaneChange(after, flags);
      }
    }
    if (!sameTrafficFields(after, before)) modified.push({ before: cloneSegment(before), after });
  }
  if (modified.length === 0) return fail('没有变化');
  return {
    ok: true,
    changeset: { nodes: { added: [], removed: [], modified: [] }, segments: { added: [], removed: [], modified } },
    segmentIds: modified.map((m) => m.after.id),
  };
}

/** 把组合路段 segmentId 第 part 幅的限速改成 kmh：同一幅在整条路上的各段一起改（partRange）。 */
export function planSetPartSpeed(network: RoadNetwork | PlanBase, req: { readonly segmentId: SegmentId; readonly part: number; readonly kmh: number }): PartEditResult {
  const base = toPlanBase(network);
  const seed = base.getSegment(req.segmentId);
  if (!seed || !isCombinedSectionId(seed.crossSectionId)) return fail('不是组合路段');
  if (req.part < 0 || req.part >= parseCombinedSectionId(seed.crossSectionId)!.parts.length) return fail('没有这一幅');
  const r = planSetPartTraffic(base, partRange(base, req.segmentId, req.part), { speedLimitKmh: req.kmh });
  return r.ok ? r : r.errors[0] === '没有变化' ? fail('已经是这个限速') : r;
}

/**
 * 把选中的路段 ids 里的组合路段拆成各自独立的路（圆盘"分开"）：一端是路口时在路口一侧留下合幅需要的长度（junctionReach），
 * 一端是合幅点或断头时这一端整个拆开。拆开后不足 COMBINE_MIN_RUN 的、一端是别的节点（接缝）的不能分开。
 */
export function planSplitRange(network: RoadNetwork | PlanBase, ids: readonly SegmentId[]): PartEditResult {
  let base = toPlanBase(network);
  const trunks = ids.filter((id) => isCombinedSectionId(base.getSegment(id)!.crossSectionId));
  if (trunks.length === 0) return fail('选中的路没有合在一起的部分');
  let cs: Changeset | null = null;
  for (const trunk of trunks) {
    const k = base.getSegment(trunk)!;
    const L = base.getCurve(trunk)!.length;
    const range: number[] = [];
    for (const end of ['start', 'end'] as const) {
      const kind = trunkEndKind(base, trunk, end === 'start' ? k.start : k.end);
      if (kind === 'other') return fail('这段主辅路中间有接缝，不能分开');
      const keep = kind === 'junction' ? junctionReach(base, trunk, end) : 0;
      range.push(end === 'start' ? keep : L - keep);
    }
    if (range[1]! - range[0]! < COMBINE_MIN_RUN) return fail(`能拆开的部分不到 ${COMBINE_MIN_RUN} m，分不开`);
    const r = uncombineRange(base, trunk, range[0]!, range[1]!);
    if (!r) return fail('这段主辅路分不开');
    cs = cs ? combineChangesets(cs, r) : r;
    base = extendBase(base, r);
  }
  return { ok: true, changeset: cs!, segmentIds: cs!.segments.added.map((s) => s.id) };
}

/**
 * 把选中的路段 ids 里的平行路组合成一条组合路段（圆盘"合成一条"）：取第一段能找到平行路组（groupAt）的普通路段，
 * 在两端的合幅点或断头之间合成，两端是合幅点时和那一侧的组合路段接成一段。
 */
export function planJoinRange(network: RoadNetwork | PlanBase, ids: readonly SegmentId[]): PartEditResult {
  const base = toPlanBase(network);
  let error = '选中的路里没有能合在一起的平行路';
  for (const id of ids) {
    const seg = base.getSegment(id)!;
    if (isCombinedSectionId(seg.crossSectionId)) continue;
    const c = base.getCurve(id)!;
    const run = groupAt(base, id, c.points[Math.floor(c.points.length / 2)]!);
    if (!run) continue;
    const r = combineRun(base, run, -Number.MAX_VALUE, Number.MAX_VALUE, true);
    if (r.ok) return { ok: true, changeset: r.changeset, segmentIds: [r.trunk] };
    error = r.error;
  }
  return fail(error);
}

/** 把端点偏移改成 shift：端点沿切向的右法向移动，控制点跟着平移，切向不变。 */
function reshift(base: PlanBase, after: RoadSegment, end: 'start' | 'end', shift: number): void {
  const bez = base.getCurve(after.id)!.bezier;
  if (end === 'start') {
    const t = normalize(sub(bez.p1, bez.p0));
    const delta = shift - (after.startShift ?? 0);
    const n = rightNormal(t);
    after.c1 = { x: after.c1.x + delta * n.x, y: after.c1.y + delta * n.y };
    after.startShift = shift;
  } else {
    const t = normalize(sub(bez.p3, bez.p2));
    const delta = shift - (after.endShift ?? 0);
    const n = rightNormal(t);
    after.c2 = { x: after.c2.x + delta * n.x, y: after.c2.y + delta * n.y };
    after.endShift = shift;
  }
}

/** 匹配 lateral 对应的幅序；对不上返回 -1。 */
function partIndexAt(offsets: readonly number[], lateral: number): number {
  return offsets.findIndex((o) => Math.abs(o - lateral) < 0.5);
}

/**
 * 把组合路段 segmentId 所在路链上第 part 幅的横断面换成 crossSectionId，同一幅的各段一起换：
 * 组合路段整个路链换新的组合横断面；两端的合幅点上，这一幅接的路链（直到下一个合幅点或路口）换成同一横断面，
 * 各幅的端点偏移按新宽度重新放，控制点平移，节点位置不动；路链另一端又是别的组合路段的合幅点时，那段组合路段同样处理。
 * 只能在同一类别、同样单双向的、能合进组合横断面的道路之间换。
 */
export function planChangePartSection(
  network: RoadNetwork | PlanBase,
  req: { readonly segmentId: SegmentId; readonly part: number; readonly crossSectionId: string },
): SectionEditResult {
  const base = toPlanBase(network);
  const seed = base.getSegment(req.segmentId);
  if (!seed || !isCombinedSectionId(seed.crossSectionId)) return failEdit('不是组合路段');
  const parsed0 = parseCombinedSectionId(seed.crossSectionId)!;
  if (req.part < 0 || req.part >= parsed0.parts.length) return failEdit('没有这一幅');
  const from = base.getCrossSection(parsed0.parts[req.part]!.crossSectionId)!;
  const to = base.getCrossSection(req.crossSectionId);
  if (!to) return failEdit('没有这种道路');
  if (to.id === from.id) return failEdit('已经是这种道路');
  if (!canCombine(to) || sectionGroup(from) !== 'city' || sectionGroup(to) !== 'city' || isOneWay(to) !== isOneWay(from)) {
    return failEdit('只有城市道路的幅能换，且只能换成同样单双向的城市道路');
  }
  const segments = new Map<SegmentId, RoadSegment>();
  const nodes = new Set<NodeId>();
  const edit = (sid: SegmentId): RoadSegment => {
    let s = segments.get(sid);
    if (!s) {
      s = cloneSegment(base.getSegment(sid)! as RoadSegment);
      segments.set(sid, s);
    }
    return s;
  };
  const done = new Set<SegmentId>();
  const partChains = new Set<SegmentId>();
  const queue: { trunk: SegmentId; part: number }[] = [{ trunk: req.segmentId, part: req.part }];
  while (queue.length > 0) {
    const { trunk, part } = queue.shift()!;
    const chain = findRoadChain(base, trunk)!;
    if (done.has(chain.segments[0]!)) continue;
    done.add(chain.segments[0]!);
    const parsed = parseCombinedSectionId(base.getSegment(trunk)!.crossSectionId)!;
    const newParts = parsed.parts.map((p, i) => (i === part ? { ...p, crossSectionId: to.id } : p));
    const newId = combinedSectionId(newParts, parsed.gaps);
    const lookup = (id: string) => base.getCrossSection(id);
    const oldOffsets = partOffsets(lookup, parsed.parts, parsed.gaps);
    const newOffsets = partOffsets(lookup, newParts, parsed.gaps);
    const newPresets = newParts.map((p) => lookup(p.crossSectionId)!.speedLimitKmh);
    for (const sid of chain.segments) {
      // 换了断面的这一幅用新断面的预设限速，其余幅的限速不变；各幅都等于预设时不存
      const speeds = partSpeedsOf(base, base.getSegment(sid)!)!;
      speeds[part] = newPresets[part]!;
      const s = edit(sid);
      s.crossSectionId = newId;
      delete s.speedLimitKmh;
      if (speeds.every((v, i) => v === newPresets[i])) delete s.partSpeedsKmh;
      else s.partSpeedsKmh = speeds;
    }
    for (const nid of chain.nodes) nodes.add(nid);
    const ends = [
      { node: chain.nodes[0]!, seg: chain.segments[0]! },
      { node: chain.nodes[chain.nodes.length - 1]!, seg: chain.segments[chain.segments.length - 1]! },
    ];
    for (const { node, seg } of ends) {
      if (dualSplitNode(base, node)?.trunk !== seg) continue;
      for (const pe of partEnds(base, node, seg) ?? []) {
        const j = partIndexAt(oldOffsets, pe.lateral);
        if (j < 0) return failEdit('合幅点上各幅的位置与组合横断面对不上');
        const sign = parsed.parts[j]!.reversed ? -1 : 1;
        const after = edit(pe.seg.id);
        reshift(base, after, pe.end, sign === 1 ? newOffsets[j]! : oppositeShift(newOffsets[j]!));
        nodes.add(node);
        if (j !== part) continue;
        // 这一幅接的路链一起换横断面，直到另一端
        const partChain = findRoadChain(base, pe.seg.id)!;
        if (partChains.has(partChain.segments[0]!)) continue;
        partChains.add(partChain.segments[0]!);
        for (const sid of partChain.segments) {
          const s = edit(sid);
          if (s.crossSectionId !== from.id) return failEdit('这一幅接的路段横断面与组合路段上的不一致');
          setSection(s, from, to);
        }
        for (const nid of partChain.nodes) nodes.add(nid);
        const far = partChain.nodes[0] === node ? partChain.nodes[partChain.nodes.length - 1]! : partChain.nodes[0]!;
        const farSeg = partChain.nodes[0] === node ? partChain.segments[partChain.segments.length - 1]! : partChain.segments[0]!;
        const split = dualSplitNode(base, far);
        if (split && split.parts.includes(farSeg)) {
          const next = base.getSegment(split.trunk)!;
          const nextParsed = parseCombinedSectionId(next.crossSectionId);
          const lateral = partEnds(base, far, split.trunk)?.find((x) => x.seg.id === farSeg)?.lateral;
          const nextPart = nextParsed && lateral !== undefined ? partIndexAt(partOffsets(lookup, nextParsed.parts, nextParsed.gaps), lateral) : -1;
          if (nextPart < 0) return failEdit('这一幅另一端的组合路段对不上');
          queue.push({ trunk: split.trunk, part: nextPart });
        }
      }
    }
  }
  const lanesChanged = sameLanes(from, to) ? new Set<NodeId>() : new Set(nodes);
  return finishSectionEdit(base, { segments, nodes: [...nodes].sort((a, b) => a - b), lanesChanged });
}

function failEdit(...errors: string[]): SectionEditResult {
  return { ok: false, errors, warnings: [] };
}


/** 点击位置 point 落在组合路段 segmentId 的哪一幅（从左到右的幅序）：取横向位置最近的一幅的中线；不是组合路段返回 null。 */
export function partAt(network: RoadNetwork | PlanBase, segmentId: SegmentId, point: Vec2): number | null {
  const base = toPlanBase(network);
  const seg = base.getSegment(segmentId);
  if (!seg || !isCombinedSectionId(seg.crossSectionId)) return null;
  const parsed = parseCombinedSectionId(seg.crossSectionId)!;
  const curve = base.getCurve(segmentId)!;
  const hit = projectOnPolyline(curve.points, curve.stations, point);
  const a = curve.points[hit.index]!;
  const b = curve.points[hit.index + 1]!;
  const lateral = dot(sub(point, hit.point), rightNormal(normalize(sub(b, a))));
  const offsets = partOffsets((id) => base.getCrossSection(id), parsed.parts, parsed.gaps);
  let best = 0;
  offsets.forEach((o, i) => {
    if (Math.abs(o - lateral) < Math.abs(offsets[best]! - lateral)) best = i;
  });
  return best;
}
