import type { Changeset } from '../commands/Changeset';
import { buildJunctionGeometry } from '../geometry/junction';
import { reconcilePlan } from '../geometry/signalPlanCheck';
import { approachLaneAt, carryLaneLinks } from './laneLinks';
import { clonePlan } from './signals';
import type { JunctionControl, NodeId, RoadNode, SegmentId } from './types';
import type { NetworkView, ReadonlyRoadNode, ReadonlyRoadSegment } from './view';

/** 切接法时恢复默认的节点设定：接法变了，这些设定会和新接法对不上。返回是否删了值。 */
const JOIN_MODE_RESET_FIELDS = ['laneLinks', 'control', 'uturnMode', 'uturnZoneLength', 'crosswalkEdits'] as const;
/** 节点上有跟接法绑定的玩家设定（切接法时恢复默认的这些）。 */
export function hasJunctionSettings(node: ReadonlyRoadNode): boolean {
  return JOIN_MODE_RESET_FIELDS.some((k) => node[k] !== undefined);
}
export function resetJunctionSettings(node: RoadNode): boolean {
  let reset = false;
  for (const k of JOIN_MODE_RESET_FIELDS) {
    if (node[k] === undefined) continue;
    delete node[k];
    reset = true;
  }
  return reset;
}

// 节点上的玩家设定（车道连接 laneLinks、控制方式 control、掉头开口 uturnOpening、人行横道设定 crosswalkEdits）随路网修改的联动
// （docs/modules/junction-settings.md"路网修改时的联动"）。三者的去留规则相同：臂变了恢复默认，切分、接缝合并时改指新路段。
// 行人档位 pedestrianLevel 不引用路段，跟着节点走，节点少于 3 条臂时清掉。

function renameControl(c: JunctionControl, to: (s: SegmentId) => SegmentId): JunctionControl {
  if (c.kind === 'unsignalized') return { kind: 'unsignalized', signs: c.signs.map((s) => ({ approach: to(s.approach), sign: s.sign })) };
  if (!c.plan) return { kind: 'signal' };
  const plan = clonePlan(c.plan);
  return {
    kind: 'signal',
    plan: {
      ...plan,
      phases: plan.phases.map((ph) => ({ ...ph, movements: ph.movements.map((m) => ({ from: to(m.from), to: to(m.to) })) })),
      ...(plan.controlledRight ? { controlledRight: plan.controlledRight.map(to) } : {}),
      ...(plan.waitingZones ? { waitingZones: plan.waitingZones.map(to) } : {}),
      ...(plan.straightWaitingZones ? { straightWaitingZones: plan.straightWaitingZones.map(to) } : {}),
    },
  };
}

/** 节点的臂在修改后多了、少了哪些路段（renamed 已折算）。 */
export interface ArmChange {
  readonly added: readonly SegmentId[];
  readonly removed: readonly SegmentId[];
}

/**
 * 节点的路段列表变成 after.segments 后，把 before 上的 laneLinks、control、uturnOpening 带到 after 上（就地修改 after），
 * 返回臂的变化。renamed、reversed 的含义见 carryLaneLinks。臂没变时改指新路段。
 * 臂变了：keepOnArmChange 为假时三项全部清掉，恢复默认；为真时只改指新路段，保留所有设定，
 * 调用方随后必须用 armChange.ts 的 completeArmChanges 按新路网筛掉失效的部分、给新臂补默认。
 * 行人档位不引用路段，节点还有 ≥ 3 条臂就保留。
 * segments.base 是修改前的路网，segments.after 按 id 给出修改后的路段（进口道展宽新车道的编号用）。
 */
export function carryJunctionSettings(
  before: ReadonlyRoadNode,
  after: RoadNode,
  renamed: ReadonlyMap<SegmentId, SegmentId>,
  segments: { readonly base: NetworkView; readonly after: (id: SegmentId) => ReadonlyRoadSegment | undefined },
  reversed: ReadonlyMap<SegmentId, number> = new Map(),
  keepOnArmChange = false,
): ArmChange {
  const { base } = segments;
  const to = (s: SegmentId) => renamed.get(s) ?? s;
  const mapped = new Set(before.segments.map(to));
  const now = new Set(after.segments);
  const change: ArmChange = { added: [...now].filter((s) => !mapped.has(s)), removed: [...mapped].filter((s) => !now.has(s)) };
  const armsChanged = change.added.length > 0 || change.removed.length > 0;
  const keep = !armsChanged || keepOnArmChange;
  const laneAt = (seg: ReadonlyRoadSegment | undefined) => (seg ? approachLaneAt(base, seg, before.id) : []);
  const links = carryLaneLinks(
    before,
    after.segments,
    renamed,
    reversed,
    { before: (id) => laneAt(base.getSegment(id)), after: (id) => laneAt(segments.after(id)) },
    keepOnArmChange && armsChanged,
  );
  if (links) after.laneLinks = links;
  else delete after.laneLinks;
  delete after.control;
  delete after.uturnOpening;
  // 路段横道不引用路段：仍是 2 条臂就保留，臂数变了（接上新路、删掉一侧）清掉
  if (before.midCrossing && after.segments.length === 2) after.midCrossing = { control: before.midCrossing.control };
  else delete after.midCrossing;
  // 分段点不引用路段：仍是 2 条臂就保留
  if (before.splitPoint && after.segments.length === 2) after.splitPoint = true;
  else delete after.splitPoint;
  // 进出口按幅序记，不引用路段：仍是 2 条臂就保留
  if (before.sideOpening && after.segments.length === 2) after.sideOpening = { from: before.sideOpening.from, to: before.sideOpening.to };
  else delete after.sideOpening;
  if (before.pedestrianLevel && after.segments.length >= 3) after.pedestrianLevel = before.pedestrianLevel;
  else delete after.pedestrianLevel;
  // 接入口/完整路口的选择不引用路段：臂变了恢复自动（接入口的条件可能不再满足）
  if (before.joinMode && !armsChanged) after.joinMode = before.joinMode;
  else delete after.joinMode;
  // 掉头方式、掉头段长度不引用路段，跟着节点走；人行横道设定引用路段，和车道连接一样臂变了就恢复默认
  delete after.uturnMode;
  delete after.uturnZoneLength;
  if (after.segments.length >= 3) {
    if (before.uturnMode) after.uturnMode = before.uturnMode;
    if (before.uturnZoneLength !== undefined) after.uturnZoneLength = before.uturnZoneLength;
  }
  delete after.crosswalkEdits;
  if (!keep) return change;
  if (before.crosswalkEdits && after.segments.length >= 3) {
    const edits = before.crosswalkEdits
      .map((e) => ({ ...e, segment: to(e.segment) }))
      .filter((e) => now.has(e.segment))
      .sort((a, b) => a.segment - b.segment);
    if (edits.length > 0) after.crosswalkEdits = edits;
  }
  if (before.uturnOpening) {
    // 掉头开口是两条臂的节点：还剩两条臂，且允许掉头的方向还在
    const from = before.uturnOpening.from.map(to).filter((s) => now.has(s)).sort((a, b) => a - b);
    if (after.segments.length === 2 && from.length > 0) after.uturnOpening = { from };
  }
  if (before.control) after.control = renameControl(before.control, to);
  return change;
}

/**
 * 车道连接变了以后（view 已经是变化后的路网）节点的 control：已存的配时方案按 reconcilePlan 整理，
 * 整理不出合法方案时恢复自动配时（control 仍是信号灯，plan 没有值）。其他情况不变。
 */
export function reconcileControl(view: NetworkView, nodeId: NodeId, control: JunctionControl | undefined): JunctionControl | undefined {
  if (control?.kind !== 'signal' || !control.plan) return control;
  const j = buildJunctionGeometry(view, nodeId);
  if (!j || j.control === null) return control;
  const plan = reconcilePlan(j, control.plan);
  return plan ? { kind: 'signal', plan } : { kind: 'signal' };
}

/**
 * 变更集里路口控制被恢复默认的节点，升序：control 被清掉，或者配时方案恢复成自动配时。
 * 界面据此提示"路口的信号配时已恢复默认"（与 laneLinksResetBy 的提示合并成一条）。
 */
export function controlResetBy(cs: Changeset): NodeId[] {
  const planOf = (n: RoadNode) => (n.control?.kind === 'signal' ? n.control.plan : undefined);
  return cs.nodes.modified
    .filter(
      (m) =>
        (m.before.control !== undefined && m.after.control === undefined) ||
        (planOf(m.before) !== undefined && planOf(m.after) === undefined),
    )
    .map((m) => m.after.id)
    .sort((a, b) => a - b);
}
