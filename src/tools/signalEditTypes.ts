import type { SignalTemplateKind } from '../core/geometry/junctionControl';
import type { SegmentEnd, TurnType } from '../core/geometry/types';
import type { ApproachSignKind, NodeId, PedestrianLevel, SegmentId } from '../core/network/types';

// 交通子面板"信号"模式的数据（docs/modules/traffic-edit.md"信号与让行页"）：工具推给面板的路口信息，面板经 AppApi 发回的操作。

/**
 * 路口的控制方式（面板顶上一排按钮）。core 只有"信号"和"无信号 + 各进口标志"，后三种按标志区分：
 * 让行 = 每个进口都有标志；主路优先 = 主路进口没有标志、其余进口有；无控制 = 没有标志。
 */
export type ControlMode = 'signal' | 'allYield' | 'priority' | 'none';

/** 面板发回的控制方式：四种之一，或恢复自动。 */
export type SignalControlChoice = 'auto' | ControlMode;

/** 相位表里一个流向箭头。 */
export interface SignalMovementCell {
  readonly from: SegmentId;
  readonly to: SegmentId;
  readonly turn: Exclude<TurnType, 'uturn'>;
  /** 如"东进口左转"。 */
  readonly name: string;
  /** 在这个相位里亮绿灯。 */
  readonly on: boolean;
  /** 不能放进这个相位的原因（冲突、右转不受灯控）；可以点时为 null。 */
  readonly blocked: string | null;
}

/** 相位表里一个进口道的箭头组。 */
export interface SignalPhaseApproach {
  readonly segmentId: SegmentId;
  /** 如"南"（相位表里只写方位，省地方）。 */
  readonly label: string;
  readonly cells: readonly SignalMovementCell[];
}

export interface SignalPhaseRow {
  readonly green: number;
  /** 感应控制的最短绿灯；定时控制时为 null。 */
  readonly minGreen: number | null;
  readonly approaches: readonly SignalPhaseApproach[];
  /** 不能删掉这个相位的原因；可以删时为 null。 */
  readonly deleteProblem: string | null;
  /** 没有流向的相位：行人专用相位（路口有横道时），各方向行人同时过街。 */
  readonly walkOnly: boolean;
}

/** 选中路口的一个进口道（有驶入机动车道的臂）。 */
export interface SignalApproachInfo {
  readonly segmentId: SegmentId;
  /** 如"南进口"。 */
  readonly name: string;
  /** 无信号时的让行标志。 */
  readonly sign: ApproachSignKind | null;
  readonly controlledRight: boolean;
  /** 打不开"右转受灯控"的原因；可以打开或已经打开时为 null。 */
  readonly rightProblem: string | null;
  readonly waitingZone: boolean;
  /** 打不开"左转待转区"的原因（规则不允许，或路口太小放不下）；可以打开或已经打开时为 null。 */
  readonly waitingProblem: string | null;
  /** 已经打开、但现在放不下（例如改了相位以后）时的说明；其余为 null。 */
  readonly waitingNote: string | null;
  readonly straightZone: boolean;
  /** 打不开"直行待行区"的原因（相位不满足、没有专用直行车道、路口太小、与其他待行区交叉）；可以打开或已经打开时为 null。 */
  readonly straightProblem: string | null;
  /** 已经打开、但现在没有画出时的说明；其余为 null。 */
  readonly straightNote: string | null;
}

export interface SignalTemplateInfo {
  readonly kind: SignalTemplateKind;
  readonly label: string;
  /** 不适用于这个路口的原因；可用时为 null。 */
  readonly problem: string | null;
}

/** 时间条下面每个受灯控的流向一行：它在哪几个相位亮绿灯。 */
export interface SignalTimelineRow {
  readonly name: string;
  readonly turn: Exclude<TurnType, 'uturn'>;
  readonly phases: readonly number[];
}

/** 时间条下面每条要算行人最短绿灯的横道一行行人灯。 */
export interface SignalPedestrianRow {
  /** 横穿的臂的方位，如"北"。 */
  readonly name: string;
  /** 行人最短绿灯（秒，含绿闪），取整。 */
  readonly need: number;
  /** 一个周期里的行人绿灯时段（从第一个相位绿灯开始算，按方案的绿灯；感应控制是最长绿灯）；可能跨过周期末尾。 */
  readonly windows: readonly { readonly start: number; readonly green: number; readonly flash: number }[];
  /** 行人绿灯（含绿闪）不足的说明（感应控制按最短绿灯算）；够时为 null。不足不拒绝方案。 */
  readonly short: string | null;
  /** 行人红灯超过 PED_RED_MAX 的说明；没超过时为 null。 */
  readonly longRed: string | null;
}

export interface SignalPlanInfo {
  readonly phases: readonly SignalPhaseRow[];
  /** 配时是自动算的（还没有玩家的方案）。 */
  readonly autoPlan: boolean;
  readonly actuated: boolean;
  readonly offset: number;
  /** 每个相位绿灯之后的黄灯、全红（秒）。 */
  readonly yellow: number;
  readonly allRed: number;
  readonly cycle: number;
  readonly templates: readonly SignalTemplateInfo[];
  readonly timeline: readonly SignalTimelineRow[];
  /** 行人灯行；不考虑行人（?pedestrians=off）或没有过街流量 > 0 的横道时为空。 */
  readonly pedestrians: readonly SignalPedestrianRow[];
}

/** 选中路口的一条人行横道。 */
export interface CrosswalkInfo {
  /** 横穿的臂：路段 id 和端（与模拟的横道统计对应）。 */
  readonly segmentId: SegmentId;
  readonly end: SegmentEnd;
  /** 横穿的臂的方位，如"北"。 */
  readonly name: string;
  /** 横道长度（米），取整。 */
  readonly length: number;
  /** 过街流量（人/h）。 */
  readonly flow: number;
}

/** 选中路口的行人过街；没有人行横道的路口为 null。 */
export interface PedestrianInfo {
  readonly level: PedestrianLevel;
  readonly crosswalks: readonly CrosswalkInfo[];
}

export interface SignalEditInfo {
  readonly nodeId: NodeId;
  /** 当前生效的控制方式。 */
  readonly mode: ControlMode;
  /** 没有玩家的设定，按道路等级自动决定。 */
  readonly auto: boolean;
  /** "自动"现在是什么。 */
  readonly autoKind: 'signal' | 'unsignalized';
  readonly approaches: readonly SignalApproachInfo[];
  /** 信号灯时的配时；无信号时为 null。 */
  readonly plan: SignalPlanInfo | null;
  /** 不能设让行标志的原因（?signals=off 下自动装的灯按无信号显示）；可以设时为 null。 */
  readonly signsBlocked: string | null;
  /** 装不了信号灯的原因；可以装时为 null。 */
  readonly signalProblem: string | null;
  readonly pedestrians: PedestrianInfo | null;
  /** 时间条上选中的相位序号；没选为 null。 */
  readonly phase: number | null;
}

/** 面板发回的操作。phase 是相位在方案里的序号。 */
export type SignalEditAction =
  | { readonly kind: 'control'; readonly choice: SignalControlChoice }
  /** 关掉自动：把当前生效的控制（各进口标志、配时方案）原样存成玩家的设定。 */
  | { readonly kind: 'keepControl' }
  | { readonly kind: 'sign'; readonly approach: SegmentId; readonly sign: ApproachSignKind | null }
  | { readonly kind: 'template'; readonly template: SignalTemplateKind }
  | { readonly kind: 'movement'; readonly phase: number; readonly from: SegmentId; readonly to: SegmentId }
  | { readonly kind: 'green'; readonly phase: number; readonly delta: number }
  | { readonly kind: 'greenShift'; readonly phase: number; readonly delta: number }
  /** 改周期：各相位绿灯按比例缩放，绿灯总和变化 delta 秒。 */
  | { readonly kind: 'cycle'; readonly delta: number }
  | { readonly kind: 'minGreen'; readonly phase: number; readonly delta: number }
  | { readonly kind: 'movePhase'; readonly phase: number; readonly delta: -1 | 1 }
  | { readonly kind: 'deletePhase'; readonly phase: number }
  | { readonly kind: 'addPhase' }
  | { readonly kind: 'addWalkPhase' }
  | { readonly kind: 'controlledRight'; readonly approach: SegmentId; readonly on: boolean }
  | { readonly kind: 'waitingZone'; readonly approach: SegmentId; readonly on: boolean }
  | { readonly kind: 'straightWaitingZone'; readonly approach: SegmentId; readonly on: boolean }
  | { readonly kind: 'actuated'; readonly on: boolean }
  | { readonly kind: 'offset'; readonly delta: number }
  | { readonly kind: 'yellow'; readonly delta: number }
  | { readonly kind: 'allRed'; readonly delta: number };

/** 只改配时方案的操作。 */
export type SignalPlanAction = Exclude<SignalEditAction, { kind: 'control' } | { kind: 'keepControl' } | { kind: 'sign' }>;

export const SIGNAL_TEMPLATE_LABELS: Readonly<Record<SignalTemplateKind, string>> = {
  twoPhase: '两相位',
  fourPhase: '四相位（左转保护）',
  tee: '丁字路口三相位',
  rotation: '各进口轮流',
};
