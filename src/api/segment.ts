import type { JunctionKind } from '../core/geometry/types';
import { isMotorUse } from '../core/network/crossSections';
import { speedOf } from '../core/network/segmentSpeed';
import type { NodeId, RoadClass, SegmentId } from '../core/network/types';
import { segmentLabel } from './labels';
import { type SegmentRunStats, segmentRunStats } from './segmentStats';
import type { ApiWorld, QueryDef } from './types';

export interface SegmentInfo {
  readonly id: SegmentId;
  readonly label: string;
  readonly startNode: NodeId;
  readonly endNode: NodeId;
  /** 两端节点的类型（junction 路口、end 断头、continuation 延续等）。 */
  readonly startKind: JunctionKind;
  readonly endKind: JunctionKind;
  /** 整条曲线的弧长（米）。 */
  readonly length: number;
  readonly crossSection: { readonly id: string; readonly name: string; readonly roadClass: RoadClass };
  /** 两端节点高程（米，绝对高度）。 */
  readonly startElevation: number;
  readonly endElevation: number;
  /** 机动车道数：forward 是 start → end 方向，backward 反向。 */
  readonly lanes: { readonly forward: number; readonly backward: number };
  /** 生效的限速（km/h）；组合路段取各幅最低值。 */
  readonly speedLimitKmh: number;
  /** 整段禁止变道。 */
  readonly noLaneChange: boolean;
  /** 限行车型掩码：位 i 为 1 表示车型 i 不得驶入；0 表示不限。 */
  readonly bannedVehicleTypes: number;
  /** 进口道实线长度（米）；没有单独设定时为 null（用默认值）。 */
  readonly approachSolidLength: number | null;
}

export function segmentInfo({ network, geometry }: ApiWorld, id: SegmentId): SegmentInfo {
  const seg = network.getSegment(id)!;
  const geo = geometry.getSegment(id)!;
  const cs = network.getCrossSection(seg.crossSectionId)!;
  const motor = geo.lanes.filter((l) => isMotorUse(l.use));
  return {
    id,
    label: segmentLabel(network, id),
    startNode: seg.start,
    endNode: seg.end,
    startKind: geo.startKind,
    endKind: geo.endKind,
    length: Math.round(geo.length * 100) / 100,
    crossSection: { id: cs.id, name: cs.name, roadClass: cs.roadClass },
    startElevation: network.getNode(seg.start)!.elevation,
    endElevation: network.getNode(seg.end)!.elevation,
    lanes: { forward: motor.filter((l) => l.direction === 'forward').length, backward: motor.filter((l) => l.direction === 'backward').length },
    speedLimitKmh: speedOf(network, seg),
    noLaneChange: seg.noLaneChange ?? false,
    bannedVehicleTypes: seg.bannedVehicleTypes ?? 0,
    approachSolidLength: seg.approachSolidLength ?? null,
  };
}

export const segmentQuery: QueryDef<{ id: SegmentId }, SegmentInfo & { readonly stats?: SegmentRunStats }> = {
  name: 'segment',
  title: '读一个路段的结构：两端节点、长度、横断面、车道数、限速、限行',
  params: {
    type: 'object',
    description: '路段',
    fields: { id: { type: 'id', idKind: 'segment', description: '路段 id' } },
  },
  returns:
    'id、label、startNode、endNode、startKind、endKind（端点节点类型）、length（米）、crossSection（id、name、roadClass）、startElevation、endElevation（米，绝对高度）、' +
    'lanes（forward 为 start → end 方向、backward 为反向的机动车道数）、speedLimitKmh、noLaneChange、bannedVehicleTypes（限行车型位掩码）、approachSolidLength（米，null 为默认）。' +
    '有模拟快照时另有 stats：{ time（模拟秒）, totalVehicles（路网机动车总数）, directions }。directions 每项：direction（forward 为 start → end）、lanes、' +
    'flowPerHour（辆/小时，滑动平均）、speedMps（m/s，无观测 null）、speedRatio（÷ 限速）、vehicles（现有车数）、queued（车速低于 1 m/s 的车数）、' +
    'routedVehicles（剩余路线经过该方向的车数）、groups（按起终点分组的前 5 组：originNode、destNode（出入口，那一端是门时 -1）、originDoor、destDoor（门，不是门时 -1）、count、route）。每条车道的数据用 lanes 查询。',
  async run(world, a) {
    const info = segmentInfo(world, a.id);
    const time = world.sim?.time() ?? null;
    return time === null ? info : { ...info, stats: await segmentRunStats(world, a.id, time) };
  },
};
