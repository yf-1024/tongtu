import { DIR_FORWARD, DIR_BACKWARD, type LaneGraph } from '../../graph/types';
import type { RouteGraph } from '../routing/routeGraph';
import type { Gateways } from './gateways';

// 换图时旧出入口对应到新图的哪个出入口（docs/modules/demand.md"换图时的出入口"）。出入口按节点 id 对应；
// 节点不再是断头时，看这条路是不是被延长或缩短了：
// - 延长：旧断头节点还在、多接了一条路段，沿新接的路段经过延续节点走到的断头端就是新出入口；
// - 延长后合成一段（笔直续画）：旧断头节点没了，旧路段合进了新图的一段路，
//   从旧断头那一侧沿合成的路段往外走到的断头端就是新出入口；
// - 缩短（撤销延长、删掉末端的路段）：旧断头节点没了，沿已删掉的路段往回走到的、新图里的断头端就是新出入口。
// 排队的出行、以这个出入口为终点的车都跟着搬过去。走到路口（≥ 3 条路段）或走不通时没有对应的出入口。

export interface GatewayMoves {
  /** 旧出入口编号 → 新出入口编号；没有为 -1。 */
  readonly map: Int32Array;
  /**
   * 延长时，从旧断头节点驶向新断头端经过的新图有向路段（按行驶顺序）；其他情况为 null。
   * 终点是这个出入口的车把它接在路线末尾。
   */
  readonly extension: readonly (readonly number[] | null)[];
}

interface Topology {
  /** 节点 → 连着的路段（只看车道边）。 */
  readonly segsAt: Map<number, number[]>;
  /** 路段 → [起点节点, 终点节点]。 */
  readonly ends: Map<number, [number, number]>;
}

function topology(g: LaneGraph): Topology {
  const segsAt = new Map<number, number[]>();
  const ends = new Map<number, [number, number]>();
  const touch = (node: number, seg: number) => {
    const list = segsAt.get(node);
    if (!list) segsAt.set(node, [seg]);
    else if (!list.includes(seg)) list.push(seg);
  };
  for (let e = 0; e < g.laneEdgeCount; e++) {
    const seg = g.edgeSegment[e]!;
    const from = g.edgeFromNode[e]!;
    const to = g.edgeToNode[e]!;
    touch(from, seg);
    touch(to, seg);
    // 正向车道从路段起点驶向终点，反向车道相反
    if (!ends.has(seg)) ends.set(seg, g.edgeDirection[e] === DIR_FORWARD ? [from, to] : [to, from]);
  }
  return { segsAt, ends };
}

export function gatewayMoves(
  oldG: LaneGraph,
  oldGw: Gateways,
  g: LaneGraph,
  rg: RouteGraph,
  gw: Gateways,
  segMap: ReadonlyMap<number, readonly number[]>,
): GatewayMoves {
  const map = new Int32Array(oldGw.count).fill(-1);
  const extension: (number[] | null)[] = new Array<number[] | null>(oldGw.count).fill(null);
  let oldTopo: Topology | null = null;
  let newTopo: Topology | null = null;
  let dsByKey: Map<number, number> | null = null;
  for (let i = 0; i < oldGw.count; i++) {
    const node = oldGw.node[i]!;
    const same = gw.byNode.get(node);
    if (same !== undefined) {
      map[i] = same;
      continue;
    }
    oldTopo ??= topology(oldG);
    newTopo ??= topology(g);
    if (!dsByKey) {
      dsByKey = new Map();
      for (let d = 0; d < rg.count; d++) dsByKey.set(rg.dsSegment[d]! * 2 + rg.dsDirection[d]!, d);
    }
    const found = newTopo.segsAt.has(node)
      ? followExtension(node, oldTopo, newTopo, gw, segMap, dsByKey)
      : followMergedExtension(node, oldTopo, newTopo, gw, segMap, dsByKey);
    if (found) {
      map[i] = found.gateway;
      extension[i] = found.path;
    } else if (!newTopo.segsAt.has(node)) {
      map[i] = followShortening(node, oldTopo, newTopo, gw, segMap);
    }
  }
  return { map, extension };
}

function followExtension(
  node: number,
  oldTopo: Topology,
  newTopo: Topology,
  gw: Gateways,
  segMap: ReadonlyMap<number, readonly number[]>,
  dsByKey: ReadonlyMap<number, number>,
): { gateway: number; path: number[] } | null {
  const kept = new Set<number>();
  for (const s of oldTopo.segsAt.get(node) ?? []) for (const x of segMap.get(s) ?? [s]) kept.add(x);
  const added = newTopo.segsAt.get(node)!.filter((s) => !kept.has(s));
  if (added.length !== 1) return null;
  return walkOut(added[0]!, node, newTopo, gw, dsByKey);
}

/**
 * 旧断头节点所在的路段被合进了新图的一段路（segMap 里接替它的路段，合并记录只写同向的部分，所以方向相同）：
 * 从旧断头那一侧沿接替的路段往外走。没有对应时返回 null（按缩短处理）。
 */
function followMergedExtension(
  node: number,
  oldTopo: Topology,
  newTopo: Topology,
  gw: Gateways,
  segMap: ReadonlyMap<number, readonly number[]>,
  dsByKey: ReadonlyMap<number, number>,
): { gateway: number; path: number[] } | null {
  const segs = oldTopo.segsAt.get(node);
  if (!segs || segs.length !== 1) return null;
  const old = segs[0]!;
  if (newTopo.ends.has(old)) return null;
  const list = segMap.get(old);
  if (!list || !list.length) return null;
  const atStart = oldTopo.ends.get(old)![0] === node;
  const seg = atStart ? list[0]! : list[list.length - 1]!;
  const ends = newTopo.ends.get(seg);
  if (!ends) return null;
  // 旧断头在旧路段起点时往路段起点方向（反向）走，在终点时往终点方向走；从合成路段这一侧的端点走起
  const from = atStart ? ends[1] : ends[0];
  return walkOut(seg, from, newTopo, gw, dsByKey);
}

/** 从节点 from 驶入路段 first、经过延续节点一直走到断头端（新出入口），记下经过的有向路段。 */
function walkOut(
  first: number,
  from: number,
  newTopo: Topology,
  gw: Gateways,
  dsByKey: ReadonlyMap<number, number>,
): { gateway: number; path: number[] } | null {
  const path: number[] = [];
  let seg = first;
  let at = from;
  for (let n = 0; n <= newTopo.ends.size; n++) {
    const [a, b] = newTopo.ends.get(seg)!;
    const forward = a === at;
    path.push(dsByKey.get(seg * 2 + (forward ? DIR_FORWARD : DIR_BACKWARD)) ?? -1);
    at = forward ? b : a;
    const j = gw.byNode.get(at);
    if (j !== undefined) return { gateway: j, path };
    const segs = newTopo.segsAt.get(at)!;
    if (segs.length !== 2) return null;
    seg = segs[0] === seg ? segs[1]! : segs[0]!;
  }
  return null;
}

function followShortening(node: number, oldTopo: Topology, newTopo: Topology, gw: Gateways, segMap: ReadonlyMap<number, readonly number[]>): number {
  let seg = oldTopo.segsAt.get(node)?.[0];
  let at = node;
  for (let n = 0; seg !== undefined && n <= oldTopo.ends.size; n++) {
    // 这条路段在新图里还在时，旧断头节点不是因为删掉末端的路段才消失的
    if (newTopo.ends.has(seg)) return -1;
    // 合成的路段被切回原来的几段（撤销合成一段的延长）：接替它的路段里离这一端最近、新图里还在的那段，它朝这一端的端点
    const kept = segMap.get(seg)?.filter((s) => newTopo.ends.has(s));
    if (kept && kept.length) {
      const atStart = oldTopo.ends.get(seg)![0] === at;
      const end = newTopo.ends.get(atStart ? kept[0]! : kept[kept.length - 1]!)![atStart ? 0 : 1];
      return gw.byNode.get(end) ?? -1;
    }
    const [a, b] = oldTopo.ends.get(seg)!;
    at = a === at ? b : a;
    const j = gw.byNode.get(at);
    if (j !== undefined) return j;
    const segs = oldTopo.segsAt.get(at)!;
    if (segs.length !== 2) return -1;
    seg = segs[0] === seg ? segs[1] : segs[0];
  }
  return -1;
}
