import { bezierTangent } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { dot, neg } from '../math/vec';
import type { NodeId, SegmentId } from './types';
import type { NetworkView } from './view';

// 路径选择（拆除拖选用，docs/design/roads.md"拆除工具"；别的拖选操作可复用）：起点段到终点段之间在路段图上的最短路。

/** 换路段时的转弯代价上限（米）。远小于任何真实的绕路差，只在两条路长度几乎一样时决定走哪条。 */
const TURN_PENALTY_M = 0.3;
/** 横断面（道路等级）不同的代价（米）。 */
const CLASS_PENALTY_M = 0.1;

/** 节点 nid 处路段 sid "离开节点"的单位切向。 */
function leaving(view: NetworkView, sid: SegmentId, nid: NodeId): Vec2 {
  const seg = view.getSegment(sid)!;
  const bz = view.getCurve(sid)!.bezier;
  return seg.start === nid ? bezierTangent(bz, 0) : neg(bezierTangent(bz, 1));
}

/** 在节点 nid 从路段 a 换到路段 b 的附加代价：转得越急越大，换了横断面再加一点。 */
function turnCost(view: NetworkView, nid: NodeId, a: SegmentId, b: SegmentId): number {
  const straight = -dot(leaving(view, a, nid), leaving(view, b, nid)); // 直行 = 1，掉头 = -1
  const turn = ((1 - Math.max(-1, Math.min(1, straight))) / 2) * TURN_PENALTY_M;
  const cls = view.getSegment(a)!.crossSectionId === view.getSegment(b)!.crossSectionId ? 0 : CLASS_PENALTY_M;
  return turn + cls;
}

/** 状态 = (路段, 已走出的那个端点)。 */
interface State {
  readonly seg: SegmentId;
  readonly exit: NodeId;
  readonly cost: number;
}

/** 二叉最小堆（按 cost）。 */
class Heap {
  private readonly a: State[] = [];
  get size(): number {
    return this.a.length;
  }
  push(s: State): void {
    const a = this.a;
    let i = a.push(s) - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p]!.cost <= s.cost) break;
      a[i] = a[p]!;
      i = p;
    }
    a[i] = s;
  }
  pop(): State {
    const a = this.a;
    const top = a[0]!;
    const last = a.pop()!;
    if (a.length > 0) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= a.length) break;
        if (c + 1 < a.length && a[c + 1]!.cost < a[c]!.cost) c++;
        if (a[c]!.cost >= last.cost) break;
        a[i] = a[c]!;
        i = c;
      }
      a[i] = last;
    }
    return top;
  }
}

/**
 * 从路段 from 到路段 to 沿路网连通的最短路段序列（含两端），沿途路口和接缝节点都能穿过，
 * 代价 = 中间各段长度之和（两端段不计），长度相差不到约 0.3 m 时优先直行延续、同横断面，避免在路口拐去旁边的路。
 * 序列按 from → to 排列，不考虑路段方向（拆路不分单双向）。两段不连通返回 null；from 与 to 相同返回 [from]。
 */
export function segmentPath(view: NetworkView, from: SegmentId, to: SegmentId): SegmentId[] | null {
  if (from === to) return [from];
  const a = view.getSegment(from);
  const b = view.getSegment(to);
  if (!a || !b) return null;
  const best = new Map<string, number>();
  const prev = new Map<string, string>();
  const key = (s: SegmentId, n: NodeId) => `${s}:${n}`;
  const heap = new Heap();
  for (const n of [a.start, a.end]) {
    best.set(key(from, n), 0);
    heap.push({ seg: from, exit: n, cost: 0 });
  }
  while (heap.size > 0) {
    const cur = heap.pop();
    const k = key(cur.seg, cur.exit);
    if (cur.cost > best.get(k)!) continue;
    if (cur.seg === to) {
      const out: SegmentId[] = [];
      for (let p: string | undefined = k; p !== undefined; p = prev.get(p)) out.push(Number(p.split(':')[0]));
      return out.reverse();
    }
    const node = view.getNode(cur.exit);
    if (!node) continue;
    for (const sid of node.segments) {
      if (sid === cur.seg) continue;
      const seg = view.getSegment(sid);
      if (!seg) continue;
      const other = seg.start === cur.exit ? seg.end : seg.start;
      const cost = cur.cost + (sid === to ? 0 : (view.getCurve(sid)?.length ?? 0)) + turnCost(view, cur.exit, cur.seg, sid);
      const nk = key(sid, other);
      if (cost < (best.get(nk) ?? Infinity)) {
        best.set(nk, cost);
        prev.set(nk, k);
        heap.push({ seg: sid, exit: other, cost });
      }
    }
  }
  return null;
}
