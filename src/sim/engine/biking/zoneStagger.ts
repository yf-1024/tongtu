// 二次过街待行区里自行车左右错开停放（docs/modules/bikes-columns.md"待行区里错开"）。
// 待行区里的车按到达顺序单双号分到列中心两侧（zoneSide），横向偏移 zoneOffset 向 ±STAGGER_OFFSET 缓慢靠拢；相邻两车在两侧时车身不相交，
// 前后车头间距只需 STAGGER_PITCH，同一侧的车隔一辆，间距 2 × STAGGER_PITCH 大于车长。

import { VEHICLE_SPECS, VEHICLE_BIKE } from '../../../core/vehicleTypes';

/**
 * 自行车在待行区里等待时的静止间距（米）：工程取值。CJJ 152 第 4.5.8 条及条文说明、CJJ 37 对待行区内的车距没有数值规定，
 * 并排和前后紧挨着等的自行车间距远小于跟驰的 idmMinGap。
 */
export const BIKE_ZONE_GAP = 0.2;
/** 待行区里自行车偏离列中心的距离上限（米）：两侧的车相距 0.6 m，刚好是车宽。 */
export const STAGGER_OFFSET = 0.3;
/** 列宽放不下 STAGGER_OFFSET 时能错开的最小偏移（米）：对应列宽 1.1 m，两侧的车车身相距不到车宽的部分（示例城市列宽 1.167 m 时 3 cm）不当作相交。 */
const STAGGER_MIN = 0.25;
/** 错开停放时前后相邻两车的车头间距（米）；隔一辆的同侧两车间距 2 m，车长 1.9 m，留 0.1 m。 */
export const STAGGER_PITCH = 1;
/** 横向偏移变化的速度（米/秒）。 */
export const STAGGER_RATE = 0.3;
/** 车头越过待行区前端这么远（米）之后才开始回到列中心：同一排的后车车头在前车车头后约 STAGGER_PITCH 处，前车车尾已让开。 */
export const STAGGER_RELEASE = 1.2;
/** 回到列中心之前，前后带偏移的车在车身前后方向上至少要离开这么远（米）。 */
export const STAGGER_CLEAR = 0.3;
/** 两车横向偏移之差不小于它时车身不相交，前车按缩短的车长算；不大于 STAGGER_SEP_NONE 时按整车长算，之间线性过渡（米）。 */
const STAGGER_SEP_FULL = 0.55;
const STAGGER_SEP_NONE = 0.4;

const BIKE_WIDTH = VEHICLE_SPECS[VEHICLE_BIKE]!.width;

/** 列宽 columnWidth（米）的待行区里车偏离列中心的距离：车身贴着列边，最多 STAGGER_OFFSET；放不下 STAGGER_MIN 时不错开，返回 0。 */
export function staggerOffsetFor(columnWidth: number): number {
  const off = Math.min(STAGGER_OFFSET, (columnWidth - BIKE_WIDTH) / 2);
  return off >= STAGGER_MIN - 1e-9 ? off : 0;
}

/**
 * 跟车时前车 leader 可以少算的车长（米）：两车在待行区里分在两侧时，后车车头可以到前车车头后 STAGGER_PITCH 处，
 * 前车只算 STAGGER_PITCH 减静止间距那么长；没错开时为 0。
 */
export function staggerRelief(zoneOffset: Float64Array, length: Float64Array, follower: number, leader: number): number {
  const a = zoneOffset[follower]!;
  const b = zoneOffset[leader]!;
  if (a === 0 || b === 0) return 0;
  const sep = Math.abs(a - b);
  if (sep <= STAGGER_SEP_NONE) return 0;
  const f = Math.min(1, (sep - STAGGER_SEP_NONE) / (STAGGER_SEP_FULL - STAGGER_SEP_NONE));
  return f * Math.max(0, length[leader]! - (STAGGER_PITCH - BIKE_ZONE_GAP));
}
