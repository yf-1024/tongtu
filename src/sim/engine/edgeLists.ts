import type { VehicleStore } from './vehicles';

// 每条边上按弧长排序的车辆列表：双向链表，链接存在 VehicleStore.ahead / behind 里。
// front 是弧长最大（最靠近边终点）的车，rear 是弧长最小的车。

export class EdgeLists {
  readonly front: Int32Array;
  readonly rear: Int32Array;
  readonly count: Int32Array;

  constructor(edgeCount: number) {
    this.front = new Int32Array(edgeCount).fill(-1);
    this.rear = new Int32Array(edgeCount).fill(-1);
    this.count = new Int32Array(edgeCount);
  }

  /**
   * 把车辆按弧长插入边 e 的列表，并设置 store.edge。从队尾往前找位置：
   * 驶入一条边的车几乎总在队尾，所以通常一步就找到。弧长相同时排在已有车辆后面。
   */
  insert(store: VehicleStore, slot: number, e: number): void {
    const s = store.s[slot]!;
    let ahead = this.rear[e]!;
    let behind = -1;
    while (ahead !== -1 && store.s[ahead]! < s) {
      behind = ahead;
      ahead = store.ahead[ahead]!;
    }
    store.ahead[slot] = ahead;
    store.behind[slot] = behind;
    if (ahead === -1) this.front[e] = slot;
    else store.behind[ahead] = slot;
    if (behind === -1) this.rear[e] = slot;
    else store.ahead[behind] = slot;
    store.edge[slot] = e;
    this.count[e]!++;
  }

  /** 边 e 上车头弧长大于 s0 的第一辆车（最靠后的那辆）；没有为 -1。 */
  firstBeyond(store: VehicleStore, e: number, s0: number): number {
    let v = this.rear[e]!;
    while (v !== -1 && store.s[v]! <= s0) v = store.ahead[v]!;
    return v;
  }

  remove(store: VehicleStore, slot: number): void {
    const e = store.edge[slot]!;
    const ahead = store.ahead[slot]!;
    const behind = store.behind[slot]!;
    if (ahead === -1) this.front[e] = behind;
    else store.behind[ahead] = behind;
    if (behind === -1) this.rear[e] = ahead;
    else store.ahead[behind] = ahead;
    store.ahead[slot] = -1;
    store.behind[slot] = -1;
    this.count[e]!--;
  }
}
