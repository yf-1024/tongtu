// 寻路的优先队列：按键分桶，桶内取最小。
// 一致的启发值下出堆的键单调不减，桶指针只向前走；每个桶里平均只有一两项，入队是 O(1) 的链表头插，
// 出队扫一遍当前桶取最小。二叉堆每次出入队要沿堆高下滤上滤，分支预测失败多，一次寻路几千次入堆时是最大的单项开销。
// 出队顺序与二叉堆一致（键不同时按键从小到大），只有键完全相等的项的先后可能不同。

/** 桶宽（秒）。寻路代价是秒，一次寻路的键跨度几百秒，桶宽 0.25 s 时每个桶一两项。 */
const BUCKET_WIDTH = 0.25;
const INV_WIDTH = 1 / BUCKET_WIDTH;
/** 桶数上限：键超出的项放进最后一个桶，在桶内仍按键取最小，只是慢一些。 */
const MAX_BUCKETS = 1 << 20;

export class BucketQueue {
  size = 0;
  private heads = new Int32Array(1024).fill(-1);
  private entryNode: Int32Array;
  private entryKey: Float64Array;
  private entryNext: Int32Array;
  /** 已用的项数；出队的项不回收，下一次 clear 时一起重置。 */
  private used = 0;
  private cur = 0;
  private maxBucket = -1;

  constructor(capacity: number) {
    const n = Math.max(64, capacity);
    this.entryNode = new Int32Array(n);
    this.entryKey = new Float64Array(n);
    this.entryNext = new Int32Array(n);
  }

  /** 自上次 clear 起入队的次数。 */
  get pushed(): number {
    return this.used;
  }

  clear(): void {
    if (this.maxBucket >= this.cur) this.heads.fill(-1, this.cur, this.maxBucket + 1);
    this.size = 0;
    this.used = 0;
    this.cur = 0;
    this.maxBucket = -1;
  }

  push(node: number, key: number): void {
    let b = (key * INV_WIDTH) | 0;
    // 键超过 int32 时 | 0 会变成负数或错值，一并当作最后一个桶
    if (!(key < MAX_BUCKETS * BUCKET_WIDTH)) b = MAX_BUCKETS - 1;
    // 浮点误差让键略小于已出队的键时放进当前桶，下一次出队取到
    if (b < this.cur) b = this.cur;
    if (b >= this.heads.length) this.growHeads(b + 1);
    if (this.used >= this.entryNode.length) this.growEntries();
    const e = this.used++;
    this.entryNode[e] = node;
    this.entryKey[e] = key;
    this.entryNext[e] = this.heads[b]!;
    this.heads[b] = e;
    if (b > this.maxBucket) this.maxBucket = b;
    this.size++;
  }

  /** 取出键最小的项的顶点；调用前要保证 size > 0。 */
  pop(): number {
    const heads = this.heads;
    let b = this.cur;
    while (heads[b] === -1) b++;
    this.cur = b;
    const keys = this.entryKey;
    const next = this.entryNext;
    let best = heads[b]!;
    let bestPrev = -1;
    let bestKey = keys[best]!;
    let prev = best;
    for (let e = next[best]!; e !== -1; prev = e, e = next[e]!) {
      const k = keys[e]!;
      if (k < bestKey) {
        best = e;
        bestPrev = prev;
        bestKey = k;
      }
    }
    if (bestPrev === -1) heads[b] = next[best]!;
    else next[bestPrev] = next[best]!;
    this.size--;
    return this.entryNode[best]!;
  }

  private growHeads(min: number): void {
    const n = Math.min(MAX_BUCKETS, Math.max(min, this.heads.length * 2));
    const bigger = new Int32Array(n).fill(-1);
    bigger.set(this.heads);
    this.heads = bigger;
  }

  private growEntries(): void {
    const n = this.entryNode.length * 2;
    const node = new Int32Array(n);
    node.set(this.entryNode);
    this.entryNode = node;
    const key = new Float64Array(n);
    key.set(this.entryKey);
    this.entryKey = key;
    const next = new Int32Array(n);
    next.set(this.entryNext);
    this.entryNext = next;
  }
}
