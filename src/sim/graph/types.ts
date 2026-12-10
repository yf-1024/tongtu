import { SOLID_APPROACH_LENGTH } from '../../core/geometry/constants';
import type { RoadClass } from '../../core/network/types';
import type { WalkGraph } from './walkTypes';

// 车道图：路网编译出的不可变数据，供模拟使用（docs/modules/sim-graph.md）。
// 除几个计数和 keys 外全部是 TypedArray，可以整体转移给 Worker（query.ts 的 transferList）；编译后不再修改。
// 边编号 0 … edgeCount-1：先是全部机动车道边（路段 id 升序；路段内先是各车道、再是掉头段车道边，都按车道号升序），再是全部机动车连接边（节点 id 升序），
// 然后是自行车边：全部非机动车道边（路段 id 升序、车道号升序）、全部自行车连接边（节点 id 升序）。自行车边排在后面，机动车边的编号与不编自行车时相同。

export const EDGE_LANE = 0;
export const EDGE_CONNECTION = 1;

/** 车道边相对路段的方向。 */
export const DIR_FORWARD = 0;
export const DIR_BACKWARD = 1;

/** 连接边的转向；车道边为 TURN_NONE。 */
export const TURN_NONE = 0;
export const TURN_LEFT = 1;
export const TURN_STRAIGHT = 2;
export const TURN_RIGHT = 3;
/** 掉头：从一条臂驶入，再从同一条臂驶出。 */
export const TURN_UTURN = 4;

export const CONFLICT_CROSSING = 0;
export const CONFLICT_MERGE = 1;

/** 冲突的优先方由哪条规则决定。 */
export const RULE_ROAD_CLASS = 1;
export const RULE_TURN = 2;
export const RULE_RIGHT_SIDE = 3;
/** 前三条都分不出时（正对面的两个进口）的兜底规则：边编号小的优先，见决策记录。 */
export const RULE_FALLBACK = 4;
/** 一方掉头：掉头让所有其他方向，先于道路等级判定。 */
export const RULE_UTURN = 5;
/** 对向两条左转交叉（正对面的两个进口）：路径长的（弧线大的）让路径短的。 */
export const RULE_LEFT_ARC = 7;
/** 无信号路口一方的进口有让行标志、另一方没有：有标志的一方让行，先于其他规则（docs/modules/junction-conflicts.md"优先方（无信号路口）"）。 */
export const RULE_SIGN = 6;

/** 进口的让行标志（edgeSign）。 */
export const SIGN_NONE = 0;
export const SIGN_YIELD = 1;
export const SIGN_STOP = 2;

/** 道路等级的优先级数值，越大越优先。匝道最低，所以匝道汇入主线时让行。 */
export const ROAD_CLASS_RANK: Readonly<Record<RoadClass, number>> = {
  highway: 5,
  expressway: 4,
  arterial: 3,
  collector: 2,
  local: 1,
  ramp: 0,
};

/** 道路等级数：按等级计数的数组长度。 */
export const ROAD_CLASS_COUNT = Object.keys(ROAD_CLASS_RANK).length;

/** 进入路口前禁止变道的距离的默认值，路段的 approachSolidLength 可以单独设定；与几何层画进口道实线的长度相同，画面和行为一致。 */
export const SOLID_ZONE_LENGTH = SOLID_APPROACH_LENGTH;

export interface LaneGraph {
  readonly edgeCount: number;
  /** 机动车道边的数量；机动车道边的编号是 0 … laneEdgeCount-1。非机动车道边不在这个范围里（在 bikeEdgeStart 之后）。 */
  readonly laneEdgeCount: number;
  /**
   * 第一条自行车边的编号：bikeEdgeStart … edgeCount-1 是非机动车道边和自行车连接边（掩码只有自行车；路段限行禁止自行车时不生成），
   * 前面是机动车边；没有自行车边时等于 edgeCount。混行车道是机动车道边，掩码里也有自行车。
   * 非机动车道与混行车道之间的自行车连接边只记"非机动车道 → 连接边 → 非机动车道"一侧的后继、前驱，与混行车道之间不记，
   * 机动车道边的后继、前驱里没有自行车边，机动车寻路走不到它们；自行车按 edgeInLane、edgeOutLane 另建后继表（engine/biking/bikeRoutes.ts）。
   */
  readonly bikeEdgeStart: number;

  // ---- 每条边一项 ----
  /** EDGE_LANE / EDGE_CONNECTION。 */
  readonly edgeKind: Uint8Array;
  /** 路径三维长度（米），等于几何层车道 / 连接路径的长度。 */
  readonly edgeLength: Float64Array;
  /** 限速（m/s）。 */
  readonly edgeSpeed: Float64Array;
  /** 小客车以外车型的限速（m/s），不超过 edgeSpeed：路段的分车型限速（RoadSegment.otherSpeedLimitKmh），没有时等于 edgeSpeed。 */
  readonly edgeSpeedOther: Float64Array;
  /** 车道边：所在路段 id；连接边：进口路段 id。 */
  readonly edgeSegment: Int32Array;
  /** 车道边：车道号；连接边：进口车道号。 */
  readonly edgeLane: Int32Array;
  /** 车道边：DIR_FORWARD / DIR_BACKWARD；连接边：进口车道的方向。 */
  readonly edgeDirection: Uint8Array;
  /** 路径起点、终点所在的节点 id。连接边的两端都是所在路口的节点。 */
  readonly edgeFromNode: Int32Array;
  readonly edgeToNode: Int32Array;
  /** 道路等级的优先级数值（ROAD_CLASS_RANK）。连接边取进口路段的等级。 */
  readonly edgeClassRank: Uint8Array;
  /** TURN_*；车道边为 TURN_NONE。 */
  readonly edgeTurn: Uint8Array;
  /**
   * 能走这条边的车型，位 i 为车型 i（core/vehicleTypes.ts）。车道边去掉所在路段限行的车型（RoadSegment.bannedVehicleTypes）；
   * 连接边再与出口车道边的掩码取交，掉头连接还按半径（uturnTypeMask）。机动车道边只有机动车，混行车道（segmentPart.ts 的 mixed）
   * 和混行车道之间的连接边加上自行车；自行车边只有自行车。快速路、高速公路、匝道上没有自行车。
   */
  readonly edgeVehicleTypes: Uint8Array;
  /** 连接边：进口车道边、出口车道边；车道边为 -1。 */
  readonly edgeInLane: Int32Array;
  readonly edgeOutLane: Int32Array;
  /**
   * 行驶方向左侧、右侧可以变道过去的车道边；没有为 -1。连接边、整段禁止变道的路段上的车道边都是 -1。
   * 相邻关系可以是单向的：加速车道的 left 是主线最右车道，而主线最右车道的 right 是 -1（主线车不换入加速车道）；
   * 减速车道相反；贯通的辅助车道两个方向都有。不能由 edgeLeft[a] === b 推出 edgeRight[b] === a。
   */
  readonly edgeLeft: Int32Array;
  readonly edgeRight: Int32Array;
  /** 从这个弧长起禁止变道。没有实线区的车道边等于边长；连接边为 0。附加车道取几何层 AuxLaneGeometry.changeTo。 */
  readonly edgeSolidStart: Float64Array;
  /**
   * 洞口前后的实线范围（几何层 portalSolids 换成车道边弧长）：范围内禁止变道（离开本边、被换入都不行）。
   * 一条边最多一段；没有的边 from 为 Infinity、to 为 0。路网里没有洞口时整个字段不存在（车道图哈希与没有这个字段时相同）。
   */
  readonly edgeNoChangeFrom?: Float64Array;
  readonly edgeNoChangeTo?: Float64Array;
  /**
   * 从这个弧长起才能变道：离开本边，或作为目标边被换入（目标边上的位置按弧长比例投影）。
   * 附加车道取几何层 AuxLaneGeometry.changeFrom；其余边为 0。
   */
  readonly edgeChangeFrom: Float64Array;
  /**
   * 没有后继的附加车道（加速车道）上的静态停车点：当作一个静止障碍的车尾位置（与 Simulation.setObstacle 同义），
   * 取几何层 AuxLaneGeometry.endStop。其余边为 Infinity。
   */
  readonly edgeLaneEnd: Float64Array;
  /**
   * 路段上的附加车道（RoadSegment.auxLanes 的车道）为 1，其余为 0。主线车道数增减时附加车道与较宽一条的基本车道零长度直连，
   * 只按"从匝道车道沿零长度直连能走到"认不出附加车道，要用它（ramp/rampMerge.ts 的 auxLanes）。
   */
  readonly edgeAux: Uint8Array;
  /**
   * 掉头段车道边为 1（docs/modules/sim-graph.md"掉头段"）：有掉头段的进口道，每条进口机动车道在掉头段上游端切成两段，
   * 前一段的稳定键不变，后一段（停止线前约 20 m）是这里为 1 的车道边，稳定键加 "z"，两段零长度直连；掉头段里的掉头连接从前一段末端出发。
   */
  readonly edgeUturnZone: Uint8Array;
  /**
   * 连接边驶入驶出车道的弧长（米）：掉头段里的掉头连接汇入驶出车道中间（离端口一个掉头段上游端的距离），驶出车道不截短；
   * 其余边为 0。连接边走完后车头在驶出车道的 entryS + 超出的距离处。
   */
  readonly edgeEntryS: Float64Array;
  /**
   * 连接边：左转的额外落点为 1（几何层 LaneConnection.alternate，docs/modules/junction-control.md"默认规则"），其余边为 0。
   * 车辆选连接时与默认落点一样用；寻路的短进口道惩罚（routing/laneFit.ts 的 shortfall）不计它。
   */
  readonly edgeAlternate: Uint8Array;
  /**
   * 环岛（docs/modules/roundabout.md）：位对应"边的起点在环道路段上"（1）、"终点在环道路段上"（2）。
   * 环道路段的车道边为 3；连接边按进口车道、出口车道所在的路段：臂进环为 2，环上通过为 3，环出到臂为 1；其余为 0。
   */
  readonly edgeRing: Uint8Array;
  /**
   * 非机动车道切成多列（docs/modules/bikes-columns.md）时同一条车道第 0 列的车道边，各列编号相连、列号 = e − edgeFirstColumn[e]；
   * 相邻列互为 edgeLeft、edgeRight。其余边是自己。自行车的路线只记第 0 列。
   */
  readonly edgeFirstColumn: Int32Array;
  /**
   * 舒适车速（m/s，core/geometry/comfortSpeed.ts）：第 e 条边的采样点是 comfortSpeed[edgeComfortStart[e] … edgeComfortStart[e+1]-1]，
   * 第 k 个点在弧长 edgeLength × k ÷ (点数 − 1) 处，取该处弯道、陡坡舒适车速的较小值；没有采样点低于路段限速的边点数为 0。
   * 只有车道边有；连接边的转弯限速已经在 edgeSpeed 里。
   */
  readonly edgeComfortStart: Uint32Array;
  readonly comfortSpeed: Float64Array;

  // ---- 采样点（共享数组）----
  /** 第 e 条边的点是 pointStart[e] … pointStart[e+1]-1。长度 edgeCount + 1。 */
  readonly pointStart: Uint32Array;
  /** 每个点 3 个数：x, y, z。来自几何层的行驶路径，按行驶方向排列，去掉了共线点（simplify.ts）。 */
  readonly points: Float64Array;
  /** 每个点在所属边上的累计三维弧长（每条边的第一个点为 0）。 */
  readonly pointS: Float64Array;

  // ---- 后继与前驱（CSR）----
  /** 第 e 条边的后继是 succ[succStart[e]] … succ[succStart[e+1]-1]，按边编号升序。 */
  readonly succStart: Uint32Array;
  readonly succ: Int32Array;
  readonly predStart: Uint32Array;
  readonly pred: Int32Array;

  // ---- 冲突（只在连接边之间）：先是机动车连接边之间的，再是至少一方是自行车连接边的（这类一对路径相交两次时两个交点各一条） ----
  readonly conflictCount: number;
  /** CONFLICT_CROSSING / CONFLICT_MERGE。 */
  readonly conflictKind: Uint8Array;
  /** 两条连接边，conflictA < conflictB。 */
  readonly conflictA: Int32Array;
  readonly conflictB: Int32Array;
  /** 冲突点在 A、B 上的弧长。 */
  readonly conflictSA: Float64Array;
  readonly conflictSB: Float64Array;
  /** 优先方：0 = A 优先，1 = B 优先。 */
  readonly conflictWinner: Uint8Array;
  /** RULE_*：哪条规则决定了优先方。 */
  readonly conflictRule: Uint8Array;
  /** 第 e 条边参与的冲突编号：edgeConflicts[edgeConflictStart[e]] …（CSR，长度 edgeCount + 1）。 */
  readonly edgeConflictStart: Uint32Array;
  readonly edgeConflicts: Int32Array;
  /**
   * 信号路口里两条边同时放行时的优先方（0 = A，1 = B）：按转向（直行 > 左转 > 右转），不看道路等级；
   * 不受灯控的右转、掉头让所有方向（docs/modules/junction-conflicts.md"优先方（信号路口）"）。不在信号路口的冲突等于 conflictWinner。
   */
  readonly conflictSignalWinner: Uint8Array;

  // ---- 路口控制（docs/modules/sim-graph.md"语义"的"路口控制"，controlPart.ts）----
  /** 连接边：所在信号路口的编号（0 … signalCount-1）；不在信号路口的连接边、车道边为 -1。 */
  readonly edgeSignal: Int32Array;
  /** 连接边：所属流向的编号（全图的流向表 movement*）；不在信号路口为 -1。 */
  readonly edgeMovement: Int32Array;
  /** 连接边：进口的让行标志 SIGN_*，只有无信号路口有；车道边为 SIGN_NONE。 */
  readonly edgeSign: Uint8Array;
  /**
   * 连接边：左转待转区末端沿路径的弧长（米，几何层 LaneConnection.waitStop），左转红灯时进入待转区的车车头不越过这里；
   * 二次过街的自行车左转是待行区前端（edgeFirstMovement）；没有待转区为 -1。
   */
  readonly edgeWaitStop: Float64Array;
  /** 连接边：待行区起点（米，沿路径），即人行横道远边加余量；驶入待行区的车车头要能停在它之后，车尾可以越过它往回；没有待行区为 0。 */
  readonly edgeZoneStart: Float64Array;
  /** 连接边：二次过街待行区所在那一列自行车道的宽度（米，横向进口车道宽 ÷ 列数）；不是二次过街为 0。待行区里的车按它决定能不能左右错开。 */
  readonly edgeZoneColumnWidth: Float64Array;
  /**
   * 连接边：二次过街的自行车左转（docs/modules/bikes.md"路口规则"）驶入待行区跟的流向（全图编号，本进口的直行），
   * edgeMovement 是驶出待行区跟的横向进口直行，edgeWaitStop 是待行区前端；不是二次过街为 -1。
   */
  readonly edgeFirstMovement: Int32Array;
  /** 生效的控制方式是信号灯的路口数（含自动装的），按节点 id 升序。 */
  readonly signalCount: number;
  readonly signalNode: Int32Array;
  /** 1 = 节点没有 control，信号灯是按道路等级自动装的（模拟配置 autoSignals 为 false 时按无信号处理）。 */
  readonly signalAuto: Uint8Array;
  /** 1 = 感应控制（plan.actuated）；2 = 感应控制且行人专用相位只在有行人呼叫时放行（plan.walkOnCall，路段按钮横道）。 */
  readonly signalActuated: Uint8Array;
  /** 相位差（秒）。 */
  readonly signalOffset: Float64Array;
  /** 每个相位绿灯之后的黄灯、全红（秒）。 */
  readonly signalYellow: Float64Array;
  readonly signalAllRed: Float64Array;
  /** 第 i 个信号路口的相位是 signalPhaseStart[i] … signalPhaseStart[i+1]-1（全图的相位表 phase*）。 */
  readonly signalPhaseStart: Uint32Array;
  /** 绿灯（秒）；感应控制时是最长绿灯。 */
  readonly phaseGreen: Float64Array;
  /** 感应控制的最短绿灯（秒）；方案里没有时为 0。 */
  readonly phaseMinGreen: Float64Array;
  /** 相位 p 亮绿灯的流向：phaseMovements[phaseMovementStart[p]] …（全图的流向编号）。方案里已不存在的流向不在这里。 */
  readonly phaseMovementStart: Uint32Array;
  readonly phaseMovements: Int32Array;
  /** 第 i 个信号路口的流向是 signalMovementStart[i] … signalMovementStart[i+1]-1，顺序同 JunctionGeometry.movements。 */
  readonly signalMovementStart: Uint32Array;
  /** 流向的驶入、驶出路段和转向（TURN_*）。 */
  readonly movementFrom: Int32Array;
  readonly movementTo: Int32Array;
  readonly movementTurn: Uint8Array;
  /** 第 i 个信号路口右转受灯控的进口道（路段 id）：signalRight[signalRightStart[i]] …。 */
  readonly signalRightStart: Uint32Array;
  readonly signalRight: Int32Array;

  // ---- 人行横道（docs/modules/pedestrians.md）----
  /** 有连接边的节点上的人行横道数（带方框的按方框数拆成几段），按节点 id 升序、节点内按 GeometryCache.getCrosswalks 的顺序。 */
  readonly crosswalkCount: number;
  readonly crosswalkNode: Int32Array;
  /** 横穿的臂：路段 id 和端（0 = start，1 = end）。横道的标识是节点 id + 臂。 */
  readonly crosswalkSegment: Int32Array;
  readonly crosswalkEnd: Uint8Array;
  /**
   * 带画线安全岛（方框）的横道在每个方框中点拆开，每条横道编号相邻：0 = 整条，1 … n + 1 = n 个方框分出的各段（x 从小到大）。
   * 横道的标识是节点 id + 臂 + 段。
   */
  readonly crosswalkLeg: Uint8Array;
  /** 横道长度（米，横穿的车行道宽；拆成几段的是这一段的长度）。 */
  readonly crosswalkLength: Float64Array;
  /** 过街流量（人/h，两个方向合计）。 */
  readonly crosswalkFlow: Float64Array;
  /** 第 e 条边穿过的横道：crossing*[edgeCrossingStart[e]] …（CSR，长度 edgeCount + 1）；车道边、掉头连接边没有，自行车连接边有。 */
  readonly edgeCrossingStart: Uint32Array;
  /** 横道编号（0 … crosswalkCount-1）。 */
  readonly crossingWalk: Int32Array;
  /** 路径在横道带里的弧长区间（米）。 */
  readonly crossingSIn: Float64Array;
  readonly crossingSOut: Float64Array;
  /** 路径中心线在横道上经过的横向区间（米，从横道一端量起，见 core/geometry/crossingBands.ts 的 ConnectionCrossing），不含车身宽度。 */
  readonly crossingLo: Float64Array;
  readonly crossingHi: Float64Array;

  // ---- 地图边界 ----
  /** 落在地图边界上的节点 id（升序），其中的断头节点是对外出入口（docs/modules/demand.md"出入口"）。 */
  readonly borderNodes: Int32Array;
  /** 与 borderNodes 同位置：所在的边，core/mapBounds.ts 的 MAP_SIDES 序号。 */
  readonly borderSide: Uint8Array;

  // ---- 步行网络（walkTypes.ts）----
  /**
   * 不考虑行人（core 的 pedestrianSetting.enabled 为假，?pedestrians=off）时没有这个字段，而不是空表：
   * 场景哈希按字段名逐个算，关闭行人时车道图哈希要与没有步行网络的代码逐位相同。
   * 是嵌套对象，不在 transferList 里：发给 Worker 时复制一份，主线程这份仍可用（调试叠加层读它）。
   */
  readonly walk?: WalkGraph;

  // ---- 元数据 ----
  /** 每条边的稳定键（stableKey.ts），跨次编译不变。 */
  readonly keys: readonly string[];
}
