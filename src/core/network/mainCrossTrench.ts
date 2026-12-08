import type { SegmentEnd } from '../geometry/types';
import { BELOW_GROUND_EPS, TUNNEL_WALL_THICKNESS, laneClearance } from '../geometry/tunnel';
import { combinedElementLayout, parseCombinedSectionId, partOffsets } from './combinedSection';
import { type LaneInfo, isMainSection, isMotorUse, laneInfos, totalWidth } from './crossSections';
import { mainSplitSite } from './mainCrossSite';
import { mainParts } from './mainSideRange';
import { partOfLane, partSpeedsOf, speedOf } from './segmentSpeed';
import type { CrossSection, LaneDirection, NodeId, SegmentId } from './types';
import type { NetworkView, ReadonlyRoadSegment } from './view';

// 主路下穿时槽的宽度和两侧辅路能加几条车道（docs/modules/road-planning-combine-main-cross.md"下穿"）。
// 槽内缘按 CJJ 37-2012 表 5.3.5 的侧向净宽从最外侧主路车道边缘往外取，不再包含主路横断面外侧的半条绿化带，
// 绿化带留在地面、收给辅路加车道。

/** 一侧辅路靠中分带的车道：方向、这一侧腾出的宽度（车道边缘到槽内缘）、护栏带宽（侧向净宽）、新车道宽。 */
export interface MainCrossSide {
  readonly direction: LaneDirection;
  readonly freed: number;
  readonly clearance: number;
  readonly newLaneWidth: number;
}

/** 下穿处辅路新增车道的宽度：进口道宜 3.25 m（CJJ 152-2010 第 4.2.9 条），出口道受限时不宜小于 3.25 m（第 4.2.15 条）。 */
const NEW_LANE_WIDTH = 3.25;
/** 加完车道剩下的宽度不到分隔带最小宽度（CJJ 37-2012 表 5.3.5，1.5 m）时不留绿化带，余宽并进新车道。 */
export const GREEN_BAND_MIN = 1.5;

/** 主路下穿时辅路组合路段的槽：中分带、槽内缘（都是辅路组合横断面坐标，向右为正）和两侧靠中分带的车道。 */
export interface MainCrossTrench {
  readonly medianLeft: number;
  readonly medianRight: number;
  readonly trenchLeft: number;
  readonly trenchRight: number;
  readonly left: MainCrossSide;
  readonly right: MainCrossSide;
  /** 进口道展宽压窄中分带后允许的最小宽度：槽宽 + 两侧的墙厚和护栏带。 */
  readonly medianMin: number;
}

const EPS = 1e-6;

/** 组合横断面里最宽的一条分隔带（主幅从它中间穿过）和它两边的车道；不是组合横断面、两边没有机动车道时返回 null。 */
export function sideBands(
  lookup: (id: string) => CrossSection | undefined,
  crossSectionId: string,
): { medianLeft: number; medianRight: number; left: LaneInfo; right: LaneInfo } | null {
  const cs = lookup(crossSectionId);
  const parsed = cs && parseCombinedSectionId(cs.id);
  if (!cs || !parsed) return null;
  const layout = combinedElementLayout(lookup, parsed.parts, parsed.gaps);
  if (!layout) return null;
  let sep: readonly number[] | null = null;
  let width = 0;
  for (const s of layout.separators) {
    const w = s.reduce((a, i) => a + layout.elements[i]!.width, 0);
    if (w > width) {
      width = w;
      sep = s;
    }
  }
  if (!sep || sep.length === 0) return null;
  const medianLeft = layout.spans[sep[0]!]!.left;
  const medianRight = layout.spans[sep[sep.length - 1]!]!.right;
  const lanes = laneInfos(cs).filter((l) => isMotorUse(l.use));
  const left = lanes.find((l) => Math.abs(l.right - medianLeft) < EPS);
  const right = lanes.find((l) => Math.abs(l.left - medianRight) < EPS);
  return left && right ? { medianLeft, medianRight, left, right } : null;
}

/** 主幅车道占的横向范围（组合横断面坐标）：最外侧机动车道的边缘往外让出两侧侧向净宽。 */
export function mainTrench(
  lookup: (id: string) => CrossSection | undefined,
  mainCrossSectionId: string,
  mainOffset: number,
  clearLeft: number,
  clearRight: number,
): { left: number; right: number } | null {
  const cs = lookup(mainCrossSectionId);
  if (!cs) return null;
  const lanes = laneInfos(cs).filter((l) => isMotorUse(l.use));
  if (lanes.length === 0) return null;
  let left = Infinity;
  let right = -Infinity;
  for (const l of lanes) {
    left = Math.min(left, l.left);
    right = Math.max(right, l.right);
  }
  return { left: mainOffset + left - clearLeft, right: mainOffset + right + clearRight };
}

/** 主幅各条车道所在幅的限速：组合横断面按幅的限速数组取，单幅取路段限速。 */
export function laneSpeedAt(view: NetworkView, seg: ReadonlyRoadSegment): (laneIndex: number) => number {
  const speeds = partSpeedsOf(view, seg);
  const parts = partOfLane(view, seg);
  const single = speedOf(view, seg);
  return (laneIndex) => (speeds && parts ? speeds[parts[laneIndex] ?? 0]! : single);
}

/** 主幅最外侧两条车道所在侧的侧向净宽（车道可能在限速不同的两幅上）。 */
export function mainClearances(
  view: NetworkView,
  seg: ReadonlyRoadSegment,
): { left: number; right: number } | null {
  const cs = view.getCrossSection(seg.crossSectionId);
  if (!cs) return null;
  const lanes = laneInfos(cs).filter((l) => isMotorUse(l.use));
  if (lanes.length === 0) return null;
  const speedAt = laneSpeedAt(view, seg);
  const byLeft = [...lanes].sort((a, b) => a.left - b.left)[0]!;
  const byRight = [...lanes].sort((a, b) => b.right - a.right)[0]!;
  return { left: laneClearance(speedAt(byLeft.laneIndex)), right: laneClearance(speedAt(byRight.laneIndex)) };
}

/** 一侧能加几条新车道：腾出的宽度减护栏带和墙厚，除以新车道宽 3.25 m，最多 3 条（issue #267、#290）。 */
export function newLaneCount(side: MainCrossSide): number {
  return laneCount(side.freed, side.clearance);
}

function laneCount(freed: number, clearance: number): number {
  const n = Math.floor((freed - clearance - TUNNEL_WALL_THICKNESS) / NEW_LANE_WIDTH + 1e-9);
  return Math.max(0, Math.min(3, n));
}

/** 一侧新车道宽：余宽不足 1.5 m 时并进新车道（车道边缘贴到槽墙外缘的侧向净宽处），否则保持 3.25 m、余宽留绿化带。 */
export function sideLaneWidth(freed: number, clearance: number): number {
  const n = laneCount(freed, clearance);
  if (n === 0) return NEW_LANE_WIDTH;
  // laneCount 容差允许差一点到整数条，余宽按 0 算，免得存下 3.249999… 这样的宽度
  const leftover = Math.max(0, freed - clearance - TUNNEL_WALL_THICKNESS - n * NEW_LANE_WIDTH);
  return leftover < GREEN_BAND_MIN ? NEW_LANE_WIDTH + leftover / n : NEW_LANE_WIDTH;
}

/** 一端驶入、驶离两侧各自的靠中分带车道：驶入一侧加左转专用道，驶离一侧加出口道。 */
export function inboundSide(t: MainCrossTrench, end: SegmentEnd): { lanes: MainCrossSide; exits: MainCrossSide } {
  const inbound: LaneDirection = end === 'end' ? 'forward' : 'backward';
  return t.left.direction === inbound ? { lanes: t.left, exits: t.right } : { lanes: t.right, exits: t.left };
}

/**
 * 路口 nid 一侧辅路组合路段 sid 的槽；不是主路下穿后的辅路组合路段、或横断面不是两幅合成（两侧没有靠中分带的车道）时为 null。
 */
export function mainCrossTrench(view: NetworkView, nid: NodeId, sid: SegmentId): MainCrossTrench | null {
  const site = mainSplitSite(view, nid);
  if (!site || (sid !== site.inSeg && sid !== site.outSeg)) return null;
  // 只有主幅在地下（下穿）时才有槽：上跨的合幅点结构相同，但没有槽，也不限制中分带
  if (!site.mainNodes.some((id) => {
    const node = view.getNode(id)!;
    return node.elevation < view.ground.heightAt(node.position.x, node.position.y) - BELOW_GROUND_EPS;
  })) return null;
  const seg = view.getSegment(sid)!;
  const bands = sideBands((id) => view.getCrossSection(id), seg.crossSectionId);
  if (!bands) return null;
  const trunk = view.getCrossSection(view.getSegment(site.trunkIn)!.crossSectionId);
  const parsedTrunk = trunk && parseCombinedSectionId(trunk.id);
  if (!trunk || !parsedTrunk) return null;
  // 主幅中线在组合横断面里的位置：合幅点上整组组合路段里主幅那几幅的中点（与拼主幅路段时用的偏移相同）
  const offsets = partOffsets((id) => view.getCrossSection(id), parsedTrunk.parts, parsedTrunk.gaps);
  const widths = parsedTrunk.parts.map((p) => totalWidth(view.getCrossSection(p.crossSectionId)!));
  const flags = mainParts(view, trunk.id);
  const first = flags.indexOf(true);
  const last = flags.lastIndexOf(true);
  if (first < 0) return null;
  const offset = (offsets[first]! - widths[first]! / 2 + offsets[last]! + widths[last]! / 2) / 2;
  const mainSeg = view.getSegment(site.mainChain[0]!)!;
  // 只处理主辅路里单独出来的主幅（主路预设或派生主幅，isMainSection）：整条横断面当主幅的路（带人行道、非机动车道）没有两侧的绿化带可分
  if (!isMainSection(mainSeg.crossSectionId)) return null;
  const clear = mainClearances(view, mainSeg);
  const trench = clear && mainTrench((id) => view.getCrossSection(id), mainSeg.crossSectionId, offset, clear.left, clear.right);
  if (!trench) return null;
  const band = laneClearance(speedOf(view, seg));
  const leftFreed = trench.left - bands.medianLeft;
  const rightFreed = bands.medianRight - trench.right;
  const left: MainCrossSide = { direction: bands.left.direction, freed: leftFreed, clearance: band, newLaneWidth: sideLaneWidth(leftFreed, band) };
  const right: MainCrossSide = { direction: bands.right.direction, freed: rightFreed, clearance: band, newLaneWidth: sideLaneWidth(rightFreed, band) };
  return {
    medianLeft: bands.medianLeft,
    medianRight: bands.medianRight,
    trenchLeft: trench.left,
    trenchRight: trench.right,
    left,
    right,
    medianMin: trench.right - trench.left + 2 * (TUNNEL_WALL_THICKNESS + band),
  };
}
