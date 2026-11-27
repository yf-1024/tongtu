import { VEHICLE_BIKE } from '../../../core/vehicleTypes';
import type { EngineState } from '../state';
import type { ConnectionClaims } from './claims';
import { FLAG_JUNCTION_FORCED } from '../vehicles';

// 防死锁兜底的第一部分：停止线前因冲突等待的车。路口里没有车在动、有车因冲突累计等待超过 deadlockWait 时，
// 让因冲突等待最久的车先走（标记 FLAG_JUNCTION_FORCED）。第二部分（停在路口里互相避让的车）见 stuck.ts。

export class DeadlockWatch {
  /** 每个路口：本步是否有车在动、等待最久的车（只算因冲突等待的）。 */
  private readonly active: Uint8Array;
  private readonly waiter: Int32Array;
  private readonly touched: Int32Array;
  private touchedCount = 0;
  private readonly mark: Uint8Array;

  constructor(
    private readonly st: EngineState,
    junctionCount: number,
  ) {
    this.active = new Uint8Array(junctionCount);
    this.waiter = new Int32Array(junctionCount).fill(-1);
    this.touched = new Int32Array(junctionCount);
    this.mark = new Uint8Array(junctionCount);
  }

  clear(): void {
    for (let i = 0; i < this.touchedCount; i++) {
      const j = this.touched[i]!;
      this.active[j] = 0;
      this.waiter[j] = -1;
      this.mark[j] = 0;
    }
    this.touchedCount = 0;
  }

  /** 路口 j 本步有车在动。 */
  markActive(j: number): void {
    this.touch(j);
    this.active[j] = 1;
  }

  /** 车辆 v 在路口 j 的停止线前因冲突等待：记下因冲突等待最久的一辆。 */
  noteWaiter(j: number, v: number): void {
    const store = this.st.store;
    this.touch(j);
    const w = this.waiter[j]!;
    if (w === -1 || store.conflictWait[v]! > store.conflictWait[w]!) this.waiter[j] = v;
  }

  /** 放行没有车在动的路口里因冲突等待最久、累计超过 deadlockWait 的车，逐辆交给 onBreak（车辆槽位、冲突方里是否有自行车）。 */
  release(claims: ConnectionClaims, onBreak: (v: number, conflictBike: boolean) => void): void {
    const store = this.st.store;
    for (let i = 0; i < this.touchedCount; i++) {
      const j = this.touched[i]!;
      const w = this.waiter[j]!;
      if (this.active[j] === 1 || w === -1) continue;
      if (store.conflictWait[w]! < this.st.config.deadlockWait) continue;
      store.flags[w]! |= FLAG_JUNCTION_FORCED;
      claims.markCommitted(store.junctionEdge[w]!);
      this.active[j] = 1;
      onBreak(w, this.conflictsWithBike(claims, store.junctionEdge[w]!));
    }
  }

  /** 与连接边 conn 冲突的连接边上登记的车里有没有自行车。 */
  private conflictsWithBike(claims: ConnectionClaims, conn: number): boolean {
    const { g, store } = this.st;
    for (let i = g.edgeConflictStart[conn]!; i < g.edgeConflictStart[conn + 1]!; i++) {
      const k = g.edgeConflicts[i]!;
      const other = g.conflictA[k] === conn ? g.conflictB[k]! : g.conflictA[k]!;
      for (let q = claims.head[other]!; q !== -1; q = claims.next[q]!) if (store.type[claims.vehicle[q]!] === VEHICLE_BIKE) return true;
    }
    return false;
  }

  private touch(j: number): void {
    if (this.mark[j] === 1) return;
    this.mark[j] = 1;
    this.touched[this.touchedCount++] = j;
  }
}
