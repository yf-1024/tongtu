import type { SegmentTrafficPatch } from '../core/network/laneOperations';
import type { JoinKind } from '../core/network/joinMode';
import type { ApproachWidening, AutoSignalClass, GreenWaveId, MidCrossingControl, NodeId, RoadClass, SegmentId } from '../core/network/types';
import type { SegmentEnd } from '../core/geometry/types';
import type { GeneratedTerrainJSON } from '../core/terrain/terrain';
import type { SnapSettings } from '../core/snapping/types';
import type { GreenWaveAction } from '../tools/greenWaveInfo';
import type { SignalEditAction } from '../tools/signalEditTypes';
import type { UturnChoice } from '../core/network/junctionDetail';
import type { TrafficMode, WideningChange } from '../tools/trafficEditTypes';
import type { InterchangeForm, InterchangeTier } from '../core/network/interchangeTemplate';
import type { RingLanes } from '../core/network/roundabout';
import type { Intensity, LandUse, Layout } from '../core/parcels/types';
import type { ZoningBrushPatch } from '../tools/zoningPanel';
import type { ScrollMode } from '../tools/wheelInput';
import type { ParcelStatsResult } from '../sim/engine/trips/parcelStats';
import type { PerfReport } from './perfReport';
import type { Snapshot } from './snapshot';
import type { TrafficLayerBy, TrafficLayerKind } from './trafficLayer';
import type { SectionDraft } from '../ui/sectionDraft';
import type { InfoPage, JunctionLanesUi, RoadModeUi, SimSpeedUi } from '../ui/store';
import type { SectionApplyInfo, SectionApplyKind } from '../tools/roadEditActions';

export type NewMapKind = 'empty' | 'demo';

/** app 暴露给 UI 的操作。UI 只依赖这个接口，不直接接触渲染器和工具对象。 */
export interface AppApi {
  setActiveTool(id: string): void;
  undo(): void;
  redo(): void;
  /** 换成空地图或示例城市，清空撤销栈（界面负责二次确认）。terrain 只对空地图有效，不给时是平地；示例城市始终是平地。 */
  newMap(kind: NewMapKind, terrain?: GeneratedTerrainJSON): void;
  /** 把当前地图、交通设置和镜头存成一份快照（本地存储），存满时提示。 */
  saveSnapshot(name: string): void;
  /** 载入本地存储里的一份快照，替换当前地图、清空撤销栈（界面负责二次确认）。 */
  loadSnapshot(id: number): void;
  deleteSnapshot(id: number): void;
  /** 下载成 .json 文件：id 为 null 时导出当前地图。 */
  exportSnapshot(id: number | null): void;
  /** 解析导入的文件内容；不合法时提示原因并返回 null，当前地图不变。 */
  parseSnapshotFile(text: string): Snapshot | null;
  /** 用解析好的快照替换当前地图（导入文件，界面负责二次确认）。 */
  applySnapshot(snapshot: Snapshot): void;
  /** 选道路卡片。选匝道横断面后修路笔按点的位置修出口、入口、连接匝道、分岔。 */
  setRoadCrossSection(id: string): void;
  /** 横断面编辑器的起点：复制横断面 baseId（不是组合、主辅路横断面时才有）的内容，名字换成"我的预设 N"；不能作为起点时返回 null。 */
  newSectionDraft(baseId: string): SectionDraft | null;
  /** 把草稿存成新的自定义横断面（只存当前存档）、选为修路用的横断面，返回新 id；不合格时提示原因并返回 null。 */
  saveCustomSection(draft: SectionDraft): string | null;
  /** 点选编辑：打开横断面编辑器，起点是选中那条路现在的横断面（存成新的一份再套用）。 */
  editRoadSection(): void;
  /** 预览把 targetId 套用到选中路的某个范围；没有选中或范围不适用时为 null。 */
  planSectionApply(targetId: string, kind: SectionApplyKind): SectionApplyInfo | null;
  /** 把 targetId 套用到选中路的某个范围，一次变更集、一步撤销。 */
  applySection(targetId: string, kind: SectionApplyKind): void;
  /** 把交通属性设到点选编辑选中的路段（限速、限行、禁止变道、实线长度）；label 是撤销记录的名字。 */
  setRoadTraffic(patch: SegmentTrafficPatch, label: string): void;
  /** 点选编辑：反转选中的单向路的方向。 */
  reverseRoad(): void;
  /** 点选编辑：幅选择选一幅（EditPanelInfo.parts 里的 part），null 是"整条"。 */
  selectRoadPart(part: number | null): void;
  /** 点选编辑：把选中的主辅路分开成各自独立的路。 */
  splitRoad(): void;
  /** 给选中的这条路改名。 */
  renameRoad(name: string): void;
  /** 点选编辑：把选中的整条普通路换成两侧主辅路。 */
  makeMainSideRoad(): void;
  /** 点选编辑：把用「换成主辅路」换出来的整条路换回原来的路型。 */
  restorePlainRoad(): void;
  /** 点选编辑：把选中的平行路合成一条主辅路。 */
  joinRoad(): void;
  /** 点选编辑：把选中的路段限速改成 kmh。 */
  setRoadSpeed(kmh: number): void;
  /** 点选编辑：删除选中的路段。 */
  deleteSelectedRoad(): void;
  /** 平行开关：开关、间距、每条平行路的横断面（条数是 parallelSections 的长度，2～4）。 */
  setRoadParallel(patch: { parallel?: boolean; parallelGap?: number; parallelSections?: readonly (string | null)[] }): void;
  /** 出入口车道数：单车道或双车道变速车道（选 2 车道匝道时才有效）。 */
  setJunctionLanes(lanes: JunctionLanesUi): void;
  /** 匝道设计速度（km/h，40～80，选匝道横断面时才有效）。 */
  setRampSpeed(kmh: number): void;
  setRoadMode(mode: RoadModeUi): void;
  /** 曲线模式的子模式：false 自动（两端相切自动求），true 自由（起点、控制点、终点）。 */
  setRoadCurveFree(free: boolean): void;
  /** 立交工具：形式（菱形、单点菱形、部分苜蓿叶、紧凑苜蓿叶）。 */
  setInterchangeForm(form: InterchangeForm): void;
  /** 立交工具：规格档（标准用半径一般值，紧凑用极限值；只对部分苜蓿叶、紧凑苜蓿叶有效）。 */
  setInterchangeTier(tier: InterchangeTier): void;
  /** 修路工具的绘制离地高度 ± delta 米。 */
  adjustRoadHeight(delta: number): void;
  /** 纵断面图：点变坡点（与三维里的节点手柄同一个选中）、拖动预览、松手提交、取消。 */
  selectProfileNode(id: NodeId): void;
  previewProfileNode(id: NodeId, elevation: number): void;
  commitProfileNode(id: NodeId, elevation: number): void;
  cancelProfileDrag(): void;
  /** 修路的交叉方式：平交、下穿、上跨。 */
  setRoundaboutRadius(radius: number): void;
  setRoundaboutLanes(lanes: RingLanes): void;
  /** 区划工具的画笔：性质（null 放下画笔，'none' 清除规划）、档、商住混合的商业占比。 */
  setZoningBrush(patch: ZoningBrushPatch): void;
  /** 区划工具选中地块：改性质（'none' 清除）、改档（指标换成档的默认值）、容积率、限高、商业占比在当前值上加减。 */
  setParcelUse(use: LandUse | 'none'): void;
  setParcelIntensity(intensity: Intensity): void;
  setParcelShops(on: boolean): void;
  adjustParcelIndicators(delta: { readonly far?: number; readonly height?: number; readonly commercialShare?: number }): void;
  /** 选中地块的排法；null 按性质和档取默认。 */
  setParcelLayout(layout: Layout | null): void;
  /** 查询地块的经营数据（Simulation.parcelStats）；marker 给定时只要那个地块。还没有模拟或出错时回调 null。 */
  inspectParcelStats(callback: (stats: ParcelStatsResult | null) => void, marker?: number | null): void;
  /** 选中地块的门恢复按规则自动开。 */
  resetParcelDoors(): void;
  /** 修路的纵断面方式：贴地（路面沿地形起伏）、直线（两端高程连直线，跨谷的桥用它）。 */
  /** 吸附开关（格点 / 对齐 / 角度）；会记在本地存储里。 */
  setSnapSetting(key: keyof SnapSettings, value: boolean): void;
  /** 菜单里的“滚动操作”（自动 / 鼠标 / 触控板）；会记在本地存储里。 */
  setScrollMode(mode: ScrollMode): void;
  /** 开发者模式开关，记在本机；关闭时若信息面板停在性能页，退回概览页。 */
  setDevMode(on: boolean): void;
  /** 模拟速度档位，0 为暂停。 */
  setSimSpeed(speed: SimSpeedUi): void;
  /** 暂停 / 继续；继续时回到暂停前的档位。 */
  togglePause(): void;
  /** 时钟跳到时刻 time（秒）；只改时刻，路上的车不变；记进存档。 */
  setClockTime(time: number): void;
  /** 锁定时时钟停在当前时刻，车照常跑；记进存档。 */
  setClockLocked(locked: boolean): void;
  /** 出行率（每分钟出行次数）；会记在本地存储里。 */
  setDemandRate(perMinute: number): void;
  /** 交通组成：把车型 index（0 小客车、1 小货车、2 大货车、3 大客车）的份额拖到 percent，其余按原比例分摊；会记在本地存储里。 */
  setVehicleMixShare(index: number, percent: number): void;
  /** 步行倍数（0～5）：步行出行率 = 倍数 × 出行率。 */
  setWalkMultiplier(multiplier: number): void;
  /** 出行倍数（0.1～2）：乘在全部地块出行、货运和过境车流上；会记在本地存储里。 */
  setTripMultiplier(multiplier: number): void;
  /** 自行车倍数（0～5）：自行车出行率 = 倍数 × 出行率。 */
  setBikeMultiplier(multiplier: number): void;
  /** 交通面板开发者数据里的"步行网络"：显示或隐藏步行网络的调试叠加层。 */
  setWalkOverlay(on: boolean): void;
  /** 交通面板步行出行一组的"显示人行道服务水平"。 */
  setWalkLevelOverlay(on: boolean): void;
  /** 操作栏"图层"：打开拥堵或流量图层（同时只开一个），null 关掉。 */
  setTrafficLayer(kind: TrafficLayerKind | null): void;
  /** 分析图层按整条路（每个行驶方向一种颜色）或按车道着色。 */
  setTrafficLayerBy(by: TrafficLayerBy): void;
  /** 信息视图：打开到某一页（流量、拥堵页同时打开对应图层，其他页关掉图层），null 关闭。 */
  setInfoPage(page: InfoPage | null): void;
  /** 信息面板最堵路口列表：镜头平滑飞到路口 node 上方，不改选中和朝向；路口已不存在时什么也不做。 */
  focusJunction(node: NodeId): void;
  /** 交通管理清单点一行：进入编辑模式、选中这个路口（右侧换成路口面板），镜头飞过去。 */
  showJunction(node: NodeId): void;
  /** 交通管理面板：地图上的路口是否按管制方式着色。 */
  setTrafficColoring(on: boolean): void;
  /** 性能指标（定义见 docs/performance.md），信息视图性能页约每秒读一次。 */
  perf(): PerfReport;
  /** 操作栏“地下视图”和快捷键 U：手动打开 / 关闭整个画面的透视。 */
  setXrayManual(on: boolean): void;
  /** 关闭车辆信息面板（取消选中车辆）。 */
  closeVehiclePanel(): void;
  /** 关闭路段用车、路口统计面板（取消选中的路段或路口）。 */
  closeRoadAnalysis(): void;
  /** 相机跟随选中的车。 */
  setVehicleFollow(on: boolean): void;
  /** 指北针：镜头平滑转到北朝上，俯仰和距离不变。 */
  faceNorth(): void;
  /** 交通子面板的模式：统计、车道连接、信号、实线、限速、限行、掉头开口。 */
  setTrafficMode(mode: TrafficMode): void;
  /** 编辑模式选中的主辅路路口：切换接法（仅辅路、平交、主路下穿、主路上跨）。 */
  setJoinMode(target: JoinKind): void;
  /** 选中路口的面板换页（信号与让行、车道功能），保持选中的路口。 */
  /** 选中路口改建为环岛，半径和车道数取环岛工具的设置。 */
  convertToRoundabout(): void;
  setRadialGroup(group: string | null): void;
  /** 编辑模式：关闭选中路口的右侧面板（取消选中）。 */
  closeEditSelection(): void;
  /** 路口名：相交道路里等级最高的两条，如"主干路 × 次干路"，与概览页最堵路口用同一套。 */
  junctionName(nodeId: NodeId): string;
  /** 选中路口的某个进口道禁止或恢复左转 / 掉头。 */
  /** 选中路口的车道连接恢复默认。 */
  resetLaneLinks(): void;
  /** 信号模式里对选中路口的一次修改（控制方式、让行标志、配时），每次一条撤销记录。 */
  editSignal(action: SignalEditAction): void;
  /** 时间条上点相位：在地图上亮出它放行的流向，再点取消。 */
  selectSignalPhase(index: number): void;
  /** 信号模式里的绿波工具：进出、点选的路口、车速、生成，以及改单个路口的相位差。 */
  editGreenWave(action: GreenWaveAction): void;
  /** 交通管理清单里删除一条绿波记录；各路口的配时不动。 */
  removeGreenWave(id: GreenWaveId): void;
  /** 交通管理清单里设定或取消一个道路等级的默认限速；null 恢复横断面预设。 */
  setRoadClassSpeedLimit(roadClass: RoadClass, speedKmh: number | null): void;
  /** 交通管理清单里改自动装信号灯的道路等级门槛。 */
  setAutoSignalClass(value: AutoSignalClass): void;
  /** 选中路段的限速、进口道实线长度、整段禁止变道；null 恢复默认。 */
  /** 展宽模式里设定选中路段 end 一端的进口道展宽：turn 为 null 时取消；change 里没写的项沿用现状或默认值。 */
  setApproachWidening(end: SegmentEnd, turn: ApproachWidening['turn'] | null, change?: WideningChange): void;
  /** 路口细项页里设选中路口的掉头方式；choice 为 'zone' 时 length 是掉头段长度。 */
  setJunctionUturn(choice: UturnChoice, length?: number): void;
  /** 路口细项页里删除、挪动或恢复选中路口一条臂上的人行横道。 */
  /** 选中的掉头开口里允许或取消某个方向（从 segmentId 驶来的车流）掉头。 */
  setUturnDirection(segmentId: SegmentId, on: boolean): void;
  /** 删除选中的掉头开口。 */
  removeUturnOpening(): void;
  /** 路段横道模式里改选中横道的控制方式。 */
  setMidCrossingControl(control: MidCrossingControl): void;
  /** 删除选中的路段横道。 */
  removeMidCrossing(): void;
  /** 删除选中的主辅路进出口。 */
  removeSideOpening(): void;
}
