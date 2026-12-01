import type { Changeset } from '../commands/Changeset';
import { buildJunctionGeometry } from '../geometry/junction';
import { autoGreen, defaultApproachSigns } from '../geometry/junctionControl';
import { isControlledMovement, reconcilePlan } from '../geometry/signalPlanCheck';
import type { ArmChange } from './controlLinkage';
import { defaultView, motorConnections, normalize, toLink } from './laneOperations';
import { armMotorLanes, isIntersectionNode } from './laneLinks';
import { clonePlan, movementKey } from './signals';
import type { ApproachSign, LaneLink, NodeId, RoadNode, SegmentId, SignalPhase, SignalPlan } from './types';
import { type NetworkView, OverlayView } from './view';

// 路口接上或拆掉一条路后，玩家已有的设定哪些还有效、哪些补默认（docs/modules/junction-settings.md"路网修改时的联动"）。
// carryJunctionSettings(…, keepOnArmChange = true) 先把设定改指新路段，这里再按新路网整理。

/**
 * changeset 里臂变了的节点（changes 按节点 id 给出臂的变化）：就地整理 after 上的车道连接和控制方式，返回要提示的文字。
 * base 是修改前的路网。节点不再是路口时车道连接和控制方式清掉。
 */
export function completeArmChanges(base: NetworkView, changeset: Changeset, changes: ReadonlyMap<NodeId, ArmChange>): string[] {
  const view = new OverlayView(base, changeset);
  const warnings: string[] = [];
  for (const m of changeset.nodes.modified) {
    const change = changes.get(m.after.id);
    if (!change || (change.added.length === 0 && change.removed.length === 0)) continue;
    completeNode(view, m.after, change, warnings);
  }
  return warnings;
}

function completeNode(view: NetworkView, after: RoadNode, change: ArmChange, warnings: string[]): void {
  const nid = after.id;
  if (!isIntersectionNode(view, nid)) {
    delete after.laneLinks;
    delete after.control;
    return;
  }
  const added = new Set(change.added);
  if (after.laneLinks) {
    const arms = new Map(armMotorLanes(view, nid).map((a) => [a.segmentId, a]));
    const valid = (l: LaneLink) =>
      !!arms.get(l.from.segment)?.inbound.includes(l.from.laneIndex) && !!arms.get(l.to.segment)?.outbound.includes(l.to.laneIndex);
    const kept = after.laneLinks.filter(valid);
    const total = after.laneLinks.length;
    const defaults = motorConnections(defaultView(view, nid), nid).map(toLink);
    const links = [...kept, ...defaults.filter((l) => added.has(l.from.segment) || added.has(l.to.segment))];
    // 连接被去掉后没有连接的驶入车道用默认连接
    const linked = new Set(links.map((l) => `${l.from.segment}:${l.from.laneIndex}`));
    for (const l of defaults) if (!linked.has(`${l.from.segment}:${l.from.laneIndex}`)) links.push(l);
    const result = normalize(view, nid, links);
    if (result) after.laneLinks = result;
    else delete after.laneLinks;
    if (change.removed.length > 0 && kept.length < total) warnings.push('路口的车道连接已去掉连向被拆路段的部分');
  }
  completeControl(view, after, added, warnings);
}

function completeControl(view: NetworkView, after: RoadNode, added: ReadonlySet<SegmentId>, warnings: string[]): void {
  const control = after.control;
  if (!control) return;
  const arms = new Set(after.segments);
  if (control.kind === 'unsignalized') {
    const signs: ApproachSign[] = control.signs.filter((s) => arms.has(s.approach));
    // 新接的支路按道路等级补默认的让行标志（没有标志的进口道按主路处理）
    const j = added.size > 0 ? buildJunctionGeometry(view, after.id) : null;
    if (j) {
      const classOf = (s: SegmentId) => {
        const seg = view.getSegment(s);
        return seg && view.getCrossSection(seg.crossSectionId)?.roadClass;
      };
      const approachesIn = armMotorLanes(view, after.id).filter((a) => a.inbound.length > 0).map((a) => a.segmentId);
      const have = new Set(signs.map((x) => x.approach));
      for (const sign of defaultApproachSigns(j.arms, approachesIn, classOf)) {
        if (added.has(sign.approach) && !have.has(sign.approach)) signs.push(sign);
      }
    }
    if (signs.length === control.signs.length && signs.every((x, i) => x === control.signs[i])) return;
    if (signs.length > 0) after.control = { kind: 'unsignalized', signs: signs.sort((a, b) => a.approach - b.approach) };
    else delete after.control;
    return;
  }
  if (!control.plan) return;
  const j = buildJunctionGeometry(view, after.id);
  if (!j || j.control === null) {
    after.control = { kind: 'signal' };
    return;
  }
  const old = control.plan;
  const plan = clonePlan(old);
  const phases: SignalPhase[] = [];
  plan.phases.forEach((p, i) => {
    const movements = p.movements.filter((m) => arms.has(m.from) && arms.has(m.to));
    // 原来就没有流向的相位是行人专用相位，保留
    if (movements.length === 0 && old.phases[i]!.movements.length > 0) return;
    phases.push({ ...p, movements });
  });
  const controlledRight = (plan.controlledRight ?? []).filter((s) => arms.has(s));
  const right = new Set(controlledRight);
  // 新臂的流向另加一个相位；从旧臂驶向新臂的流向由 reconcilePlan 放进该进口道直行所在的相位
  const lit = new Set(phases.flatMap((p) => p.movements.map(movementKey)));
  const fresh = j.movements.filter((m) => added.has(m.from) && isControlledMovement(m, right) && !lit.has(movementKey(m))).map((m) => ({ from: m.from, to: m.to }));
  if (fresh.length > 0) phases.push({ movements: fresh, green: autoGreen(fresh, j) });
  const waiting = (plan.waitingZones ?? []).filter((s) => arms.has(s));
  const straightWaiting = (plan.straightWaitingZones ?? []).filter((s) => arms.has(s));
  const next = {
    ...plan,
    phases,
    ...(controlledRight.length > 0 ? { controlledRight } : {}),
  } as { -readonly [K in keyof SignalPlan]: SignalPlan[K] };
  if (controlledRight.length === 0) delete next.controlledRight;
  if (waiting.length > 0) next.waitingZones = waiting;
  else delete next.waitingZones;
  if (straightWaiting.length > 0) next.straightWaitingZones = straightWaiting;
  else delete next.straightWaitingZones;
  const result = reconcilePlan(j, next);
  if (!result) {
    after.control = { kind: 'signal' };
    return;
  }
  after.control = { kind: 'signal', plan: result };
  const count = (p: { controlledRight?: readonly unknown[]; waitingZones?: readonly unknown[]; straightWaitingZones?: readonly unknown[] }) =>
    (p.controlledRight?.length ?? 0) + (p.waitingZones?.length ?? 0) + (p.straightWaitingZones?.length ?? 0);
  if (count(result) < count(old)) warnings.push('路口不再满足条件的右转灯控、待转区或待行区已取消');
  if (fresh.length > 0) warnings.push('路口接上新路，信号配时里加了一个新路的相位');
}
