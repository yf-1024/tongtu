import { isIntersection, type SegmentEnd, type TurnType } from '../core/geometry/types';
import { isMotorUse } from '../core/network/crossSections';
import { cycleLength, planGap } from '../core/network/signals';
import type { ApproachSignKind, NodeId, RoadClass, SegmentId } from '../core/network/types';
import { nodeLabel, segmentLabel } from './labels';
import { type JunctionRunStats, junctionRunStats } from './junctionStats';
import type { ApiWorld, QueryDef } from './types';

export interface JunctionArmInfo {
  readonly segment: SegmentId;
  readonly label: string;
  /** 路口在这条路段的哪一端。 */
  readonly end: SegmentEnd;
  readonly roadClass: RoadClass | undefined;
  /** 离开路口方向的方位角（度，0 为正北，顺时针，[0, 360)）。 */
  readonly bearing: number;
  /** 驶入路口的机动车道数。 */
  readonly inLanes: number;
  /** 驶出路口的机动车道数。 */
  readonly outLanes: number;
  readonly noLeft: boolean;
  readonly noUturn: boolean;
}

export interface MovementInfo {
  readonly from: SegmentId;
  readonly to: SegmentId;
  readonly turn: TurnType;
}

export interface PhaseMovementInfo {
  readonly from: SegmentId;
  readonly to: SegmentId;
  /** 当前流向表里没有这个流向时为 null。 */
  readonly turn: TurnType | null;
}

export interface SignalPhaseInfo {
  /** 绿灯秒数；感应控制时是最长绿灯。 */
  readonly green: number;
  /** 仅感应控制：最短绿灯（秒）。 */
  readonly minGreen?: number;
  readonly movements: readonly PhaseMovementInfo[];
}

export interface JunctionInfo {
  readonly id: NodeId;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  /** 节点高程（米，绝对高度）。 */
  readonly z: number;
  readonly arms: readonly JunctionArmInfo[];
  readonly movements: readonly MovementInfo[];
  readonly control: {
    readonly kind: 'signal' | 'unsignalized';
    /** 玩家没有设定，按道路等级自动决定。 */
    readonly auto: boolean;
  };
  /** 控制方式是信号时才有。 */
  readonly signal?: {
    /** 配时是自动算出的，随车道数和连接变化重新计算。 */
    readonly autoPlan: boolean;
    readonly actuated: boolean;
    readonly phases: readonly SignalPhaseInfo[];
    /** 每个相位绿灯之后的黄灯（秒）。 */
    readonly yellow: number;
    /** 黄灯之后的全红（秒）。 */
    readonly allRed: number;
    /** 周期（秒）：所有相位的绿灯、黄灯、全红之和。 */
    readonly cycle: number;
    /** 相位差（秒）。 */
    readonly offset: number;
    readonly controlledRight: readonly SegmentId[];
    readonly waitingZones: readonly SegmentId[];
    readonly straightWaitingZones: readonly SegmentId[];
  };
  /** 控制方式是无信号时才有：设了让行或停车让行标志的进口；没列出的进口先到先走。 */
  readonly signs?: readonly { readonly approach: SegmentId; readonly sign: ApproachSignKind }[];
}

export function junctionInfo({ network, geometry }: ApiWorld, id: NodeId): JunctionInfo {
  const j = geometry.getJunction(id)!;
  const control = j.control!;
  const movements: MovementInfo[] = j.movements.map((m) => ({ from: m.from, to: m.to, turn: m.turn }));
  const arms = j.arms.map((arm): JunctionArmInfo => {
    const seg = network.getSegment(arm.segmentId)!;
    const lanes = geometry.getSegment(arm.segmentId)!.lanes.filter((l) => isMotorUse(l.use));
    const incoming = arm.end === 'end' ? 'forward' : 'backward';
    const ban = j.approachBans.find((b) => b.segmentId === arm.segmentId);
    return {
      segment: arm.segmentId,
      label: segmentLabel(network, arm.segmentId),
      end: arm.end,
      roadClass: network.getCrossSection(seg.crossSectionId)?.roadClass,
      bearing: Math.round((((90 - (arm.angle * 180) / Math.PI) % 360) + 360) % 360 * 10) / 10,
      inLanes: lanes.filter((l) => l.direction === incoming).length,
      outLanes: lanes.filter((l) => l.direction !== incoming).length,
      noLeft: ban?.noLeft ?? false,
      noUturn: ban?.noUturn ?? false,
    };
  });
  // 方案里的流向可能已不在当前流向表里（改了连接或禁转后方案没跟上），此时 turn 为 null
  const turnOf = (from: SegmentId, to: SegmentId): TurnType | null => movements.find((m) => m.from === from && m.to === to)?.turn ?? null;
  const node = network.getNode(id)!;
  const base = {
    id,
    label: nodeLabel(network, id),
    x: node.position.x,
    y: node.position.y,
    z: node.elevation,
    arms,
    movements,
    control: { kind: control.kind, auto: control.auto },
  };
  if (control.kind === 'unsignalized') return { ...base, signs: control.signs.map((s) => ({ approach: s.approach, sign: s.sign })) };
  const plan = control.plan;
  const gap = planGap(plan);
  return {
    ...base,
    signal: {
      autoPlan: control.autoPlan,
      actuated: plan.actuated ?? false,
      phases: plan.phases.map((p) => ({
        green: p.green,
        ...(p.minGreen !== undefined ? { minGreen: p.minGreen } : {}),
        movements: p.movements.map((m) => ({ from: m.from, to: m.to, turn: turnOf(m.from, m.to) })),
      })),
      yellow: gap.yellow,
      allRed: gap.allRed,
      cycle: cycleLength(plan),
      offset: plan.offset,
      controlledRight: [...(plan.controlledRight ?? [])],
      waitingZones: [...(plan.waitingZones ?? [])],
      straightWaitingZones: [...(plan.straightWaitingZones ?? [])],
    },
  };
}

export const junctionQuery: QueryDef<{ id: NodeId }, JunctionInfo & { readonly stats?: JunctionRunStats }> = {
  name: 'junction',
  title: '读一个平面路口的结构和控制：各臂、流向、信号配时或让行标志',
  params: {
    type: 'object',
    description: '路口',
    fields: { id: { type: 'id', idKind: 'junction', description: '路口所在的节点 id' } },
  },
  returns:
    '{ id, label, x, y, z, arms, movements, control, signal 或 signs }。arms 每项：segment、label、end（路口在路段的 start / end 端）、roadClass、' +
    'bearing（离开路口方向的方位角，度，0 为正北顺时针）、inLanes、outLanes（机动车道数）、noLeft、noUturn（进口禁左、禁掉头）。' +
    'movements 每项：from（驶入路段 id）、to（驶出路段 id）、turn（left / straight / right / uturn）。' +
    'control：kind（signal / unsignalized）、auto（未设定，按道路等级自动）。signal：autoPlan、actuated（感应控制）、phases（每项 green 秒、minGreen 秒、放行的 movements）、' +
    'yellow、allRed、cycle、offset（秒）、controlledRight、waitingZones、straightWaitingZones（路段 id）。signs 每项：approach、sign（yield / stop）。' +
    '有模拟快照时另有 stats：{ time（模拟秒）, delaySeconds（平均延误，秒/车，无观测 null）, ' +
    'signal（信号路口当前的 phase 序号、stage green / yellow / allRed、elapsedSeconds 绿灯开始以来的秒数、remainingSeconds 当前阶段剩余秒数，感应控制为 null；非信号路口 null）, ' +
    'approaches 每个进口：segment、label、direction（forward 为驶入方向 start → end）、queuedVehicles（车速低于 1 m/s 的车数）、queueMeters（排队长度，米）、delaySeconds（秒/车，无观测 null）、' +
    'flowPerHour（left、straight、right、uturn，辆/小时）}。',
  async run(world, a) {
    const info = junctionInfo(world, a.id);
    const time = world.sim?.time() ?? null;
    return time === null ? info : { ...info, stats: await junctionRunStats(world, a.id, time) };
  },
};

/** 路口类 id 的检查：存在且是平面路口。 */
export function junctionProblem({ geometry, network }: ApiWorld, id: NodeId): string | null {
  if (!network.getNode(id)) return `节点 ${id} 不存在`;
  const j = geometry.getJunction(id);
  if (!j || !isIntersection(j)) return `节点 ${id} 不是平面路口（要有 3 条及以上的臂）`;
  return null;
}

