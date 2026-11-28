import { EDGE_CONNECTION } from '../../graph/types';
import { VEHICLE_BIKE } from '../../../core/vehicleTypes';
import type { EngineState } from '../state';
import { J_WAIT_CONTROL, J_WAIT_EXIT } from './rules';

// 防死锁兜底的第三部分：出口车道排满造成的环形互等。环上每条车道的队首都在停止线前等下一条车道的出口空位，
// 而下一条车道已排满、它的队首也在等再下一条，没有一辆车能动，其他兜底（deadlock.ts、stuck.ts）都不处理这种等待。
// 每隔 gridlockCheckInterval 秒从等出口超过 gridlockWait 的车出发，沿"在等谁"找环；
// 找到环就让环里等得最久的一辆机动车（环上全是自行车时是自行车）离开路网（计入 gridlockRemovals），环上每辆车前进一格，环重新转动。

export class GridlockBreaker {
  /** 上次检查的模拟时刻。 */
  private lastCheck = 0;
  /** 本次检查里已经走过的车辆槽位（stamp 与 checkId 相等表示走过）。 */
  private stamp: Int32Array = new Int32Array(0);
  /** 本次检查里这辆车在当前路径上的序号。 */
  private order: Int32Array = new Int32Array(0);
  private checkId = 0;
  private readonly path: number[] = [];

  constructor(private readonly st: EngineState) {}

  /**
   * 车辆 v 在等谁：静止的前车；队首则等下一条边上的最后一辆车。
   * 下一条是车道边（没有路口的接缝）就直接看它；下一条是连接边时，只有停止线前在等出口或等灯的车才算，
   * 等冲突、等行人的车随时会走，不算；已在连接边上的车等出口车道上的最后一辆车。
   */
  private waitingFor(v: number): number {
    const { g, store, lists, nav, config: c } = this.st;
    if (store.v[v]! >= c.waitSpeed) return -1;
    const ahead = store.ahead[v]!;
    if (ahead !== -1) return store.v[ahead]! >= c.waitSpeed ? -1 : ahead;
    const e = store.edge[v]!;
    let target = -1;
    // 红灯、已在连接边上的车只有出口车道真的放不下它才算在等出口，否则绿灯或冲突方走后它就能走
    let needNoRoom = true;
    if (g.edgeKind[e] === EDGE_CONNECTION) target = g.edgeOutLane[e]!;
    else {
      const next = nav.next(v, e, store.cursor[v]!);
      if (next === -1) return -1;
      if (g.edgeKind[next] !== EDGE_CONNECTION) {
        target = next;
        needNoRoom = false;
      } else if (store.junctionState[v] === J_WAIT_EXIT) {
        target = g.edgeOutLane[next]!;
        needNoRoom = false;
      } else if (store.junctionState[v] === J_WAIT_CONTROL) target = g.edgeOutLane[next]!;
    }
    if (target === -1) return -1;
    const r = lists.rear[target]!;
    if (r === -1 || store.v[r]! >= c.waitSpeed) return -1;
    if (needNoRoom && store.s[r]! - store.length[r]! >= store.length[v]! + c.idmMinGap) return -1;
    return r;
  }

  /** 到了检查时刻就检查一次；返回本次移除的车数。 */
  update(): number {
    const { store, time, config: c } = this.st;
    if (time - this.lastCheck < c.gridlockCheckInterval) return 0;
    this.lastCheck = time;
    if (this.stamp.length < store.capacity) {
      this.stamp = new Int32Array(store.capacity);
      this.order = new Int32Array(store.capacity);
      this.checkId = 0;
    }
    this.checkId++;
    let removed = 0;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1 || this.stamp[v] === this.checkId) continue;
      if (store.junctionState[v] !== J_WAIT_EXIT || store.junctionWait[v]! < c.gridlockWait) continue;
      removed += this.walk(v);
    }
    return removed;
  }

  private walk(start: number): number {
    const { store } = this.st;
    const path = this.path;
    path.length = 0;
    let v = start;
    while (v !== -1 && this.stamp[v] !== this.checkId) {
      this.stamp[v] = this.checkId;
      this.order[v] = path.length;
      path.push(v);
      v = this.waitingFor(v);
    }
    // 走到静止车辆以外的地方，或走进本次检查里别的路径：没有新环
    if (v === -1 || this.order[v]! >= path.length || path[this.order[v]!] !== v) return 0;
    // 优先移除机动车；环上全是自行车时（非机动车道沿横道掉头连成的短回路）移除等得最久的自行车，否则这种环永远解不开
    let victim = -1;
    let bike = -1;
    for (let i = this.order[v]!; i < path.length; i++) {
      const w = path[i]!;
      if (store.junctionState[w] !== J_WAIT_EXIT) continue;
      if (store.type[w] === VEHICLE_BIKE) {
        if (bike === -1 || store.junctionWait[w]! > store.junctionWait[bike]!) bike = w;
      } else if (victim === -1 || store.junctionWait[w]! > store.junctionWait[victim]!) victim = w;
    }
    if (victim === -1) victim = bike;
    if (victim === -1) return 0;
    if (store.type[victim] === VEHICLE_BIKE) {
      const { biking } = this.st;
      biking.dropRider(store.s[victim]!, biking.routes.mixed[store.edge[victim]!] === 1);
    }
    this.st.removeVehicle(victim);
    return 1;
  }
}
