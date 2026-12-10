import type { ApproachWidening, MidCrossingControl, NodeId, RoadClass, SegmentId, WideningMethod } from '../core/network/types';
import type { UturnChoice } from '../core/network/junctionDetail';
import type { SegmentEnd } from '../core/geometry/types';
import type { GreenWaveInfo } from './greenWaveInfo';
import type { SignalEditInfo } from './signalEditTypes';

// 交通工具推给交通子面板的数据（docs/modules/traffic-edit.md）。

/** 交通子面板的模式，决定地图上的点击做什么。 */
export type TrafficMode = 'stats' | 'links' | 'marks' | 'signal' | 'widen' | 'uturn' | 'crossing' | 'side' | 'split';

export interface JunctionEditInfo {
  readonly nodeId: NodeId;
  /** 车道连接改过（节点有 laneLinks）。 */
  readonly edited: boolean;
}

/** 路口地图标记（人行横道、掉头、待转区）选中的路口。 */
export interface JunctionMarkInfo {
  readonly nodeId: NodeId;
  readonly kind: 'crosswalk' | 'uturn' | 'zone';
  readonly uturn: UturnChoice;
  /** 当前掉头段长度（米）。 */
  readonly zoneLength: number;
  /** 有掉头段的臂数：一段都放不下时标记页里没有可拖的方块。 */
  readonly zoneArms: number;
  /** 掉头方式是路段掉头段时退回路口里掉头的进口道名字（路段太短放不下掉头段），如"东进口"；没有时为空。 */
  readonly fallbackArms: readonly string[];
}

export interface SegmentEditInfo {
  readonly segmentId: SegmentId;
  readonly roadClass: RoadClass;
  /** 横断面的变体名，如"4 车道"。 */
  readonly crossSectionName: string;
  /** 中心线上弯道、陡坡的舒适车速（km/h），车辆在那里会降到这个速度；不低于限速为 null（comfortSpeed.ts）。 */
  readonly curveSpeedKmh: number | null;
  readonly gradeSpeedKmh: number | null;
  /** 能设进口道展宽的端（平面路口、有驶入车道），按起点、终点的顺序；都不能设时为空。 */
  readonly widening: readonly WideningEndInfo[];
}

/** 路段一端的进口道展宽（docs/modules/approach-widening.md）。 */
export interface WideningEndInfo {
  readonly end: SegmentEnd;
  /** 按车辆驶来的方向写，如"东进口"。 */
  readonly name: string;
  /** 现在的设置；没有展宽时为 null。 */
  readonly current: ApproachWidening | null;
  /** 左转、右转两个选项；reasons 为空表示可选。 */
  readonly options: readonly { readonly turn: ApproachWidening['turn']; readonly reasons: readonly string[] }[];
  /** 下面几项只在有展宽时有意义：用的做法、展宽段可调范围、出口道减少车道的提示（没有减少时为 null）。 */
  readonly method: string | null;
  readonly minLength: number;
  readonly maxLength: number;
  readonly exitNote: string | null;
  /** 渐变段可调范围（米）。 */
  readonly minTaper: number;
  readonly maxTaper: number;
  /** 三种做法各自可不可选（reasons 为空可选）；玩家选定的做法，没选（自动）为 null。 */
  readonly methods: readonly { readonly method: WideningMethod; readonly name: string; readonly reasons: readonly string[] }[];
  readonly chosenMethod: WideningMethod | null;
}

/** 对进口道展宽的一次修改：没写的项保持现状；method 为 null 表示自动。 */
export interface WideningChange {
  readonly length?: number;
  readonly taper?: number;
  readonly method?: WideningMethod | null;
}

/** 选中的掉头开口。 */
export interface UturnOpeningInfo {
  readonly nodeId: NodeId;
  /** 两个方向：从哪条臂驶来的车流，名称按车辆行驶方向写，如"东往西方向"。 */
  readonly directions: readonly {
    readonly segmentId: SegmentId;
    readonly name: string;
    /** 允许掉头。 */
    readonly on: boolean;
    /** 只剩这一个方向能掉头时不能关。 */
    readonly canToggle: boolean;
  }[];
}

/** 选中的路段横道。 */
export interface MidCrossingInfo {
  readonly nodeId: NodeId;
  readonly control: MidCrossingControl;
}

/** 选中的主辅路进出口；name 是"出口"或"入口"。 */
export interface SideOpeningInfo {
  readonly nodeId: NodeId;
  readonly name: string;
  /** 建成的简化版缺了什么、为什么；带着完整车道时为空。 */
  readonly degrades: readonly { readonly text: string; readonly fix: string }[];
}

export interface TrafficEditInfo {
  readonly mode: TrafficMode;
  /** 车道连接模式下选中的路口。 */
  readonly junction: JunctionEditInfo | null;
  /** 路口细项模式下选中的路口。 */
  readonly marks: JunctionMarkInfo | null;
  /** 实线、限速、限行、展宽模式下选中的路段。 */
  readonly segment: SegmentEditInfo | null;
  /** 信号模式下选中的路口。 */
  readonly signal: SignalEditInfo | null;
  /** 信号模式里的绿波工具；不在绿波工具里时为 null。 */
  readonly greenWave: GreenWaveInfo | null;
  /** 掉头开口模式下选中的开口。 */
  readonly uturn: UturnOpeningInfo | null;
  /** 路段横道模式下选中的横道。 */
  readonly crossing: MidCrossingInfo | null;
  /** 主辅路进出口模式下选中的进出口。 */
  readonly side: SideOpeningInfo | null;
}

export const EMPTY_TRAFFIC_EDIT: TrafficEditInfo = { mode: 'stats', junction: null, marks: null, segment: null, signal: null, greenWave: null, uturn: null, crossing: null, side: null };
