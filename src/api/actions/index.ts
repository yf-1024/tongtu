import type { ActionDef } from '../types';
import { greenWaveAction, resetLaneLinksAction, setApproachSignAction, setJunctionControlAction, setTurnBanAction } from './junctions';
import { addRoadAction, changeSectionAction, removeRoadAction, setSegmentTrafficAction } from './roads';

/** 路网修改操作目录（可预览、可撤销）。运行设置 setRuntime 不在其中，见 runtime.ts。 */
export const networkActions = [
  addRoadAction,
  removeRoadAction,
  setSegmentTrafficAction,
  changeSectionAction,
  setJunctionControlAction,
  setApproachSignAction,
  setTurnBanAction,
  resetLaneLinksAction,
  greenWaveAction,
] as readonly ActionDef<never>[];
