import type { Changeset } from '../core/commands/Changeset';
import type { SegmentTrafficPatch } from '../core/network/laneOperations';
import { VEHICLE_BIKE, VEHICLE_BUS, VEHICLE_SMALL_TRUCK, VEHICLE_TRUCK } from '../core/vehicleTypes';
import { commitAction } from '../api/commit';
import { changeSectionAction, removeRoadAction, setSegmentTrafficAction } from '../api/actions/roads';
import { resetLaneLinksAction, setApproachSignAction, setJunctionControlAction } from '../api/actions/junctions';
import type { ApiWorld } from '../api/types';
import type { NodeId, SegmentId } from '../core/network/types';
import type { ActionOutcome, EditorActions, SectionOutcome } from '../tools/EditorContext';

const BAN_NAMES: readonly (readonly [number, string])[] = [
  [VEHICLE_SMALL_TRUCK, 'smallTruck'],
  [VEHICLE_TRUCK, 'truck'],
  [VEHICLE_BUS, 'bus'],
  [VEHICLE_BIKE, 'bike'],
];

/** 界面的交通属性修改（null 是恢复默认、限行是车型掩码）换成操作目录的参数。 */
function trafficArgs(patch: SegmentTrafficPatch) {
  const reset: string[] = [];
  const args: { speedLimitKmh?: number; otherSpeedLimitKmh?: number; noLaneChange?: boolean; bannedVehicles?: string[]; approachSolidLength?: number; reset: string[] } = { reset };
  if (patch.speedLimitKmh === null) reset.push('speedLimit');
  else if (patch.speedLimitKmh !== undefined) args.speedLimitKmh = patch.speedLimitKmh;
  if (patch.otherSpeedLimitKmh === null) reset.push('otherSpeedLimit');
  else if (patch.otherSpeedLimitKmh !== undefined) args.otherSpeedLimitKmh = patch.otherSpeedLimitKmh;
  if (patch.noLaneChange === null) reset.push('noLaneChange');
  else if (patch.noLaneChange !== undefined) args.noLaneChange = patch.noLaneChange;
  if (patch.approachSolidLength === null) reset.push('approachSolidLength');
  else if (patch.approachSolidLength !== undefined) args.approachSolidLength = patch.approachSolidLength;
  if (patch.bannedVehicleTypes === null) reset.push('bannedVehicles');
  else if (patch.bannedVehicleTypes !== undefined) args.bannedVehicles = BAN_NAMES.filter(([bit]) => (patch.bannedVehicleTypes! & (1 << bit)) !== 0).map(([, name]) => name);
  return args;
}

/** 给工具的路网修改操作：全部走游戏接口的操作目录（src/api/actions/），撤销记录名由工具给。 */
export function createEditorActions(world: () => ApiWorld, execute: (label: string, changeset: Changeset) => void): EditorActions {
  const outcome = (r: ReturnType<typeof commitAction>): ActionOutcome => {
    if (!r.ok) return r;
    const x = r.extra as { laneLinksReset?: NodeId[]; controlReset?: NodeId[] };
    return { ok: true, empty: r.empty, warnings: r.warnings, laneLinksReset: x.laneLinksReset ?? [], controlReset: x.controlReset ?? [] };
  };
  const sectionOutcome = (r: ReturnType<typeof commitAction>): ActionOutcome<SectionOutcome> => {
    if (!r.ok) return r;
    const base = outcome(r) as Extract<ActionOutcome, { ok: true }>;
    const x = r.extra as { segmentIds?: SegmentId[]; skipped: SectionOutcome['skipped']; planWarnings?: string[] };
    return { ...base, segmentIds: x.segmentIds ?? [], skipped: x.skipped, planWarnings: x.planWarnings ?? [] };
  };
  return {
    removeRoads: (ids, label) => outcome(commitAction(removeRoadAction, world(), { ids: [...ids], scope: 'segment' }, execute, label)),
    setSegmentTraffic: (ids, patch, label) => outcome(commitAction(setSegmentTrafficAction, world(), { ids: [...ids], scope: 'segment', ...trafficArgs(patch) }, execute, label)),
    changeSection: (ids, crossSectionId, label) => sectionOutcome(commitAction(changeSectionAction, world(), { ids: [...ids], scope: 'segment', crossSectionId }, execute, label)),
    setJunctionControl: (id, control, label) => {
      const args = control === null ? { id, kind: 'auto' as const } : control.kind === 'signal' ? { id, kind: 'signal' as const } : { id, kind: 'unsignalized' as const, signs: [...control.signs] };
      return outcome(commitAction(setJunctionControlAction, world(), args, execute, label));
    },
    setApproachSign: (id, approach, sign, label) => outcome(commitAction(setApproachSignAction, world(), { id, approach, sign: sign ?? 'none' }, execute, label)),
    resetLaneLinks: (id, label) => outcome(commitAction(resetLaneLinksAction, world(), { id }, execute, label)),
  };
}
