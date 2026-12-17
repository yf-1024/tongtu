import type { ParcelDoors } from '../core/parcels/doors';
import type { KeyedDoor } from './engine/doors/doors';
import { BlockCache } from '../core/blocks/BlockCache';
import { GeometryCache } from '../core/geometry/GeometryCache';
import { DoorPlanner } from '../core/parcels/doors';
import { ParcelCache } from '../core/parcels/ParcelCache';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import { tripParcels } from '../core/trips/tripParcels';
import type { Simulation } from './engine/Simulation';
import { DIR_BACKWARD, DIR_FORWARD } from './graph/types';

// 地块的门 → 模拟里的门（Simulation.syncDoors）。只有车行门进模拟；断头路成的门是普通路口，人行门由出行生成（#590）接步行和自行车。

/** 全部地块的车行门，key 是"标记点 id:vehicle"（每个地块最多一个车行门，门在 doors 里的序号会变，不用它）。 */
export function simDoors(list: readonly ParcelDoors[]): KeyedDoor[] {
  const out: KeyedDoor[] = [];
  for (const { marker, doors } of list) {
    for (const d of doors) {
      if (d.kind !== 'vehicle') continue;
      out.push({ key: `${marker.id}:vehicle`, spec: { segment: d.segment, direction: d.direction === 'forward' ? DIR_FORWARD : DIR_BACKWARD, x: d.point.x, y: d.point.y } });
    }
  }
  return out;
}

/** 已规划的地块（ParcelCache）的车行门和出行计划同步进模拟：先门后计划。无界面会话、measure、scenario-hash 和测试共用这一处。 */
export function syncParcelsToSim(sim: Simulation, parcels: ParcelCache, geometry: GeometryCache): void {
  const planned = new DoorPlanner(parcels, geometry).all();
  sim.syncDoors(simDoors(planned));
  sim.syncTripParcels(tripParcels(planned));
}

/** 路网里有地块标记点时，为它新建街坊和地块缓存并同步进模拟（路网不再修改的场景：measure、scenario-hash、测试）；没有标记点时什么也不做，模拟保持按出入口随机出车。 */
export function syncNetworkParcels(sim: Simulation, network: RoadNetwork, geometry: GeometryCache): void {
  if (network.parcelData.markerCount === 0) return;
  const blocks = new BlockCache(network, geometry);
  const parcels = new ParcelCache(network, blocks);
  syncParcelsToSim(sim, parcels, geometry);
  parcels.dispose();
  blocks.dispose();
}
