import { VEHICLE_TYPE_COUNT } from '../../core/vehicleTypes';

// 车型的行为参数（docs/modules/vehicles.md"车型"）。尺寸在 core/vehicleTypes.ts。
// 最大加速度按真实车辆标定，依据见决策记录 2026-11-24-车辆加速度按真实车辆标定.md。舒适减速度、最小间距、车头时距不分车型。

export interface VehicleDynamics {
  /** IDM 的最大加速度（m/s²）。 */
  readonly accel: number;
  /** 最高车速（m/s）。 */
  readonly maxSpeed: number;
}

const KMH = 1 / 3.6;

export const VEHICLE_DYNAMICS: readonly VehicleDynamics[] = [
  { accel: 2.5, maxSpeed: 120 * KMH },
  { accel: 1.6, maxSpeed: 100 * KMH },
  { accel: 0.8, maxSpeed: 80 * KMH },
  { accel: 1.1, maxSpeed: 100 * KMH },
  // 自行车：期望速度 3.5～5.5 m/s（CJJ 37 表 4.4.4 二、三级服务水平），最高车速取上限
  { accel: 1.0, maxSpeed: 5.5 },
];

if (VEHICLE_DYNAMICS.length !== VEHICLE_TYPE_COUNT) throw new Error('车型动力表与车型表个数不一致');
