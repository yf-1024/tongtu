import { wholeRoad } from '../../core/network/mainSideRange';
import { planRemoveRoads } from '../../core/network/operations';
import { planTrafficBatch } from '../../core/network/editSelection';
import type { SegmentTrafficPatch } from '../../core/network/laneOperations';
import type { Changeset } from '../../core/commands/Changeset';
import { planSectionBatch } from '../../core/network/sectionBatch';
import type { SegmentId } from '../../core/network/types';
import { VEHICLE_BIKE, VEHICLE_BUS, VEHICLE_SMALL_TRUCK, VEHICLE_TRUCK } from '../../core/vehicleTypes';
import { planStraightRoadResult } from '../addRoad';
import type { ActionDef, ActionPlan, ApiWorld } from '../types';
import type { ObjectSpec, Spec } from '../schema';

// 路段和道路的操作：修路、删路、限速限行、换横断面。范围 segment 只这一段，road 是整条路（wholeRoad）。

const EMPTY_CHANGESET: Changeset = { nodes: { added: [], removed: [], modified: [] }, segments: { added: [], removed: [], modified: [] } };

const SCOPE: Spec = {
  type: 'enum',
  values: ['segment', 'road'],
  valueNotes: { segment: '只这一段', road: '整条路（沿路链到路口或断头，穿过合幅点）' },
  description: '作用范围',
  default: 'segment',
};

const point = (what: string): ObjectSpec => ({
  type: 'object',
  description: what,
  fields: {
    x: { type: 'number', unit: '米', description: '向东为正' },
    y: { type: 'number', unit: '米', description: '向北为正' },
  },
});

const IDS: Spec = {
  type: 'array',
  items: { type: 'id', idKind: 'segment', description: '路段' },
  description: '一批路段（界面里框选、点选的多段）；与 id 二选一，只按路段本身处理，不看 scope',
  optional: true,
};

interface Targets {
  id?: SegmentId;
  ids?: SegmentId[];
  scope: 'segment' | 'road';
}

/** 取要处理的路段：给了 ids 就是这一批；否则按 id 和 scope。id 和 ids 要且只能给一个。 */
function targets(world: ApiWorld, a: Targets): { ok: true; ids: SegmentId[] } | { ok: false; errors: string[] } {
  if ((a.id === undefined) === (a.ids === undefined)) return { ok: false, errors: ['id 和 ids 要且只能给一个'] };
  if (a.ids !== undefined) return a.ids.length === 0 ? { ok: false, errors: ['ids 不能为空'] } : { ok: true, ids: a.ids };
  return { ok: true, ids: a.scope === 'road' ? wholeRoad(world.network, a.id!) : [a.id!] };
}

interface AddRoadArgs {
  from: { x: number; y: number };
  to: { x: number; y: number };
  crossSectionId: string;
  elevation: number;
}

export const addRoadAction: ActionDef<AddRoadArgs> = {
  name: 'addRoad',
  title: '修路',
  params: {
    type: 'object',
    description: '两点修一条直路；端点落在已有路上会自动接入、切分',
    fields: {
      from: point('起点坐标'),
      to: point('终点坐标'),
      crossSectionId: { type: 'string', description: '横断面 id；不存在时错误里列出可用的 id' },
      elevation: { type: 'number', unit: '米', description: '离地高度，0 为贴地，负数为下穿', default: 0 },
    },
  },
  returns: '摘要里的 extra：newSegmentIds（新路按起点到终点排列的路段）、startNodeId、endNodeId',
  plan({ network }, a): ActionPlan {
    if (!network.getCrossSection(a.crossSectionId)) {
      return { ok: false, errors: [`横断面 ${a.crossSectionId} 不存在，可用的有：${network.listCrossSections().map((c) => c.id).join('、')}`] };
    }
    const r = planStraightRoadResult(network, [a.from.x, a.from.y], [a.to.x, a.to.y], a.crossSectionId, { elevation: a.elevation });
    if (!r.ok) return { ok: false, errors: r.errors };
    return { ok: true, changeset: r.changeset, warnings: r.warnings, extra: { newSegmentIds: r.newSegmentIds, startNodeId: r.startNodeId, endNodeId: r.endNodeId } };
  },
};

interface RemoveRoadArgs extends Targets {}

export const removeRoadAction: ActionDef<RemoveRoadArgs> = {
  name: 'removeRoad',
  title: '拆路',
  params: {
    type: 'object',
    description: '拆掉一段路或整条路',
    fields: { id: { type: 'id', idKind: 'segment', description: '要拆的路段', optional: true }, ids: IDS, scope: SCOPE },
  },
  returns: '摘要里列出删除的路段、受影响的节点；extra：laneLinksReset、controlReset（臂变了、被恢复默认的路口）',
  plan(world, a): ActionPlan {
    const t = targets(world, a);
    if (!t.ok) return t;
    const r = planRemoveRoads(world.network, t.ids);
    if (!r.ok) return { ok: false, errors: r.errors };
    return { ok: true, changeset: r.changeset, warnings: r.warnings, extra: { laneLinksReset: r.laneLinksReset, controlReset: r.controlReset } };
  },
};

const BAN_TYPES: Readonly<Record<string, number>> = { smallTruck: VEHICLE_SMALL_TRUCK, truck: VEHICLE_TRUCK, bus: VEHICLE_BUS, bike: VEHICLE_BIKE };
const RESETS = ['speedLimit', 'otherSpeedLimit', 'noLaneChange', 'bannedVehicles', 'approachSolidLength'] as const;

interface TrafficArgs extends Targets {
  speedLimitKmh?: number;
  otherSpeedLimitKmh?: number;
  noLaneChange?: boolean;
  bannedVehicles?: string[];
  approachSolidLength?: number;
  reset?: string[];
}

export const setSegmentTrafficAction: ActionDef<TrafficArgs> = {
  name: 'setSegmentTraffic',
  title: '修改路段交通属性',
  params: {
    type: 'object',
    description: '限速、分车型限速、禁止变道、车型限行、进口道实线长度；至少给一项，没给的项不变',
    fields: {
      id: { type: 'id', idKind: 'segment', description: '路段', optional: true },
      ids: IDS,
      scope: SCOPE,
      speedLimitKmh: { type: 'number', min: 5, max: 120, unit: 'km/h', description: '路段限速', optional: true },
      otherSpeedLimitKmh: { type: 'number', min: 5, max: 120, unit: 'km/h', description: '除小客车外的限速，不低于路段限速时不起作用', optional: true },
      noLaneChange: { type: 'boolean', description: '是否禁止变道', optional: true },
      bannedVehicles: {
        type: 'array',
        items: { type: 'enum', values: Object.keys(BAN_TYPES), valueNotes: { smallTruck: '小货车', truck: '大货车', bus: '大客车', bike: '自行车' }, description: '车型' },
        description: '禁止驶入的车型（小客车不能禁）；空数组表示不限',
        optional: true,
      },
      approachSolidLength: { type: 'number', min: 0, unit: '米', description: '进口道实线长度', optional: true },
      reset: {
        type: 'array',
        items: { type: 'enum', values: RESETS, description: '要恢复默认的项' },
        description: '恢复默认的项',
        optional: true,
      },
    },
  },
  returns: '摘要里列出每段路段改前改后的字段（speedLimitKmh、noLaneChange、bannedVehicleTypes 等）',
  plan(world, a): ActionPlan {
    const patch: { -readonly [K in keyof SegmentTrafficPatch]: SegmentTrafficPatch[K] } = {};
    if (a.speedLimitKmh !== undefined) patch.speedLimitKmh = a.speedLimitKmh;
    if (a.otherSpeedLimitKmh !== undefined) patch.otherSpeedLimitKmh = a.otherSpeedLimitKmh;
    if (a.noLaneChange !== undefined) patch.noLaneChange = a.noLaneChange;
    if (a.bannedVehicles !== undefined) patch.bannedVehicleTypes = a.bannedVehicles.reduce((m, t) => m | (1 << BAN_TYPES[t]!), 0);
    if (a.approachSolidLength !== undefined) patch.approachSolidLength = a.approachSolidLength;
    for (const r of a.reset ?? []) {
      if (r === 'speedLimit') patch.speedLimitKmh = null;
      else if (r === 'otherSpeedLimit') patch.otherSpeedLimitKmh = null;
      else if (r === 'noLaneChange') patch.noLaneChange = null;
      else if (r === 'bannedVehicles') patch.bannedVehicleTypes = null;
      else patch.approachSolidLength = null;
    }
    if (Object.keys(patch).length === 0) return { ok: false, errors: ['没有要改的项：至少给 speedLimitKmh、noLaneChange、bannedVehicles、approachSolidLength、otherSpeedLimitKmh 或 reset 之一'] };
    const t = targets(world, a);
    if (!t.ok) return t;
    const r = planTrafficBatch(world.network, t.ids, patch);
    if (!r.ok) return { ok: false, errors: r.errors };
    return { ok: true, changeset: r.changeset, warnings: [] };
  },
};

interface SectionArgs extends Targets {
  crossSectionId: string;
}

export const changeSectionAction: ActionDef<SectionArgs> = {
  name: 'changeSection',
  title: '换横断面',
  params: {
    type: 'object',
    description: '把一段路或整条路换成另一种横断面；类别不同、接在合幅点上等换不了的路段被跳过并写进 warnings',
    fields: {
      id: { type: 'id', idKind: 'segment', description: '路段', optional: true },
      ids: IDS,
      scope: SCOPE,
      crossSectionId: { type: 'string', description: '目标横断面 id' },
    },
  },
  returns: '摘要里列出换了横断面的路段；extra：changed、unchanged、skipped（跳过的路段和原因）',
  plan({ network }, a): ActionPlan {
    if (!network.getCrossSection(a.crossSectionId)) {
      return { ok: false, errors: [`横断面 ${a.crossSectionId} 不存在，可用的有：${network.listCrossSections().map((c) => c.id).join('、')}`] };
    }
    const t = targets({ network } as ApiWorld, a);
    if (!t.ok) return t;
    const r = planSectionBatch(network, t.ids, { kind: 'section', crossSectionId: a.crossSectionId });
    const skipped = r.skipped.map((s) => ({ segment: s.segmentId, reason: s.reason }));
    const warnings = skipped.map((s) => `路段 ${s.segment} 没改：${s.reason}`);
    const extra: Record<string, unknown> = { changed: r.changed, unchanged: r.unchanged, skipped };
    if (!r.result) return { ok: true, changeset: EMPTY_CHANGESET, warnings, extra };
    if (!r.result.ok) return { ok: false, errors: r.result.errors };
    // 界面状态栏要分开说：规划自己的警告、被恢复默认的路口、改动的路段
    Object.assign(extra, { planWarnings: r.result.warnings, laneLinksReset: r.result.laneLinksReset, controlReset: r.result.controlReset, segmentIds: r.result.segmentIds });
    return { ok: true, changeset: r.result.changeset, warnings: [...r.result.warnings, ...warnings], extra };
  },
};
