import type { SegmentSplit } from '../../core/commands/Changeset';
import { pointAt } from '../graph/query';
import { EDGE_LANE, type LaneGraph } from '../graph/types';

// 两次换图之间路段的切分与合并（docs/modules/graph-change.md"切分与合并记录"）。路段换了 id，稳定键对不上，
// 靠这些记录才知道旧图里的路段现在由新图里的哪几段接替。

/** 一次切分（merge 为 false：whole 切成 pieces）或合并（merge 为 true：pieces 合回 whole）。 */
export interface SplitRecord extends SegmentSplit {
  readonly merge: boolean;
}

/**
 * 按发生顺序合成：旧图里的路段 → 接替它的路段（按旧路段 start → end 排列，方向与旧路段相同）。
 * 只含被切分或合并过的旧路段；切分后又合并回来的路段映射到它自己。
 * 结果里的路段可能之后又被删掉了，调用方要检查它在新图里是否存在。
 */
export function composeSplits(records: readonly SplitRecord[]): Map<number, number[]> {
  const map = new Map<number, number[]>();
  /** 某条路段是不是某个旧路段当前的接替者之一；不是的话它就是旧图里原有的路段。 */
  const isSuccessor = (seg: number) => {
    for (const list of map.values()) if (list.includes(seg)) return true;
    return false;
  };
  for (const r of records) {
    if (!r.merge) {
      if (!isSuccessor(r.whole)) map.set(r.whole, [r.whole]);
      for (const [k, list] of map) map.set(k, list.flatMap((s) => (s === r.whole ? r.pieces : [s])));
      continue;
    }
    const pieces = new Set(r.pieces);
    for (const p of r.pieces) if (!isSuccessor(p)) map.set(p, [p]);
    for (const [k, list] of map) {
      const out: number[] = [];
      for (const s of list) {
        const x = pieces.has(s) ? r.whole : s;
        // 相邻的几段合成了同一段，只留一个
        if (out[out.length - 1] !== x) out.push(x);
      }
      map.set(k, out);
    }
  }
  return map;
}

const CONNECTION_KEY = /^j(\d+):(\d+):(\d+)>(\d+):(\d+)$/;

/**
 * 连接边的稳定键里含进口、出口路段的 id。被切分的路段在这个路口处由首段或末段接替，合并时由合成的那段接替；
 * 换上接替的路段后新图里有这个键时返回新边编号，否则返回 -1。
 */
export function renamedConnection(key: string, segMap: ReadonlyMap<number, readonly number[]>, newIndex: ReadonlyMap<string, number>): number {
  const m = CONNECTION_KEY.exec(key);
  if (!m) return -1;
  const ends = (seg: number): number[] => {
    const list = segMap.get(seg);
    return list ? [list[0]!, list[list.length - 1]!] : [seg];
  };
  for (const a of ends(Number(m[2]))) {
    for (const b of ends(Number(m[4]))) {
      const e = newIndex.get(`j${m[1]}:${a}:${m[3]}>${b}:${m[5]}`);
      if (e !== undefined) return e;
    }
  }
  return -1;
}

/** 车头离新车道路径超过这个距离（米）时认为它不在这条车道上：落在新路口里，或者是路口里的转弯连接。 */
const PLACE_TOLERANCE = 0.5;

/**
 * 旧图里边 oe 上弧长 s 处的车头，在接替的路段上同一车道号的车道边里的位置：按平面位置投影到车道路径上。
 * 新路口的退让让车道路径变短，按平面位置投影后离路口远的车位置不变，落进新路口范围的车离所有车道路径都远。
 * 旧边是连接边时（合并后路口消失），候选是它进口、出口车道的接替车道。找不到时 edge 为 -1。
 */
export function placeOnSuccessors(
  oldG: LaneGraph,
  oe: number,
  s: number,
  g: LaneGraph,
  newIndex: ReadonlyMap<string, number>,
  segMap: ReadonlyMap<number, readonly number[]>,
  out: { edge: number; s: number },
): void {
  out.edge = -1;
  const lanes = oldG.edgeKind[oe] === EDGE_LANE ? [oe] : [oldG.edgeInLane[oe]!, oldG.edgeOutLane[oe]!];
  const p = pointAt(oldG, oe, s);
  let best = PLACE_TOLERANCE;
  for (const lane of lanes) {
    for (const seg of segMap.get(oldG.edgeSegment[lane]!) ?? []) {
      // 同一车道的前一段和掉头段车道边都试
      for (const key of [`s${seg}:${oldG.edgeLane[lane]!}`, `s${seg}:${oldG.edgeLane[lane]!}z`]) {
        const e = newIndex.get(key);
        if (e === undefined) continue;
        const d = project(g, e, p.x, p.y, out);
        if (d <= best) {
          best = d;
          out.edge = e;
        }
      }
    }
  }
  if (out.edge >= 0) project(g, out.edge, p.x, p.y, out);
}

/** 点 (x, y) 到边 e 路径（水平投影）的最近点：把弧长写进 out.s，返回距离。 */
function project(g: LaneGraph, e: number, x: number, y: number, out: { s: number }): number {
  const p0 = g.pointStart[e]!;
  const p1 = g.pointStart[e + 1]! - 1;
  let best = Infinity;
  for (let k = p0; k < p1; k++) {
    const ax = g.points[k * 3]!;
    const ay = g.points[k * 3 + 1]!;
    const dx = g.points[(k + 1) * 3]! - ax;
    const dy = g.points[(k + 1) * 3 + 1]! - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
    const d = Math.hypot(x - ax - dx * t, y - ay - dy * t);
    if (d < best) {
      best = d;
      out.s = g.pointS[k]! + (g.pointS[k + 1]! - g.pointS[k]!) * t;
    }
  }
  return best;
}
