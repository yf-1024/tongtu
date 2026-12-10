import type { Vec2, Vec3 } from '../math/types';
import type { SegmentTunnel } from './tunnel';
import type {
  ApproachSign,
  ApproachSignKind,
  CrossSectionElement,
  LaneDirection,
  LaneRef,
  LaneUse,
  MidCrossingControl,
  NodeId,
  SegmentId,
  SignalPlan,
} from '../network/types';

// 几何推导的输出类型。全部是从权威数据算出来的缓存，可以随时丢弃重算。
// 所有点都是 Vec3（带高程），渲染层直接用来生成网格。
// 横向偏移约定：以中心线为 0，向右为正（面向路段 start → end）。

/** 折线 + 累计长度（三维长度，lengths[0] = 0）。 */
export interface Polyline3 {
  readonly points: readonly Vec3[];
  readonly lengths: readonly number[];
}

export type JunctionKind =
  /** 只关联 1 条路段。 */
  | 'dead-end'
  /** 2 条路段、横断面一致、接近直线：退让为 0，车道一对一相连，没有路口多边形。 */
  | 'continuation'
  /**
   * 分流节点：3 条臂，两条主线臂直通（像延续节点），匝道从主线右侧离开，只有匝道那一端带偏移。
   * 主线车道、附加车道与匝道车道都是零长度直连；没有停止线、控制方式、流向；polygon 是三角区。
   */
  | 'diverge'
  /**
   * 合流节点：3 条臂，两条主线臂直通，匝道从主线右侧驶入，只有匝道那一端带偏移。
   * 主线车道、附加车道与匝道车道都是零长度直连；没有停止线、控制方式、流向；polygon 是三角区。
   */
  | 'merge'
  /**
   * 变宽点（docs/modules/ramp-geometry.md"变宽点"）：2 条不同的路段、横断面不同、折角 < 10°，元素能按种类和顺序对应（transition.ts）。
   * 较窄的一条可以在这一端带偏移（中心对齐为 0，左、右红线对齐为 ±两条路总宽之差的一半）。退让为 0，没有路口多边形、
   * 停止线、控制方式；渐变段画在较宽的路段里、紧挨节点；对应上的车道零长度直连，收掉的车道在渐变段里有车道尽头。
   */
  | 'transition'
  /** 其余情况（含 3 条以上路段，以及折角较大、元素对应不上的 2 条路段）。 */
  | 'junction'
  /**
   * 分幅点：双向路在这里分成双幅（或双幅收成双向路）。恰好 3 条臂：一条不带偏移的双向路，两条在这个节点上带偏移
   * （偏移 > 0，各在自己行车方向的右侧）的单向路，一条驶出、一条驶入，都与双向路直通；双向路驶向节点的车道数等于驶出那幅的车道数，
   * 驶离节点的车道数等于驶入那幅的车道数。车道零长度一一相连；没有路口多边形、停止线、控制方式、流向；
   * 所有臂退让为 0，端口垂直于各自的切向，两条单向臂并排接在双向路两侧。
   */
  | 'dual-split'
  /**
   * 匝道分岔节点（docs/modules/ramp-geometry.md"匝道分岔节点"）：双车道匝道（主干，不带偏移）在这里直接分成两条单车道匝道，
   * 或两条单车道匝道汇成一条。两条分支都在节点上带偏移、车道对齐主干的车道；退让为 0，不是路口；两条分支之间是三角区（polygon）。
   */
  | 'ramp-fork';

/**
 * 有冲突车流的平面路口：画停止线和进口道实线，可以装信号灯、设让行标志、编辑车道连接。
 * 分合流节点、2 条臂的折角或横断面过渡都不是。判断"是不是路口"一律用这个函数，不要只数臂数。
 */
export function isIntersection(j: { readonly kind: JunctionKind; readonly arms: readonly unknown[] }): boolean {
  return j.kind === 'junction' && j.arms.length >= 3;
}

export type SegmentEnd = 'start' | 'end';

/** 延续节点处路段端点的斜接：端点处的横向点沿 normal 方向偏移 offset × scale。 */
export interface Miter {
  /** 单位向量，指向路段自身坐标系的右侧（与右侧法向的夹角 < 90°）。 */
  readonly normal: Vec2;
  /** 1 / cos(半折角)，保证两侧路面在角平分线上严丝合缝。 */
  readonly scale: number;
}

/**
 * 路段一端 side 一侧的路肩加宽（docs/modules/ramp-geometry.md"路肩加宽"）：离节点 hold 米以内加宽 width，
 * 再经 taper 米线性收到 0（距离都沿中心线弧长从节点量起）。加宽加在车行道外侧紧挨护栏的路肩元素上，护栏等更外侧的元素整体外移。
 * 用于变速车道外侧路肩保持较宽者到鼻端（JTG/T D21 第 10.2.2 条第 3 款），以及分流鼻端的偏置、偏置加宽（第 10.9.1 条）。
 */
export interface ShoulderWidening {
  readonly side: 'left' | 'right';
  readonly width: number;
  readonly hold: number;
  readonly taper: number;
}

/** 路口对路段一端的要求：路段表面从离节点 cutback 米处开始。 */
export interface SegmentEndCap {
  readonly cutback: number;
  readonly kind: JunctionKind;
  /** 节点关联的臂数。只有路口（kind 为 'junction' 且 ≥ 3 条臂，同 isIntersection）和路段人行横道（crossingEnd）才画停止线和进口道实线（2 条臂的折角 / 断面过渡、分合流节点没有冲突车流）。 */
  readonly armCount: number;
  readonly miter: Miter | null;
  /** 这一端是无信号路口里设了让行标志的进口道：停止线画成让行线（减速让行双虚线、停车让行双实线）。 */
  readonly sign?: ApproachSignKind;
  /** 这一端是无信号路口里的优先进口道（别的进口道设了让行标志，这个没有）：不画停止线，进口方向的纵向标线画到端口。 */
  readonly noStopLine?: boolean;
  /**
   * 分合流节点上靠三角区一侧的臂：这一侧车行道以外的元素（路肩、护栏等）从离节点 length 米（沿中心线弧长）处才开始，
   * 节点到这里之间是三角区。side 按路段自身 start → end 方向看。
   */
  readonly goreClip?: { readonly side: 'left' | 'right'; readonly length: number };
  /**
   * 普通路口的转角路缘弧起点比端口离节点更远：这一侧（路段自身 start → end 方向看）最外侧的人行道从离节点这么远
   *（沿中心线弧长）才开始，端口到这里之间的路面归路口。没有裁剪的一侧不给。
   */
  readonly sidewalkClip?: { readonly left?: number; readonly right?: number };
  /**
   * 分合流节点的臂：离节点 length 米以内，路面高程 = 节点高程 + grade × 离节点的弧长。
   * 三角区一侧的主线臂：grade 是这条臂沿离开节点方向的坡度（dz/ds，两端节点高差 / 曲线长）；
   * 匝道臂：grade = 主线臂的 grade × c，c 使三角区边界（匝道车行道左缘）上匝道路面与主线投影点的高差最大值最小
   *（c 接近 mainClip / rampClip），三角区内匝道与主线路面没有可见的台阶。
   */
  readonly flat?: { readonly length: number; readonly grade: number };
  /** 2 条臂的路口画成弯道（路段的各元素条带接着画下去）：分隔带在端口处不收口。 */
  readonly stripsContinue?: true;
  /**
   * 辅路接入口的直通臂（docs/modules/side-join.md）：这一端是主路或没有横路那一侧辅路连续通过的一端，
   * 不画停止线、进口道实线和导向箭头，条带接到路口里的弯道上。
   */
  readonly sideJoinPass?: true;
  /** 这一端的附加车道在这个节点上与匝道车道相连（满宽，不渐变）。 */
  readonly auxLink?: boolean;
  /** 分合流节点、匝道分岔节点的臂：这一端的路肩加宽，每侧最多一项。 */
  readonly shoulders?: readonly ShoulderWidening[];
  /** ≥ 3 条臂的路口：这一端每条驶入机动车道的实际转向（取自路口的车道连接），导向箭头据此生成。 */
  readonly laneTurns?: readonly LaneTurns[];
  /**
   * 信号路口里右转不受灯控的进口道上只能右转的车道（横断面元素序号，不是 laneIndex：进口道展宽的新车道插在同向车道左侧，
   * laneIndex 却排在最后）：这些车道的停止线换成减速让行线（controlMarkings.ts 的 rightYieldLanes）。
   * 没有时为空或不给。
   */
  readonly rightYieldLanes?: readonly number[];
  /** 变宽点的臂：较宽一条的渐变段，或较窄一条的缩减侧标线延长。 */
  readonly transition?: TransitionCap;
  /** 这一端的进口道有掉头段（JunctionArm.uturnZone）：中心线、中央分隔带在掉头段里按掉头段画。 */
  readonly uturnZone?: true;
  /** 掉头段长度（米），有 uturnZone 时给出。 */
  readonly uturnZoneLength?: number;
  /** 掉头段里最短一条掉头路径内侧、沿黄色导向线的线（世界坐标，junctionMarkings.ts 的 zoneUturnInner）：宽分隔带在掉头段上游端的端头沿它画。取自路口的车道连接，没有时不给。 */
  readonly uturnInner?: readonly Vec2[];
  /** 主辅路进出口（带变速车道）的这一端：与开口相邻的那条分隔带（元素序号）在端口处是平头，端面垂直于路段，转角倒圆角。 */
  readonly sideOpeningStrip?: number;
  /** 这一端是掉头开口：中央分隔带在端口处收口，端面是半圆。 */
  readonly openingEnd?: true;
  /** 这一端是路段人行横道的端口（2 条臂的节点，MidCrossing）：画停止线，中央分隔带在端口处收口。 */
  readonly crossingEnd?: MidCrossingControl;
}

/**
 * 变宽点对路段一端的要求（docs/modules/ramp-geometry.md"变宽点"）。横向位置都在本路段坐标系里（面向 start → end，向右为正）。
 * 较宽一条（wide）：离节点 taper 米以内是渐变段，元素的左右边缘从 nodeEdges 线性过渡到满宽位置；
 * 较窄一条（narrow）：只有缩减侧边缘线的延长。
 */
export interface TransitionCap {
  readonly role: 'wide' | 'narrow';
  /** 渐变段长度（沿中心线离节点的弧长）；narrow 为 0。 */
  readonly taper: number;
  /** wide：按 GB 5768.3-2025 第 7.1.2 条需要的渐变段长度（放不下时 taper 比它短）；narrow 为 0。 */
  readonly required: number;
  /** wide：节点处每个元素（路段横断面 elements 的序号）的左、右边缘偏移；对应不上的元素宽度为 0。narrow 为空数组。 */
  readonly nodeEdges: readonly (readonly [number, number])[];
  /** wide：节点处收掉（drop，驶向节点）或新增（add，驶离节点）的车道。narrow 为空数组。 */
  readonly lanes: readonly TransitionLane[];
  /** wide：换道线从离节点多远处画起（渐变段长 + 注意车道数变少标志的前置距离）。 */
  readonly changeLineFrom: number;
  /**
   * 缩减侧的机动车道外缘要画白色实线的一侧（本路段坐标系）。wide 画满渐变段，narrow 从节点画 edgeLength（延长 D，
   * GB 5768.3-2025 第 7.1.2 条）。那条边界上本来就有标线（车行道边缘线、机非分界线）时不另画。
   */
  readonly edgeSides: readonly ('left' | 'right')[];
  readonly edgeLength: number;
}

/** 变宽点上较宽路段的一条收掉或新增的车道。 */
export interface TransitionLane {
  readonly laneIndex: number;
  /** drop：驶向节点、在渐变段里收掉；add：驶离节点、从渐变段里长出来。 */
  /** approach：进口道展宽的新车道（docs/modules/approach-widening.md），从 changeFrom 起可从 toward 一侧换入，车不再换出。 */
  readonly kind: 'drop' | 'add' | 'approach';
  /** 并入（drop）或从哪一侧换入（add、approach）的相邻车道在行驶方向的哪一侧。 */
  readonly toward: 'left' | 'right';
}

/** 路口的一条"臂"：一条关联路段在这个节点一侧的端口。 */
export interface JunctionArm {
  readonly segmentId: SegmentId;
  /** 节点是这条路段的哪一端。 */
  readonly end: SegmentEnd;
  /**
   * 离开节点方向的方位角，[0, 2π)。arms 按它逆时针排序；分合流节点、分幅点上切向相同的两条臂（匝道与三角区一侧的主线臂、
   * 两条单幅臂）方位角相等或只差舍入误差，这两条按端口中心的左右排（面向离开节点的方向，偏右的在前），不按方位角。
   */
  readonly angle: number;
  /** 实际退让距离（沿中心线弧长，米）。 */
  readonly cutback: number;
  /** 期望的退让距离（含转角半径、渐变段，未截断）。超过上限时 cutback 被截断到上限。 */
  readonly requiredCutback: number;
  /**
   * 必需的退让（保证路面不重叠、圆角不打结）超过了上限（路段长度的 45%）：这个路口放不下，
   * 路面可能重叠。规划时会拒绝产生这种情况的修路。
   */
  readonly capped: boolean;
  /** 端口中心（中心线上）。 */
  readonly portCenter: Vec3;
  /** 端口处离开节点方向的单位切向。 */
  readonly direction: Vec2;
  /** 端口外边缘点（含人行道），面向离开节点的方向看的左 / 右。分合流节点上靠三角区一侧取鼻端处的外缘点（街坊在鼻端闭合）。 */
  readonly portLeft: Vec3;
  readonly portRight: Vec3;
  /** 端口车行道边缘点（不含最外侧人行道）。没有人行道时与外边缘点相同。 */
  readonly carriagewayLeft: Vec3;
  readonly carriagewayRight: Vec3;
  /**
   * 这一侧路段最外条带（人行道）起点的外缘点和车行道边缘点（离开节点方向看的左 / 右）。普通路口的转角路缘弧起点在端口外时
   * 人行道从弧起点才开始（SegmentEndCap.sidewalkClip），否则与端口点相同。
   */
  readonly sidewalkStartLeft: { readonly outer: Vec3; readonly inner: Vec3 };
  readonly sidewalkStartRight: { readonly outer: Vec3; readonly inner: Vec3 };
  /**
   * 这条臂的进口道有掉头段（docs/design/lanes.md"掉头有三种"）：掉头在停止线上游边往上游 UTURN_ZONE_LENGTH 米内进行，
   * 掉头连接从离端口 UTURN_ZONE_FAR 处的进口车道出发、回到同一处的驶出车道（LaneConnection.uturnZone）。
   */
  readonly uturnZone?: true;
}

/** 左转、直行、右转按进出方向的夹角判断；掉头是同一条臂上从驶入车道到驶出车道。 */
export type TurnType = 'left' | 'straight' | 'right' | 'uturn';

/** 路口内的车道连接：节点没有 laneLinks 时是按规则生成的默认值，有时机动车道按 laneLinks 生成。 */
export interface LaneConnection {
  readonly from: LaneRef;
  readonly to: LaneRef;
  readonly turn: TurnType;
  /** 从进口车道终点到出口车道起点；延续节点和分合流节点处是两个重合点。 */
  readonly path: Polyline3;
  /**
   * 待行区末端（沿 path 的弧长，米）。左转待转区（docs/modules/junction-markings.md"待转区和直行待行区"）：直行绿灯、左转红灯期间，左转车可以驶入这条连接、
   * 停在这之前；直行待行区：横向左转绿灯、直行红灯期间，直行车可以驶入、停在这之前。
   * 只有设了待行区、放得下（不短于 WAITING_ZONE_MIN_LENGTH）的进口道的左转连接、专用直行车道的直行连接有。
   * 同一条车道驶向同一出口的主连接和额外落点共用一个值（waitingZones.ts 的 waitingZoneStops）。
   */
  readonly waitStop?: number;
  /**
   * 路径走出驶入臂人行横道远边处（沿 path 的弧长，米，docs/modules/junction-markings.md"横道带与车辆路径"）：待行区边线从这里画起，
   * 待行区的最短长度从这里量到 waitStop。驶入臂没有人行横道、或路径不出人行横道时没有。
   */
  readonly crosswalkExit?: number;
  /**
   * 左转的额外落点：只由规则产生（laneConnections.ts 的 leftAlternates），主连接（默认规则或玩家的 laneLinks）没有这一项。
   * 不参与流向冲突和控制方式的计算；与同一条车道的主连接共用一块待转区、一个 waitStop，标线只按主连接画。
   */
  readonly alternate?: true;
  /** 掉头连接：路径的转弯半径（米）。模拟据此只让最小掉头半径不大于它的车型走这条连接（VehicleSpec.minUturnRadius）。 */
  readonly uturnRadius?: number;
  /**
   * 掉头段里的掉头（JunctionArm.uturnZone）：path 从进口车道上离端口 UTURN_ZONE_FAR 的点到驶出车道上同一处的点，
   * 不经过路口；不受信号灯控制，不属于任何流向（JunctionGeometry.movements）。
   */
  readonly uturnZone?: true;
}

export interface Pier {
  /** 桥面底部中心点。 */
  readonly position: Vec3;
  /** 路面方向（单位向量），渲染时桥墩横梁垂直于它。 */
  readonly direction: Vec2;
  /** 桥面宽度。 */
  readonly width: number;
  /**
   * 柱子中心的横向偏移（向右为正，从左到右）。普通墩是 [0] 或 ±0.25 × 桥宽（桥面宽于 14 m）；
   * 桥面宽、两根柱子立不下时可以只用中间一根；门式墩是桥下道路两侧的两根，可以在桥面范围以外。
   */
  readonly columns: readonly number[];
  /** 门式墩：横梁从最左一根柱子跨到最右一根，跨过桥下的道路。 */
  readonly gantry: boolean;
  /** 路段上的墩在路段曲线上的弧长（从 start 节点算起）；路口中心的墩为 null。 */
  readonly station: number | null;
}

/** 路段上离地高度超过桥墩下限的弧长区间（理想桥墩在这个区间里均分）。 */
export interface PierSpan {
  readonly from: number;
  readonly to: number;
}

/** 直行待行区放不出来的原因：没有专用直行车道、路口太小、与同一路口其他待行区的标线交叉（GB 51038-2015 第 12.6.4、12.6.6 条）。 */
export type StraightZoneIssue = 'noLane' | 'tooSmall' | 'crossing';

export interface StraightZoneIssueEntry {
  readonly approach: SegmentId;
  readonly issue: StraightZoneIssue;
}

/** 中心岛边缘绿化带在一个路口里的一段。 */
export interface RingIslandStrip {
  /** 逆时针：外弧（半径 islandRadius + 0.3）从驶入环道端口到驶出环道端口，再沿内弧（半径 islandRadius）折回。 */
  readonly polygon: readonly Vec3[];
  /** 两条径向边（与环道路段的绿化带相接，不画立面）在 polygon 里的下标，边 k 是 polygon[k] → polygon[k + 1]。 */
  readonly radialEdges: readonly [number, number];
}

export interface JunctionGeometry {
  readonly nodeId: NodeId;
  readonly kind: JunctionKind;
  /** 节点位置，z = 节点高程。 */
  readonly position: Vec3;
  /** 逆时针排序：相邻的两条臂在平面上相邻（见 JunctionArm.angle）。 */
  readonly arms: readonly JunctionArm[];
  /** 车行道多边形：逆时针、不自相交、z = 节点高程。断头和延续节点为空数组；分合流节点是三角区。 */
  readonly polygon: readonly Vec3[];
  /** 人行道转角多边形（逆时针），只在相邻两条臂之间至少一侧有人行道时生成。 */
  readonly sidewalkCorners: readonly (readonly Vec3[])[];
  /**
   * 普通路口（kind 为 'junction'、不按弯道画）每个转角的外缘（街坊红线），与 arms 对应：转角 c 从臂 c 的 sidewalkStartLeft.outer
   * 到臂 c+1 的 sidewalkStartRight.outer，含两端。其他节点为空数组。
   */
  readonly cornerEdges: readonly (readonly Vec3[])[];
  /** 环岛环道穿过的路口：补上中心岛边缘的绿化带（见 ringIslandStrip）；其他路口没有这个字段。 */
  readonly islandStrip?: RingIslandStrip;
  readonly connections: readonly LaneConnection[];
  /**
   * 圆角形状不合法，退化成了直线转角或凸包。规划会拒绝产生这种情况的修路，
   * 但删除路段可能留下这样的路口（例如宽窄差很大的两条路斜着相接），界面可以提示玩家。
   */
  readonly degraded: boolean;
  /**
   * 高架路口（离地高度 > 3 m 的平面路口）中心的理想桥墩：不看桥下的路。
   * 实际立墩由桥墩层（piers.ts，GeometryCache.getJunctionPiers）决定；修路预览等没有桥墩层的地方直接画它。
   */
  readonly pier: Pier | null;
  /** 有贴地路段接在这个节点上：渲染一律按地面路口画（不画桥面、立面）。 */
  readonly onGround?: true;
  /** 每条有驶入机动车道的臂一项，按 arms 的顺序；只有路口（isIntersection）有，其余为空数组。 */
  readonly approachBans: readonly ApproachBan[];
  /**
   * 机动车的流向（docs/modules/junction-control.md"流向、相对的臂、流向冲突"），按驶入臂、驶出臂在 arms 里的顺序排列。
   * 掉头连接归到 from === to 的流向。只有路口（isIntersection）和路段人行横道节点有，其余为空数组。
   */
  readonly movements: readonly JunctionMovement[];
  /**
   * 流向冲突，与 movements 一一对应：每项是与这个流向冲突的流向在 movements 里的序号（升序），对称。
   * 掉头流向和同一驶入臂的流向之间不算冲突（见 junctionControl.ts 的说明）。
   */
  readonly movementConflicts: readonly (readonly number[])[];
  /** 相对的臂：方位角相差 180° ± 30° 以内，最接近 180° 的先配对，每条臂最多一对。每对按 arms 的顺序，各对按第一条臂排序。 */
  readonly oppositePairs: readonly OppositePair[];
  /** 生效的控制方式；只有路口（isIntersection）和按钮信号的路段人行横道节点有，其余为 null（按钮信号节点没有 node.control，auto 为 false）。模拟和渲染都只读这里。 */
  readonly control: EffectiveControl | null;
  /**
   * 生效的方案里设了直行待行区、满足条件（signalPlanCheck.ts 的 straightWaitingZoneProblem）但放不出来的进口道和原因；
   * 放不出来的不生效，不影响左转的额外落点。没有时为 null。
   */
  readonly straightZoneIssues: readonly StraightZoneIssueEntry[] | null;
  /** 路口里面的标线：人行横道、待行区；分合流节点是三角区的边缘线和 V 形线；转弯（bend）是各元素分界的纵向标线。点在节点高程上。 */
  readonly markings: readonly Marking[];
  /** 三角区：只有分合流节点有，其余为 null。 */
  readonly gore: GoreGeometry | null;
  /**
   * 同一条路的转弯（决策记录"同一条路的转弯按弯道画"）：2 条臂、横断面接得上、折角 ≥ 10° 的路口（kind 仍是 'junction'），
   * 每个横断面元素沿转角圆弧从一个端口接续到另一个端口。polygon 是其中的车行道部分，sidewalkCorners 是两侧人行道条带。
   * 其余为 null。
   */
  readonly bend: BendGeometry | null;
  /**
   * 辅路接入口（docs/modules/side-join.md）：横路只接一侧或两侧辅路的路口（丁字、十字）。bend 是主路和两侧辅路穿过节点的条带，
   * polygon 是开口路面（丁字一块、十字两块加中间直通路面合成一个多边形），sidewalkCorners 是每侧横路两侧的转角人行道。
   * 其他节点没有这一项。
   */
  readonly sideJoin?: SideJoinGeometry;
}

/** 零长度直连的车道对：进口、出口所在的路段和车道号。 */
export type ThroughLink = readonly [SegmentId, number, SegmentId, number];

/** 辅路接入口的直通臂和横路。 */
export interface SideJoinGeometry {
  /** 直通的两个组合路段，按行驶方向先后。 */
  readonly through: readonly [SegmentId, SegmentId];
  /** 每条横路在组合路段自身坐标系（面向 start → end）的哪一侧：丁字一条，十字两条。 */
  readonly sides: readonly ('left' | 'right')[];
  /** 开口里断开、不画在弯道上的元素序号（组合横断面自身顺序）；它们的条带停在开口边缘。 */
  readonly drop: readonly number[];
  /** 主路和没有横路那一侧辅路改成零长度直连的机动车车道对（车道号是普通车道号）；十字两侧都有横路时只有主路。 */
  readonly throughLinks: readonly ThroughLink[];
  /** 同上，非机动车道。 */
  readonly throughBikeLinks: readonly ThroughLink[];
}

/** 转弯的元素条带：元素按从 arms[0] 走向 arms[1] 的方向从左到右，点从 arms[0] 的端口排到 arms[1] 的端口，端点与路段条带的端点逐位相同。 */
export interface BendGeometry {
  readonly surfaces: readonly SurfaceStrip[];
  /** 掉头开口里换成路面的分隔带：surfaces 里的序号和原来的元素（渲染在开口两端画它的端面）。 */
  readonly openedMedians?: readonly { readonly strip: number; readonly element: CrossSectionElement }[];
  /** 主辅路进出口里斜切后剩下的分隔带块（polygon 逆时针，第 0 条边与路段条带相接）。 */
  readonly sidePieces?: readonly { readonly element: CrossSectionElement; readonly polygon: readonly Vec3[] }[];
  /** 主辅路进出口：驶出车道、驶入车道靠分隔带一侧的两条边界之间的范围；点选时只有点在这里面才算点中开口，其余是主路、辅路。 */
  readonly sideArea?: readonly Vec2[];
  /** 主辅路进出口：变速车道与主路最外侧车道之间三角地带的长度（沿车流方向，米）；没有变速车道时没有。 */
  readonly sideGoreLength?: number;
  /** 主辅路进出口：两侧都没有附加车道的加长开口，出口还是入口；模拟据此让辅路直行车让出主路的车（出口）。 */
  readonly sideChannel?: 'exit' | 'entry';
}

/**
 * 分合流节点的三角区（导流线区域），尖端叫鼻端。
 * 范围：节点处主线与匝道的衔接点 → 沿主线车行道右缘到鼻端 → 沿匝道车行道左缘回到节点；多边形就是 JunctionGeometry.polygon。
 */
export interface GoreGeometry {
  readonly kind: 'merge' | 'diverge';
  /** 三角区一侧的主线臂在 arms 里的序号：分流取下游臂，合流取上游臂（匝道分岔节点是左分支，rampArm 是右分支）。 */
  readonly mainArm: number;
  /** 匝道臂在 arms 里的序号。 */
  readonly rampArm: number;
  /** 鼻端，z = 路面高程。 */
  readonly nose: Vec3;
  /** 主线臂、匝道臂上三角区占去的长度（离节点的中心线弧长，米），等于这两端 SegmentEndCap.goreClip.length。 */
  readonly mainClip: number;
  readonly rampClip: number;
}

/** 路口的一个流向：机动车从 from 臂驶入、从 to 臂驶出的全部车道连接。 */
export interface JunctionMovement {
  readonly from: SegmentId;
  readonly to: SegmentId;
  readonly turn: TurnType;
  /** 属于这个流向的车道连接在 JunctionGeometry.connections 里的序号，升序。 */
  readonly connections: readonly number[];
  /** 这个流向占用的驶入车道（laneIndex，升序）。 */
  readonly fromLanes: readonly number[];
}

export type OppositePair = readonly [SegmentId, SegmentId];

/** 生效的信号控制。 */
export interface EffectiveSignal {
  readonly kind: 'signal';
  readonly plan: SignalPlan;
  /** 节点没有 control，控制方式是按道路等级自动决定的。 */
  readonly auto: boolean;
  /** 配时是自动算出的（节点没有 control，或 control.plan 没有值），随车道数、连接变化重新计算。 */
  readonly autoPlan: boolean;
}

/** 生效的无信号控制：没有标志的进口先到先走。 */
export interface EffectiveUnsignalized {
  readonly kind: 'unsignalized';
  readonly signs: readonly ApproachSign[];
  /** 节点没有 control，控制方式是按道路等级自动决定的。 */
  readonly auto: boolean;
}

export type EffectiveControl = EffectiveSignal | EffectiveUnsignalized;

/**
 * 进口道的禁行标志（渲染层据此画"禁止左转""禁止掉头"标志牌）。
 * 默认规则下这个进口道有这个转向、而当前的连接里一条都没有时为真；没有编辑过连接的路口都为假。
 */
export interface ApproachBan {
  /** 进口道所在的路段（驶入节点的那一侧车道）。 */
  readonly segmentId: SegmentId;
  readonly noLeft: boolean;
  readonly noUturn: boolean;
}

export interface LaneGeometry {
  readonly laneIndex: number;
  readonly direction: LaneDirection;
  readonly use: LaneUse;
  readonly width: number;
  /** 车道中线的横向偏移（向右为正）。 */
  readonly offset: number;
  /** 行驶路径，按行驶方向排列。 */
  readonly path: Polyline3;
}

/** 一个横断面元素的路面条带。left、right 点数相同，都按 start → end 排列，渲染层直接两两连成三角形。 */
export interface SurfaceStrip {
  readonly elementIndex: number;
  readonly element: CrossSectionElement;
  readonly left: readonly Vec3[];
  readonly right: readonly Vec3[];
}

export type MarkingColor = 'white' | 'yellow';

export type MarkingKind =
  /** 对向车道分界（黄线）。 */
  | 'center-line'
  /** 同向车道分界（白线）。 */
  | 'lane-divider'
  /** 机动车道与非机动车道分界。 */
  | 'bike-divider'
  /** 车行道边缘线：机动车道与路肩 / 路缘带（paint 分隔带）之间的白色实线。 */
  | 'edge-line'
  | 'stop-line'
  /** 减速让行线：两条平行虚线，代替停止线。 */
  | 'yield-line'
  /** 减速让行线上游的倒三角：每条机动车道一个，底线和两条腰线各是一段（GB 5768.3-2025 第 6.2.2 条）。 */
  | 'yield-triangle'
  /** 停车让行线：两条平行实线，代替停止线。 */
  | 'stop-sign-line'
  /** 左转待转区两侧的虚线边界。 */
  | 'waiting-zone'
  /** 路口导向线（GB 5768.3-2025 第 5.6 条）：两条及以上左转车道的白色虚线、跨过宽分隔带的掉头的黄色虚线，画在路径左侧。 */
  | 'guide-line'
  /** 左转待转区末端的停止线。 */
  | 'waiting-zone-stop'
  /** 出入口纵向标线：附加车道与主线车道之间的粗虚线（3 m/3 m）和接三角区的粗实线，宽 45 cm（GB 5768.3-2025 第 6.12 条）。 */
  | 'ramp-divider'
  /** 三角区边缘线，宽 20 cm。 */
  | 'gore-outline'
  /** 三角区内的 V 形线：宽 45 cm、间距 1 m、与边缘线夹 45°，尖端迎向来车。 */
  | 'gore-chevron'
  /** 换道线（1-1 线，GB 5768.3-2025 第 5.7 节）：变宽点收掉的车道与相邻车道之间，从注意车道数变少标志画到渐变段终点。 */
  | 'change-line'
  /** 人行横道线的一条粗实线：平行于行车方向，宽 45 cm（GB 5768.3-2025 第 5.8 节）。 */
  | 'crosswalk'
  /** 人行横道预告标识线：白色菱形（GB 5768.3-2025 第 8.5.6 条），无信号灯的路段横道上游每条进口车道画一组。 */
  | 'crosswalk-warning'
  /** 画线安全岛（横道中间的白色方框）的一条边，宽 20 cm；样式自定，规范没有图样。 */
  | 'crosswalk-refuge'
  /** 导流线（GB 5768.3-2025 第 6.3 条）：轮廓实线和 45° 斜纹，中线偏移的进口道展宽在渐变段里画黄色的。 */
  | 'diversion-line';

/** 一段标线：一条已经拆好的折线（虚线已拆成一段段），渲染层沿折线挤出成宽为 width 的带子。 */
export interface Marking {
  readonly kind: MarkingKind;
  readonly color: MarkingColor;
  readonly width: number;
  /** 位于路面上（z = 路面高程），渲染层自己加 2 cm。 */
  readonly points: readonly Vec3[];
}

export interface SegmentGeometry {
  readonly segmentId: SegmentId;
  readonly crossSectionId: string;
  /** 整条曲线（未裁剪）的弧长。 */
  readonly length: number;
  readonly startCutback: number;
  readonly endCutback: number;
  /** 两端节点的类型。渲染层据此决定端面画不画：延续节点处两条路段的路面直接相接，不能有端面。 */
  readonly startKind: JunctionKind;
  readonly endKind: JunctionKind;
  /** 裁剪后的中心线采样，与 stations 一一对应。 */
  readonly centerline: Polyline3;
  /** 每个采样点在整条曲线上的弧长（从 start 节点算起）。 */
  readonly stations: readonly number[];
  readonly lanes: readonly LaneGeometry[];
  readonly surfaces: readonly SurfaceStrip[];
  readonly markings: readonly Marking[];
  /**
   * 理想桥墩：只按离地高度和间距均分，不看桥下的路。
   * 实际立墩由桥墩层（piers.ts，GeometryCache.getSegmentPiers）决定；修路预览等没有桥墩层的地方直接画它。
   */
  readonly piers: readonly Pier[];
  /** 离地高度超过桥墩下限的区间；没有理想桥墩时为 null。 */
  readonly pierSpan: PierSpan | null;
  /** 贴地路段（RoadSegment.profile = terrain 且两端离地不高）：路面按地形起伏，不立桥墩、没有隧道部分，渲染一律按地面道路画。 */
  readonly onGround?: true;
  /** 每条附加车道一项，按 laneIndex 升序；没有附加车道时为空数组。标线和车道图都读这里。 */
  readonly aux: readonly AuxLaneGeometry[];
  /** 进口道上的导向箭头（路口进口道才有）。 */
  readonly laneArrows: readonly LaneArrow[];
  /** 变宽点在这条路段里的渐变段（这条路段是较宽的一条时才有，每个变宽端一项）。 */
  readonly tapers: readonly TaperGeometry[];
  /** 渐变段里收掉、新增的车道，按 laneIndex 升序。车道图据此设车道尽头、单向相邻和变道窗口。 */
  readonly transitionLanes: readonly TransitionLaneGeometry[];
  /**
   * 这条路段的一端经延续节点通向路口进口道（决策记录"进口道标线和车道数变少标志跨接缝"）：进口道实线从停止线往上游量，跨过延续节点画到这条路段上，
   * 车道图的实线区跟着。只在实线够得着这条路段时才有；这一端直接就是路口时没有（按 SegmentEndCap 处理）。
   */
  readonly approachLinks?: { readonly start?: ApproachLink; readonly end?: ApproachLink };
  /** 下游变宽点的"注意车道数变少"标志落在这条路段上（标志前置距离超出了较宽路段）。 */
  readonly laneReductionSigns?: readonly LaneReductionSign[];
  /** 两端路口的掉头段（SegmentEndCap.uturnZone），每个有掉头段的端一项。 */
  readonly uturnZones: readonly SegmentUturnZone[];
  /** 分隔带条带的收口（docs/modules/uturn-zone.md"分隔带端面"）：半圆端头。 */
  readonly stripEnds: readonly StripEnd[];
  /** 隧道部分（敞开段、暗埋段，tunnel.ts）：路段有路面低于地面时才有。 */
  readonly tunnel?: SegmentTunnel;
  /**
   * 主路下穿时槽的边缘（每个采样点）：最外侧主路车道边缘往外让出侧向净宽，横断面外侧的半条绿化带留在地面。
   * 给出时挡墙、挖开范围沿它而不是路面外缘；其他隧道没有这个字段。
   */
  readonly tunnelEdges?: { readonly left: readonly Vec3[]; readonly right: readonly Vec3[] };
  /** 洞口前后的实线范围（路段弧长，tunnel.ts 的 portalSolidRanges）：同向车道之间画实线、禁止变道；路段没有洞口时没有这个字段。 */
  readonly portalSolids?: readonly (readonly [number, number])[];
  /** 不画的分隔带：主路单独下穿、上跨时主幅与这条辅路组合路段同层（地面、敞开段）的范围（mainCrossMedian.ts）；没有时没有这个字段。 */
  readonly hiddenStrips?: readonly StripSpan[];
  /** 盖板顶上的分隔带：主幅在暗埋段里、分隔带下面是隧道结构的范围（mainCrossMedian.ts）。照常画绿化分隔带，不种乔木、灌木；没有时没有这个字段。 */
  readonly coveredStrips?: readonly StripSpan[];
  /**
   * 不画的分隔带范围里，内缘到辅路车道内缘的绿化窄条：主幅在地下时内缘是槽墙外缘，到地面及以上时是主幅外缘（#291）。
   * 主幅比分隔带宽的一段没有余宽，那一侧不画。
   */
  readonly marginStrips?: readonly StripMargin[];
}

/** 一条分隔带条带在 stations 序号 from 到 to − 1 之间的四边形的一种处理（不画，或暗埋段顶上照常画绿化带但不种乔木、灌木，见 SegmentGeometry 的 hiddenStrips、coveredStrips）。 */
export interface StripSpan {
  /** surfaces 里的序号。 */
  readonly strip: number;
  readonly from: number;
  readonly to: number;
}

/**
 * 分隔带两侧的绿化窄条：内缘到条带边缘之间的地面。left、right 是每个采样点上窄条内缘的横向偏移
 * （组合横断面坐标，右正左负，与条带的 left、right 同向）：主幅在地下时是槽墙外缘，主幅到地面及以上时是主幅外缘；
 * 内缘落在条带外（主幅比分隔带宽）的一侧不画。paved 为 true 的采样点铺路面，不铺绿化（#306）。
 */
export interface StripMargin {
  /** surfaces 里的序号。 */
  readonly strip: number;
  readonly from: number;
  readonly to: number;
  readonly left: readonly number[];
  readonly right: readonly number[];
  /** 与 left 一一对应：主幅已在槽内、左侧窄条改铺路面的采样点。全为 false 时不带。 */
  readonly pavedLeft?: readonly boolean[];
  /** 与 right 一一对应：主幅已在槽内、右侧窄条改铺路面的采样点。全为 false 时不带。 */
  readonly pavedRight?: readonly boolean[];
}

/**
 * 分隔带条带在一处收口：stations 序号 base 到 tip 之间这条条带不按原样画，换成 polygon。
 * polygon 是端头轮廓（尖端在 tip），base 到 tip 之间条带的其余部分是路面。
 */
export interface StripEnd {
  /** surfaces 里的序号。 */
  readonly strip: number;
  readonly base: number;
  readonly tip: number;
  /** 顶面轮廓（逆时针，路面高程），点 0、点 1 是 base 处与条带其余部分相接的底边。 */
  readonly polygon: readonly Vec3[];
}

/**
 * 路段一端的掉头段。far、near 是掉头段上游端（离端口 UTURN_ZONE_FAR）、下游端（停止线上游边）在 stations 里的序号：
 * 车道图按 laneSplit 在 far 处切分进口车道，驶出车道不截短。
 */
export interface SegmentUturnZone {
  readonly end: SegmentEnd;
  readonly far: number;
  readonly near: number;
  /** 掉头段里对向机动车道之间换成路面的分隔带（绿化带、护栏）在 surfaces 里的序号：渲染时 far 到 near 之间压平，far 处画端面。 */
  readonly openedStrips: readonly number[];
  /** 每条车道（与 lanes 对应）的行驶路径上 far 处的点的序号：车道图在这里切分进口车道。 */
  readonly laneSplit: readonly number[];
}

/** 路段一端经延续节点通向的路口进口道。 */
export interface ApproachLink {
  /** 路口节点。 */
  readonly node: NodeId;
  /** 这一端的节点到路口端口的距离：中间各段（含进口路段）裁剪后的中心线长度之和。 */
  readonly portDistance: number;
  /** 进口道实线的设定长度（进口路段的 approachSolidLength，没有时取默认值）。 */
  readonly solidLength: number;
}

/** 立在这条路段上、属于下游变宽点的"注意车道数变少"标志。 */
export interface LaneReductionSign {
  /** 路段弧长。 */
  readonly station: number;
  /** 驶向变宽点的车道的行驶方向（相对本路段）。 */
  readonly direction: LaneDirection;
  /** 收掉车道的一侧（驾驶员看标志时）。 */
  readonly side: 'left' | 'right';
}

/** 变宽点在较宽路段里的渐变段（docs/modules/ramp-geometry.md"变宽点"）。 */
export interface TaperGeometry {
  /** 变宽点在路段的哪一端；渐变段从这一端起、沿路段量 length 米。 */
  readonly end: SegmentEnd;
  readonly length: number;
  /** 按 GB 5768.3-2025 第 7.1.2 条需要的长度；放不下时 length 比它短（规划会拒绝，只出现在旧存档里）。 */
  readonly required: number;
  /** 有车道收掉的行驶方向（相对路段）。 */
  readonly dropDirections: readonly LaneDirection[];
  /**
   * 注意车道数变少标志的位置（路段弧长）：渐变段起点再往上游 M，截到路段内；没有车道收掉时为 null。
   * 超出本路段、另一端是延续节点时标志立在上游路段上（那条路段的 laneReductionSigns），这里也为 null。
   */
  readonly signStation: number | null;
}

/** 渐变段里收掉或新增的车道。弧长都沿这条车道的行驶路径量（从路径起点算起，米）。 */
export interface TransitionLaneGeometry {
  readonly laneIndex: number;
  /** 这条车道在路段哪一端收掉或长出来：变宽点所在的一端，或进口道展宽所在的一端。 */
  readonly end: SegmentEnd;
  /** approach：进口道展宽的新车道（docs/modules/approach-widening.md），从 changeFrom 起可从 toward 一侧换入，车不再换出。 */
  /** exit：出口道展宽的车道，离开路口后在渐变段里收掉，与 drop 相同，几条之间可以向 toward 一侧换。 */
  readonly kind: 'drop' | 'add' | 'approach' | 'exit';
  /** 并入（drop、exit）或从哪一侧换入（add、approach）的相邻车道在行驶方向的哪一侧。 */
  readonly toward: 'left' | 'right';
  /** 从这里起允许变道（换入或离开）：新增的车道在渐变段宽度到一半之前不许换入；收掉的车道为 0。 */
  readonly changeFrom: number;
  /** 车道尽头停车点（收掉的车道）：没并过去的车停在这里之前，与 AuxLaneGeometry.endStop 同义；新增的车道为 null。 */
  readonly endStop: number | null;
}

/** 一条驶入车道在路口的转向，按 掉头、左转、直行、右转 的顺序，不重复。 */
export interface LaneTurns {
  readonly laneIndex: number;
  readonly turns: readonly TurnType[];
}

/** 导向箭头的形状：GB 5768.3-2025 第 5.13.3 条表 1 里路口进口道用到的九种。 */
export type LaneArrowShape =
  | 'straight'
  | 'left'
  | 'right'
  | 'straight-left'
  | 'straight-right'
  | 'uturn'
  | 'straight-uturn'
  | 'left-uturn'
  | 'left-right';

/** 一个导向箭头：白色填充多边形，点在路面上（z = 路面高程），渲染层自己加 2 cm。 */
export interface LaneArrow {
  readonly laneIndex: number;
  /** 出入口变速车道和主线出口前的箭头（rampArrows.ts），不是路口进口道的箭头。 */
  readonly ramp?: true;
  readonly shape: LaneArrowShape;
  /** 第几组：0 是离停止线最近的一组。 */
  readonly group: number;
  /** 箭头尾端、尖端在路段曲线上的弧长（从 start 节点算起）；变速车道里的箭头（rampArrows.ts）是沿这条车道行驶路径的弧长。 */
  readonly tailStation: number;
  readonly tipStation: number;
  /** 轮廓：逆时针的简单多边形。 */
  readonly points: readonly Vec3[];
  /** 三角形：points 的下标，每 3 个一组。同一形状的箭头共用同一个数组。 */
  readonly triangles: readonly number[];
}

/**
 * 附加车道的角色。accel：从合流节点接匝道车流、向下游渐变到 0 的加速车道；
 * decel：从 0 渐变出来、在分流节点接匝道的减速车道；auxiliary：贯通的辅助车道（两端都满宽、与上下游相连）。
 * 一条附加车道被切成几段路段时，每段按整条车道的角色标。
 */
export type AuxLaneRole = 'accel' | 'decel' | 'auxiliary';

/** 附加车道的行驶规则。三个弧长都沿这条车道的行驶路径量（LaneGeometry.path，从路径起点算起，米）。 */
export interface AuxLaneGeometry {
  readonly laneIndex: number;
  readonly role: AuxLaneRole;
  /** 从这里起允许变道（离开本车道，或从主线换入）：之前是渐变段太窄的部分或接三角区的粗实线。 */
  readonly changeFrom: number;
  /** 到这里为止允许变道：之后是接三角区的粗实线或渐变段。与标线的粗虚线、粗实线分界一致。 */
  readonly changeTo: number;
  /**
   * 车道尽头停车点：没有后继的加速车道上，当作一个静止障碍的车尾位置（与 Simulation.setObstacle 同义），
   * 没并进去的车停在它之前。有后继时为 null。
   */
  readonly endStop: number | null;
}
