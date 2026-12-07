import type { NodeId, PedestrianLevel, RoadClass, SegmentId } from '../network/types';
import type { NetworkView } from '../network/view';
import { junctionCrossings } from './crossings';
import { type Refuge, refugesOf, walkLengthOf } from './crossingRefuge';
import { type JunctionLayout, computeJunctionLayout } from './junctionLayout';
import type { SegmentEnd } from './types';

// 人行横道的过街流量（docs/design/junctions.md"行人过街流量"）。M6 之前没有步行出行，流量按横道两侧道路等级估，
// 数值依据见 .agents/notes/implemented/feature/2026-11-19-横道过街流量.md。
// 查询入口：有 GeometryCache 时用它的 getCrosswalks（布局已缓存）；规划、界面里只有路网视图时用 crosswalksAt。
// 不放进 JunctionGeometry：几何哈希（scripts/scenario-hash.mjs）会把新字段算进去。

/** 路口里的一条人行横道。标识是节点 id + 横穿的臂（segmentId、end）。 */
export interface Crosswalk {
  /** 横穿的臂。 */
  readonly segmentId: SegmentId;
  readonly end: SegmentEnd;
  /** 横道长度（米）：横穿的车行道宽，即这条臂两侧人行道之间的宽度，含非机动车道和分隔带。 */
  readonly length: number;
  /** 横道宽度（米），沿臂方向。 */
  readonly width: number;
  /** 画线安全岛（方框），按横道 x 从小到大；没有时为空。横道在每个方框中点分开，行人分几段过街。 */
  readonly refuges: readonly Refuge[];
  /** 行人不间断步行的最长一段（米）：自动配时的行人最短绿灯按它算，没有方框时等于 length。 */
  readonly walkLength: number;
  /** 过街流量（人/h），两个方向合计。 */
  readonly flow: number;
}

/** 一条相邻臂按道路等级贡献的过街流量（人/h）：沿它的人行道走来、要过这条横道的人。没有人行道的道路为 0。 */
export const CROSSWALK_FLOW_PER_SIDE: Readonly<Record<RoadClass, number>> = {
  local: 100,
  collector: 200,
  arterial: 300,
  expressway: 0,
  highway: 0,
  ramp: 0,
};

/** 档位系数：默认流量乘它。 */
export const PEDESTRIAN_LEVEL_FACTOR: Readonly<Record<PedestrianLevel, number>> = { low: 0.5, medium: 1, high: 2 };

const crosswalkMemo = new WeakMap<JunctionLayout, readonly Crosswalk[]>();

/**
 * 路口的人行横道，按 arms 的顺序；没有横道的节点为空。横道 i 的流量 = 相邻两条臂（i − 1、i + 1）的
 * CROSSWALK_FLOW_PER_SIDE 之和 × 节点档位的系数，取整。同一个布局对象只算一次。
 */
export function junctionCrosswalks(layout: JunctionLayout): readonly Crosswalk[] {
  const memo = crosswalkMemo.get(layout);
  if (memo) return memo;
  const { arms } = layout;
  const n = arms.length;
  const factor = PEDESTRIAN_LEVEL_FACTOR[layout.node.pedestrianLevel ?? 'medium'];
  const side = (i: number) => CROSSWALK_FLOW_PER_SIDE[arms[(i + n) % n]!.crossSection.roadClass];
  const out = junctionCrossings(layout).bands.map((b): Crosswalk => {
    const a = arms[b.arm]!;
    const length = Math.abs(a.carriageRightOffset - a.carriageLeftOffset);
    const refuges = refugesOf(a, length);
    return {
      segmentId: b.segmentId,
      end: b.end,
      length,
      width: b.far - b.near,
      refuges,
      walkLength: walkLengthOf(length, refuges),
      // 路段横道两侧是同一条路的两段：沿人行道走来的人按两侧各一份算
      flow: Math.round((layout.crossing ? 2 * side(b.arm) : side(b.arm - 1) + side(b.arm + 1)) * factor),
    };
  });
  crosswalkMemo.set(layout, out);
  return out;
}

/** 节点的人行横道；不是路口或没有横道时为空。每次现算布局，有 GeometryCache 时用它的 getCrosswalks。 */
export function crosswalksAt(view: NetworkView, nodeId: NodeId): readonly Crosswalk[] {
  const layout = computeJunctionLayout(view, nodeId);
  return layout ? junctionCrosswalks(layout) : [];
}
