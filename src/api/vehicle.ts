import { VEHICLE_SPECS } from '../core/vehicleTypes';
import type { WaitKind } from '../sim/engine/waitReason';
import { type Direction, round } from './laneStats';
import { requireSim } from './simBackend';
import type { QueryDef } from './types';

const WAIT_TEXT: Readonly<Record<WaitKind, string>> = {
  none: '没有在等',
  signal: '等红灯或停车让行',
  conflict: '在路口里让别的车',
  pedestrian: '让行人',
  exit: '出口车道没有空位',
  queue: '前车挡着',
  laneChange: '正在变道',
  laneChangeWait: '停着等变道',
};

const typeName = (type: number): string => VEHICLE_SPECS[type]?.name ?? `车型${type}`;
const directionName = (d: number): Direction => (d === 0 ? 'forward' : 'backward');

export interface VehicleResult {
  readonly time: number;
  readonly id: number;
  /** 车辆不在路网上（还没出发、已到达或编号不存在）时为 false，其余字段都没有。 */
  readonly found: boolean;
  readonly type?: string;
  readonly x?: number;
  readonly y?: number;
  readonly speedMps?: number;
  readonly originNode?: number | null;
  readonly destNode?: number | null;
  readonly originDoor?: number | null;
  readonly destDoor?: number | null;
  readonly departTime?: number;
  readonly route?: readonly { readonly segment: number; readonly direction: Direction }[];
  readonly remainingMeters?: number | null;
  readonly routeInvalid?: boolean;
  readonly wait?: { readonly kind: WaitKind; readonly text: string; readonly blocker: { readonly id: number; readonly type: string } | null; readonly crosswalk: { readonly node: number; readonly segment: number } | null };
  readonly speedLimitMps?: number;
  readonly desiredSpeedMps?: number;
  readonly stopSeconds?: number;
  readonly delaySeconds?: number;
}

export const vehicleQuery: QueryDef<{ id: number }, VehicleResult> = {
  name: 'vehicle',
  title: '读单辆车：位置、车速、路线、在等什么、累计停车和延误',
  params: {
    type: 'object',
    description: '车辆',
    fields: { id: { type: 'id', idKind: 'vehicle', description: '车辆编号（快照里的编号，整个生命周期不变也不复用）' } },
  },
  returns:
    '{ time（模拟秒）, id, found, … }。found 为 false 时只有 time、id。其余字段：type（车型名）、x、y（米，车身中心）、speedMps、originNode、destNode（出入口节点 id，自行车、那一端是门时为 null）、originDoor、destDoor（门 id，不是门为 null）、' +
    'departTime（驶入路网的模拟秒）、route（剩余路线：segment、direction forward/backward）、remainingMeters（剩余路程，米）、routeInvalid（路线作废等重新寻路）、' +
    'wait（kind：none / signal / conflict / pedestrian / exit / queue / laneChange / laneChangeWait；text 中文说明；blocker 挡住它的车；crosswalk 挡住它的横道）、' +
    'speedLimitMps、desiredSpeedMps（m/s）、stopSeconds（本次出行累计低速秒数）、delaySeconds（比按期望速度畅通行驶多用的秒数）。',
  async run(world, a) {
    const { sim, time } = requireSim(world);
    const info = await sim.vehicle(a.id);
    if (!info) return { time, id: a.id, found: false };
    const point = sim.vehicles().find((v) => v.id === a.id);
    return {
      time,
      id: a.id,
      found: true,
      type: typeName(info.type),
      ...(point ? { x: round(point.x), y: round(point.y) } : {}),
      speedMps: round(info.speed),
      originNode: info.originNode >= 0 ? info.originNode : null,
      destNode: info.destNode >= 0 ? info.destNode : null,
      originDoor: info.originDoor >= 0 ? info.originDoor : null,
      destDoor: info.destDoor >= 0 ? info.destDoor : null,
      departTime: round(info.departTime, 1),
      route: info.route.map((r) => ({ segment: r.segment, direction: directionName(r.direction) })),
      remainingMeters: info.remainingDistance === null ? null : round(info.remainingDistance, 1),
      routeInvalid: info.routeInvalid,
      wait: {
        kind: info.wait.kind,
        text: WAIT_TEXT[info.wait.kind],
        blocker: info.wait.blocker ? { id: info.wait.blocker.id, type: typeName(info.wait.blocker.type) } : null,
        crosswalk: info.wait.crosswalk ? { node: info.wait.crosswalk.node, segment: info.wait.crosswalk.segment } : null,
      },
      speedLimitMps: round(info.speedLimit),
      desiredSpeedMps: round(info.desiredSpeed),
      stopSeconds: round(info.stopSeconds, 1),
      delaySeconds: round(info.delaySeconds, 1),
    };
  },
};

export interface VehiclesResult {
  readonly time: number;
  /** 符合条件的车数。 */
  readonly total: number;
  readonly items: readonly { readonly id: number; readonly type: string; readonly x: number; readonly y: number; readonly speedMps: number; readonly distance?: number }[];
}

export const vehiclesQuery: QueryDef<{ near?: { x: number; y: number; radius: number }; limit: number }, VehiclesResult> = {
  name: 'vehicles',
  title: '列出最近一份快照里的车辆：编号、车型、位置、车速',
  params: {
    type: 'object',
    description: '筛选',
    fields: {
      near: {
        type: 'object',
        optional: true,
        description: '只列圆内的车，按距离从近到远',
        fields: {
          x: { type: 'number', description: '圆心 x（米，向东）' },
          y: { type: 'number', description: '圆心 y（米，向北）' },
          radius: { type: 'number', min: 0, description: '半径（米）' },
        },
      },
      limit: { type: 'integer', min: 1, max: 1000, default: 50, description: '最多返回几辆' },
    },
  },
  returns: '{ time（快照的模拟秒）, total, items }。items 每项：id、type（车型名）、x、y（米，车身中心）、speedMps（m/s）；给了 near 时另有 distance（米）。不给 near 时按编号升序。',
  run(world, a) {
    const { sim, time } = requireSim(world);
    const all = sim.vehicles();
    const rows = a.near
      ? all
          .map((v) => ({ v, d: Math.hypot(v.x - a.near!.x, v.y - a.near!.y) }))
          .filter((r) => r.d <= a.near!.radius)
          .sort((p, q) => p.d - q.d || p.v.id - q.v.id)
      : all.map((v) => ({ v, d: undefined })).sort((p, q) => p.v.id - q.v.id);
    return {
      time,
      total: rows.length,
      items: rows.slice(0, a.limit).map(({ v, d }) => ({
        id: v.id,
        type: typeName(v.type),
        x: round(v.x),
        y: round(v.y),
        speedMps: round(v.speed),
        ...(d === undefined ? {} : { distance: round(d) }),
      })),
    };
  },
};
