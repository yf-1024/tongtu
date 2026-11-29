import { VEHICLE_BIKE } from '../../../core/vehicleTypes';
import type { EngineState } from '../state';
import { J_WAIT_EXIT } from './rules';

// 防死锁兜底的第三部分：在停止线前等出口太久的车离开路网。过饱和时出口车道排满，队首在停止线前等下一条车道的空位；
// 几条车道首尾相接时（机动车绕街区的环、非机动车道沿横道掉头连成的回路）没有一辆车能动，其他兜底（deadlock.ts、stuck.ts）都不处理。
// 每隔 gridlockCheckInterval 秒，把停着、在停止线前等出口、junctionWait（驶近停止线后的等待，不含等灯、等行人）超过 gridlockWait 的车
// 全部移除（计入 gridlockRemovals）。
// 按时间而不是找环（M5.7-P9 实测）：几百辆的环一次移除一辆、甚至一次移除环上所有队首，空出的位置马上被后车补满，环又停住；
// 补上来的车在停止线附近已排了同样久，下次检查接着移除，直到车流重新动起来。按前进距离判断也不行：环上任何一处移除车，
// 整个环都往前挪一格，排着的车一直在挪，前进距离攒够了就不算卡住。

export class GridlockBreaker {
  /** 上次检查的模拟时刻。 */
  private lastCheck = 0;

  constructor(private readonly st: EngineState) {}

  /** 到了检查时刻就检查一次；返回本次移除的车数。 */
  update(): number {
    const { store, time, config: c, biking } = this.st;
    if (time - this.lastCheck < c.gridlockCheckInterval) return 0;
    this.lastCheck = time;
    let removed = 0;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1 || store.junctionState[v] !== J_WAIT_EXIT) continue;
      if (store.junctionWait[v]! < c.gridlockWait || store.v[v]! >= c.waitSpeed) continue;
      if (store.type[v] === VEHICLE_BIKE) biking.dropRider(store.s[v]!, biking.routes.mixed[store.edge[v]!] === 1);
      this.st.removeVehicle(v);
      removed++;
    }
    return removed;
  }
}
