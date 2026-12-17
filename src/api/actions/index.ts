import type { ActionDef } from '../types';
import { greenWaveAction, removeGreenWaveAction, resetLaneLinksAction, setApproachSignAction, setJunctionControlAction, setSignalPlanAction, setTurnBanAction } from './junctions';
import { addLaneLinkAction, removeLaneLinkAction, setApproachWideningAction } from './lanes';
import { moveParcelDoorAction, resetParcelDoorsAction } from './parcelDoors';
import { setParcelLayoutAction } from './parcelMassing';
import { addSplitLineAction, placeFacilityAction, removeParcelMarkerAction, removeSplitLineAction, setParcelShopsAction, setParcelIndicatorsAction, zoneParcelsAction } from './parcels';
import { addRoadAction, applySectionAction, changeSectionAction, removeRoadAction, reverseRoadAction, setPartTrafficAction, setSegmentTrafficAction } from './roads';

/** 路网修改操作目录（可预览、可撤销）。运行设置 setRuntime 不在其中，见 runtime.ts。 */
export const networkActions = [
  addRoadAction,
  removeRoadAction,
  setSegmentTrafficAction,
  setPartTrafficAction,
  changeSectionAction,
  applySectionAction,
  reverseRoadAction,
  setJunctionControlAction,
  setSignalPlanAction,
  setApproachSignAction,
  setTurnBanAction,
  resetLaneLinksAction,
  addLaneLinkAction,
  removeLaneLinkAction,
  setApproachWideningAction,
  greenWaveAction,
  removeGreenWaveAction,
  addSplitLineAction,
  removeSplitLineAction,
  zoneParcelsAction,
  setParcelIndicatorsAction,
  removeParcelMarkerAction,
  placeFacilityAction,
  setParcelShopsAction,
  moveParcelDoorAction,
  resetParcelDoorsAction,
  setParcelLayoutAction,
] as readonly ActionDef<never>[];
