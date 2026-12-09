import { combineChangesets, emptyChangeset } from '../commands/Changeset';
import { sideJoinSwitchOf } from '../geometry/junctionLayout';
import { sideJoinAt } from '../geometry/sideJoin';
import { type MainCrossResult, mainCrossSite, planMainAtGrade, planMainCross } from './mainCross';
import { mainSplitSite, mainUnderpass, throughPair } from './mainCrossSite';
import { hasJunctionSettings, resetJunctionSettings } from './controlLinkage';
import { SIDE_JOIN_CROSSING_WARNING } from './sideJoinRules';
import { planRemoveApproach } from './laneOperations';
import { type ControlEditResult, nodeEdit } from './controlOperations';
import { type PlanBase, SIDE_JOIN_DEFAULT_WARNING, checkPlannedChange, extendBase, toPlanBase } from './planBase';
import type { RoadNetwork } from './RoadNetwork';
import type { NodeId } from './types';

// 主辅路路口的接法切换（docs/modules/side-join.md"界面"）：仅辅路、平交、主路下穿、主路上跨。
// 每次切换是一个变更集；切换后原来的路口设定都按新接法重算，存着会和新接法对不上。

/** 路口圆盘能切换到的接法。'side' 不写进 joinMode，清掉值就是仅辅路。 */
export type JoinKind = 'side' | 'full' | 'under' | 'over';

const LABELS: Readonly<Record<JoinKind, string>> = { side: '仅辅路', full: '平交', under: '主路下穿', over: '主路上跨' };

export const joinKindLabel = (kind: JoinKind): string => LABELS[kind];

const fail = (...errors: string[]): ControlEditResult => ({ ok: false, errors, warnings: [] });

/** 路口 nid 现在的接法；不是主辅路路口（做不了仅辅路、也没有穿过的主辅路）时为 null。 */
export function currentJoinKind(net: RoadNetwork, nodeId: NodeId): JoinKind | null {
  const split = mainSplitSite(net, nodeId);
  if (split) return mainUnderpass(net, split) ? 'under' : 'over';
  const sw = sideJoinSwitchOf(net, nodeId);
  if (sw) return sw.chosen;
  return mainCrossSite(net, nodeId) ? 'full' : null;
}

/** 圆盘里一种接法的显示数据。 */
export interface JoinOption {
  readonly kind: JoinKind;
  /** 是不是路口现在的接法：高亮，点了不变。 */
  readonly current: boolean;
  /** 能不能切过去；当前项为 false。 */
  readonly enabled: boolean;
  /** 不能切时的原因；能切或当前项时为 null。 */
  readonly reason: string | null;
  /** 悬停时显示的这种接法的代价。 */
  readonly cost: string;
}

/** 圆盘中心和接法项的显示数据：当前接法、一句原因、四种接法的状态。 */
export interface JoinInfo {
  readonly current: JoinKind;
  readonly reason: string;
  readonly options: readonly JoinOption[];
}

const COSTS: Readonly<Record<JoinKind, string>> = {
  side: '横路车只能右进右出，要左转或直行得绕行；主路车不受影响',
  full: '主路车要停车等灯，横路车可以左转、直行',
  under: '要挖槽，占地变长；主路车不停车，横路车在地面平交',
  over: '要架桥，占地变长；主路车不停车，横路车在地面平交',
};

const NO_CROSS = '主路没有从这里穿过，不能分开';

function currentReason(kind: JoinKind, sideError: string | null): string {
  if (kind === 'side') return '默认只接辅路，横路右进右出';
  if (kind === 'full') return sideError ?? '玩家选的平交';
  return `主路${kind === 'under' ? '下穿' : '上跨'}，横路在地面平交`;
}

/** 路口 nid 圆盘要显示的接法信息；不是主辅路路口时为 null。 */
export function joinInfoOf(net: RoadNetwork, nodeId: NodeId): JoinInfo | null {
  const current = currentJoinKind(net, nodeId);
  if (!current) return null;
  const sideStep = current === 'side' ? null : planJoin(net, nodeId, current, 'side', false);
  const sideError = sideStep && !sideStep.ok ? sideStep.error : null;
  const crossOk = canCross(net, nodeId, current);
  const options = (['side', 'full', 'under', 'over'] as const).map((kind): JoinOption => {
    const isCurrent = kind === current;
    let reason: string | null = null;
    if (!isCurrent) {
      if (kind === 'side') reason = sideError;
      else if (kind !== 'full' && !crossOk) reason = NO_CROSS;
    }
    return { kind, current: isCurrent, enabled: !isCurrent && reason === null, reason, cost: COSTS[kind] };
  });
  return { current, reason: currentReason(current, sideError), options };
}

/** 能切换过去的接法（不含当前接法）。 */
export function joinTargetsOf(net: RoadNetwork, nodeId: NodeId): JoinKind[] {
  return joinInfoOf(net, nodeId)?.options.filter((o) => o.enabled).map((o) => o.kind) ?? [];
}

/** 现在的主辅路路口能不能做下穿或上跨：已经分开时两种都能切，平交、仅辅路看有没有穿过的主辅路。 */
function canCross(net: RoadNetwork, nodeId: NodeId, current: JoinKind): boolean {
  if (current === 'under' || current === 'over') return true;
  return mainCrossSite(net, nodeId) !== null;
}

/**
 * 切换横路接主辅路的路口到 target。默认接入口没有值；写 joinMode 只会写 'full'。
 * 主路下穿、上跨由路网结构表示，圆盘的一次切换可以包含先回到地面再重新分开，仍是一个变更集。
 */
export function planSetJoinMode(net: RoadNetwork, nodeId: NodeId, target: JoinKind): ControlEditResult {
  const current = currentJoinKind(net, nodeId);
  if (!current) return fail('这个路口不是主辅路路口，不能切换接法');
  // 圆盘在撤销后不刷新，可能点到和当前生效接法相同的一项：什么也不做，别把撤销回来的设定又清掉
  if (current === target) return { ok: true, changeset: emptyChangeset(), warnings: [] };
  const step = planJoin(net, nodeId, current, target);
  if (!step.ok) return fail(step.error);
  return { ok: true, changeset: step.changeset, warnings: step.warnings };
}

function planJoin(net: RoadNetwork, nodeId: NodeId, current: JoinKind, target: JoinKind, validate = true): MainCrossResult {
  const warnings: string[] = [];
  // 回到地面时节点的臂变了，原来按分开路口设的控制、车道连接、人行横道跟着清掉，玩家要收到提示
  const hadSettings = hasJunctionSettings(net.getNode(nodeId)!);
  let base: PlanBase = toPlanBase(net);
  let atGradeCs = emptyChangeset();
  // 先回到地面；下穿、上跨之间切换也经过这一层，合成一个变更集
  if (current === 'under' || current === 'over') {
    const r = planMainAtGrade(base, nodeId);
    if (!r.ok) return { ok: false, error: r.error };
    // 中间态按默认变成仅辅路的提示不适用于玩家显式选择的接法；切回仅辅路时两侧之间过不去的提示照留
    warnings.push(...r.warnings.filter((w) => w !== SIDE_JOIN_DEFAULT_WARNING && (target === 'side' || w !== SIDE_JOIN_CROSSING_WARNING)));
    atGradeCs = r.changeset;
    base = extendBase(base, atGradeCs);
  }
  if (target === 'under' || target === 'over') {
    const r = planMainCross(base, nodeId, target);
    if (!r.ok) return { ok: false, error: r.error };
    return { ok: true, changeset: combineChangesets(atGradeCs, r.changeset), warnings: [...warnings, ...r.warnings] };
  }
  // 平交、仅辅路：改节点、清设定；目标仅辅路时先删两条组合臂在这一端的进口道展宽（车道连接按 planApproachWidening 改）
  let widened = false;
  let widenCs = emptyChangeset();
  if (target === 'side') {
    const pair = throughPair(base, nodeId);
    for (const id of pair ? [pair.inSeg, pair.outSeg] : []) {
      const end = base.getSegment(id)!.end === nodeId ? 'end' : 'start';
      if (base.getSegment(id)![end === 'end' ? 'endApproach' : 'startApproach'] === undefined) continue;
      const r = planRemoveApproach(base, id, end);
      if (!r.ok) return { ok: false, error: r.errors[0]! };
      widenCs = combineChangesets(widenCs, r.changeset);
      base = extendBase(base, r.changeset);
      widened = true;
    }
  }
  let reset = false;
  const node = nodeEdit(base, nodeId, (after) => {
    if (target === 'side') delete after.joinMode;
    else after.joinMode = 'full';
    reset = resetJunctionSettings(after);
  });
  if (!node.ok) return { ok: false, error: node.errors[0]! };
  const all = combineChangesets(atGradeCs, combineChangesets(widenCs, node.changeset));
  if (target === 'side') {
    const view = extendBase(base, node.changeset);
    if (!sideJoinSwitchOf(view, nodeId)) {
      const site = sideJoinAt(view, nodeId);
      return {
        ok: false,
        error: site
          ? '这个路口做不了仅辅路：开口放不下，把两条组合路臂或横路拉长，或者把路口挪开再试'
          : '这个路口做不了仅辅路：横路要是一条普通道路、从一侧接到辅路上、交角不小于 45°，这一侧最外侧要是单向辅路',
      };
    }
  }
  if (validate) {
    // 只看错误：显式切换不需要 checkPlannedChange 按默认变化给的提示（如"路口改为仅辅路"），玩家刚点过
    const errors: string[] = [];
    checkPlannedChange(toPlanBase(net), all, [], errors, []);
    if (errors.length) return { ok: false, error: errors[0]! };
  }
  if (widened) warnings.push('两条组合路臂在这一端的进口道展宽已删除');
  if (reset || ((current === 'under' || current === 'over') && hadSettings)) {
    warnings.push('路口的车道连接、信号与让行、掉头、人行横道设定已恢复默认');
  }
  return { ok: true, changeset: all, warnings };
}
