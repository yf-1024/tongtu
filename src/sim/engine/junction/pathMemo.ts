import type { LaneGraph } from '../../graph/types';

// 路口里按两条连接边的路径算出的量（车身加宽 bodyWidth.ts、分流位置 diverge.ts）在载入车道图时逐个冲突、逐对连接边算，
// 大城市一次要两三秒。改路网换图时 JunctionControl 整个重建，而一次编辑通常只改一两个路口的路径，其余结果不变，
// 所以记住上一张图上的结果，换图时只重算路径变了的（M5.7-P11：编辑车道时每次换图模拟卡住约 3 s）。
// 边的编号每次编译都可能变，稳定键对上了路径也可能变（改横断面、拖动路段），所以按路径数据本身对应：
// 边长、各点的平面坐标和弧长按位相同的边算同一条，在它上面算出的结果逐位相同。
// 每条边只比一次（对到上一张图的哪条边），结果按边对的数字键查：几万个冲突逐个拼字符串键、比路径，查表本身就要近百毫秒。

interface PathSig {
  /** 散列，查上一张图里路径相同的边用。 */
  readonly key: string;
  /** 边长、各点 x、y、弧长的 Float64 位模式，按位比较（区分 -0 与 0）。 */
  readonly bits: Uint32Array;
}

interface Entry {
  readonly extra: readonly number[];
  readonly value: readonly number[];
}

/** 一张车道图上的签名和结果。 */
class GraphMemo {
  readonly sigs: (PathSig | undefined)[];
  /** 散列 → 算过签名的边（散列相同时再按位比较）。只收算过签名的边，有结果的边都在里面。 */
  readonly byKey = new Map<string, number[]>();
  /** 种类 → 边对 a × edgeCount + b → 结果（同一对边可能有几个：两条路径交叉两次，或 extra 不同）。 */
  readonly tables = new Map<string, Map<number, Entry[]>>();
  /** 每条边对到上一张图的哪条边：-2 还没对，-1 没有路径相同的。 */
  readonly prevEdge: Int32Array;

  constructor(readonly g: LaneGraph) {
    this.sigs = new Array<PathSig | undefined>(g.edgeCount);
    this.prevEdge = new Int32Array(g.edgeCount).fill(-2);
  }

  sig(e: number): PathSig {
    let s = this.sigs[e];
    if (s) return s;
    const g = this.g;
    const p0 = g.pointStart[e]!;
    const p1 = g.pointStart[e + 1]!;
    const data = new Float64Array(1 + (p1 - p0) * 3);
    data[0] = g.edgeLength[e]!;
    for (let k = p0, i = 1; k < p1; k++) {
      data[i++] = g.points[k * 3]!;
      data[i++] = g.points[k * 3 + 1]!;
      data[i++] = g.pointS[k]!;
    }
    const bits = new Uint32Array(data.buffer);
    // 两路 FNV-1a 式散列；碰上了由按位比较兜住
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < bits.length; i++) {
      h1 = Math.imul(h1 ^ bits[i]!, 0x01000193);
      h2 = Math.imul(h2 ^ bits[i]!, 0x5bd1e995) ^ (h2 >>> 15);
    }
    s = { key: `${(h1 >>> 0).toString(36)}.${(h2 >>> 0).toString(36)}.${bits.length}`, bits };
    this.sigs[e] = s;
    const list = this.byKey.get(s.key);
    if (list) list.push(e);
    else this.byKey.set(s.key, [e]);
    return s;
  }

  table(kind: string): Map<number, Entry[]> {
    let t = this.tables.get(kind);
    if (!t) this.tables.set(kind, (t = new Map()));
    return t;
  }
}

function sameBits(x: Uint32Array, y: Uint32Array): boolean {
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

function sameExtra(x: readonly number[], y: readonly number[]): boolean {
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) if (!Object.is(x[i], y[i])) return false;
  return true;
}

function find(list: readonly Entry[] | undefined, extra: readonly number[]): Entry | undefined {
  if (!list) return undefined;
  for (const e of list) if (sameExtra(e.extra, extra)) return e;
  return undefined;
}

export class PathMemo {
  private current: GraphMemo | null = null;
  private previous: GraphMemo | null = null;

  /** 换到车道图 g：只留上一张图的结果，内存不随编辑次数增长。同一张图重复调用不做事。 */
  begin(g: LaneGraph): void {
    if (g === this.current?.g) return;
    this.previous = this.current;
    this.current = new GraphMemo(g);
  }

  /**
   * 边 a、b 的路径加上 extra（调用方的其余输入，全部列出）对应的结果；没算过时调 compute。
   * compute 只能读 a、b 的边长、点坐标 x、y 和点弧长，以及 extra 里的值。
   */
  get(kind: string, a: number, b: number, extra: readonly number[], compute: () => readonly number[]): readonly number[] {
    const cur = this.current!;
    const n = cur.g.edgeCount;
    const table = cur.table(kind);
    const list = table.get(a * n + b);
    const own = find(list, extra);
    if (own) return own.value;
    let entry = this.fromPrevious(kind, a, b, extra);
    if (!entry) {
      // 下一张图按签名对边，有结果的边都要有签名
      cur.sig(a);
      cur.sig(b);
      entry = { extra, value: compute() };
    }
    if (list) list.push(entry);
    else table.set(a * n + b, [entry]);
    return entry.value;
  }

  private fromPrevious(kind: string, a: number, b: number, extra: readonly number[]): Entry | undefined {
    const prev = this.previous;
    if (!prev) return undefined;
    const pa = this.prevEdge(prev, a);
    if (pa < 0) return undefined;
    const pb = this.prevEdge(prev, b);
    if (pb < 0) return undefined;
    return find(prev.tables.get(kind)?.get(pa * prev.g.edgeCount + pb), extra);
  }

  private prevEdge(prev: GraphMemo, e: number): number {
    const cur = this.current!;
    const known = cur.prevEdge[e]!;
    if (known !== -2) return known;
    const s = cur.sig(e);
    let found = -1;
    for (const p of prev.byKey.get(s.key) ?? []) {
      if (sameBits(prev.sigs[p]!.bits, s.bits)) {
        found = p;
        break;
      }
    }
    cur.prevEdge[e] = found;
    return found;
  }
}
