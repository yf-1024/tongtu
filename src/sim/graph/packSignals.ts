import type { NodePart } from './nodePart';
import type { LaneGraph } from './types';

// 整图打包的路口控制部分（docs/modules/sim-graph.md"语义"的"路口控制"）：信号路口按节点 id 升序编号，相位、流向按路口依次排列。

type SignalFields = Pick<
  LaneGraph,
  | 'edgeSignal'
  | 'edgeMovement'
  | 'edgeSign'
  | 'edgeWaitStop'
  | 'edgeZoneStart'
  | 'edgeZoneColumnWidth'
  | 'edgeFirstMovement'
  | 'signalCount'
  | 'signalNode'
  | 'signalAuto'
  | 'signalActuated'
  | 'signalOffset'
  | 'signalYellow'
  | 'signalAllRed'
  | 'signalPhaseStart'
  | 'phaseGreen'
  | 'phaseMinGreen'
  | 'phaseMovementStart'
  | 'phaseMovements'
  | 'signalMovementStart'
  | 'movementFrom'
  | 'movementTo'
  | 'movementTurn'
  | 'signalRightStart'
  | 'signalRight'
>;

/**
 * n 是边数；nodes 按节点 id 升序；connectionBase[i]、bikeConnectionBase[i] 是第 i 个节点第一条机动车、自行车连接边的编号。
 */
export function packSignals(n: number, nodes: readonly NodePart[], connectionBase: readonly number[], bikeConnectionBase: readonly number[]): SignalFields {
  const edgeSignal = new Int32Array(n).fill(-1);
  const edgeMovement = new Int32Array(n).fill(-1);
  const edgeSign = new Uint8Array(n);
  const edgeWaitStop = new Float64Array(n).fill(-1);
  const edgeZoneStart = new Float64Array(n);
  const edgeZoneColumnWidth = new Float64Array(n);
  const edgeFirstMovement = new Int32Array(n).fill(-1);
  const signalNode: number[] = [];
  const signalAuto: number[] = [];
  const signalActuated: number[] = [];
  const signalOffset: number[] = [];
  const signalYellow: number[] = [];
  const signalAllRed: number[] = [];
  const signalPhaseStart: number[] = [0];
  const phaseGreen: number[] = [];
  const phaseMinGreen: number[] = [];
  const phaseMovementStart: number[] = [0];
  const phaseMovements: number[] = [];
  const signalMovementStart: number[] = [0];
  const movementFrom: number[] = [];
  const movementTo: number[] = [];
  const movementTurn: number[] = [];
  const signalRightStart: number[] = [0];
  const signalRight: number[] = [];
  for (let ni = 0; ni < nodes.length; ni++) {
    const p = nodes[ni]!;
    const base = connectionBase[ni]!;
    const bikeBase = bikeConnectionBase[ni]! - p.count;
    const cp = p.control;
    edgeSign.set(cp.edgeSign, base);
    // 本节点内序号 k → 边编号：机动车连接边在前，自行车连接边排在全部机动车边之后
    const edgeOf = (k: number) => (k < p.count ? base : bikeBase) + k;
    for (let k = 0; k < p.count + p.bikeCount; k++) {
      edgeWaitStop[edgeOf(k)] = cp.edgeWaitStop[k]!;
      edgeZoneStart[edgeOf(k)] = cp.edgeZoneStart[k]!;
      edgeZoneColumnWidth[edgeOf(k)] = cp.edgeZoneColumnWidth[k]!;
    }
    const sp = cp.signal;
    if (sp === null) continue;
    const si = signalNode.length;
    const mBase = movementFrom.length;
    for (let k = 0; k < p.count + p.bikeCount; k++) {
      const e = edgeOf(k);
      edgeSignal[e] = si;
      if (cp.edgeMovement[k]! >= 0) edgeMovement[e] = mBase + cp.edgeMovement[k]!;
      if (cp.edgeFirstMovement[k]! >= 0) edgeFirstMovement[e] = mBase + cp.edgeFirstMovement[k]!;
    }
    signalNode.push(p.node);
    signalAuto.push(sp.auto ? 1 : 0);
    signalActuated.push(sp.actuated ? (sp.walkOnCall ? 2 : 1) : 0);
    signalOffset.push(sp.offset);
    signalYellow.push(sp.yellow);
    signalAllRed.push(sp.allRed);
    for (let i = 0; i < sp.phaseMovements.length; i++) {
      phaseGreen.push(sp.phaseGreen[i]!);
      phaseMinGreen.push(sp.phaseMinGreen[i]!);
      for (const m of sp.phaseMovements[i]!) phaseMovements.push(mBase + m);
      phaseMovementStart.push(phaseMovements.length);
    }
    signalPhaseStart.push(phaseGreen.length);
    for (let i = 0; i < sp.movementFrom.length; i++) {
      movementFrom.push(sp.movementFrom[i]!);
      movementTo.push(sp.movementTo[i]!);
      movementTurn.push(sp.movementTurn[i]!);
    }
    signalMovementStart.push(movementFrom.length);
    for (const s of sp.controlledRight) signalRight.push(s);
    signalRightStart.push(signalRight.length);
  }
  return {
    edgeSignal,
    edgeMovement,
    edgeSign,
    edgeWaitStop,
    edgeZoneStart,
    edgeZoneColumnWidth,
    edgeFirstMovement,
    signalCount: signalNode.length,
    signalNode: Int32Array.from(signalNode),
    signalAuto: Uint8Array.from(signalAuto),
    signalActuated: Uint8Array.from(signalActuated),
    signalOffset: Float64Array.from(signalOffset),
    signalYellow: Float64Array.from(signalYellow),
    signalAllRed: Float64Array.from(signalAllRed),
    signalPhaseStart: Uint32Array.from(signalPhaseStart),
    phaseGreen: Float64Array.from(phaseGreen),
    phaseMinGreen: Float64Array.from(phaseMinGreen),
    phaseMovementStart: Uint32Array.from(phaseMovementStart),
    phaseMovements: Int32Array.from(phaseMovements),
    signalMovementStart: Uint32Array.from(signalMovementStart),
    movementFrom: Int32Array.from(movementFrom),
    movementTo: Int32Array.from(movementTo),
    movementTurn: Uint8Array.from(movementTurn),
    signalRightStart: Uint32Array.from(signalRightStart),
    signalRight: Int32Array.from(signalRight),
  };
}
