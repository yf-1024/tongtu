import { armMotorLanes, isIntersectionNode } from './laneLinks';
import {
  SIGNAL_ALL_RED_MAX,
  SIGNAL_ALL_RED_MIN,
  SIGNAL_GREEN_MAX,
  SIGNAL_GREEN_MIN,
  SIGNAL_YELLOW_MAX,
  SIGNAL_YELLOW_MIN,
  cycleLength,
  movementKey,
} from './signals';
import type { JunctionControl, NodeId, SegmentId, SignalPlan } from './types';
import type { NetworkView } from './view';

// 路口控制（RoadNode.control）的结构规则（docs/modules/junction-settings.md"校验"）。
// 只查结构、不查几何：引用的路段是不是这个节点的臂、有没有对应方向的机动车道、取值范围、重复。
// validateNetwork 和修改操作共用；要用到流向和冲突的检查在 signalPlanCheck.ts。

/** 节点的 control 违反了哪些结构规则（中文），空数组表示合法。 */
export function junctionSettingsProblems(
  view: NetworkView,
  nodeId: NodeId,
  control: JunctionControl | undefined,
): string[] {
  if (!control) return [];
  const node = view.getNode(nodeId);
  if (!node) return [`节点 ${nodeId} 不存在`];
  const at = `节点 ${nodeId}`;
  if (!isIntersectionNode(view, nodeId)) return [`${at} 不是路口（分合流点、分幅点和少于 3 条臂的节点都不是），不能设定路口控制`];
  const arms = new Map(armMotorLanes(view, nodeId).map((a) => [a.segmentId, a]));
  const errors: string[] = [];
  const inbound = (s: SegmentId, what: string) => {
    const a = arms.get(s);
    if (!a) errors.push(`${at}：${what}引用的路段 ${s} 不是这个路口的臂`);
    else if (a.inbound.length === 0) errors.push(`${at}：${what}引用的路段 ${s} 没有驶入路口的机动车道`);
  };
  const outbound = (s: SegmentId, what: string) => {
    const a = arms.get(s);
    if (!a) errors.push(`${at}：${what}引用的路段 ${s} 不是这个路口的臂`);
    else if (a.outbound.length === 0) errors.push(`${at}：${what}引用的路段 ${s} 没有驶离路口的机动车道`);
  };
  const unique = (xs: readonly SegmentId[], what: string) => {
    const seen = new Set<SegmentId>();
    for (const s of xs) {
      if (seen.has(s)) errors.push(`${at}：${what}里进口道 ${s} 出现了两次`);
      seen.add(s);
    }
  };
  if (control?.kind === 'unsignalized') {
    for (const s of control.signs) {
      inbound(s.approach, '让行标志');
      if (s.sign !== 'yield' && s.sign !== 'stop') errors.push(`${at}：让行标志的种类 ${String(s.sign)} 不合法`);
    }
    unique(
      control.signs.map((s) => s.approach),
      '让行标志',
    );
  } else if (control?.kind === 'signal' && control.plan) {
    errors.push(...planStructureProblems(control.plan, at, inbound, outbound, unique));
  }
  return errors;
}

function planStructureProblems(
  plan: SignalPlan,
  at: string,
  inbound: (s: SegmentId, what: string) => void,
  outbound: (s: SegmentId, what: string) => void,
  unique: (xs: readonly SegmentId[], what: string) => void,
): string[] {
  const errors: string[] = [];
  if (plan.phases.length < 2) errors.push(`${at}：信号配时至少要 2 个相位`);
  plan.phases.forEach((p, i) => {
    const name = `第 ${i + 1} 个相位`;
    const seen = new Set<string>();
    for (const m of p.movements) {
      inbound(m.from, name);
      outbound(m.to, name);
      if (m.from === m.to) errors.push(`${at}：${name}里有掉头（掉头跟随左转或直行的灯，不放进相位）`);
      const key = movementKey(m);
      if (seen.has(key)) errors.push(`${at}：${name}里流向 ${key} 重复`);
      seen.add(key);
    }
    if (!(p.green >= SIGNAL_GREEN_MIN && p.green <= SIGNAL_GREEN_MAX)) {
      errors.push(`${at}：${name}的绿灯 ${p.green} s 不在 ${SIGNAL_GREEN_MIN}–${SIGNAL_GREEN_MAX} s 之间`);
    }
    if (p.minGreen !== undefined && !(p.minGreen >= SIGNAL_GREEN_MIN && p.minGreen <= p.green)) {
      errors.push(`${at}：${name}的最短绿灯 ${p.minGreen} s 不在 ${SIGNAL_GREEN_MIN} s 到绿灯时长之间`);
    }
  });
  if (plan.yellow !== undefined && !(plan.yellow >= SIGNAL_YELLOW_MIN && plan.yellow <= SIGNAL_YELLOW_MAX)) {
    errors.push(`${at}：黄灯 ${plan.yellow} s 不在 ${SIGNAL_YELLOW_MIN}–${SIGNAL_YELLOW_MAX} s 之间`);
  }
  if (plan.allRed !== undefined && !(plan.allRed >= SIGNAL_ALL_RED_MIN && plan.allRed <= SIGNAL_ALL_RED_MAX)) {
    errors.push(`${at}：全红 ${plan.allRed} s 不在 ${SIGNAL_ALL_RED_MIN}–${SIGNAL_ALL_RED_MAX} s 之间`);
  }
  const cycle = cycleLength(plan);
  if (!(plan.offset >= 0 && plan.offset < cycle)) errors.push(`${at}：相位差 ${plan.offset} s 不在 0 到周期 ${cycle} s 之间`);
  for (const s of plan.controlledRight ?? []) inbound(s, '右转受灯控');
  for (const s of plan.waitingZones ?? []) inbound(s, '左转待转区');
  for (const s of plan.straightWaitingZones ?? []) inbound(s, '直行待行区');
  unique(plan.controlledRight ?? [], '右转受灯控');
  unique(plan.waitingZones ?? [], '左转待转区');
  unique(plan.straightWaitingZones ?? [], '直行待行区');
  return errors;
}
