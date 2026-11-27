import { type Changeset, combineChangesets } from '../commands/Changeset';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { nodeType } from '../geometry/nodeType';
import { isOneWay } from './parallelRoad';
import { type PlanBase, extendBase } from './planBase';
import { SEAM_STEP_LENGTH, SPEED_STEP_REST, seamSpeedSteps, speedStepLength } from './rampConstants';
import { Draft } from './rampDraft';
import { speedOf } from './segmentSpeed';
import { MIN_SEGMENT_LENGTH } from './rules';
import type { NodeId, SegmentId } from './types';
import { type NetworkView, OverlayView, type ReadonlyRoadSegment } from './view';

// 高速公路与快速路直接相接（M5-P163）：衔接点上游自动切出逐级限速过渡段（GB 5768.5-2017 第 6.13 条）。
// 规则和取值理由见决策记录"高速与快速路直接相接"。

export interface SeamStepResult {
  readonly changeset: Changeset;
  /** 新路的路段（按 start → end），被切开的换成切出的各段。 */
  readonly segmentIds: SegmentId[];
  readonly warnings: string[];
}

/**
 * 修路规划（changeset 已叠加在 base 上）之后，对 ends 中原来是断头、现在是两条单向路首尾相接的节点：上游是高速公路、
 * 上游限速比下游高 30 km/h 以上时，在上游切出过渡段。没有要切的返回 null。
 */
export function planSeamSpeedSteps(base: PlanBase, changeset: Changeset, segmentIds: readonly SegmentId[], ends: readonly NodeId[]): SeamStepResult | null {
  const after = extendBase(base, changeset);
  const view = new OverlayView(base, changeset);
  const draft = new Draft(after);
  const warnings: string[] = [];
  const replaced = new Map<SegmentId, SegmentId[]>();
  let changed = false;
  for (const nid of [...new Set(ends)]) {
    if (base.getNode(nid)?.segments.length !== 1) continue;
    const plan = stepPlan(view, nid);
    if (!plan) continue;
    if (typeof plan === 'string') {
      warnings.push(plan);
      continue;
    }
    if (plan.dropped) warnings.push(plan.dropped);
    applyPlan(view, draft, plan, replaced);
    changed = true;
  }
  if (!changed) return warnings.length ? { changeset, segmentIds: [...segmentIds], warnings } : null;
  const ids = segmentIds.flatMap((id) => replaced.get(id) ?? [id]);
  return { changeset: combineChangesets(changeset, draft.changeset()), segmentIds: ids, warnings };
}

interface StepPlan {
  /** 上游各段，从衔接点往远处排。 */
  readonly chain: readonly ReadonlyRoadSegment[];
  /** cuts[k] 是第 k 档远端离衔接点的距离（升序），levels[k] 是这一档的限速（离衔接点最近的一档最低）。 */
  readonly cuts: readonly number[];
  readonly levels: readonly number[];
  readonly dropped: string | null;
}

/** 节点处的过渡段规划；不需要时 null，一档都放不下时返回警告文字。 */
function stepPlan(view: NetworkView, nid: NodeId): StepPlan | string | null {
  const node = view.getNode(nid);
  if (node?.segments.length !== 2) return null;
  const kind = nodeType(view, nid)?.kind;
  if (kind !== 'continuation' && kind !== 'transition') return null;
  const up = node.segments.map((s) => view.getSegment(s)!).find((s) => s.end === nid && s.start !== nid);
  const down = node.segments.map((s) => view.getSegment(s)!).find((s) => s.start === nid && s.end !== nid);
  if (!up || !down || !oneWay(view, up) || !oneWay(view, down)) return null;
  if (view.getCrossSection(up.crossSectionId)!.roadClass !== 'highway') return null;
  const upKmh = speedOf(view, up);
  const downKmh = speedOf(view, down);
  const all = seamSpeedSteps(upKmh, downKmh);
  if (!all.length) return null;

  const chain = upstreamChain(view, up, upKmh);
  const room = chain.reduce((a, s) => a + view.getCurve(s.id)!.length, 0) - SPEED_STEP_REST;
  // 离衔接点最近的一档最低：nearFirst[0] 是最低档；每档至少要能从这一档减到下一档，最近一档还要放得下变宽点的渐变段
  const nearFirst = [...all].reverse();
  // 渐变段画在较宽的一条里：上游较宽时最近一档要放得下它，切点还可能向近处挪 MIN_SEGMENT_LENGTH
  const t = kind === 'transition' ? computeJunctionLayout(view, nid)!.transition! : null;
  const taper = t && t.farNode === up.start ? t.required + MIN_SEGMENT_LENGTH : 0;
  const minLen = nearFirst.map((v, k) => {
    const len = speedStepLength(v, nearFirst[k - 1] ?? downKmh);
    return k === 0 ? Math.max(len, Math.ceil(taper / 10) * 10) : len;
  });
  // 放不下时从最高一档（最远）去掉
  let kept = nearFirst.length;
  while (kept > 0 && minLen.slice(0, kept).reduce((a, b) => a + b, 0) > room) kept--;
  const need = minLen[0]!;
  if (!kept) return `高速公路接 ${downKmh} km/h 道路处放不下逐级限速过渡段（${nearFirst[0]} km/h 一档至少 ${need} m，上游只有 ${Math.max(0, Math.floor(room))} m，GB 5768.5-2017 第 6.13 条）`;
  // 先给每档最短长度，余下的从近到远补到目标长度
  const lens = minLen.slice(0, kept);
  let spare = room - lens.reduce((a, b) => a + b, 0);
  for (let k = 0; k < kept; k++) {
    const add = Math.max(0, Math.min(SEAM_STEP_LENGTH - lens[k]!, spare));
    lens[k]! += add;
    spare -= add;
  }
  const cuts: number[] = [];
  lens.reduce((a, l) => {
    cuts.push(a + l);
    return a + l;
  }, 0);
  const levels = nearFirst.slice(0, kept);
  const dropped =
    kept === all.length ? null : `上游太短，逐级限速只设了 ${[...levels].reverse().join('、')} km/h（高速公路 ${upKmh} km/h 接 ${downKmh} km/h，GB 5768.5-2017 第 6.13 条）`;
  return { chain, cuts, levels, dropped };
}

function oneWay(view: NetworkView, seg: ReadonlyRoadSegment): boolean {
  return isOneWay(view.getCrossSection(seg.crossSectionId)!);
}

/**
 * 从 up 往上游沿接缝走：只跨延续节点，路段要是高速公路单向幅、限速等于 upKmh、没有附加车道。走到够长
 * （所有档位的目标长度之和不会超过这么多）为止。
 */
function upstreamChain(view: NetworkView, up: ReadonlyRoadSegment, upKmh: number): ReadonlyRoadSegment[] {
  const chain: ReadonlyRoadSegment[] = [];
  const seen = new Set<SegmentId>();
  let total = 0;
  let cur: ReadonlyRoadSegment | undefined = up;
  while (cur && !seen.has(cur.id)) {
    const seg: ReadonlyRoadSegment = cur;
    const cs = view.getCrossSection(seg.crossSectionId)!;
    if (cs.roadClass !== 'highway' || !isOneWay(cs) || speedOf(view, seg) !== upKmh || seg.auxLanes?.length) break;
    chain.push(seg);
    seen.add(seg.id);
    total += view.getCurve(seg.id)!.length;
    if (total > 4 * SEAM_STEP_LENGTH) break;
    const n = view.getNode(seg.start)!;
    if (n.segments.length !== 2 || nodeType(view, seg.start)?.kind !== 'continuation') break;
    const prev = view.getSegment(n.segments.find((x) => x !== seg.id)!);
    cur = prev && prev.end === seg.start ? prev : undefined;
  }
  return chain;
}

/**
 * 按档位切开上游各段并设限速：离已有段端点不到 MIN_SEGMENT_LENGTH 的切点落在那个端点上。各段按中点离衔接点的距离取档位；
 * "除小客车外"限速不低于这一档时去掉（不再起作用）。replaced 记下被切开的路段换成了哪些段（按 start → end）。
 */
function applyPlan(view: NetworkView, draft: Draft, plan: StepPlan, replaced: Map<SegmentId, SegmentId[]>): void {
  const last = plan.cuts[plan.cuts.length - 1]!;
  let near = 0; // 当前路段终点离衔接点的距离
  for (const seg of plan.chain) {
    if (near >= last) break;
    const len = view.getCurve(seg.id)!.length;
    const far = near + len;
    // 段内切点：离衔接点的距离 d 换成从路段起点量的弧长 far − d
    const at = plan.cuts
      .filter((d) => d > near + MIN_SEGMENT_LENGTH && d < far - MIN_SEGMENT_LENGTH)
      .map((d) => far - d)
      .sort((a, b) => a - b);
    const pieces = at.length ? draft.split(seg.id, at).pieces : [seg.id];
    if (at.length) replaced.set(seg.id, pieces);
    const bounds = [0, ...at, len];
    pieces.forEach((pid, k) => {
      const mid = far - (bounds[k]! + bounds[k + 1]!) / 2;
      const level = plan.levels[plan.cuts.findIndex((c) => mid < c)];
      if (level === undefined) return;
      const s = draft.edit(pid);
      s.speedLimitKmh = level;
      if (s.otherSpeedLimitKmh !== undefined && s.otherSpeedLimitKmh >= level) delete s.otherSpeedLimitKmh;
    });
    near = far;
  }
}
