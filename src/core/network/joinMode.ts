import { bezierPoint } from '../math/bezier';
import { type Changeset, cloneSegment, combineChangesets, emptyChangeset, type Modification } from '../commands/Changeset';
import type { Vec2 } from '../math/types';
import { BELOW_GROUND_EPS } from '../geometry/tunnel';
import { sideJoinSwitchOf } from '../geometry/junctionLayout';
import { sideJoinAt } from '../geometry/sideJoin';
import { mainCrossSite, planMainAtGrade, planMainCross } from './mainCross';
import { mainSplitSite, throughPair } from './mainCrossSite';
import { resetJunctionSettings } from './controlLinkage';
import { type ControlEditResult, nodeEdit } from './controlOperations';
import { type PlanBase, checkPlannedChange, extendBase, toPlanBase } from './planBase';
import type { RoadNetwork } from './RoadNetwork';
import type { NodeId, RoadSegment } from './types';
import { segmentElevationAt } from './view';

// 主辅路路口的接法切换（docs/modules/side-join.md"界面"）：仅辅路、平交、主路下穿、主路上跨。
// 每次切换是一个变更集；切换后原来的路口设定都按新接法重算，存着会和新接法对不上。

/** 路口圆盘能切换到的接法。'side' 不写进 joinMode，清掉值就是仅辅路。 */
export type JoinKind = 'side' | 'full' | 'under' | 'over';

const LABELS: Readonly<Record<JoinKind, string>> = { side: '仅辅路', full: '平交', under: '主路下穿', over: '主路上跨' };

export const joinKindLabel = (kind: JoinKind): string => LABELS[kind];

const fail = (...errors: string[]): ControlEditResult => ({ ok: false, errors, warnings: [] });

/** 路口 nid 现在的接法；不是主辅路路口（做不了仅辅路、也没有穿过的主辅路）时为 null。 */
export function currentJoinKind(net: RoadNetwork, nodeId: NodeId): JoinKind | null {
  const node = net.getNode(nodeId);
  if (!node || node.segments.length < 3) return null;
  if (mainSplitSite(net, nodeId)) return splitKind(net, nodeId);
  const sw = sideJoinSwitchOf(net, nodeId);
  if (sw) return sw.chosen;
  if (mainCrossSite(net, nodeId)) return 'full';
  return null;
}

/** 已经分开的路口是主路下穿还是上跨：主幅各段中点的离地高度。 */
function splitKind(net: RoadNetwork, nodeId: NodeId): 'under' | 'over' {
  const split = mainSplitSite(net, nodeId)!;
  let low = Infinity;
  for (const id of split.mainChain) {
    const seg = net.getSegment(id)!;
    const c = net.getCurve(id)!;
    for (const f of [0.25, 0.5, 0.75]) {
      const p: Vec2 = bezierPoint(c.bezier, f);
      low = Math.min(low, segmentElevationAt(net, seg, c.length * f, c.length) - net.ground.heightAt(p.x, p.y));
    }
  }
  return low < -BELOW_GROUND_EPS ? 'under' : 'over';
}

/** 圆盘显示的接法：不显示当前接法；做不了的也不显示。 */
export function joinTargetsOf(net: RoadNetwork, nodeId: NodeId): JoinKind[] {
  const current = currentJoinKind(net, nodeId);
  if (!current) return [];
  const out: JoinKind[] = [];
  if (current !== 'side' && planJoin(net, nodeId, current, 'side').ok) out.push('side');
  if (current !== 'full') out.push('full');
  if (current !== 'under' && canCross(net, nodeId, current)) out.push('under');
  if (current !== 'over' && canCross(net, nodeId, current)) out.push('over');
  return out;
}

/** 现在的主辅路路口能不能做下穿或上跨：已经分开的照表都显示，平交、仅辅路看有没有穿过的主辅路。 */
function canCross(net: RoadNetwork, nodeId: NodeId, current: JoinKind): boolean {
  if (current === 'under' || current === 'over') return true;
  return mainCrossSite(net, nodeId) !== null;
}

type Step = { readonly ok: true; readonly changeset: Changeset; readonly warnings: string[] } | { readonly ok: false; readonly error: string };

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

function planJoin(net: RoadNetwork, nodeId: NodeId, current: JoinKind, target: JoinKind): Step {
  const warnings: string[] = [];
  let base: PlanBase = toPlanBase(net);
  let first = emptyChangeset();
  // 先回到地面；下穿、上跨之间切换也经过这一层，合成一个变更集
  if (current === 'under' || current === 'over') {
    const r = planMainAtGrade(base, nodeId);
    if (!r.ok) return { ok: false, error: r.error };
    warnings.push(...r.warnings);
    first = r.changeset;
    base = extendBase(base, first);
  }
  if (target === 'under' || target === 'over') {
    const r = planMainCross(base, nodeId, target);
    if (!r.ok) return { ok: false, error: r.error };
    return { ok: true, changeset: combineChangesets(first, r.changeset), warnings: [...warnings, ...r.warnings] };
  }
  // 平交、仅辅路：改节点、清设定，目标仅辅路时删两条组合臂在这一端的进口道展宽
  let reset = false;
  const node = nodeEdit(base, nodeId, (after) => {
    if (target === 'side') delete after.joinMode;
    else after.joinMode = 'full';
    reset = resetJunctionSettings(after);
  });
  if (!node.ok) return { ok: false, error: node.errors[0]! };
  const second = target === 'side' ? combineChangesets(node.changeset, clearNodeWidening(base, nodeId)) : node.changeset;
  const all = combineChangesets(first, second);
  if (target === 'side') {
    const view = extendBase(base, second);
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
  const errors: string[] = [];
  const notes: string[] = [];
  checkPlannedChange(toPlanBase(net), all, [], errors, notes);
  if (errors.length) return { ok: false, error: errors[0]! };
  const out = [...warnings, ...notes];
  if (reset) out.push('路口的车道连接、信号与让行、掉头、人行横道设定已恢复默认');
  return { ok: true, changeset: all, warnings: out };
}

/** 两条组合臂在节点这一端的进口道展宽删掉（目标仅辅路时，展宽只属于平交）。 */
function clearNodeWidening(view: PlanBase, nodeId: NodeId): Changeset {
  const pair = throughPair(view, nodeId);
  const modified: Modification<RoadSegment>[] = [];
  if (pair) {
    for (const id of [pair.inSeg, pair.outSeg]) {
      const before = view.getSegment(id) as RoadSegment;
      const key = before.end === nodeId ? 'endApproach' : 'startApproach';
      if (before[key] === undefined) continue;
      const after = cloneSegment(before);
      delete after[key];
      modified.push({ before: cloneSegment(before), after });
    }
  }
  return {
    nodes: { added: [], removed: [], modified: [] },
    segments: { added: [], removed: [], modified },
  };
}
