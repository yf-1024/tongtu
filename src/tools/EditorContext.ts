import type { ProfileData } from '../core/network/longitudinalProfile';
import type { SegmentTrafficPatch } from '../core/network/laneOperations';
import type { PartPiece } from '../core/network/mainSideRange';
import type { PartTrafficPatch } from '../core/network/partEdit';
import type { ApproachSign, ApproachSignKind, ApproachWidening, GreenWaveId, LaneRef, NodeId, SegmentId, SignalPlan } from '../core/network/types';
import type { SegmentEnd } from '../core/geometry/types';
import type { Changeset } from '../core/commands/Changeset';
import type { GeometryCache } from '../core/geometry/GeometryCache';
import type { Vec2, Vec3 } from '../core/math/types';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import type { ParcelCache } from '../core/parcels/ParcelCache';
import type { Zoning } from '../core/parcels/landUse';
import type { Layout, ParcelFacility, ParcelMarkerId, SplitLineId } from '../core/parcels/types';
import type { CameraController } from '../render/CameraController';
import type { RoadPick } from '../render/roads/RoadRenderer';
import type { WheelDevice } from './wheelInput';

export type LabelTone = 'ok' | 'warn' | 'error' | 'info';
export type NoticeTone = 'info' | 'warn' | 'error';

export interface WorldLabel {
  readonly position: Vec2;
  readonly elevation: number;
  readonly text: string;
  /** 文字说明的那条线：position 处会被光标旁的浮动标签盖住时，沿这条线挪到不被盖住的位置。 */
  readonly line?: { readonly from: Vec2; readonly to: Vec2 };
  /** 高亮的标签（鼠标指向的交点）。 */
  readonly active?: boolean;
}

/**
 * 状态栏操作提示。写法随设备（鼠标 / 触控板）不同时传函数，由 app 按当前设备求值，
 * 玩家切换滚动操作或自动识别出另一种设备时 app 会重新求值。
 */
export type HintText = string | ((device: WheelDevice) => string);

/** 状态栏操作提示左侧的读数（如修匝道时本座立交的占地）；title 是悬停时的完整说明。 */
export interface StatusReading {
  readonly text: string;
  readonly tone: 'info' | 'warn';
  readonly title: string;
}

/** 点一辆车，或点路口、路段做统计（浏览、交通工具用）：选中和统计的状态归 app 所有。 */
export interface VehiclePicker {
  /** 屏幕坐标（相对画布，CSS 像素）处有车或行人就选中它并返回 true；都没有时取消车辆选中，再按该处的路段、路口选中统计，那里也没有对象时返回 false。 */
  pickAt(screenX: number, screenY: number): boolean;
  /** 只找车和行人：有就选中并返回 true；没有则取消车辆选中（不碰路的分析选中）。信息视图关着时浏览工具用它，这时点路和路口没有反应。 */
  pickVehicleAt(screenX: number, screenY: number): boolean;
  readonly hasSelection: boolean;
  clear(): void;
}

/** 一次路网修改操作的结果：失败给错误原文；成功时 empty 表示没有变化（没有入撤销栈）。 */
export type ActionOutcome<T = unknown> =
  | ({ readonly ok: true; readonly empty: boolean; readonly warnings: readonly string[]; /** 车道连接、信号配时被恢复默认的路口；操作不涉及时为空。 */ readonly laneLinksReset: readonly NodeId[]; readonly controlReset: readonly NodeId[] } & T)
  | { readonly ok: false; readonly errors: readonly string[] };

/** 换横断面的结果：改动的路段、被跳过的路段和原因、规划自己的警告（不含跳过说明）。 */
export interface SectionOutcome {
  readonly segmentIds: readonly SegmentId[];
  /** 会改的段、已经是目标的段。 */
  readonly changed: readonly SegmentId[];
  readonly unchanged: readonly SegmentId[];
  readonly skipped: readonly { readonly segment: SegmentId; readonly reason: string }[];
  readonly planWarnings: readonly string[];
}

/**
 * 界面改路网的操作：app 用游戏接口的操作目录实现（src/app/editorActions.ts），和接口走同一条规划、提交路径。
 * label 是撤销记录名。
 */
export interface EditorActions {
  removeRoads(ids: readonly SegmentId[], label: string): ActionOutcome;
  setSegmentTraffic(ids: readonly SegmentId[], patch: SegmentTrafficPatch, label: string): ActionOutcome;
  changeSection(ids: readonly SegmentId[], crossSectionId: string, label: string): ActionOutcome<SectionOutcome>;
  /** control 为 null 是恢复自动；信号灯只支持自动配时（手动配时的提交不走这里）。 */
  setJunctionControl(node: NodeId, control: { readonly kind: 'signal' } | { readonly kind: 'unsignalized'; readonly signs: readonly ApproachSign[] } | null, label: string): ActionOutcome;
  setApproachSign(node: NodeId, approach: SegmentId, sign: ApproachSignKind | null, label: string): ActionOutcome;
  resetLaneLinks(node: NodeId, label: string): ActionOutcome;
  /** 手动设定信号配时；waveId 是这个路口所在的绿波记录时，新配时的指纹一起存进记录。 */
  setSignalPlan(node: NodeId, plan: SignalPlan, label: string, waveId?: GreenWaveId | null): ActionOutcome;
  /** 关掉自动，把当前生效的控制原样存成手动设定。 */
  keepControl(node: NodeId, label: string): ActionOutcome;
  /** 选了一幅时的分幅交通属性（限速、限行掩码、禁止变道）；没有变化时失败，错误原文是"没有变化"。 */
  setPartTraffic(pieces: readonly PartPiece[], patch: PartTrafficPatch, label: string): ActionOutcome;
  reverseRoads(ids: readonly SegmentId[], label: string): ActionOutcome<SectionOutcome>;
  /** 把横断面套用到多条路（每条是沿路排列的路段）；preview 为 true 时只规划不提交。 */
  applySection(paths: readonly (readonly SegmentId[])[], crossSectionId: string, label: string, preview?: boolean): ActionOutcome<SectionOutcome>;
  /** 设定或取消（widening 为 null）路段 end 一端的进口道展宽；成功时带改完后设着展宽的路段和变更集。 */
  setApproachWidening(segment: SegmentId, end: SegmentEnd, widening: ApproachWidening | null, label: string): ActionOutcome<{ readonly segmentId: SegmentId; readonly changeset: Changeset }>;
  addLaneLink(node: NodeId, from: LaneRef, to: LaneRef, label: string): ActionOutcome;
  removeLaneLink(node: NodeId, from: LaneRef, to: LaneRef, label: string): ActionOutcome;
  /** 沿依次相邻的信号路口生成绿波；waveId 给出时更新这条记录。成功时带记录编号。 */
  greenWave(nodes: readonly NodeId[], speedKmh: number, waveId: GreenWaveId | null, label: string): ActionOutcome<{ readonly waveId: GreenWaveId }>;
  /** 画切分线：两端吸附到红线或别的切分线上，要切出新地块。 */
  addSplitLine(points: readonly Vec2[], label: string): ActionOutcome;
  removeSplitLine(id: SplitLineId, label: string): ActionOutcome;
  /** 刷用地：points 落到的地块写入 zoning；null 是清除规划。 */
  zoneParcels(points: readonly Vec2[], zoning: Zoning | null, label: string): ActionOutcome;
  /** 改一个地块的容积率、限高、商业占比；超出档上限时 warnings 有提示。 */
  setParcelIndicators(id: ParcelMarkerId, patch: { readonly far?: number; readonly height?: number; readonly commercialShare?: number }, label: string): ActionOutcome;
  /** 放设施：在 p 所在地块沿临街边切出符合规模档面积的子地块，写成设施地块。 */
  placeFacility(p: Vec2, facility: ParcelFacility, label: string): ActionOutcome;
  /** 开关地块的沿街底商。 */
  setParcelShops(id: ParcelMarkerId, on: boolean, label: string): ActionOutcome;
  /** 把地块的第 door 个门挪到 p 附近的临路红线上；离路口不够远时 warnings 有提示。 */
  moveParcelDoor(marker: ParcelMarkerId, door: number, p: Vec2, label: string): ActionOutcome;
  /** 去掉存的门，地块的门重新自动开。 */
  resetParcelDoors(marker: ParcelMarkerId, label: string): ActionOutcome;
  /** 改地块的排法；null 是按性质和档取默认。 */
  setParcelLayout(marker: ParcelMarkerId, layout: Layout | null, label: string): ActionOutcome;
}

/**
 * 编辑类工具从 app 拿到的东西。network / geometry 用 getter：新建地图、载入场景时实例会被替换，
 * 工具不能把它们存下来。
 */
export interface EditorContext {
  readonly network: RoadNetwork;
  readonly geometry: GeometryCache;
  /** 地块缓存（含街坊缓存 parcels.blocks）；换地图后会换。 */
  readonly parcels: ParcelCache;
  /** 路网每变化一次（执行、撤销、重做、换地图）加 1；工具据此判断缓存的规划结果是否过期。 */
  readonly revision: number;
  readonly camera: CameraController;
  /** 自动装的信号灯是否生效；URL 参数 ?signals=off 时为假，画面和信号模式里自动装的灯按无信号显示。 */
  readonly autoSignals: boolean;
  /** 唯一的修改入口：交给撤销栈执行。 */
  execute(label: string, changeset: Changeset): void;
  /** 路网修改操作（走游戏接口的操作目录）；工具里属于这些操作的提交都从这里走。 */
  readonly actions: EditorActions;
  /** 状态栏左侧的操作提示（工具用法），工具启用期间常驻，直到下一次调用。 */
  setHint(text: HintText): void;
  /** 状态栏操作提示左侧的读数；null 时不显示。切换工具时 app 清掉。 */
  setStatusReading(reading: StatusReading | null): void;
  /** 状态栏中间的通知（操作失败、警告），几秒后自动消失，不覆盖操作提示。 */
  notify(text: string, tone?: NoticeTone, detail?: string): void;
  /** 屏幕坐标（相对画布，CSS 像素）处的道路对象。 */
  pickRoad(screenX: number, screenY: number): RoadPick | null;
  /** 光标旁的浮动标签；lines 为空时隐藏。 */
  /** away：屏幕上从光标指向正在画的曲线的方向（单位向量），标签放在背向它的一侧。 */
  showLabel(screenX: number, screenY: number, lines: readonly LabelLine[], away?: { readonly x: number; readonly y: number } | null): void;
  hideLabel(): void;
  /** 屏幕下方的纵断面图；null 时隐藏。 */
  showProfile(profile: ProfileUi | null): void;
  /** 画面上的说明文字（如引导线旁的说明），位置为 core 坐标；空数组时全部隐藏。 */
  showWorldLabels(labels: readonly WorldLabel[]): void;
  /**
   * 选中了画面上的对象（points 是它的轮廓或要一起看到的点，core 坐标）：等子面板排好后，
   * 有点被底部界面挡住或在画面外时，平滑平移镜头（放不下时拉远）把它们移到面板上方可见区域的中部。
   */
  reveal(points: readonly Vec3[]): void;
  /** 切回浏览工具。 */
  exitTool(): void;
  /** 信息视图是否打开；打开时浏览工具点路口、路段看统计。 */
  readonly infoViewOpen: boolean;
  readonly vehicles: VehiclePicker;
}

/** 纵断面图要显示的内容。 */
export interface ProfileUi {
  readonly data: ProfileData;
  /** 能在图上拖变坡点（调整工具）；修路工具里只读。 */
  readonly editable: boolean;
  /** 调整工具选中的节点（与三维里的手柄是同一个选中）。 */
  readonly selectedNode: NodeId | null;
  /** 拖动变坡点时规划不通过的原因。 */
  readonly error: string | null;
  /** 拖动变坡点时规划通过但有警告。 */
  readonly warnings: readonly string[];
}

export interface LabelLine {
  readonly text: string;
  readonly tone?: LabelTone;
  /** 悬停时显示的数值、方向和规范条文。 */
  readonly detail?: string;
}
