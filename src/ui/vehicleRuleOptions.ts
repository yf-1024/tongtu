import { BANNABLE_VEHICLE_TYPES, VEHICLE_SPECS, VEHICLE_TYPE_COUNT } from '../core/vehicleTypes';
import { BUILTIN_CROSS_SECTIONS } from '../core/network/crossSections';
import type { RoadClass } from '../core/network/types';

// 限速、限行面板里按车型的选项（docs/modules/traffic-edit.md"禁止变道、限速、车型限行、进口道加车道页"），纯函数，便于测试。

/** 限速档位（km/h）；null 表示按道路默认。 */
export const SPEED_OPTIONS: readonly (number | null)[] = [null, 20, 30, 40, 50, 60, 70, 80, 100, 120];

/** 批量规则里一个道路等级可选的默认限速：这个等级的横断面预设用过的限速，升序。 */
export function classSpeedOptions(roadClass: RoadClass): number[] {
  const speeds = new Set<number>();
  for (const cs of BUILTIN_CROSS_SECTIONS) if (cs.roadClass === roadClass) speeds.add(cs.speedLimitKmh);
  return [...speeds].sort((a, b) => a - b);
}

/** "除小客车外"一行的档位：null（同路段限速）和低于路段生效限速 limitKmh 的档位；不低于它的设了也不起作用。 */
export function otherSpeedOptions(limitKmh: number): (number | null)[] {
  return [null, ...SPEED_OPTIONS.filter((v): v is number => v !== null && v < limitKmh)];
}

/** 限行面板逐个列出的车型：编号和名称（小客车不能禁）。 */
export const BANNABLE_TYPES: readonly { readonly type: number; readonly name: string }[] = Array.from(
  { length: VEHICLE_TYPE_COUNT },
  (_, type) => ({ type, name: VEHICLE_SPECS[type]!.name }),
).filter((t) => (BANNABLE_VEHICLE_TYPES >> t.type) & 1);

/** 把限行掩码 mask 里车型 type 的位设成 banned。 */
export function setBan(mask: number, type: number, banned: boolean): number {
  return banned ? mask | (1 << type) : mask & ~(1 << type);
}
