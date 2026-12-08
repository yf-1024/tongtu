import type { CurveFrame } from '../math/curve';
import type { Vec2 } from '../math/types';
import { withCrosswalkExits } from './crossingBands';
import type { JunctionLayout } from './junctionLayout';
import { junctionControlData, junctionMovements } from './junctionControl';
import { buildLaneConnections } from './laneConnections';
import type { JunctionGeometry, LaneConnection, ThroughLink } from './types';
import { placeWaitingZones } from './waitingZones';

// 节点的车道级规则（docs/modules/junction-control.md"车道连接"）：车道连接、流向、控制方式、待行区等待点都由这里按固定顺序算出，
// 几何、标线、模拟、寻路、界面只读 JunctionGeometry 里的结果。

export type LaneRules = Pick<
  JunctionGeometry,
  'connections' | 'approachBans' | 'movements' | 'movementConflicts' | 'oppositePairs' | 'control' | 'straightZoneIssues'
> & {
  /** 接入口里改成零长度直连的机动车车道对。 */
  readonly throughLinks: readonly ThroughLink[];
  /** 同上，非机动车道。 */
  readonly throughBikeLinks: readonly ThroughLink[];
};

/**
 * frames 是各臂端口处的车道横向基准；polygon 是路口车行道多边形（二维，掉头路径必须落在里面）；
 * openingPolygon 是掉头开口内的机动车道范围（只有掉头开口有）。
 */
export function junctionLaneRules(
  layout: JunctionLayout,
  frames: readonly CurveFrame[],
  polygon: readonly Vec2[],
  openingPolygon: readonly Vec2[] | null,
): LaneRules {
  const { node, kind } = layout;
  const lanes =
    kind === 'dead-end'
      ? { connections: [] as LaneConnection[], approachBans: [], throughLinks: [], throughBikeLinks: [] }
      : buildLaneConnections({
          arms: layout.arms,
          frames,
          miters: layout.miters,
          kind,
          z: layout.surfaceZ,
          polygon,
          laneLinks: node.laneLinks,
          ramp: layout.ramp ?? undefined,
          split: layout.split ?? undefined,
          fork: layout.fork ?? undefined,
          transition: layout.transition ?? undefined,
          ...(layout.opening && openingPolygon ? { uturns: { from: layout.opening.from, polygon: openingPolygon } } : {}),
          zones: layout.zones,
          ...(node.uturnMode ? { uturnMode: node.uturnMode } : {}),
          ...(layout.sideJoin ? { sideJoin: { through: layout.sideJoin.through, cross: layout.sideJoin.cross, side: layout.sideJoin.side } } : {}),
          ...(layout.side ? { side: { upstream: layout.side.upstream, fromLane: layout.side.from.laneIndex, toLane: layout.side.to.laneIndex } } : {}),
        });
  // 待行区从人行横道远边画起：路径走出人行横道的位置跟着连接一起交给控制、待行区和模拟
  const all = withCrosswalkExits(layout, lanes.connections);
  // 流向、冲突和控制方式只按主连接算：额外落点与默认落点同属一个流向，不计冲突，配时与它无关
  const control = junctionControlData(layout, all.filter((c) => !c.alternate));
  if (!control.control) {
    return { connections: all, approachBans: lanes.approachBans, ...control, straightZoneIssues: null, throughLinks: lanes.throughLinks, throughBikeLinks: lanes.throughBikeLinks };
  }
  const plan = control.control.kind === 'signal' ? control.control.plan : null;
  const placed = placeWaitingZones(all, (cs) => junctionMovements(layout, cs), { arms: layout.arms, movements: control.movements }, plan);
  return {
    connections: [...placed.connections],
    approachBans: lanes.approachBans,
    ...control,
    // 额外落点并入默认落点的流向，流向的划分和顺序不变，冲突沿用
    movements: placed.movements,
    straightZoneIssues: placed.straightIssues.size > 0 ? [...placed.straightIssues].map(([approach, issue]) => ({ approach, issue })) : null,
    throughLinks: lanes.throughLinks,
    throughBikeLinks: lanes.throughBikeLinks,
  };
}
