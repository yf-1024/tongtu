/**
 * 渲染层读车辆快照用的接口（render 不依赖 sim，由 app 把模拟的快照传进来）。
 * 坐标是 core 坐标：x、y、z 是车身中心，已含变道的横向偏移；heading 是从 +x 起逆时针的方向角（弧度）。
 * 两份快照里车辆的顺序可能不同，按 id 对应同一辆车。
 */
export interface VehicleSnapshot {
  /** 模拟时间（秒）。 */
  readonly time: number;
  readonly count: number;
  id(k: number): number;
  x(k: number): number;
  y(k: number): number;
  z(k: number): number;
  heading(k: number): number;
  /** 车型（core/vehicleTypes.ts 的 VEHICLE_*）。 */
  type(k: number): number;
}
