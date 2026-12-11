import type { Vec2 } from '../math/types';

// 路网的权威数据模型（玩家编辑的就是它）。
// 几何（路口形状、车道曲线、标线）都是从这里推导出来的缓存，不存进存档。
// 修改本文件的类型属于架构变更：执行者需要在交付报告里说明原因。

export type NodeId = number;
export type SegmentId = number;

/**
 * 车道相对路段方向（start → end）的行驶方向。
 * 中国右侧通行：forward 车道位于中心线右侧，backward 车道位于左侧。
 */
export type LaneDirection = 'forward' | 'backward';

export type LaneUse = 'car' | 'bus' | 'bike';

export type MedianStyle = 'paint' | 'green' | 'barrier';

export type CrossSectionElement =
  | { readonly kind: 'lane'; readonly direction: LaneDirection; readonly use: LaneUse; readonly width: number }
  | { readonly kind: 'median'; readonly style: MedianStyle; readonly width: number }
  | { readonly kind: 'sidewalk'; readonly width: number };

/** 道路功能分类：城市道路四级、公路体系的高速公路（highway）、匝道。小区路在 M7 加入。 */
export type RoadClass = 'local' | 'collector' | 'arterial' | 'expressway' | 'highway' | 'ramp';

/**
 * 道路横断面。
 * elements 从左到右排列（面向 start → end 方向看）。
 * 中心线 = 横断面总宽度的几何中点，所以元素的横向偏移范围是 [-总宽/2, +总宽/2]。
 * 总宽度就是道路红线宽度，必须是格子边长（core/units.ts 的 CELL_SIZE）的整数倍。
 * 车道编号（laneIndex）= 只数 kind === 'lane' 的元素时，从左到右的序号（从 0 开始）。
 */
export interface CrossSection {
  readonly id: string;
  readonly name: string;
  readonly roadClass: RoadClass;
  readonly elements: readonly CrossSectionElement[];
  readonly speedLimitKmh: number;
}

export interface RoadNode {
  readonly id: NodeId;
  position: Vec2;
  /** 高程（米，绝对高度）。不低于该处地面：离地高度 = 高程 − ground.heightAt(x, y) ≥ 0（src/core/ground.ts）。 */
  elevation: number;
  /** 关联的路段，无序（几何层按方位角排序）。 */
  segments: SegmentId[];
  /**
   * 玩家编辑过的车道连接（主连接）。有值时完全取代默认规则生成的主连接；没有值时用默认规则。每条都是完整的连接；
   * 不含左转的额外落点（LaneConnection.alternate），额外落点由规则在主连接上生成（geometry/laneRules.ts）。
   * 只对路口（geometry/types.ts 的 isIntersection）有效。
   */
  laneLinks?: LaneLink[];
  /** 玩家设定的路口控制方式。没有值时按道路等级自动决定（defaultControlKind）。只对路口（isIntersection）有效。 */
  control?: JunctionControl;
  /** 掉头开口（docs/modules/junction-settings.md"掉头开口"）。只对 2 条臂、横断面相同、接近直线的双向路节点有效。 */
  uturnOpening?: UturnOpening;
  /** 主辅路进出口（docs/modules/junction-settings.md"主辅路进出口"）。只对组合路段中间的 2 条臂节点有效（几何层 nodeType.ts 的 sideOpeningFrom）。 */
  sideOpening?: SideOpening;
  /**
   * 路口周边行人多少的档位（docs/design/junctions.md"行人过街流量"）：各条人行横道的默认过街流量乘上档位系数。
   * 没有值是"中"。只对有人行横道的路口有意义，其他节点上不用。
   */
  pedestrianLevel?: StoredPedestrianLevel;
  /**
   * 路段人行横道（docs/modules/junction-settings.md"路段人行横道"）：路段中间的一个 2 条臂节点，带一条横穿车行道的人行横道。
   * 没有值时不是路段横道。只对 2 条臂的延续节点有效（几何层 nodeType.ts 的 crossingFrom）。
   */
  midCrossing?: MidCrossing;
  /**
   * 分段点（docs/design/road-rules.md"一条路"）：玩家在路上放的 2 条臂节点，把一条路分成两条，两侧分别选中、分别设置横断面和限速。
   * 没有值时不是分段点。只对 2 条不同路段相接的节点有效；不会被接缝合并，去掉标记后两侧能无损合成一段时才合回去。
   */
  splitPoint?: true;
  /**
   * 路口掉头方式（docs/modules/junction-detail.md）：'inside' = 路口内掉头（不设路段掉头段）、'none' = 禁止掉头；
   * 没有值 = 路段掉头段（放得下时）。只对路口有效。
   */
  uturnMode?: UturnMode;
  /** 路口掉头段长度（米），UTURN_ZONE_LENGTH_MIN～UTURN_ZONE_LENGTH_MAX；没有值取 UTURN_ZONE_LENGTH。 */
  uturnZoneLength?: number;
  /** 路口人行横道的玩家设定：删除、沿臂往路口里挪。没有记录的臂用默认。只对路口有效。 */
  crosswalkEdits?: CrosswalkEdit[];
  /**
   * 路口的接法（docs/modules/side-join.md）：'full' = 平交（完整路口）；没有值时能做仅辅路就做，做不了是平交；
   * 'side' 与没有值相同，只为读旧存档保留，读入时丢弃。只对 3 或 4 条臂、两条组合臂直通的路口有意义（几何层 sideJoin.ts）。
   */
  joinMode?: JoinMode;
  /**
   * 主路下穿后路口某一侧辅路没能设进口道展宽时，建成时记下的原因（只读展示，不影响几何）。segment 是没设展宽的那条辅路组合路段；
   * 该路段已不存在、已设了展宽时说明失效，界面不显示。
   */
  approachDegrades?: ApproachDegrade[];
}

/** 路口的接法：辅路接入口或完整路口。 */
export type JoinMode = 'full' | 'side';

/** 主路下穿后路口一侧辅路没设进口道展宽的原因（RoadNode.approachDegrades）。 */
export interface ApproachDegrade {
  readonly segment: SegmentId;
  readonly text: string;
}

export type UturnMode = 'inside' | 'none';

/** 路口一条臂上的人行横道设定：removed 为真时不画；shift 是横道离默认位置往路口里挪的距离（米）。 */
export interface CrosswalkEdit {
  /** 横穿的臂（驶入这个路口的路段）。 */
  readonly segment: SegmentId;
  readonly removed?: true;
  readonly shift?: number;
}

/** 进口道展宽的做法（approachLayout.ts 的 chooseWidening）。 */
export type WideningMethod = 'median' | 'shift' | 'narrow';

/** 路段人行横道的控制方式：斑马线（车辆让行人），或行人按钮信号（有人按钮才切到行人相位）。 */
export type MidCrossingControl = 'zebra' | 'button';

export interface MidCrossing {
  readonly control: MidCrossingControl;
}

/** 路口行人过街流量的档位。 */
export type PedestrianLevel = 'low' | 'medium' | 'high';

/** 存进节点的档位："中"是默认，不存。 */
export type StoredPedestrianLevel = Exclude<PedestrianLevel, 'medium'>;

/** 路段中间的掉头开口：车辆从 from 里的臂驶来，在这里掉头回到同一条臂。 */
export interface UturnOpening {
  /** 允许掉头的驶入路段（这个节点的臂），1～2 个，升序。 */
  readonly from: readonly SegmentId[];
}

/**
 * 主辅路进出口：车辆从组合横断面第 from 幅驶向相邻的第 to 幅。幅序是面向臂路段 start → end 从左到右（组合横断面的幅序）。
 * 出口是主幅驶向辅路，入口反过来；一个节点只开一个方向。
 */
export interface SideOpening {
  readonly from: number;
  readonly to: number;
}

/**
 * 附加车道（变速车道、辅助车道）：贴在路段最右侧机动车道外侧、右路肩之前（left 时贴在最左侧机动车道外侧、左路缘带之后），
 * 贯穿整条路段；两端可以渐变。一条路段的附加车道都在同一侧，从内（靠基本车道）到外排。
 * 行驶方向与路段相同（forward），用途是 car。laneIndex = 基本车道数 + 它在 auxLanes 里的序号，
 * 所以基本车道的编号、laneLinks、车道图稳定键都不受附加车道增删影响；左侧时 laneIndex 不是从左到右的顺序。
 * 路段曲线仍是基本横断面的中心线：附加车道只向外加宽，基本车道在任何节点上都对齐。
 * 能加在哪些路段上、两端各接什么，见 docs/modules/ramp-data.md"合法性规则"，由 validateNetwork 检查。
 */
export interface AuxLane {
  /** 满宽（米）：取所接匝道的车道宽。 */
  readonly width: number;
  /** 起点渐变段长度（米）：[0, startTaper] 内宽度从 0 线性增到满宽；没有值表示起点处满宽。 */
  readonly startTaper?: number;
  /** 终点渐变段长度（米）：[长度 − endTaper, 长度] 内宽度从满宽线性减到 0；没有值表示终点处满宽。 */
  readonly endTaper?: number;
  /** 在左侧（左侧出入口，M5-P134）；没有值表示在右侧。 */
  readonly left?: true;
  /**
   * 主辅路的变速车道（docs/modules/side-opening.md"变速车道"）：贴在组合横断面第 part 幅（幅序面向 start → end 从左到右）的 left 一侧，
   * 占用这一侧相邻的分隔带，分隔带变窄；别的幅的元素位置不变。没有值是贴在整条横断面最外侧机动车道外侧、向外加宽的附加车道。
   */
  readonly part?: number;
}

/**
 * 进口道展宽（玩家设置）：路段这一端驶入平面路口的方向，不改红线宽度，多出一条转弯专用车道（CJJ 152-2010 第 4.2.8、4.2.11 条）。
 * 新车道长在最左一条驶入车道的左侧；做法（压缩中央分隔带、中线偏移、缩窄进口车道）由横断面推导，不存。
 * 能设在哪里、长度范围见 docs/modules/approach-widening.md，由 validateNetwork 检查。
 */
export interface ApproachWidening {
  /** 专用车道的转向：left 时新车道只走左转（兼掉头）；right 时原来最右一条驶入车道只走右转。 */
  readonly turn: 'left' | 'right';
  /** 展宽段长度（米）：从路口端口（路段退让处）往上游，进口道满宽的一段。 */
  readonly length: number;
  /** 渐变段长度（米）：展宽段上游，从路段布置过渡到进口道布置的一段。 */
  readonly taper: number;
  /** 玩家指定的做法；没有值时按顺序取第一种放得下的。 */
  readonly method?: WideningMethod;
  /** 新车道条数（只用于左转，多于 1 条时只能压缩中央分隔带）；没有值为 1。 */
  readonly lanes?: number;
  /**
   * 出口道展宽：这一端驶离路口方向在靠中央分隔带一侧多出的车道条数，与新车道共用展宽段、渐变段长度，
   * 离开路口后在渐变段里并入右侧车道；只能压缩中央分隔带。没有值为 0。
   */
  readonly exitLanes?: number;
  /**
   * 新车道宽（米）：有值时压缩中央分隔带只给新车道这个宽度，原有车道宽不变；没有值时新车道与原有车道同宽。
   * 主路下穿处按槽宽加的车道用它（`mainCrossTrench` 的 `newLaneWidth`）。
   */
  readonly newLaneWidth?: number;
  /** 出口道展宽车道宽（米），同 `newLaneWidth`；没有值时取 `newLaneWidth`。 */
  readonly exitLaneWidth?: number;
}

/**
 * 路段：一条三次贝塞尔曲线。
 * p0 = start 节点位置，p1 = c1，p2 = c2，p3 = end 节点位置（有 startShift / endShift 时端点按偏移移开，见 view.ts 的 segmentBezier）。
 * 高程沿弧长在两端节点高程之间线性插值。
 */
export interface RoadSegment {
  readonly id: SegmentId;
  start: NodeId;
  end: NodeId;
  c1: Vec2;
  c2: Vec2;
  crossSectionId: string;
  /** 路名；一条路的各段同名。匝道和老数据没有值，显示时用道路等级名代替（docs/design/roads.md"道路命名"）。 */
  name?: string;
  /**
   * 纵断面方式：'terrain' 是贴地（路面沿平顺后的地形起伏，terrainSegment.ts）；没有值是直线（两端节点高程连直线加竖曲线）。
   * 两端节点离地太高时按直线走，字段保留。
   */
  profile?: 'terrain';
  /** 单独设定的限速（km/h）；没有值时用横断面预设的限速。 */
  speedLimitKmh?: number;
  /**
   * 组合路段（横断面 id 以 combo: 开头）各幅的限速（km/h），按组合横断面从左到右的幅序，条数与幅数相同；
   * 没有值时每幅取 speedLimitKmh，再没有取这一幅自己横断面预设的限速。
   */
  partSpeedsKmh?: number[];
  /** 进口道实线的长度（米），两端都适用；没有值时 30 m。 */
  approachSolidLength?: number;
  /** 整段禁止变道：同向机动车道之间全程画实线。 */
  noLaneChange?: boolean;
  /** 小客车以外车型的限速（km/h，GB 5768.5-2017 第 6.4 条"除小客车外"）；没有值时同路段限速，生效值不超过路段限速。 */
  otherSpeedLimitKmh?: number;
  /** 限行：位 i 为 1 表示车型 i（core/vehicleTypes.ts 的编号）不得驶入这段路；没有值表示不限。小客车不能禁。 */
  bannedVehicleTypes?: number;
  /**
   * 组合路段各幅的限行掩码，按幅序，条数与幅数相同；只在各幅不同时存，此时没有 bannedVehicleTypes。
   * 各幅相同时存成 bannedVehicleTypes（或不存），同一状态只有一种存法。
   */
  partBannedVehicleTypes?: number[];
  /** 组合路段各幅是否整段禁止变道，按幅序；只在各幅不同时存，此时没有 noLaneChange。 */
  partNoLaneChange?: boolean[];
  /** 附加车道，从内到外；没有值或空数组表示没有。最多 2 条，同宽。 */
  auxLanes?: AuxLane[];
  /**
   * 端点相对节点的横向偏移（米，向右为正，方向取本路段在该端的切向，见 segmentBezier）。
   * 只有接在分合流节点上的匝道那一端有：值 = 主线基本中心线到附加车道中心的距离，曲线端点因此落在附加车道中心。
   * 分幅点（合幅点）上的各幅、边缘对齐的变宽点上较窄的一条也有，规则见 docs/modules/ramp-data.md"端点偏移"。
   */
  startShift?: number;
  endShift?: number;
  /** 起点、终点一端的进口道展宽（玩家设置）；没有值表示没有。 */
  startApproach?: ApproachWidening;
  endApproach?: ApproachWidening;
  /** 环岛的环道路段（docs/modules/roundabout.md）：同一个环岛的所有环道路段带相同的记录；没有值表示不是环道。 */
  ring?: RingInfo;
}

/**
 * 环岛记录，存在每条环道路段上（环岛没有独立的实体，变更集、撤销、存档都只认节点和路段）。
 * 环岛 id 是创建时第一条环道路段的路段 id；同一个 id 的路段是同一个环岛。环道是逆时针（右侧通行）的单向弧段，
 * 圆心与中心岛半径用来检查和修改，路段曲线本身是权威。
 */
export interface RingInfo {
  readonly id: SegmentId;
  readonly center: Vec2;
  /** 中心岛半径（米）：环道横断面左侧边缘到圆心的距离。 */
  readonly islandRadius: number;
}

/** 指向某条路段上的某条车道。 */
export interface LaneRef {
  readonly segment: SegmentId;
  readonly laneIndex: number;
}

/** 路口里的一条车道连接：从驶入节点的车道到驶离节点的车道。 */
export interface LaneLink {
  readonly from: LaneRef;
  readonly to: LaneRef;
}

/** 信号灯控制的流向：从 from 路段驶入路口，向 to 路段驶出。from、to 都是这个路口的臂；from === to 是掉头，不出现在相位里。 */
export interface Movement {
  readonly from: SegmentId;
  readonly to: SegmentId;
}

export interface SignalPhase {
  /** 这个相位亮绿灯的流向。 */
  readonly movements: readonly Movement[];
  /** 绿灯时长（秒），5–120。感应控制时是最长绿灯。 */
  readonly green: number;
  /** 感应控制时的最短绿灯（秒），5–green；定时控制时不用。 */
  readonly minGreen?: number;
}

export interface SignalPlan {
  /** 按放行顺序，至少 2 个。每个相位绿灯之后是黄灯、全红（yellow、allRed）。 */
  readonly phases: readonly SignalPhase[];
  /** 相位差（秒），0 ≤ offset < 周期：模拟时间 t 满足 (t − offset) mod 周期 = 0 时第一个相位的绿灯开始。 */
  readonly offset: number;
  /** 感应控制：有车才放行、按来车延长绿灯；不参与绿波，offset 不用。 */
  readonly actuated?: boolean;
  /** 行人专用相位（没有流向的相位）只在有行人按钮呼叫时放行；没有时每个周期都放行。只有路段人行横道的按钮信号用。 */
  readonly walkOnCall?: boolean;
  /** 每个相位绿灯之后的黄灯秒数（SIGNAL_YELLOW_MIN～SIGNAL_YELLOW_MAX）；没有值取 SIGNAL_YELLOW。 */
  readonly yellow?: number;
  /** 黄灯之后的全红秒数（SIGNAL_ALL_RED_MIN～SIGNAL_ALL_RED_MAX）；没有值取 SIGNAL_ALL_RED。 */
  readonly allRed?: number;
  /** 右转受灯控的进口道（驶入路段）；不在这里的进口道，右转不受灯控、让行通过。 */
  readonly controlledRight?: readonly SegmentId[];
  /** 设了左转待转区的进口道。 */
  readonly waitingZones?: readonly SegmentId[];
  /** 设了直行待行区的进口道（GB 51038-2015 第 12.6 节）。 */
  readonly straightWaitingZones?: readonly SegmentId[];
}

export type ApproachSignKind = 'yield' | 'stop';

/** 无信号路口一个进口道的让行标志。 */
export interface ApproachSign {
  readonly approach: SegmentId;
  readonly sign: ApproachSignKind;
}

export type JunctionControl =
  /** plan 没有值时自动配时（随车道数、连接变化重新计算）。 */
  | { readonly kind: 'signal'; readonly plan?: SignalPlan }
  | { readonly kind: 'unsignalized'; readonly signs: readonly ApproachSign[] };


export type GreenWaveId = number;

/** 自动装信号灯的道路等级门槛：次干路及以上（默认）或主干路及以上。 */
export type AutoSignalClass = 'collector' | 'arterial';

/** 批量规则（docs/design/junctions.md"默认控制"）：各等级默认限速、自动装灯门槛。没有值的项用默认。 */
export interface TrafficRules {
  /** 各道路等级的默认限速（km/h）。设了的等级里，没单独设过限速的路段用这个值；没设的等级沿用横断面预设。 */
  readonly classSpeedsKmh?: Readonly<Partial<Record<RoadClass, number>>>;
  /** 自动装信号灯的道路等级门槛；没有值时是 'collector'（次干路及以上）。 */
  readonly autoSignalClass?: AutoSignalClass;
}

/** 绿波记录里一个路口的配时指纹。 */
export interface GreenWaveStopStamp {
  readonly node: NodeId;
  /** 生成时这个路口的配时方案（clonePlan 的 JSON 文本），与现在不同表示配时被单独改过。 */
  readonly signature: string;
}

/** 玩家建的绿波（docs/modules/green-wave.md）：沿协调方向依次相邻的信号路口、车速，以及生成时的配时指纹。 */
export interface GreenWaveRecord {
  readonly id: GreenWaveId;
  /** 沿协调方向依次相邻的信号路口。路口被拆、不再是信号路口后记录仍在，只在列表里标为失效。 */
  readonly nodes: readonly NodeId[];
  readonly speedKmh: number;
  /** 与 nodes 一一对应的配时指纹，顺序相同。 */
  readonly stops: readonly GreenWaveStopStamp[];
}

/** 路网的全局交通设定，存进存档：批量规则和玩家建的绿波。没有的项用默认值。 */
export interface NetworkSettings {
  readonly rules?: TrafficRules;
  readonly greenWaves?: readonly GreenWaveRecord[];
}
