// 车型（决策记录"基础车型"）：四种机动车和自行车。渲染、模拟、界面共用的静态数据；加速度、最高车速这类行为参数在 sim/engine/vehicleTypes.ts。

/** 车型编号：小客车、小货车、大货车、大客车、自行车。快照里存这个编号，顺序不能改。 */
export const VEHICLE_CAR = 0;
export const VEHICLE_SMALL_TRUCK = 1;
export const VEHICLE_TRUCK = 2;
export const VEHICLE_BUS = 3;
/** 自行车不在交通组成里，由自行车出行单独生成（提案"行人和自行车全路径出行"第 2.3 节）。 */
export const VEHICLE_BIKE = 4;
export const VEHICLE_TYPE_COUNT = 5;
/** 机动车车型数：编号 0 … MOTOR_TYPE_COUNT-1 是机动车，交通组成只分这几种。 */
export const MOTOR_TYPE_COUNT = 4;

export interface VehicleSpec {
  readonly name: string;
  /** 外廓尺寸（米）。 */
  readonly length: number;
  readonly width: number;
  readonly height: number;
  /** 路口掉头路径的最小转弯半径（米）：掉头连接的半径（LaneConnection.uturnRadius）小于它时这种车不走。 */
  readonly minUturnRadius: number;
}

/**
 * 大型车按 CJJ 37-2012 表 3.3.1 的设计车辆：12 × 2.5 × 4.0 m。小客车取常见中型轿车的量级 4.8 × 1.8 × 2.0 m，
 * 不取表里的设计车辆值 6 m（轩逸约 4.64 × 1.76～1.82，秦 PLUS 旧款 4.765 × 1.837、新款 4.84 × 1.90）。
 * 表里没有小货车：长度取 6 m，宽、高取轻型货车的常见量级。大客车高度取 3.5 m（不超过表值）。
 * 最小掉头半径：大型车取 12 m、6 m 长的小货车取 7 m，按 JTG D20-2017 条文说明图 10-5～10-7 的车轴中心转弯半径
 * （大型客车 12.37 m、载重汽车 12.40 m、6 m 长的设计小客车 7.29 m）取整；小客车取掉头半径候选的下限 3 m（M5-P20，游戏简化）。
 */
export const VEHICLE_SPECS: readonly VehicleSpec[] = [
  { name: '小客车', length: 4.8, width: 1.8, height: 2.0, minUturnRadius: 3 },
  { name: '小货车', length: 6, width: 2.0, height: 2.4, minUturnRadius: 7 },
  { name: '大货车', length: 12, width: 2.5, height: 4.0, minUturnRadius: 12 },
  { name: '大客车', length: 12, width: 2.5, height: 3.5, minUturnRadius: 12 },
  // CJJ 37-2012 表 3.3.1 自行车 1.93 × 0.60 × 2.25 m（高含骑车人），长取 1.9 m；掉头半径取 1 m，任何掉头连接都能走
  { name: '自行车', length: 1.9, width: 0.6, height: 2.25, minUturnRadius: 1 },
];

/** 交通组成的默认比例（和为 1，MOTOR_TYPE_COUNT 项）：城市路网上小客车占大头，其余三种各占个位数百分比。没有规范依据。 */
export const DEFAULT_VEHICLE_MIX: readonly number[] = [0.85, 0.07, 0.05, 0.03];

/** 掉头半径比较的容差（米）：半圆路径的半径是横向距离的一半，浮点误差不应让刚好够的车型走不了。 */
const UTURN_RADIUS_TOLERANCE = 0.01;

/** 半径为 radius 的掉头连接允许哪些车型走：位 i 为车型 i。 */
export function uturnTypeMask(radius: number): number {
  let mask = 0;
  for (let i = 0; i < VEHICLE_TYPE_COUNT; i++) if (VEHICLE_SPECS[i]!.minUturnRadius <= radius + UTURN_RADIUS_TOLERANCE) mask |= 1 << i;
  return mask;
}

/** 全部车型都能走的掩码。 */
export const ALL_VEHICLE_TYPES = (1 << VEHICLE_TYPE_COUNT) - 1;

/** 全部机动车车型的掩码。 */
export const MOTOR_TYPES = (1 << MOTOR_TYPE_COUNT) - 1;

/** 自行车的掩码。 */
export const BIKE_TYPES = 1 << VEHICLE_BIKE;

/** 货车（载货汽车）的车型掩码：靠右行驶、禁止载货汽车驶入标志都针对它们。 */
export const TRUCK_TYPES = (1 << VEHICLE_SMALL_TRUCK) | (1 << VEHICLE_TRUCK);

/** 路段限行能禁的车型掩码：小客车以外的车型（含自行车）。小客车全禁了这段路就不是给机动车走的，不提供。 */
export const BANNABLE_VEHICLE_TYPES = ALL_VEHICLE_TYPES & ~(1 << VEHICLE_CAR);

/** 车型 type 是不是货车。 */
export function isTruck(type: number): boolean {
  return ((TRUCK_TYPES >> type) & 1) === 1;
}

/** 车型名称；编号越界时为"未知"。 */
export function vehicleTypeName(type: number): string {
  return VEHICLE_SPECS[type]?.name ?? '未知';
}

/**
 * 把交通组成（机动车）折成累计阈值：随机数 u（[0, 1)）落在 [阈值[i-1], 阈值[i]) 内就是车型 i。
 * 比例按总和归一化；总和不是正数时全部取小客车。
 */
export function mixThresholds(mix: readonly number[]): Float64Array {
  const out = new Float64Array(MOTOR_TYPE_COUNT);
  let total = 0;
  for (let i = 0; i < MOTOR_TYPE_COUNT; i++) total += Math.max(0, mix[i] ?? 0);
  if (!(total > 0)) return out.fill(1);
  let acc = 0;
  for (let i = 0; i < MOTOR_TYPE_COUNT; i++) {
    acc += Math.max(0, mix[i] ?? 0) / total;
    out[i] = acc;
  }
  out[MOTOR_TYPE_COUNT - 1] = 1;
  return out;
}

/** 随机数 u（[0, 1)）对应的车型。 */
export function pickVehicleType(thresholds: Float64Array, u: number): number {
  for (let i = 0; i < MOTOR_TYPE_COUNT - 1; i++) if (u < thresholds[i]!) return i;
  return MOTOR_TYPE_COUNT - 1;
}

/**
 * 界面上拖动车型 index 的份额到 percent（整数百分比）：其余车型按原比例分摊剩下的 100 − percent，总和保持 100。
 * 其余车型原来都是 0 时，剩下的份额给小客车（index 是小客车时给小货车）。取整的误差按最大余数法分配。
 */
export function setMixShare(percents: readonly number[], index: number, percent: number): number[] {
  const p = Math.min(100, Math.max(0, Math.round(percent)));
  const out = percents.map((x) => x);
  out[index] = p;
  const rest = 100 - p;
  const others: number[] = [];
  for (let i = 0; i < MOTOR_TYPE_COUNT; i++) if (i !== index) others.push(i);
  const total = others.reduce((s, i) => s + (percents[i] ?? 0), 0);
  if (total <= 0) {
    const first = others[0]!;
    for (const i of others) out[i] = i === first ? rest : 0;
    return out;
  }
  // 最大余数法：每种先取整数部分，剩下的份额依次给小数部分最大的，拖动时误差不会总落在同一种车型上
  const parts = others.map((i) => ({ i, exact: ((percents[i] ?? 0) * rest) / total }));
  let given = 0;
  for (const x of parts) {
    out[x.i] = Math.floor(x.exact);
    given += out[x.i]!;
  }
  parts.sort((x, y) => y.exact - Math.floor(y.exact) - (x.exact - Math.floor(x.exact)));
  for (let k = 0; k < rest - given; k++) out[parts[k]!.i]!++;
  return out;
}
