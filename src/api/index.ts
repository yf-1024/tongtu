export { createGameApi, type GameApi } from './GameApi';
export { planStraightRoad } from './addRoad';
export { findNodes, findSegments, type FoundNode, type FoundSegment, type Near, type NodeQuery, type SegmentQuery } from './find';
export type { ApiWorld, CallResult, Catalog, CatalogItem, QueryDef } from './types';
export type { ParamError } from './schema';
export type { SimBackend, VehiclePoint, SignalNow, LaneData } from './simBackend';
export { buildLaneTable, type LaneTable } from './laneTable';
export type { PollHandle } from './poll';
