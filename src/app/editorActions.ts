import type { Changeset } from '../core/commands/Changeset';
import type { SegmentTrafficPatch } from '../core/network/laneOperations';
import { VEHICLE_BIKE, VEHICLE_BUS, VEHICLE_SMALL_TRUCK, VEHICLE_TRUCK } from '../core/vehicleTypes';
import { commitAction, planAction } from '../api/commit';
import { applySectionAction, changeSectionAction, removeRoadAction, reverseRoadAction, setPartTrafficAction, setSegmentTrafficAction } from '../api/actions/roads';
import { greenWaveAction, resetLaneLinksAction, setApproachSignAction, setJunctionControlAction, setSignalPlanAction } from '../api/actions/junctions';
import { addLaneLinkAction, removeLaneLinkAction, setApproachWideningAction } from '../api/actions/lanes';
import { placeFacilityAction, setParcelShopsAction, addSplitLineAction, removeSplitLineAction, setParcelIndicatorsAction, zoneParcelsAction } from '../api/actions/parcels';
import { moveParcelDoorAction, resetParcelDoorsAction } from '../api/actions/parcelDoors';
import { setParcelLayoutAction } from '../api/actions/parcelMassing';
import type { ApiWorld } from '../api/types';
import type { GreenWaveId, NodeId, SegmentId } from '../core/network/types';
import type { ActionOutcome, EditorActions, SectionOutcome } from '../tools/EditorContext';

const BAN_NAMES: readonly (readonly [number, string])[] = [
  [VEHICLE_SMALL_TRUCK, 'smallTruck'],
  [VEHICLE_TRUCK, 'truck'],
  [VEHICLE_BUS, 'bus'],
  [VEHICLE_BIKE, 'bike'],
];

/** 车型掩码换成目录的车型名。 */
function bannedNames(mask: number): string[] {
  return BAN_NAMES.filter(([bit]) => (mask & (1 << bit)) !== 0).map(([, name]) => name);
}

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
  else if (patch.bannedVehicleTypes !== undefined) args.bannedVehicles = bannedNames(patch.bannedVehicleTypes);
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
    const x = r.extra as { segmentIds?: SegmentId[]; changed: SegmentId[]; unchanged: SegmentId[]; skipped: SectionOutcome['skipped']; planWarnings?: string[] };
    return { ...base, segmentIds: x.segmentIds ?? [], changed: x.changed, unchanged: x.unchanged, skipped: x.skipped, planWarnings: x.planWarnings ?? [] };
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
    setSignalPlan: (id, plan, label, waveId) => outcome(commitAction(setSignalPlanAction, world(), { id, plan, ...(waveId != null ? { waveId } : {}) }, execute, label)),
    keepControl: (id, label) => outcome(commitAction(setSignalPlanAction, world(), { id, keepControl: true }, execute, label)),
    setPartTraffic: (pieces, patch, label) => {
      const args = {
        pieces: pieces.map((p) => ({ id: p.segmentId, ...(p.part !== null ? { part: p.part } : {}) })),
        ...(patch.speedLimitKmh !== undefined ? { speedLimitKmh: patch.speedLimitKmh } : {}),
        ...(patch.bannedVehicleTypes !== undefined ? { bannedVehicles: bannedNames(patch.bannedVehicleTypes) } : {}),
        ...(patch.noLaneChange !== undefined ? { noLaneChange: patch.noLaneChange } : {}),
      };
      return outcome(commitAction(setPartTrafficAction, world(), args, execute, label));
    },
    reverseRoads: (ids, label) => sectionOutcome(commitAction(reverseRoadAction, world(), { ids: [...ids], scope: 'segment' }, execute, label)),
    applySection: (paths, crossSectionId, label, preview = false) => {
      const args = { crossSectionId, paths: paths.map((p) => [...p]) };
      return sectionOutcome(preview ? planAction(applySectionAction, world(), args) : commitAction(applySectionAction, world(), args, execute, label));
    },
    setApproachWidening: (id, end, widening, label) => {
      const r = commitAction(setApproachWideningAction, world(), { id, end, ...(widening ? { widening } : {}) }, execute, label);
      if (!r.ok) return r;
      return { ...(outcome(r) as Extract<ActionOutcome, { ok: true }>), segmentId: (r.extra as { segmentId: SegmentId }).segmentId, changeset: r.changeset };
    },
    addSplitLine: (points, label) => outcome(commitAction(addSplitLineAction, world(), { points: points.map((p) => ({ x: p.x, y: p.y })) }, execute, label)),
    removeSplitLine: (id, label) => outcome(commitAction(removeSplitLineAction, world(), { id }, execute, label)),
    zoneParcels: (points, zoning, label) => {
      const args = {
        points: points.map((p) => ({ x: p.x, y: p.y })),
        use: zoning?.use ?? ('none' as const),
        ...(zoning ? { intensity: zoning.intensity } : {}),
        ...(zoning?.commercialShare !== undefined ? { commercialShare: zoning.commercialShare } : {}),
      };
      return outcome(commitAction(zoneParcelsAction, world(), args, execute, label));
    },
    setParcelIndicators: (id, patch, label) => outcome(commitAction(setParcelIndicatorsAction, world(), { id, ...patch }, execute, label)),
    placeFacility: (p, f, label) => outcome(commitAction(placeFacilityAction, world(), { x: p.x, y: p.y, kind: f.kind, scale: f.scale }, execute, label)),
    setParcelShops: (id, on, label) => outcome(commitAction(setParcelShopsAction, world(), { id, on }, execute, label)),
    moveParcelDoor: (marker, door, p, label) => outcome(commitAction(moveParcelDoorAction, world(), { marker, door, x: p.x, y: p.y }, execute, label)),
    resetParcelDoors: (marker, label) => outcome(commitAction(resetParcelDoorsAction, world(), { marker }, execute, label)),
    setParcelLayout: (marker, layout, label) => outcome(commitAction(setParcelLayoutAction, world(), { id: marker, layout: layout ?? 'default' }, execute, label)),
    addLaneLink: (id, from, to, label) => outcome(commitAction(addLaneLinkAction, world(), { id, from, to }, execute, label)),
    removeLaneLink: (id, from, to, label) => outcome(commitAction(removeLaneLinkAction, world(), { id, from, to }, execute, label)),
    greenWave: (ids, speedKmh, waveId, label) => {
      const r = commitAction(greenWaveAction, world(), { ids: [...ids], speedKmh, ...(waveId !== null ? { waveId } : {}) }, execute, label);
      if (!r.ok) return r;
      return { ...(outcome(r) as Extract<ActionOutcome, { ok: true }>), waveId: (r.extra as { waveId: GreenWaveId }).waveId };
    },
  };
}
