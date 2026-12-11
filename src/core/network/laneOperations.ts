import { distance } from '../math/vec';
import { type Changeset, cloneLaneLinks, combineChangesets, cloneNode, cloneSegment, emptyChangeset, isEmptyChangeset, sameLaneLinks, sameNode, sameSegment } from '../commands/Changeset';
import { buildJunctionGeometry, junctionLaneData } from '../geometry/junction';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { type ArmLanes, type LaneEnd, turnBetween } from '../geometry/laneConnections';
import type { LaneConnection, TurnType } from '../geometry/types';
import { uturnPath } from '../geometry/uturn';
import { controlResetBy, reconcileControl } from './controlLinkage';
import { isMotorUse } from './crossSections';
import { approachLaneAt, armMotorLanes, isIntersectionNode, laneLinkKey, laneLinkProblems, laneLinksResetBy } from './laneLinks';
import type { RoadNetwork } from './RoadNetwork';
import { segmentProfile } from './segmentProfile';
import { approachOf, approachProblems, approachRoadClass, approachRoom, taperRange } from './approachRules';
import { APPROACH_MARGIN, fitTrunk, growTrunk } from './autoCombine';
import { isCombinedSectionId } from './combinedSection';
import { type PlanBase, extendBase, toPlanBase } from './planBase';
import type { SegmentEnd } from '../geometry/types';
import type { ApproachWidening, LaneLink, LaneRef, NodeId, RoadNode, RoadSegment, SegmentId } from './types';
import { segmentTrafficProblems } from './validate';
import type { Degrade } from './degrades';
import { speedOf } from './segmentSpeed';
import { type NetworkView, OverlayView } from './view';

// 车道编辑的修改操作（docs/modules/junction-settings.md"修改操作"）：路口的车道连接、一键禁止左转 / 掉头、路段的交通属性。
// 和 operations.ts 一样是纯规划函数：读取路网，返回变更集或中文错误。

export type LaneEditResult =
  | {
      readonly ok: true;
      /** 没有任何变化时是空变更集（UndoStack.execute 不会入栈）。 */
      readonly changeset: Changeset;
      readonly warnings: string[];
      /** 车道连接被清掉、恢复默认的节点，升序。 */
      readonly laneLinksReset: NodeId[];
      /** 路口控制被清掉或配时恢复自动的节点（controlResetBy），升序。 */
      readonly controlReset: NodeId[];
      /** 照建的简化版缺了什么、为什么（预览标签和建成后圆盘中心显示）；没有降级时没有。 */
      readonly degrades?: readonly Degrade[];
    }
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[]; readonly degrades?: readonly Degrade[] };

const fail = (...errors: string[]): LaneEditResult => ({ ok: false, errors, warnings: [] });

function done(changeset: Changeset): LaneEditResult {
  return { ok: true, changeset, warnings: [], laneLinksReset: laneLinksResetBy(changeset), controlReset: controlResetBy(changeset) };
}

const TURN_NAMES: Readonly<Record<TurnType, string>> = { left: '左转', straight: '直行', right: '右转', uturn: '掉头' };

// ---------- 路口的车道连接 ----------

/**
 * 节点的车道连接改成 links（undefined = 恢复默认）的变更集；没有变化时为空变更集。
 * 同一个变更集里整理已存的配时方案：不再存在的流向去掉，整理不出合法方案时恢复自动配时（reconcileControl）。
 */
function nodeLinksChange(net: NetworkView, nodeId: NodeId, links: LaneLink[] | undefined): Changeset {
  const before = cloneNode(net.getNode(nodeId)! as RoadNode);
  const after = cloneNode(before);
  if (links) after.laneLinks = cloneLaneLinks(links);
  else delete after.laneLinks;
  if (sameNode(before, after)) return emptyChangeset();
  const step = (a: RoadNode): Changeset => ({
    nodes: { added: [], removed: [], modified: [{ before, after: a }] },
    segments: { added: [], removed: [], modified: [] },
  });
  const control = reconcileControl(new OverlayView(net, step(after)), nodeId, after.control);
  if (control) after.control = control;
  else delete after.control;
  return step(after);
}

/**
 * 路口当前的机动车道主连接（含转向）：不含左转的额外落点，它们由规则生成、不存进 laneLinks。
 * 节点没有 laneLinks 时就是默认规则的主连接。
 */
export function motorConnections(view: NetworkView, nodeId: NodeId): LaneConnection[] {
  const j = buildJunctionGeometry(view, nodeId);
  if (!j) return [];
  return j.connections.filter((c) => !c.alternate && isMotorUse(segmentProfile(view, view.getSegment(c.from.segment)!).lanes[c.from.laneIndex]!.use));
}

/** 去掉节点 laneLinks 的视图：用来算默认连接。 */
export function defaultView(net: NetworkView, nodeId: NodeId): NetworkView {
  const before = net.getNode(nodeId)! as RoadNode;
  if (!before.laneLinks) return net;
  const after = cloneNode(before);
  delete after.laneLinks;
  return new OverlayView(net, {
    nodes: { added: [], removed: [], modified: [{ before, after }] },
    segments: { added: [], removed: [], modified: [] },
  });
}

export const toLink = (c: LaneConnection): LaneLink => ({ from: c.from, to: c.to });

/**
 * 存储前整理：按车道排序，保证同一组连接只有一种存法；与默认连接完全相同时存 undefined，
 * 这样默认规则（例如默认掉头的开关）变了，没有实际编辑过的路口跟着变。
 */
export function normalize(net: NetworkView, nodeId: NodeId, links: readonly LaneLink[]): LaneLink[] | undefined {
  const keyed = [...new Map(links.map((l) => [laneLinkKey(l), l])).values()];
  const cmp = (a: LaneLink, b: LaneLink) =>
    a.from.segment - b.from.segment ||
    a.from.laneIndex - b.from.laneIndex ||
    a.to.segment - b.to.segment ||
    a.to.laneIndex - b.to.laneIndex;
  const sorted = cloneLaneLinks(keyed).sort(cmp);
  const defaults = motorConnections(defaultView(net, nodeId), nodeId).map(toLink).sort(cmp);
  return sameLaneLinks(sorted, defaults) ? undefined : sorted;
}

function laneEnd(arm: ArmLanes, list: 'inbound' | 'outbound', laneIndex: number): LaneEnd | undefined {
  return arm[list].find((l) => l.lane.laneIndex === laneIndex && isMotorUse(l.lane.use));
}

/** 设定一个路口的全部车道连接（只含机动车道）。 */
export function planSetLaneLinks(net: RoadNetwork, nodeId: NodeId, links: readonly LaneLink[]): LaneEditResult {
  const problems = laneLinkProblems(net, nodeId, links);
  if (problems.length) return fail(...problems);
  // 十字接入口的横路之间、同一条横路的掉头在编辑器里不能连：横路不能直穿主辅路（docs/modules/side-join.md）
  const layout = computeJunctionLayout(net, nodeId);
  if (layout?.sideJoin && layout.sideJoin.sides.length > 1) {
    const crossSegs = new Set(layout.sideJoin.sides.map((s) => layout.arms[s.cross]!.segmentId));
    for (const l of links) {
      if (!crossSegs.has(l.from.segment) || !crossSegs.has(l.to.segment)) continue;
      return fail(l.from.segment === l.to.segment ? '接入口的横路不能掉头，要掉头先切到平交' : '两条横路之间不能直接相连，横路不能直穿主辅路');
    }
  }
  const data = junctionLaneData(net, nodeId);
  if (!data) return fail(`这里不是路口`);
  for (const l of links) {
    if (l.from.segment !== l.to.segment) continue;
    const i = data.lanes.findIndex((a) => a.arm.segmentId === l.from.segment);
    // 放得下掉头段的臂在掉头段里掉头，否则在路口里
    const zone = data.zones[i];
    const arm = zone ? zone.lanes : data.lanes[i]!;
    const s = laneEnd(arm, 'inbound', l.from.laneIndex)!;
    const d = laneEnd(arm, 'outbound', l.to.laneIndex)!;
    if (!uturnPath(s.point, arm.inDir, d.point, zone ? zone.polygon : data.polygon)) {
      return fail(`这个方向的车道掉头放不下（路口太小）`);
    }
  }
  return done(nodeLinksChange(net, nodeId, normalize(net, nodeId, links)));
}

const sameLane = (a: LaneRef, b: LaneRef) => a.segment === b.segment && a.laneIndex === b.laneIndex;

/** 在路口现在的主连接上加一条 from → to；已经连着时拒绝。 */
export function planAddLaneLink(net: RoadNetwork, nodeId: NodeId, from: LaneRef, to: LaneRef): LaneEditResult {
  if (!net.getNode(nodeId)) return fail(`这个路口不存在`);
  const links = motorConnections(net, nodeId).map(toLink);
  if (links.some((l) => sameLane(l.from, from) && sameLane(l.to, to))) return fail('这两条车道已经连着');
  return planSetLaneLinks(net, nodeId, [...links, { from, to }]);
}

/** 删掉路口一条 from → to 的连接。驶入车道的最后一条连接不能删，否则车开到停止线没有去处。 */
export function planRemoveLaneLink(net: RoadNetwork, nodeId: NodeId, from: LaneRef, to: LaneRef): LaneEditResult {
  if (!net.getNode(nodeId)) return fail(`这个路口不存在`);
  const links = motorConnections(net, nodeId).map(toLink);
  const i = links.findIndex((l) => sameLane(l.from, from) && sameLane(l.to, to));
  if (i < 0) return fail('没有这条连接');
  if (links.filter((l) => sameLane(l.from, from)).length <= 1) return fail('不能删掉这条车道的最后一条连接：车开到停止线会没有去处');
  return planSetLaneLinks(net, nodeId, links.filter((_, k) => k !== i));
}

/** 恢复默认：清掉节点的 laneLinks。 */
export function planResetLaneLinks(net: RoadNetwork, nodeId: NodeId): LaneEditResult {
  if (!net.getNode(nodeId)) return fail(`这个路口不存在`);
  return done(nodeLinksChange(net, nodeId, undefined));
}

/**
 * 一键禁止或恢复某个进口道的左转或掉头。
 * 禁止：去掉这个进口道这个转向的全部连接；某条车道因此没有连接时，接到直行（没有直行就右转）出口里离它最近的车道，
 * 仍然接不上就拒绝。恢复：把默认规则里这个进口道这个转向的连接加回来。
 * 节点还没有 laneLinks 时以当前的默认连接为基础。
 */
export function planSetTurnBan(
  net: RoadNetwork,
  nodeId: NodeId,
  approachSegment: SegmentId,
  turn: 'left' | 'uturn',
  banned: boolean,
): LaneEditResult {
  const node = net.getNode(nodeId);
  if (!node) return fail(`这个路口不存在`);
  if (!isIntersectionNode(net, nodeId)) return fail(`这里不是路口`);
  const approach = armMotorLanes(net, nodeId).find((a) => a.segmentId === approachSegment);
  if (!approach || approach.inbound.length === 0) return fail(`这个方向没有驶入这个路口的机动车道`);
  const name = TURN_NAMES[turn];
  const current = motorConnections(net, nodeId);
  const isTarget = (c: LaneConnection) => c.from.segment === approachSegment && c.turn === turn;

  let links: LaneLink[];
  if (banned) {
    if (!current.some(isTarget)) return done(emptyChangeset());
    links = current.filter((c) => !isTarget(c)).map(toLink);
    const data = junctionLaneData(net, nodeId)!;
    const src = data.lanes.find((a) => a.arm.segmentId === approachSegment)!;
    for (const s of src.inbound) {
      if (!isMotorUse(s.lane.use)) continue;
      const k = s.lane.laneIndex;
      if (links.some((l) => l.from.segment === approachSegment && l.from.laneIndex === k)) continue;
      const to = nearestExit(data.lanes, src, s);
      if (!to) return fail(`这个方向有车道禁止${name}后没有去向（这个进口道没有直行或右转出口）`);
      links.push({ from: { segment: approachSegment, laneIndex: k }, to });
    }
  } else {
    const defaults = motorConnections(defaultView(net, nodeId), nodeId).filter(isTarget);
    links = current.map(toLink);
    const have = new Set(links.map(laneLinkKey));
    for (const c of defaults) if (!have.has(laneLinkKey(c))) links.push(toLink(c));
  }
  const problems = laneLinkProblems(net, nodeId, links);
  if (problems.length) return fail(...problems);
  return done(nodeLinksChange(net, nodeId, normalize(net, nodeId, links)));
}

/** 直行出口（没有就右转出口）里离车道 s 的停止线最近的机动车道。 */
function nearestExit(lanes: readonly ArmLanes[], src: ArmLanes, s: LaneEnd): LaneLink['to'] | null {
  for (const want of ['straight', 'right'] as const) {
    let best: { segment: SegmentId; laneIndex: number; dist: number } | null = null;
    for (const dst of lanes) {
      if (dst === src || turnBetween(src, dst) !== want) continue;
      for (const d of dst.outbound) {
        if (!isMotorUse(d.lane.use)) continue;
        const dist = distance(s.point, d.point);
        if (!best || dist < best.dist) best = { segment: dst.arm.segmentId, laneIndex: d.lane.laneIndex, dist };
      }
    }
    if (best) return { segment: best.segment, laneIndex: best.laneIndex };
  }
  return null;
}

// ---------- 进口道展宽 ----------

/** 设定进口道展宽的结果：组合路段被加长或缩短后换了 id，segmentId 是改完后设着这个展宽的路段。 */
export type ApproachEditResult = Exclude<LaneEditResult, { readonly ok: true }> | (Extract<LaneEditResult, { readonly ok: true }> & { readonly segmentId: SegmentId });

/**
 * 设定或取消路段 end 一端的进口道展宽（null = 取消）。
 * 这一端的节点有 laneLinks、并且车道变了（增删展宽或换转向，只改长度不算）时：这条臂驶入的连接换成新车道布置下的默认连接，并给出提示；其他臂连到已不存在的出口车道（中线偏移减掉的那条）的连接去掉，
 * 因此没有连接的车道补上它的默认连接。起点一端增删展宽时，终点一端新车道的编号跟着变，终点节点 laneLinks 里的引用一起改。
 * 组合路段另一端是合幅点时，展宽放不下就先把合幅点往外推（autoCombine.ts 的 growTrunk），展宽取消或缩短后多出来的再缩回（fitTrunk）。
 */
export function planApproachWidening(net: RoadNetwork, segmentId: SegmentId, end: SegmentEnd, w: ApproachWidening | null): ApproachEditResult {
  const seg = net.getSegment(segmentId);
  if (!seg) return { ok: false, errors: [`这条路不存在`], warnings: [] };
  const base = toPlanBase(net);
  if (!isCombinedSectionId(seg.crossSectionId)) {
    const r = approachChange(base, segmentId, end, w);
    if (!r.ok) return r;
    return { ...r, segmentId };
  }
  const junction = end === 'start' ? seg.start : seg.end;
  let pre = emptyChangeset();
  let sid = segmentId;
  const room = approachRoom(net, seg, end);
  if (w && w.length + w.taper > room + 1e-6) {
    const grown = growTrunk(base, segmentId, end, w.length + w.taper - room + APPROACH_MARGIN);
    if (grown && !grown.ok) return { ok: false, errors: [`组合路段加长不了：${grown.error}`], warnings: [] };
    if (grown) {
      pre = grown.changeset;
      sid = grown.trunk;
    }
  }
  const view = extendBase(base, pre);
  const trunk = view.getSegment(sid)!;
  const r = approachChange(view, sid, trunk.start === junction ? 'start' : 'end', w);
  if (!r.ok) return r;
  // 展宽没变时不顺带缩短组合路段
  if (isEmptyChangeset(r.changeset)) return { ...r, segmentId: sid };
  let cs = combineChangesets(pre, r.changeset);
  const fit = fitTrunk(extendBase(base, cs), sid);
  if (fit) {
    cs = combineChangesets(cs, fit);
    sid = extendBase(base, cs).getNode(junction)!.segments.find((x) => fit.segments.added.some((a) => a.id === x))!;
  }
  return { ok: true, changeset: cs, warnings: r.warnings, laneLinksReset: laneLinksResetBy(cs), controlReset: controlResetBy(cs), segmentId: sid };
}

/** planApproachWidening 的本体：在 base 上只改这一段的展宽和车道连接。 */
function approachChange(base: PlanBase, segmentId: SegmentId, end: SegmentEnd, w: ApproachWidening | null): LaneEditResult {
  const net = base;
  const seg = net.getSegment(segmentId)!;
  const before = cloneSegment(seg as RoadSegment);
  const after = cloneSegment(before);
  const key = end === 'start' ? 'startApproach' : 'endApproach';
  // 新车道宽度是下穿处按槽宽定的（#290）：重新设展宽时沿用原设置，不因为重算丢了
  const prev = before[key];
  const newLaneWidth = w?.newLaneWidth ?? prev?.newLaneWidth;
  const exitLaneWidth = w?.exitLaneWidth ?? prev?.exitLaneWidth;
  if (w) {
    after[key] = {
      turn: w.turn,
      length: w.length,
      taper: w.taper,
      ...(w.method ? { method: w.method } : {}),
      ...(w.lanes !== undefined && w.lanes !== 1 ? { lanes: w.lanes } : {}),
      ...(w.exitLanes ? { exitLanes: w.exitLanes } : {}),
      ...(newLaneWidth !== undefined ? { newLaneWidth } : {}),
      ...(exitLaneWidth !== undefined ? { exitLaneWidth } : {}),
    };
  }
  else delete after[key];
  if (sameSegment(before, after)) return done(emptyChangeset());
  if (w) {
    // 按改完的设置验算：新车道宽度从原设置继承下来，只看 w 会按等宽车道误判（#290）
    const problems = approachProblems(net, after, end, after[key]!);
    const [minTaper] = taperRange(approachRoadClass(net, seg, end, w.turn));
    if (w.taper < minTaper) problems.push(`渐变段不能短于 ${minTaper} m`);
    if (problems.length) return fail(...problems);
  }
  let cs: Changeset = { nodes: { added: [], removed: [], modified: [] }, segments: { added: [], removed: [], modified: [{ before, after }] } };
  const view = new OverlayView(net, cs);
  const nodeId = end === 'start' ? seg.start : seg.end;
  const links = net.getNode(nodeId)!.laneLinks;
  // 只改长度、渐变段时车道不变，车道连接不用动；换转向或换做法车道位置变了
  const sameLanes =
    before[key]?.turn === after[key]?.turn &&
    before[key]?.method === after[key]?.method &&
    (before[key]?.lanes ?? 1) === (after[key]?.lanes ?? 1) &&
    (before[key]?.exitLanes ?? 0) === (after[key]?.exitLanes ?? 0);
  const warnings: string[] = [];
  if (links && !sameLanes) {
    cs = combineChangesets(cs, nodeLinksChange(view, nodeId, armLinksAfterWidening(view, nodeId, segmentId, links)));
    warnings.push('这个进口的车道连接已按新的车道恢复默认');
  }
  // 起点一端加出来的条数变了，终点一端加出来的车道编号跟着变
  const oldLanes = approachLaneAt(net, seg, seg.end);
  const newLanes = approachLaneAt(view, after, seg.end);
  const farLinks = net.getNode(seg.end)!.laneLinks;
  if (end === 'start' && farLinks && seg.end !== seg.start && oldLanes.some((l, i) => l !== newLanes[i])) {
    const ref = (r: LaneLink['from']) => {
      const k = r.segment === segmentId ? oldLanes.indexOf(r.laneIndex) : -1;
      return k < 0 ? r : { segment: segmentId, laneIndex: newLanes[k]! };
    };
    cs = combineChangesets(cs, nodeLinksChange(view, seg.end, farLinks.map((l) => ({ from: ref(l.from), to: ref(l.to) }))));
  }
  return { ...done(cs), warnings };
}

/** 只删这一段一端的进口道展宽，车道连接的改动照 planApproachWidening（含远端车道编号）：路口切到仅辅路时用。 */
export function planRemoveApproach(base: PlanBase, segmentId: SegmentId, end: SegmentEnd): LaneEditResult {
  return approachChange(base, segmentId, end, null);
}

/** 进口道展宽变了以后（view 是变化后的路网）节点的车道连接：见 planApproachWidening。 */
function armLinksAfterWidening(view: NetworkView, nodeId: NodeId, segmentId: SegmentId, links: readonly LaneLink[]): LaneLink[] | undefined {
  const arms = new Map(armMotorLanes(view, nodeId).map((a) => [a.segmentId, a]));
  const defaults = motorConnections(defaultView(view, nodeId), nodeId).map(toLink);
  const kept = links.filter((l) => l.from.segment !== segmentId && arms.get(l.to.segment)?.outbound.includes(l.to.laneIndex));
  const out = [...kept, ...defaults.filter((l) => l.from.segment === segmentId)];
  const linked = new Set(out.map((l) => `${l.from.segment}:${l.from.laneIndex}`));
  for (const l of defaults) if (!linked.has(`${l.from.segment}:${l.from.laneIndex}`)) out.push(l);
  return normalize(view, nodeId, out);
}

// ---------- 路段的交通属性 ----------

/** 路段交通属性的修改：不给的键不变，null 清除（恢复默认）。 */
export interface SegmentTrafficPatch {
  readonly speedLimitKmh?: number | null;
  readonly approachSolidLength?: number | null;
  readonly noLaneChange?: boolean | null;
  readonly otherSpeedLimitKmh?: number | null;
  /** 限行车型掩码；0 与 null 都表示不限。 */
  readonly bannedVehicleTypes?: number | null;
}

export function planSetSegmentTraffic(net: RoadNetwork, segmentId: SegmentId, patch: SegmentTrafficPatch): LaneEditResult {
  const seg = net.getSegment(segmentId);
  if (!seg) return fail(`这条路不存在`);
  const before = cloneSegment(seg as RoadSegment);
  const after = cloneSegment(before);
  if (patch.speedLimitKmh === null) delete after.speedLimitKmh;
  else if (patch.speedLimitKmh !== undefined) after.speedLimitKmh = patch.speedLimitKmh;
  // 整段限速覆盖各幅限速：两者并存时以哪个为准会让面板显示和实际不一致
  if (patch.speedLimitKmh !== undefined) delete after.partSpeedsKmh;
  if (patch.approachSolidLength === null) delete after.approachSolidLength;
  else if (patch.approachSolidLength !== undefined) after.approachSolidLength = patch.approachSolidLength;
  // false 与没有值含义相同，只存 true，同一状态只有一种存法
  if (patch.noLaneChange === null || patch.noLaneChange === false) delete after.noLaneChange;
  else if (patch.noLaneChange === true) after.noLaneChange = true;
  // 整段设定覆盖组合路段的分幅设定
  if (patch.noLaneChange !== undefined) delete after.partNoLaneChange;
  if (patch.otherSpeedLimitKmh === null) delete after.otherSpeedLimitKmh;
  else if (patch.otherSpeedLimitKmh !== undefined) after.otherSpeedLimitKmh = patch.otherSpeedLimitKmh;
  // 不低于路段限速的分车型限速不起作用，清掉，免得以后路段限速调高时它悄悄生效
  if (after.otherSpeedLimitKmh !== undefined && after.otherSpeedLimitKmh >= speedOf(net, after)) delete after.otherSpeedLimitKmh;
  if (patch.bannedVehicleTypes === null || patch.bannedVehicleTypes === 0) delete after.bannedVehicleTypes;
  else if (patch.bannedVehicleTypes !== undefined) after.bannedVehicleTypes = patch.bannedVehicleTypes;
  if (patch.bannedVehicleTypes !== undefined) delete after.partBannedVehicleTypes;
  const problems = segmentTrafficProblems(after);
  if (problems.length) return fail(...problems);
  if (sameSegment(before, after)) return done(emptyChangeset());
  const changeset: Changeset = {
    nodes: { added: [], removed: [], modified: [] },
    segments: { added: [], removed: [], modified: [{ before, after }] },
  };
  // 限速改了侧向净宽、槽宽跟着变，全路网的展宽都可能放不下（主幅改限速会动到别的路段的下穿槽，#290）：
  // 先拦下来，免得存档校验不过
  if (patch.speedLimitKmh !== undefined) {
    const problem = wideningProblems(net, new OverlayView(net, changeset), '改限速后一条路的进口道展宽放不下：');
    if (problem) return fail(problem);
  }
  return done(changeset);
}

/**
 * 按 view 上的限速，全路网的进口道展宽（下穿槽、渐变段）是否都还放得下；放不下时返回 why 加第一条说明。
 * 改单条路段限速和改各等级默认限速共用，免得存档校验不过。
 */
export function wideningProblems(net: RoadNetwork, view: NetworkView, why: string): string | null {
  for (const sid of net.segmentIds()) {
    const planned = view.getSegment(sid)!;
    for (const end of ['start', 'end'] as const) {
      const w = approachOf(planned, end);
      if (!w) continue;
      const approach = approachProblems(view, planned, end, w);
      if (approach.length > 0) return `${why}${approach[0]}`;
    }
  }
  return null;
}
