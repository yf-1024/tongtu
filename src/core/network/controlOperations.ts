import { type Changeset, cloneNode, emptyChangeset, sameNode } from '../commands/Changeset';
import { crosswalksAt } from '../geometry/crosswalkFlow';
import { buildJunctionGeometry } from '../geometry/junction';
import { signalPlanProblems } from '../geometry/signalPlanCheck';
import type { EffectiveControl, JunctionGeometry, StraightZoneIssue } from '../geometry/types';
import { junctionSettingsProblems } from './controlRules';
import { armMotorLanes } from './laneLinks';
import type { RoadNetwork } from './RoadNetwork';
import { cloneControl } from './signals';
import type { ApproachSign, ApproachSignKind, JunctionControl, NodeId, PedestrianLevel, RoadNode, SegmentId, SignalPlan } from './types';
import { type NetworkView, OverlayView } from './view';

// 路口控制的修改操作（docs/modules/junction-settings.md"修改操作"）：信号灯 / 无信号、配时方案、让行标志。
// 和 operations.ts 一样是纯规划函数：读取路网，返回变更集或中文错误，由撤销栈执行。

export type ControlEditResult =
  | {
      readonly ok: true;
      /** 没有任何变化时是空变更集（UndoStack.execute 不会入栈）。 */
      readonly changeset: Changeset;
      readonly warnings: string[];
      /** 警告的悬停说明，按警告文字索引；没有时缺省。 */
      readonly warningDetails?: Readonly<Record<string, string>>;
    }
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[] };

const fail = (...errors: string[]): ControlEditResult => ({ ok: false, errors, warnings: [] });

/** 只改一个节点的变更集；edit 就地修改节点的副本。 */
export function nodeEdit(net: NetworkView, nodeId: NodeId, edit: (after: RoadNode) => void): ControlEditResult {
  const before = cloneNode(net.getNode(nodeId)! as RoadNode);
  const after = cloneNode(before);
  edit(after);
  if (sameNode(before, after)) return { ok: true, changeset: emptyChangeset(), warnings: [] };
  return {
    ok: true,
    warnings: [],
    changeset: {
      nodes: { added: [], removed: [], modified: [{ before, after }] },
      segments: { added: [], removed: [], modified: [] },
    },
  };
}

function nodeChange(net: NetworkView, nodeId: NodeId, control: JunctionControl | undefined): ControlEditResult {
  return nodeEdit(net, nodeId, (after) => {
    if (control) after.control = cloneControl(control);
    else delete after.control;
  });
}

/** 路口的几何；节点不存在或不是路口（isIntersection）时给出原因。 */
function junctionOf(net: NetworkView, nodeId: NodeId): JunctionGeometry | string {
  const node = net.getNode(nodeId);
  if (!node) return `这个路口不存在`;
  const j = buildJunctionGeometry(net, nodeId);
  if (!j || j.control === null) return `这里不是路口，不能设路口控制`;
  return j;
}

/** 让行标志按进口道排序，同一组标志只有一种存法。 */
function sortedSigns(signs: readonly ApproachSign[]): ApproachSign[] {
  return [...signs].sort((a, b) => a.approach - b.approach).map((s) => ({ approach: s.approach, sign: s.sign }));
}

function sameSigns(a: readonly ApproachSign[], b: readonly ApproachSign[]): boolean {
  return a.length === b.length && a.every((s, i) => s.approach === b[i]!.approach && s.sign === b[i]!.sign);
}

/**
 * 设定路口的控制方式；null 恢复自动（按道路等级决定）。
 * 信号灯方案要满足 signalPlanProblems 的全部规则：每个受灯控的流向至少在一个相位里亮绿灯，
 * 同一相位里有冲突的流向只能来自相对的臂，待转区、受灯控右转的条件。
 */
export function planSetJunctionControl(net: NetworkView, nodeId: NodeId, control: JunctionControl | null): ControlEditResult {
  const j = junctionOf(net, nodeId);
  if (typeof j === 'string') return fail(j);
  if (control === null) return nodeChange(net, nodeId, undefined);
  const structure = junctionSettingsProblems(net, nodeId, control);
  if (structure.length) return fail(...structure);
  if (control.kind === 'signal' && control.plan) {
    const problems = signalPlanProblems(j, control.plan);
    if (problems.length) return fail(...problems);
  }
  return nodeChange(net, nodeId, control.kind === 'unsignalized' ? { kind: 'unsignalized', signs: sortedSigns(control.signs) } : control);
}

/**
 * 设定或去掉（sign 为 null）无信号路口一个进口道的让行标志，其他进口的标志不变。
 * 以生效的控制方式为基础：节点还是自动方式时，按道路等级默认的标志（支路接次干路以上时支路停车让行）也保留，
 * 改动后节点变成玩家设定的无信号控制；生效的标志没有变化时不改节点（仍是自动方式）。生效的控制方式是信号灯时拒绝。
 */
export function planSetApproachSign(
  net: RoadNetwork,
  nodeId: NodeId,
  approach: SegmentId,
  sign: ApproachSignKind | null,
): ControlEditResult {
  const j = junctionOf(net, nodeId);
  if (typeof j === 'string') return fail(j);
  const arm = armMotorLanes(net, nodeId).find((a) => a.segmentId === approach);
  if (!arm || arm.inbound.length === 0) return fail(`这个方向没有驶入路口的车道`);
  const effective = j.control!;
  if (effective.kind === 'signal') return fail('信号灯路口不能设让行标志，先把路口改成让行或无控制');
  const before = sortedSigns(effective.signs);
  const signs = before.filter((s) => s.approach !== approach);
  if (sign !== null) signs.push({ approach, sign });
  const after = sortedSigns(signs);
  if (effective.auto && sameSigns(before, after)) return { ok: true, changeset: emptyChangeset(), warnings: [] };
  const control: JunctionControl = { kind: 'unsignalized', signs: after };
  const structure = junctionSettingsProblems(net, nodeId, control);
  if (structure.length) return fail(...structure);
  return nodeChange(net, nodeId, control);
}

/**
 * 设路口的行人过街档位（docs/design/junctions.md"行人过街流量"）。"中"存成没有值。
 * 只能设在画了人行横道的路口上。
 */
export function planSetPedestrianLevel(net: RoadNetwork, nodeId: NodeId, level: PedestrianLevel): ControlEditResult {
  const j = junctionOf(net, nodeId);
  if (typeof j === 'string') return fail(j);
  if (crosswalksAt(net, nodeId).length === 0) return fail('这个路口没有人行横道');
  return nodeEdit(net, nodeId, (after) => {
    if (level === 'medium') delete after.pedestrianLevel;
    else after.pedestrianLevel = level;
  });
}

/**
 * 进口道 approach 还没设直行待行区时，按方案 plan 设上后放不出来的原因；放得出来时为 null。
 * 用改了方案的视图重算这个路口的几何，与真正设上时走同一段计算（laneRules.ts）。
 */
export function straightZoneIssueIfSet(view: NetworkView, nodeId: NodeId, plan: SignalPlan, approach: SegmentId): StraightZoneIssue | null {
  const before = view.getNode(nodeId)! as RoadNode;
  const after = cloneNode(before);
  after.control = { kind: 'signal', plan: { ...plan, straightWaitingZones: [...(plan.straightWaitingZones ?? []), approach] } };
  const overlay = new OverlayView(view, { nodes: { added: [], removed: [], modified: [{ before, after }] }, segments: { added: [], removed: [], modified: [] } });
  return buildJunctionGeometry(overlay, nodeId)!.straightZoneIssues?.find((x) => x.approach === approach)?.issue ?? null;
}

/**
 * 把当前生效的控制原样存成玩家的设定：自动配时的方案、自动无信号路口的默认标志都带上。
 * ?signals=off 只改画面和模拟是否启用自动装的灯，这里仍按 core 里生效的控制写，不写成"无信号"。
 */
export function keepControl(control: EffectiveControl): JunctionControl {
  return control.kind === 'signal' ? { kind: 'signal', plan: control.plan } : { kind: 'unsignalized', signs: control.signs };
}
