import { create } from 'zustand';
import type { Vec2 } from '../core/math/types';
import type { ClockState } from '../core/dayClock';
import type { ParcelTripStats } from '../sim/engine/Simulation';
import { DEFAULT_VEHICLE_MIX, MOTOR_TYPE_COUNT } from '../core/vehicleTypes';
import type { NodeId, RoadClass, SegmentId } from '../core/network/types';
import type { SegmentEnd } from '../core/geometry/types';
import type { SnapSettings } from '../core/snapping/types';
import { EMPTY_TRAFFIC_EDIT, type TrafficEditInfo } from '../tools/trafficEditTypes';
import type { ScrollMode, WheelDevice } from '../tools/wheelInput';
import type { ProfileUi, StatusReading } from '../tools/EditorContext';
import type { EditPanelInfo } from '../tools/editPanelInfo';
import type { JoinInfo } from '../core/network/joinMode';
import type { InterchangePanelInfo } from '../tools/InterchangeTool';
import type { RoundaboutPanelInfo } from '../tools/RoundaboutTool';
import { EMPTY_ZONING_PANEL, type ZoningPanelInfo } from '../tools/zoningPanel';
import type { SnapshotEntry } from '../app/snapshotStore';
import type { JunctionDelay } from '../app/JunctionDelayWatch';
import type { OverviewInfo } from '../app/overviewWatch';
import type { TrafficPanelInfo } from '../app/TrafficPanelWatch';
import type { RoadAnalysisPanel } from '../app/roadAnalysisPanel';
import type { TrafficLayerBy, TrafficLayerKind } from '../app/trafficLayer';

/** 信息视图的分页：概览是交通统计和出行率，流量和拥堵各开一个分析图层，路线说明怎么看车的路线，性能显示 App.perf() 的当前值。 */
export type InfoPage = 'overview' | 'flow' | 'congestion' | 'routes' | 'perf';

/** 右上角菜单的页。 */
export type MenuView = 'closed' | 'main' | 'confirm-empty' | 'confirm-demo' | 'snapshots' | 'shortcuts';

export interface ToolInfo {
  readonly id: string;
  /** 界面上显示的中文名 */
  readonly label: string;
  /** 归属的操作栏类别（如匝道工具归"道路"）：有值时不单独显示按钮，启用时高亮所属类别。 */
  readonly parent?: string;
}

export interface HistoryInfo {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** 下一次撤销 / 重做的操作名，如"修路"。 */
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
}

/** 横断面示意条的一段：一个横断面元素。 */
export interface StripPart {
  /** 元素宽度（米），示意条按它的比例分配。 */
  readonly width: number;
  /** CSS 颜色，取自道路渲染的调色板。 */
  readonly color: string;
  /** 与左侧元素之间的标线颜色（CSS）；没有标线时为 null。 */
  readonly divider: string | null;
}

export interface CrossSectionInfo {
  readonly id: string;
  /** 变体名，如"6 车道 · 机非分隔"。 */
  readonly name: string;
  /** 完整名称"分类名 · 变体名"，如"主干路 · 6 车道 · 机非分隔"：单独提到一种道路时用它。 */
  readonly fullName: string;
  readonly roadClass: RoadClass;
  /** 总宽度（米）。 */
  readonly width: number;
  /** 红线宽度的格数。 */
  readonly cells: number;
  readonly speedLimitKmh: number;
  /** 机动车道数。 */
  readonly lanes: number;
  readonly strip: readonly StripPart[];
}

export type RoadModeUi = 'straight' | 'curve';

export interface RoadPanelInfo {
  readonly crossSectionId: string;
  /** 平行开关：一笔同时修 2～4 条平行路。 */
  readonly parallel: boolean;
  /** 相邻平行路红线的间距（米）。 */
  readonly parallelGap: number;
  /** 整组从左到右的横断面，null 为与主笔相同；长度就是条数。 */
  readonly parallelSections: readonly (string | null)[];
  readonly mode: RoadModeUi;
  /** 曲线模式的子模式：false 自动，true 自由（手放控制点）。 */
  readonly curveFree: boolean;
  /** 匝道出入口车道数（选了 2 车道匝道时才有效）。 */
  readonly junctionLanes: JunctionLanesUi;
  /** 匝道设计速度（km/h）；null 表示按所选匝道横断面的预设限速。 */
  readonly rampSpeedKmh: number | null;
  /** 绘制的高度（米，相对地面）。 */
  readonly height: number;
}

export type JunctionLanesUi = 'single' | 'double';

export type NoticeTone = 'info' | 'warn' | 'error';

export interface Notice {
  /** 递增编号：同样的文字再次出现时也要重新计时。 */
  readonly id: number;
  readonly text: string;
  readonly tone: NoticeTone;
  /** 悬停时显示的数值、方向和规范条文。 */
  readonly detail?: string;
}

/** 自动保存状态；off 表示当前地图不读写存档（测试场景、压力场景）。 */
export type SaveStatus = 'saved' | 'pending' | 'error' | 'off';

/** 模拟速度档位：0 为暂停。取值与模拟客户端的 SimSpeed 相同。 */
export type SimSpeedUi = 0 | 1 | 2 | 4 | 6;

/** 交通子面板"开发者数据"里的数字。 */
export interface TrafficDevStats {
  /** 模拟上一步的耗时（毫秒）。 */
  readonly stepMs: number;
  /** 最近一次车道图编译耗时（毫秒）；还没编译过时为 null。 */
  readonly compileMs: number | null;
  /** 车辆渲染每帧耗时的中位数（毫秒）。 */
  readonly renderMs: number;
  /** 按进口道路等级的平均路口延误（秒）和通过次数，只列出有车通过的等级。 */
  readonly junctionDelay: readonly { readonly roadClass: RoadClass; readonly seconds: number; readonly passes: number }[];
  readonly antiOverlap: number;
  readonly deadlockBreaks: number;
  /** 不变量违反次数；没有打开检查（URL 参数 ?checkInvariants=1）时为 null。 */
  readonly invariantViolations: number | null;
  readonly laneChanges: number;
  readonly mandatoryLaneChanges: number;
  readonly wrongLaneReroutes: number;
  readonly reroutes: number;
  readonly pendingReroutes: number;
  readonly unroutable: number;
  readonly lostVehicles: number;
  readonly droppedTrips: number;
  readonly editRemovedVehicles: number;
  readonly editDroppedTrips: number;
}

/** 状态栏和交通子面板用到的交通统计。 */
export interface TrafficInfo {
  readonly vehicles: number;
  /** 平均车速（km/h）。 */
  readonly averageSpeedKmh: number;
  readonly gateways: number;
  /** 等待驶入的出行。 */
  readonly queued: number;
  readonly completedTrips: number;
  /** 最近 5 分钟（模拟时间）内完成的出行的平均出行时间（秒）。 */
  readonly averageTripTime: number;
  /** 已运行的模拟时间（秒）。 */
  readonly simTime: number;
  /** 一天里的时刻（秒）和时钟是否锁定。 */
  readonly clock: ClockState;
  /** 不生成车辆的原因；正常时为 null。 */
  readonly demandDisabledReason: string | null;
  /** 对外出入口（地图边界上的断头）的累计进出车数；没有对外出入口时为空。 */
  readonly borders: readonly BorderTrafficRow[];
  /** 步行出行的统计；步行倍数为 0 或不考虑行人时为 null。 */
  readonly walk: WalkTrafficInfo | null;
  /** 自行车出行的统计；自行车倍数为 0 或不考虑自行车时为 null。 */
  readonly bike: BikeTrafficInfo | null;
  /** 地块出行的统计（各方式的出行量、完成数、不可达数、放弃数，门内等待）；地图上没有地块时为 null。 */
  readonly trips: ParcelTripStats | null;
  readonly dev: TrafficDevStats;
}

/** 交通面板的自行车出行一组（Simulation.bikeStats）。 */
export interface BikeTrafficInfo {
  /** 路网上的自行车。 */
  readonly riders: number;
  /** 驶入路网的出行。 */
  readonly departed: number;
  readonly completed: number;
  /** 平均出行时间（秒）；还没有完成的出行时为 null。 */
  readonly averageTripTime: number | null;
  /** 骑过的里程里混行车道所占的比例；还没有骑过时为 null。 */
  readonly mixedShare: number | null;
  /** 不可达而放弃的出行。 */
  readonly unreachable: number;
  /** 在距离区间里找不到终点而放弃的出行。 */
  readonly noDestination: number;
  /** 修路时移除的自行车和放弃的等待出发的出行。 */
  readonly editRemoved: number;
}

/** 交通面板的步行出行一组（Simulation.walkStats）。 */
export interface WalkTrafficInfo {
  /** 路网上的行人（含在横道上的）。 */
  readonly walkers: number;
  readonly completed: number;
  /** 平均绕行系数、绕行系数大于 2 的占比、平均出行时间（秒）；还没有完成的出行时为 null。 */
  readonly averageDetour: number | null;
  readonly detourOver2Share: number | null;
  readonly averageTripTime: number | null;
  /** 不可达而放弃的出行。 */
  readonly unreachable: number;
  /** 行人已满上限而放弃的出行。 */
  readonly overflow: number;
  /** 人行道服务水平一至四级的长度占比；没有人行道时为 null。 */
  readonly sidewalkLevels: readonly [number, number, number, number] | null;
  /** 因人行道拥挤走慢的人次。 */
  readonly crowdSlowed: number;
  /** 横道端排队最多的人数、一个起步窗口没放完的次数。 */
  readonly crosswalkMaxQueue: number;
  readonly crosswalkLeftovers: number;
}

/** 交通面板里一个对外出入口的一行（双幅路的两幅合成一行）。 */
export interface BorderTrafficRow {
  /** 如"往北 · 高速公路"。 */
  readonly label: string;
  /** 从这里驶入路网（进城）的车数。 */
  readonly departed: number;
  /** 到达这里驶出路网（出城）的车数。 */
  readonly arrived: number;
}

/** 一条横道的行人统计（模拟实测，Simulation.crosswalkStats），横道用横穿的臂标识。 */
export interface CrosswalkReadingInfo {
  readonly segmentId: SegmentId;
  readonly end: SegmentEnd;
  /** 已起步过街的人数。 */
  readonly crossed: number;
  /** 平均等待（秒）；还没有人过街时为 null。 */
  readonly averageWait: number | null;
  /** 最长等待（秒）。 */
  readonly maxWait: number;
  /** 起步窗口结束时还有人没起步的次数。 */
  readonly leftovers: number;
}

/** 一个路口有行人的横道的统计。 */
export interface CrosswalkReadings {
  readonly node: NodeId;
  readonly readings: readonly CrosswalkReadingInfo[];
}

/** 车辆信息面板的数据（点一辆车）。 */
export interface VehiclePanelInfo {
  /** 选中的是车辆还是步行出行的人；id 是各自的编号。 */
  readonly kind: 'vehicle' | 'person';
  readonly id: number;
  /** 车型（core/vehicleTypes.ts 的 VEHICLE_*）；行人和第一次查询结果回来之前为 null。 */
  readonly type: number | null;
  /**
   * 车辆：行驶中 / 路线作废、等待重新寻路 / 已离开路网。
   * 行人：步行中 / 在横道端等灯 / 正在过横道 / 修路后等待重新寻路 / 已到达终点或被移除（gone）。
   */
  readonly status: 'driving' | 'rerouting' | 'gone' | 'walking' | 'waiting' | 'crossing';
  /** 以下三项在第一次查询结果回来之前为 null；剩余路程在路线作废时也为 null。 */
  readonly speedKmh: number | null;
  /** 从驶入路网起的模拟时间（秒）。 */
  readonly elapsedSeconds: number | null;
  readonly remainingMeters: number | null;
  /** 相机是否跟随。 */
  readonly follow: boolean;
  /** 车辆的停车原因、起终点、限速和延误；行人和第一次查询结果回来之前为 null。 */
  readonly details: VehicleDetails | null;
}

/** 车辆面板里的详情（VehicleInfo 的 wait 等字段折成界面用的形式）。 */
export interface VehicleDetails {
  /** 停车原因（sim/engine/waitReason.ts 的 WaitKind）。 */
  readonly wait: 'none' | 'signal' | 'conflict' | 'pedestrian' | 'exit' | 'queue' | 'laneChange' | 'laneChangeWait';
  /** 在等的是车（车型 blockerType）还是斑马线上的行人；没有对象为 null。 */
  readonly blocker: 'vehicle' | 'crosswalk' | null;
  readonly blockerType: number | null;
  /** 起点、终点出入口的节点 id；-1 表示路边（自行车）或出入口已删除。 */
  readonly originNode: number;
  readonly destNode: number;
  readonly speedLimitKmh: number;
  readonly desiredKmh: number;
  /** 本次出行累计停车时间、比畅通多用的时间（秒）。 */
  readonly stopSeconds: number;
  readonly delaySeconds: number;
}

/** 最近约 1 秒的模拟负载（SimClient.load）。 */
export interface SimLoadInfo {
  /** 每步平均耗时（毫秒）；这段时间一步也没推进时为 null。 */
  readonly stepMs: number | null;
  /** 其中寻路的每步平均耗时（毫秒），stepMs 为 null 时也为 null。 */
  readonly routeMs: number | null;
  /** 最近一步因寻路额度用完还在等寻路的车数。 */
  readonly routeWaiting: number;
  readonly actualSpeed: number;
  readonly fastForward: boolean;
}

export interface UiState {
  readonly tools: readonly ToolInfo[];
  readonly activeToolId: string | null;
  readonly fps: number;
  /** 和 fps 同时更新；null 表示统计时间还不够。 */
  readonly simLoad: SimLoadInfo | null;
  /** 光标处地面坐标（core，米）；光标不在画布上时为 null */
  readonly cursor: Vec2 | null;
  /** 光标处的水深（米）；光标不在水面上时为 null。给玩家看的，不属于开发者坐标读数。 */
  readonly cursorWaterDepth: number | null;
  /** 状态栏左侧的操作提示：当前工具的用法，工具启用期间常驻。 */
  readonly hint: string;
  /** 状态栏操作提示左侧的读数（如修匝道时本座立交的占地）；没有时为 null。 */
  readonly statusReading: StatusReading | null;
  /** 状态栏中间的通知（警告、失败原因等），几秒后自动消失。 */
  readonly notice: Notice | null;
  /** 窄窗口里浮动标签只显示报错的第一句，完整文字（含办法）放在这里，由状态栏显示；没有时为 null。 */
  readonly labelDetail: string | null;
  readonly saveStatus: SaveStatus;
  readonly history: HistoryInfo;
  readonly crossSections: readonly CrossSectionInfo[];
  /** 打开着的横断面编辑器：base 是编辑的起点（已有横断面 id）；apply 表示从编辑模式的圆盘打开、要套用到选中的路；seed 每次打开加 1，让编辑器重新取草稿。没打开时为 null。 */
  readonly sectionEditor: { readonly seed: number; readonly baseId: string; readonly apply: boolean } | null;
  /** 打开着的"应用到已建道路"确认框：targetId 是套用的横断面。没打开时为 null。 */
  readonly sectionApply: { readonly targetId: string } | null;
  readonly road: RoadPanelInfo;
  /** 点选编辑选中的道路；没有选中时为 null。 */
  readonly edit: EditPanelInfo | null;
  /** 纵断面图：调整工具选中路链、修路这一笔不全在地面上时有值（EditorContext.showProfile）。 */
  readonly profile: ProfileUi | null;
  readonly snap: SnapSettings;
  /** 菜单里的“滚动操作”：滚轮事件按哪种设备解释。 */
  readonly scrollMode: ScrollMode;
  /** 开发者模式：状态栏的坐标、帧率、模拟耗时、版本号，信息面板的性能页和出行率、步行倍数、自行车倍数滑杆，只在它打开时显示。 */
  readonly devMode: boolean;
  /** 自动识别最近一次判断出的滚轮来源；还没有滚动过时为 null。 */
  readonly detectedWheel: WheelDevice | null;
  readonly simSpeed: SimSpeedUi;
  /** 出行率（每分钟出行次数）。 */
  readonly demandPerMinute: number;
  /** 交通组成：小客车、小货车、大货车、大客车各占的整数百分比，和为 100。 */
  readonly vehicleMixPercent: readonly number[];
  /** 步行倍数：步行出行率 = 它 × 出行率；不考虑行人（?pedestrians=off）时为 null，面板不显示这一行。 */
  readonly walkMultiplier: number | null;
  /** 自行车倍数：自行车出行率 = 它 × 出行率；不考虑自行车（?bikes=off）时为 null，面板不显示这一行。 */
  readonly bikeMultiplier: number | null;
  /** 出行倍数：乘在全部地块出行、货运和过境车流上（0.1～2，默认 1）。 */
  readonly tripMultiplier: number;
  /** 步行网络的调试叠加层是否显示（交通面板开发者数据）。 */
  readonly walkOverlay: boolean;
  /** 人行道服务水平叠加层是否显示（交通面板的步行出行一组）。 */
  readonly walkLevelOverlay: boolean;
  /** 打开的分析图层（操作栏"图层"）；没有打开时为 null。不进存档和本地存储。 */
  readonly trafficLayer: TrafficLayerKind | null;
  /** 分析图层的着色单位，默认按道路。不进存档和本地存储。 */
  readonly trafficLayerBy: TrafficLayerBy;
  /** 手动打开的地下视图（整个画面透视）。 */
  readonly xrayManual: boolean;
  /** 信息视图当前的分页；关闭时为 null。不进存档和本地存储。 */
  readonly infoPage: InfoPage | null;
  /** 右上角菜单的当前页；关闭时为 'closed'。 */
  readonly menu: MenuView;
  /** 交通统计；还没有快照时为 null。 */
  readonly traffic: TrafficInfo | null;
  /** 选中的车；没有选中时为 null。 */
  readonly vehicle: VehiclePanelInfo | null;
  /** 选中的路段（用车）或路口（排队、延误、转向流量）；没有选中时为 null。 */
  readonly roadAnalysis: RoadAnalysisPanel | null;
  /** 交通子面板的模式和选中的路口、路段。 */
  readonly trafficEdit: TrafficEditInfo;
  /** 编辑模式里选中的路口的交通编辑数据（信号与让行、车道功能页）；没选中路口时 mode 为 stats。 */
  readonly junctionEdit: TrafficEditInfo;
  /** 编辑模式的圆盘菜单：阶段（EditTool 的 RadialStage）和点击位置（相对画布）。 */
  readonly radial: {
    readonly stage: string | null;
    readonly x: number;
    readonly y: number;
    readonly join: JoinInfo | null;
    /** 圆盘往屏幕哪个方向挪开（单位向量），免得盖住选中的路和把手；null 不挪。 */
    readonly away: { readonly x: number; readonly y: number } | null;
  };
  /** 立交工具选的形式和规格档。 */
  readonly interchange: InterchangePanelInfo;
  /** 环岛工具的中心岛半径和环道车道数。 */
  readonly roundabout: RoundaboutPanelInfo;
  /** 区划工具的画笔和选中地块。 */
  readonly zoning: ZoningPanelInfo;
  /** 信号模式选中的信号路口现在走到周期的第几秒（时间条的竖线）；没有时为 null。随帧数据节流推送。 */
  readonly signalCursor: number | null;
  /** 信号模式选中路口的横道行人统计（模拟实测，约每 0.5 s 查一次）；没有选中、不考虑行人或还没有模拟时为 null。 */
  readonly crosswalkReadings: CrosswalkReadings | null;
  /** 编辑模式选中路口的平均延误；没有选中为 null。 */
  readonly junctionDelay: JunctionDelay | null;
  /** 信息面板概览页：整体车速比、最堵的路口、5 分钟前的对比；还没有数据为 null。 */
  readonly overview: OverviewInfo | null;
  /** 交通管理面板的路口清单和管制方式计数；还没打开过面板时为 null。 */
  readonly trafficPanel: TrafficPanelInfo | null;
  /** 交通管理面板的"地图按管制方式着色"，默认开。 */
  readonly trafficColoring: boolean;
  /** 指北针：世界的北在画面里的方向，从屏幕正上方起顺时针的角度（弧度）。朝向变化超过约 0.5° 才更新。 */
  readonly northAngle: number;
  /** 本地存储里的快照列表，新的在前。 */
  readonly snapshots: readonly SnapshotEntry[];
}

/** 操作说明按哪种设备写：手动指定的设备，自动时用最近一次识别的结果，还没识别过时按鼠标。 */
export function wheelDeviceForHints(s: Pick<UiState, 'scrollMode' | 'detectedWheel'>): WheelDevice {
  return s.scrollMode !== 'auto' ? s.scrollMode : (s.detectedWheel ?? 'mouse');
}

const SNAP_SETTINGS_KEY = 'tongtu.snapSettings';
const DEFAULT_SNAP: SnapSettings = { grid: true, align: true, angle: true };

/** 吸附开关是玩家偏好，跨地图、跨会话记住；本地存储不可用时用默认值。 */
export function loadSnapSettings(): SnapSettings {
  try {
    const raw = localStorage.getItem(SNAP_SETTINGS_KEY);
    if (!raw) return DEFAULT_SNAP;
    const v = JSON.parse(raw) as Partial<Record<keyof SnapSettings, unknown>>;
    const pick = (k: keyof SnapSettings) => (typeof v[k] === 'boolean' ? v[k] : DEFAULT_SNAP[k]);
    return { grid: pick('grid'), align: pick('align'), angle: pick('angle') };
  } catch {
    return DEFAULT_SNAP;
  }
}

export function saveSnapSettings(s: SnapSettings): void {
  try {
    localStorage.setItem(SNAP_SETTINGS_KEY, JSON.stringify(s));
  } catch {
    /* 记不住也不影响本次使用 */
  }
}

const SCROLL_MODE_KEY = 'tongtu.scrollMode';

/** 滚动操作是玩家偏好，跨会话记住；本地存储不可用或值不认识时用自动。 */
export function loadScrollMode(): ScrollMode {
  try {
    const v = localStorage.getItem(SCROLL_MODE_KEY);
    return v === 'mouse' || v === 'trackpad' ? v : 'auto';
  } catch {
    return 'auto';
  }
}

export function saveScrollMode(mode: ScrollMode): void {
  try {
    localStorage.setItem(SCROLL_MODE_KEY, mode);
  } catch {
    /* 记不住也不影响本次使用 */
  }
}

const DEV_MODE_KEY = 'tongtu.devMode';

/** 开发者模式记在本机；本地存储不可用时默认关。 */
export function loadDevMode(): boolean {
  try {
    return localStorage.getItem(DEV_MODE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveDevMode(on: boolean): void {
  try {
    localStorage.setItem(DEV_MODE_KEY, on ? '1' : '0');
  } catch {
    /* 记不住也不影响本次使用 */
  }
}

/** URL 参数 ?dev=1 打开开发者模式（并记在本机）；没有该参数时不改变现状。 */
export function readDevParam(search: string): boolean {
  return new URLSearchParams(search).get('dev') === '1';
}

/** 交通子面板滑块的出行率档位（每分钟出行次数）。 */
export const DEMAND_STEPS: readonly number[] = [0, 15, 30, 60, 120, 250, 500, 1000, 2000, 3000];
export const DEFAULT_DEMAND = 120;
const DEMAND_KEY = 'tongtu.demandPerMinute';

/** 出行率是玩家偏好，跨会话记住；本地存储不可用或值不对时用默认值。 */
export function loadDemandRate(): number {
  try {
    const v = Number(localStorage.getItem(DEMAND_KEY));
    return localStorage.getItem(DEMAND_KEY) !== null && Number.isFinite(v) && v >= 0 ? v : DEFAULT_DEMAND;
  } catch {
    return DEFAULT_DEMAND;
  }
}

export function saveDemandRate(perMinute: number): void {
  try {
    localStorage.setItem(DEMAND_KEY, String(perMinute));
  } catch {
    /* 记不住也不影响本次使用 */
  }
}

/** 交通子面板步行倍数、自行车倍数滑块共用的档位。 */
export const MULTIPLIER_STEPS: readonly number[] = [0, 0.5, 1, 1.5, 2, 3, 4, 5];
export const DEFAULT_WALK_MULTIPLIER = 2;
export const DEFAULT_BIKE_MULTIPLIER = 0.5;
export const WALK_KEY = 'tongtu.walkMultiplier';
export const BIKE_KEY = 'tongtu.bikeMultiplier';

/** 交通面板"出行倍数"滑块的档位（0.1～2，docs/design/trips.md"出行量"）。 */
export const TRIP_MULTIPLIER_STEPS: readonly number[] = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
export const DEFAULT_TRIP_MULTIPLIER = 1;
export const TRIP_KEY = 'tongtu.tripMultiplier';

/** 外部读入的出行倍数是否合法：0.1～2 的数。 */
export function isTripMultiplier(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0.1 && v <= 2;
}

/** 出行倍数是玩家偏好，跨会话记住；本地存储不可用或值不对时用默认值。 */
export function loadTripMultiplier(): number {
  try {
    const v = Number(localStorage.getItem(TRIP_KEY));
    return isTripMultiplier(v) ? v : DEFAULT_TRIP_MULTIPLIER;
  } catch {
    return DEFAULT_TRIP_MULTIPLIER;
  }
}

/** 外部读入的步行倍数、自行车倍数是否合法：0～5 的数。 */
export function isMultiplier(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 5;
}

/** 步行倍数、自行车倍数是玩家偏好，跨会话记住；本地存储不可用或值不对时用默认值。 */
export function loadMultiplier(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key);
    const v = raw === null ? NaN : Number(raw);
    return isMultiplier(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

export function saveMultiplier(key: string, multiplier: number): void {
  try {
    localStorage.setItem(key, String(multiplier));
  } catch {
    /* 记不住也不影响本次使用 */
  }
}

const MIX_KEY = 'tongtu.vehicleMix';
export const DEFAULT_MIX_PERCENT: readonly number[] = DEFAULT_VEHICLE_MIX.map((x) => Math.round(x * 100));

/** 交通组成的整数百分比换成模拟用的比例。 */
export function mixFromPercents(percents: readonly number[]): number[] {
  return percents.map((p) => p / 100);
}

/** 外部读入的交通组成是否合法：每种车型一个非负整数百分比，和为 100。 */
export function isVehicleMixPercent(v: unknown): v is number[] {
  return Array.isArray(v) && v.length === MOTOR_TYPE_COUNT && v.every((x) => Number.isInteger(x) && x >= 0) && v.reduce((a, b) => a + b, 0) === 100;
}

/** 交通组成是玩家偏好，跨会话记住；本地存储不可用、个数或总和不对时用默认值。 */
export function loadVehicleMix(): readonly number[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(MIX_KEY) ?? 'null');
    if (isVehicleMixPercent(v)) return v;
  } catch {
    /* 用默认值 */
  }
  return DEFAULT_MIX_PERCENT;
}

export function saveVehicleMix(percents: readonly number[]): void {
  try {
    localStorage.setItem(MIX_KEY, JSON.stringify(percents));
  } catch {
    /* 记不住也不影响本次使用 */
  }
}

/**
 * UI 状态。由 app 写入（帧数据已节流到每秒约 10 次，其余只在变化时写入），React 组件只读。
 * UI 的操作（切换工具等）调用 AppApi，不直接改这里的游戏相关字段。
 */
export const useUiStore = create<UiState>()(() => ({
  tools: [],
  activeToolId: null,
  fps: 0,
  simLoad: null,
  cursor: null,
  cursorWaterDepth: null,
  hint: '',
  statusReading: null,
  notice: null,
  labelDetail: null,
  saveStatus: 'saved',
  history: { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null },
  crossSections: [],
  sectionEditor: null,
  sectionApply: null,
  road: { crossSectionId: 'collector-4', parallel: false, parallelGap: 0, parallelSections: [null, null], mode: 'straight', curveFree: false, junctionLanes: 'double', rampSpeedKmh: null, height: 0 },
  edit: null,
  profile: null,
  snap: loadSnapSettings(),
  scrollMode: loadScrollMode(),
  devMode: loadDevMode(),
  detectedWheel: null,
  simSpeed: 4,
  demandPerMinute: 60,
  vehicleMixPercent: DEFAULT_MIX_PERCENT,
  walkMultiplier: DEFAULT_WALK_MULTIPLIER,
  bikeMultiplier: DEFAULT_BIKE_MULTIPLIER,
  tripMultiplier: DEFAULT_TRIP_MULTIPLIER,
  walkOverlay: false,
  walkLevelOverlay: false,
  trafficLayer: null,
  trafficLayerBy: 'road',
  xrayManual: false,
  infoPage: null,
  menu: 'closed',
  traffic: null,
  vehicle: null,
  roadAnalysis: null,
  trafficEdit: EMPTY_TRAFFIC_EDIT,
  junctionEdit: EMPTY_TRAFFIC_EDIT,
  radial: { stage: null, x: 0, y: 0, join: null, away: null },
  interchange: { form: 'diamond', tier: 'standard' },
  roundabout: { radius: 20, lanes: 2 },
  zoning: EMPTY_ZONING_PANEL,
  signalCursor: null,
  crosswalkReadings: null,
  junctionDelay: null,
  overview: null,
  trafficPanel: null,
  trafficColoring: true,
  northAngle: 0,
  snapshots: [],
}));
