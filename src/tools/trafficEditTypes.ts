import type { ApproachWidening, MidCrossingControl, NodeId, RoadClass, SegmentId, WideningMethod } from '../core/network/types';
import type { UturnChoice } from '../core/network/junctionDetail';
import type { SegmentEnd } from '../core/geometry/types';
import type { GreenWaveInfo } from './greenWaveInfo';
import type { SignalEditInfo } from './signalEditTypes';

// 交通工具推给交通子面板的数据（docs/modules/traffic-edit.md）。

/** 交通子面板的模式，决定地图上的点击做什么。 */
export type TrafficMode = 'stats' | 'links' | 'detail' | 'signal' | 'solid' | 'speed' | 'ban' | 'widen' | 'uturn' | 'crossing';

/** 选中路口的一个进口道（有驶入机动车道的臂）。 */
export interface ApproachInfo {
  readonly segmentId: SegmentId;
  /** 按车辆驶来的方向写，如"南进口"。 */
  readonly name: string;
  readonly noLeft: boolean;
  readonly noUturn: boolean;
  /** 默认规则下这个进口道有没有这个转向；没有时开关不可用。 */
  readonly canLeft: boolean;
  readonly canUturn: boolean;
}

export interface JunctionEditInfo {
  readonly nodeId: NodeId;
  readonly approaches: readonly ApproachInfo[];
  /** 车道连接改过（节点有 laneLinks）。 */
  readonly edited: boolean;
}

/** 路口细项页选中的路口：掉头方式、掉头段长度、每条臂的人行横道。 */
export interface JunctionDetailInfo {
  readonly nodeId: NodeId;
  readonly uturn: UturnChoice;
  /** 当前掉头段长度（米）和可调范围。 */
  readonly zoneLength: number;
  readonly zoneMin: number;
  readonly zoneMax: number;
  /** 放不下现在这个长度的掉头段、改在路口里掉头的臂（名称）。 */
  readonly noZoneArms: readonly string[];
  /** 画了人行横道，或被玩家删掉了的臂。 */
  readonly crosswalks: readonly {
    readonly segmentId: SegmentId;
    readonly name: string;
    readonly removed: boolean;
    /** 往路口里挪的距离（米）。 */
    readonly shift: number;
    readonly shiftMax: number;
  }[];
}

export interface SegmentEditInfo {
  readonly segmentId: SegmentId;
  readonly roadClass: RoadClass;
  /** 横断面的变体名，如"4 车道"。 */
  readonly crossSectionName: string;
  /** 实际生效的进口道实线长度（米）。 */
  readonly approachSolidLength: number;
  readonly approachSolidCustom: boolean;
  readonly noLaneChange: boolean;
  /** 单独设定的限速；按道路默认时为 null。 */
  readonly speedLimitKmh: number | null;
  readonly defaultSpeedKmh: number;
  /** 小客车以外车型的限速；同路段限速时为 null。 */
  readonly otherSpeedLimitKmh: number | null;
  /** 限行车型掩码（RoadSegment.bannedVehicleTypes），不限为 0。 */
  readonly bannedVehicleTypes: number;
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

export interface TrafficEditInfo {
  readonly mode: TrafficMode;
  /** 车道连接模式下选中的路口。 */
  readonly junction: JunctionEditInfo | null;
  /** 路口细项模式下选中的路口。 */
  readonly detail: JunctionDetailInfo | null;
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
}

export const EMPTY_TRAFFIC_EDIT: TrafficEditInfo = { mode: 'stats', junction: null, detail: null, segment: null, signal: null, greenWave: null, uturn: null, crossing: null };
