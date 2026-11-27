import type { NodePart } from './nodePart';
import type { LaneGraph } from './types';

// 整图打包的人行横道部分：横道按节点 id 升序、节点内按原顺序编号；连接边穿过的横道按边编号排成 CSR。

type CrosswalkFields = Pick<
  LaneGraph,
  | 'crosswalkCount'
  | 'crosswalkNode'
  | 'crosswalkSegment'
  | 'crosswalkEnd'
  | 'crosswalkLeg'
  | 'crosswalkLength'
  | 'crosswalkFlow'
  | 'edgeCrossingStart'
  | 'crossingWalk'
  | 'crossingSIn'
  | 'crossingSOut'
  | 'crossingLo'
  | 'crossingHi'
>;

/** n 是边数；nodes 按节点 id 升序；connectionBase[i]、bikeBase[i] 是第 i 个节点第一条机动车连接边、自行车连接边的编号。 */
export function packCrosswalks(n: number, nodes: readonly NodePart[], connectionBase: readonly number[], bikeBase: readonly number[]): CrosswalkFields {
  let walkTotal = 0;
  let crossingTotal = 0;
  for (const p of nodes) {
    walkTotal += p.crosswalks.segment.length;
    crossingTotal += p.crosswalks.crossingWalk.length;
  }
  const crosswalkNode = new Int32Array(walkTotal);
  const crosswalkSegment = new Int32Array(walkTotal);
  const crosswalkEnd = new Uint8Array(walkTotal);
  const crosswalkLeg = new Uint8Array(walkTotal);
  const crosswalkLength = new Float64Array(walkTotal);
  const crosswalkFlow = new Float64Array(walkTotal);
  const edgeCrossingStart = new Uint32Array(n + 1);
  const crossingWalk = new Int32Array(crossingTotal);
  const crossingSIn = new Float64Array(crossingTotal);
  const crossingSOut = new Float64Array(crossingTotal);
  const crossingLo = new Float64Array(crossingTotal);
  const crossingHi = new Float64Array(crossingTotal);
  /** 节点内序号 → 边编号：机动车连接边、自行车连接边。 */
  const edgeOf = (ni: number, k: number) => (k < nodes[ni]!.count ? connectionBase[ni]! + k : bikeBase[ni]! + k - nodes[ni]!.count);
  // 先数出每条边的个数，再累加成起点
  for (let ni = 0; ni < nodes.length; ni++) {
    const p = nodes[ni]!;
    const cw = p.crosswalks;
    for (let k = 0; k < p.count + p.bikeCount; k++) edgeCrossingStart[edgeOf(ni, k) + 1] = cw.crossingStart[k + 1]! - cw.crossingStart[k]!;
  }
  for (let e = 0; e < n; e++) edgeCrossingStart[e + 1]! += edgeCrossingStart[e]!;
  let w = 0;
  for (let ni = 0; ni < nodes.length; ni++) {
    const p = nodes[ni]!;
    const cw = p.crosswalks;
    const walkBase = w;
    for (let k = 0; k < cw.segment.length; k++, w++) {
      crosswalkNode[w] = p.node;
      crosswalkSegment[w] = cw.segment[k]!;
      crosswalkEnd[w] = cw.end[k]!;
      crosswalkLeg[w] = cw.leg[k]!;
      crosswalkLength[w] = cw.length[k]!;
      crosswalkFlow[w] = cw.flow[k]!;
    }
    for (let k = 0; k < p.count + p.bikeCount; k++) {
      let at = edgeCrossingStart[edgeOf(ni, k)]!;
      for (let i = cw.crossingStart[k]!; i < cw.crossingStart[k + 1]!; i++, at++) {
        crossingWalk[at] = walkBase + cw.crossingWalk[i]!;
        crossingSIn[at] = cw.crossingSIn[i]!;
        crossingSOut[at] = cw.crossingSOut[i]!;
        crossingLo[at] = cw.crossingLo[i]!;
        crossingHi[at] = cw.crossingHi[i]!;
      }
    }
  }
  return {
    crosswalkCount: walkTotal,
    crosswalkNode,
    crosswalkSegment,
    crosswalkEnd,
    crosswalkLeg,
    crosswalkLength,
    crosswalkFlow,
    edgeCrossingStart,
    crossingWalk,
    crossingSIn,
    crossingSOut,
    crossingLo,
    crossingHi,
  };
}
