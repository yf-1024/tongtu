import { type Changeset, cloneSegment, combineChangesets, emptyChangeset } from '../commands/Changeset';
import { type PlanBase, checkPlannedChange, extendBase, toPlanBase } from './planBase';
import type { RoadNetwork } from './RoadNetwork';
import { isSeam, sameTraffic } from './seamMerge';
import { mergeSeamsDetailed } from './seamCleanup';
import { speedOf } from './segmentSpeed';
import { speedStepWarnings } from './rampChecks';
import type { NodeId, RoadSegment, SegmentId } from './types';
import { OverlayView } from './view';

// 删掉逐级限速切出的节点（两段限速不同的延续节点）：两段合回一段，限速取较低的一个。

/** 玩家主动删点时，合成的一条曲线与原来两段的最大偏差（米）。拖动过的相邻两段不再是同一条三次曲线，合成后形状略有变化。 */
const DELETE_CURVE_TOLERANCE = 6;

export type MergeSpeedStepResult =
  | { readonly ok: true; readonly changeset: Changeset; readonly warnings: string[]; readonly segmentId: SegmentId }
  | { readonly ok: false; readonly errors: string[] };

/** 节点是两段之间的延续节点，两段除限速外完全相同、限速不同（玩家看得见的限速分段点）。 */
export function isSpeedStepNode(network: RoadNetwork | PlanBase, nodeId: NodeId): boolean {
  const base = toPlanBase(network);
  if (!isSeam(base, nodeId)) return false;
  const [a, b] = base.getNode(nodeId)!.segments.map((s) => base.getSegment(s)!);
  if (speedOf(base, a!) === speedOf(base, b!)) return false;
  return sameTraffic({ ...a!, speedLimitKmh: undefined, partSpeedsKmh: undefined }, { ...b!, speedLimitKmh: undefined, partSpeedsKmh: undefined });
}

export function planMergeSpeedStep(network: RoadNetwork | PlanBase, nodeId: NodeId): MergeSpeedStepResult {
  const base = toPlanBase(network);
  if (!isSpeedStepNode(base, nodeId)) return { ok: false, errors: ['这个点两侧限速相同，不是限速分段点'] };
  const segs = base.getNode(nodeId)!.segments.map((s) => base.getSegment(s)! as RoadSegment);
  const speed = Math.min(...segs.map((s) => speedOf(base, s)));
  const unify: Changeset = {
    ...emptyChangeset(),
    segments: {
      added: [],
      removed: [],
      modified: segs.map((s) => {
        const after = { ...cloneSegment(s), speedLimitKmh: speed };
        // 组合路段各幅统一取较低值，不再保留分幅限速
        delete after.partSpeedsKmh;
        return { before: cloneSegment(s), after };
      }),
    },
  };
  const view = new OverlayView(base, unify);
  const merged = mergeSeamsDetailed(view, [nodeId], extendBase(base, unify).peekNextSegmentId(), DELETE_CURVE_TOLERANCE);
  const added = merged.changeset.segments.added[0];
  if (!added) return { ok: false, errors: ['这两段合不成一段（合成的曲线与原来两段偏差超过 6 m，或接缝处有渐变段、偏移）'] };
  const changeset = combineChangesets(unify, merged.changeset);
  const errors: string[] = [];
  const warnings: string[] = [];
  checkPlannedChange(base, changeset, [added.id], errors, warnings);
  if (errors.length > 0) return { ok: false, errors };
  const after = new OverlayView(base, changeset);
  for (const nid of [added.start, added.end]) warnings.push(...speedStepWarnings(after, nid));
  return { ok: true, changeset, warnings: [...new Set(warnings)], segmentId: added.id };
}
