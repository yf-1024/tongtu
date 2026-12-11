import { isMotorUse } from '../core/network/crossSections';
import type { SegmentId } from '../core/network/types';
import { type Direction, type LaneAgg, laneAggregates, round } from './laneStats';
import { segmentLabel } from './labels';
import { got, requireSim } from './simBackend';
import type { QueryDef } from './types';

export interface LaneInfo {
  readonly direction: Direction;
  /** 车道序号，从左到右（面向路段 start → end），只数车道元素。 */
  readonly laneIndex: number;
  /** 车道用途（core 的 LaneUse）；车道图和几何不同步的一瞬间为 null。 */
  readonly use: string | null;
  /** 这条车道驶出路口时能走的转向。 */
  readonly turns: LaneAgg['turns'];
  readonly flowPerHour: number;
  readonly speedMps: number | null;
  readonly speedRatio: number | null;
  readonly speedLimitMps: number;
  readonly vehicles: number;
  readonly queued: number;
}

export interface LanesResult {
  readonly time: number;
  readonly segment: SegmentId;
  readonly label: string;
  readonly lanes: readonly LaneInfo[];
}

export const lanesQuery: QueryDef<{ id: SegmentId }, LanesResult> = {
  name: 'lanes',
  title: '读一个路段各条机动车道的流量、车速、车数和排队',
  params: {
    type: 'object',
    description: '路段',
    fields: { id: { type: 'id', idKind: 'segment', description: '路段 id' } },
  },
  returns:
    '{ time（模拟秒）, segment, label, lanes }。lanes 每项：direction（forward 为 start → end）、laneIndex、use、turns（驶出路口能走的转向 left / straight / right / uturn）、' +
    'flowPerHour（辆/小时，滑动平均）、speedMps（m/s，滑动平均；没有观测为 null）、speedRatio（车速 ÷ 限速；没有观测为 null）、speedLimitMps（m/s）、' +
    'vehicles（车道上现有车数）、queued（其中车速低于 1 m/s 的车数）。',
  async run(world, a) {
    const { sim, time } = requireSim(world);
    const data = got(await sim.lanes(), '车道');
    const geo = world.geometry.getSegment(a.id)!;
    return {
      time,
      segment: a.id,
      label: segmentLabel(world.network, a.id),
      lanes: laneAggregates(data, a.id).map((l): LaneInfo => {
        const lane = geo.lanes.find((x) => x.laneIndex === l.laneIndex && isMotorUse(x.use));
        return {
          direction: l.direction,
          laneIndex: l.laneIndex,
          use: lane?.use ?? null,
          turns: l.turns,
          flowPerHour: round(l.flow, 1),
          speedMps: l.speed === null ? null : round(l.speed),
          speedRatio: l.speedRatio === null ? null : round(l.speedRatio, 3),
          speedLimitMps: round(l.speedLimit),
          vehicles: l.vehicles,
          queued: l.queued,
        };
      }),
    };
  },
};
