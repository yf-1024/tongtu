import type { ParcelDoors } from '../core/parcels/doors';
import type { KeyedDoor } from './engine/doors/doors';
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
