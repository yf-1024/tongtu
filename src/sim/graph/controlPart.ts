import { WAITING_ZONE_END_MARGIN } from '../../core/geometry/constants';
import { movementLight } from '../../core/geometry/signalState';
import type { JunctionGeometry, JunctionMovement, TurnType } from '../../core/geometry/types';
import { planGap } from '../../core/network/signals';
import type { SegmentId } from '../../core/network/types';
import { SIGN_NONE, SIGN_STOP, SIGN_YIELD, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT, TURN_UTURN } from './types';

// 路口控制的编译（docs/modules/sim-graph.md"语义"的"路口控制"）：从几何层的 control、movements 得到每条连接边属于哪个流向、
// 是否不受灯控、进口的让行标志，以及信号路口的方案。只取决于路口几何，是 NodePart 的一部分，随节点增量重算。

const TURN_CODE: Readonly<Record<TurnType, number>> = { left: TURN_LEFT, straight: TURN_STRAIGHT, right: TURN_RIGHT, uturn: TURN_UTURN };

export interface SignalPart {
  readonly auto: boolean;
  readonly actuated: boolean;
  readonly walkOnCall: boolean;
  readonly offset: number;
  readonly phaseGreen: readonly number[];
  readonly phaseMinGreen: readonly number[];
  /** 黄灯、全红（秒）。 */
  readonly yellow: number;
  readonly allRed: number;
  /** 每个相位亮绿灯的流向（本路口 movements 里的序号）；方案里已不存在的流向跳过。 */
  readonly phaseMovements: readonly (readonly number[])[];
  readonly movementFrom: readonly SegmentId[];
  readonly movementTo: readonly SegmentId[];
  readonly movementTurn: readonly number[];
  readonly controlledRight: readonly SegmentId[];
}

export interface ControlPart {
  readonly signal: SignalPart | null;
  /** 每条连接边（本节点内的序号）：所属流向在 movements 里的序号；不在信号路口为 -1。 */
  readonly edgeMovement: Int32Array;
  /** 每条连接边：信号路口里不受灯控（movementLight 为 'none'：不受灯控的右转、没有可跟随的灯的掉头；掉头段里的掉头）。 */
  readonly edgeFree: Uint8Array;
  /** 每条连接边：进口的让行标志 SIGN_*，只有无信号路口有。 */
  readonly edgeSign: Uint8Array;
  /** 每条连接边：待转区末端沿路径的弧长（几何层的 waitStop）；没有待转区为 -1。 */
  readonly edgeWaitStop: Float64Array;
  /** 每条连接边：待行区起点，即人行横道远边加余量（几何层 crosswalkExit + WAITING_ZONE_END_MARGIN），驶入待行区的车车头要能停在它之后；没有待行区为 0。 */
  readonly edgeZoneStart: Float64Array;
  /** 每条连接边：二次过街待行区所在那一列的宽度（米）；不是二次过街为 0。 */
  readonly edgeZoneColumnWidth: Float64Array;
  /**
   * 每条连接边：二次过街的自行车左转，驶入待行区跟的流向（本进口的直行，movements 里的序号）；edgeMovement 是驶出待行区跟的
   * 横向进口直行。不是二次过街为 -1。
   */
  readonly edgeFirstMovement: Int32Array;
}

/** 一条自行车连接边的路口控制输入（nodePart.ts 算好）。 */
export interface BikeControl {
  /** 跟的流向（movements 里的序号）；没有为 -1。 */
  readonly movement: number;
  /** 二次过街：驶入待行区跟的流向；不是为 -1。 */
  readonly first: number;
  /** 二次过街的待行区前端、起点（沿路径的弧长）；不是二次过街时 waitStop 为 -1。 */
  readonly waitStop: number;
  readonly zoneStart: number;
  /** 二次过街待行区所在那一列自行车道的宽度（米）；不是二次过街时为 0。 */
  readonly columnWidth: number;
}

/**
 * connEdge：junction.connections 的序号 → 本节点内的机动车连接边序号（非机动车道的连接为 -1）；count 是机动车连接边数。
 * bikes：之后的自行车连接边（序号 count …），只在信号路口用。edgeSign 只有机动车连接边，其余数组含自行车连接边。
 */
export function buildControlPart(junction: JunctionGeometry, connEdge: Int32Array, count: number, bikes: readonly BikeControl[]): ControlPart {
  const total = count + bikes.length;
  const edgeMovement = new Int32Array(total).fill(-1);
  const edgeFree = new Uint8Array(total);
  const edgeSign = new Uint8Array(count);
  const edgeWaitStop = new Float64Array(total).fill(-1);
  const edgeZoneStart = new Float64Array(total);
  const edgeZoneColumnWidth = new Float64Array(total);
  const edgeFirstMovement = new Int32Array(total).fill(-1);
  const control = junction.control;
  const connections = junction.connections;
  const none = { signal: null, edgeMovement, edgeFree, edgeSign, edgeWaitStop, edgeZoneStart, edgeZoneColumnWidth, edgeFirstMovement };
  if (control === null || total === 0) return none;
  if (control.kind === 'unsignalized') {
    if (control.signs.length === 0) return none;
    const sign = new Map<SegmentId, number>(control.signs.map((s) => [s.approach, s.sign === 'stop' ? SIGN_STOP : SIGN_YIELD]));
    for (let i = 0; i < connections.length; i++) {
      const k = connEdge[i]!;
      // 掉头段里的掉头在停止线之前、不进路口：不受让行标志管（汇入驶出车道前的让行在引擎的找前车里）
      if (k >= 0 && !connections[i]!.uturnZone) edgeSign[k] = sign.get(connections[i]!.from.segment) ?? SIGN_NONE;
    }
    return none;
  }
  for (let i = 0; i < connections.length; i++) {
    const k = connEdge[i]!;
    const c = connections[i]!;
    // 掉头段里的掉头不属于任何流向、不受灯控，让所有方向（同不受灯控的右转）
    if (k >= 0 && c.uturnZone) edgeFree[k] = 1;
    if (k >= 0 && c.waitStop !== undefined) {
      edgeWaitStop[k] = c.waitStop;
      edgeZoneStart[k] = (c.crosswalkExit ?? 0) + WAITING_ZONE_END_MARGIN;
    }
  }
  const plan = control.plan;
  const movements = junction.movements;
  // 'none' 与相位、阶段无关，随便取一个状态判断
  const probe = { phase: 0, stage: 'green', elapsed: 0 } as const;
  const freeOf = new Uint8Array(movements.length);
  for (let mi = 0; mi < movements.length; mi++) {
    const m = movements[mi]!;
    const free = movementLight(movements, plan, probe, m) === 'none' ? 1 : 0;
    freeOf[mi] = free;
    for (const ci of m.connections) {
      const k = connEdge[ci]!;
      if (k < 0) continue;
      edgeMovement[k] = mi;
      edgeFree[k] = free;
    }
  }
  // 自行车连接边跟同一对进出路段的机动车流向；二次过街驶入待行区时跟本进口直行
  bikes.forEach((b, i) => {
    const k = count + i;
    edgeMovement[k] = b.movement;
    // 没有可跟的机动车流向（例如机动车禁止左转）：不受灯控，让受灯控的车流
    edgeFree[k] = b.movement >= 0 ? freeOf[b.movement]! : 1;
    edgeFirstMovement[k] = b.first;
    if (b.waitStop >= 0) {
      edgeWaitStop[k] = b.waitStop;
      edgeZoneStart[k] = b.zoneStart;
      edgeZoneColumnWidth[k] = b.columnWidth;
    }
  });
  const phaseMovements = plan.phases.map((p) => {
    const out: number[] = [];
    for (const m of p.movements) {
      const i = movementIndex(movements, m.from, m.to);
      if (i >= 0) out.push(i);
    }
    return out;
  });
  return {
    signal: {
      auto: control.auto,
      actuated: plan.actuated === true,
      walkOnCall: plan.walkOnCall === true,
      offset: plan.offset,
      yellow: planGap(plan).yellow,
      allRed: planGap(plan).allRed,
      phaseGreen: plan.phases.map((p) => p.green),
      phaseMinGreen: plan.phases.map((p) => p.minGreen ?? 0),
      phaseMovements,
      movementFrom: movements.map((m) => m.from),
      movementTo: movements.map((m) => m.to),
      movementTurn: movements.map((m) => TURN_CODE[m.turn]),
      controlledRight: [...(plan.controlledRight ?? [])],
    },
    edgeMovement,
    edgeFree,
    edgeSign,
    edgeWaitStop,
    edgeZoneStart,
    edgeZoneColumnWidth,
    edgeFirstMovement,
  };
}

/**
 * 流向 (from, to) 在 movements 里的序号，没有时为 -1；有重复时取最后一个。
 * 一个路口只有十几个流向，顺序查找比按 "from>to" 字符串建 Map 快：全量编译要为每个信号路口查一遍。
 */
export function movementIndex(movements: readonly JunctionMovement[], from: SegmentId, to: SegmentId): number {
  for (let i = movements.length - 1; i >= 0; i--) {
    const m = movements[i]!;
    if (m.from === from && m.to === to) return i;
  }
  return -1;
}
