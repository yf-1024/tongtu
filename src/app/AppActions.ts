import { RoadNetwork } from '../core/network/RoadNetwork';
import type { SegmentTrafficPatch } from '../core/network/laneOperations';
import type { JoinKind } from '../core/network/joinMode';
import type { ApproachWidening, AutoSignalClass, GreenWaveId, MidCrossingControl, NodeId, RoadClass, SegmentId } from '../core/network/types';
import type { SegmentEnd } from '../core/geometry/types';
import type { SnapSettings } from '../core/snapping/types';
import type { SceneRenderer } from '../render/SceneRenderer';
import type { HintText } from '../tools/EditorContext';
import type { GreenWaveAction } from '../tools/greenWaveInfo';
import type { EditTool } from '../tools/EditTool';
import type { RoadEditor } from '../tools/RoadEditor';
import type { RoadTool } from '../tools/RoadTool';
import type { SignalEditAction } from '../tools/signalEditTypes';
import type { Tool } from '../tools/Tool';
import type { ToolManager } from '../tools/ToolManager';
import type { UturnChoice } from '../core/network/junctionDetail';
import type { TrafficMode, WideningChange } from '../tools/trafficEditTypes';
import { setMixShare } from '../core/vehicleTypes';
import type { TrafficTool } from '../tools/TrafficTool';
import type { InterchangeTool } from '../tools/InterchangeTool';
import type { RoundaboutTool } from '../tools/RoundaboutTool';
import type { ZoningTool } from '../tools/ZoningTool';
import type { ZoningBrushPatch } from '../tools/zoningPanel';
import type { Intensity, LandUse, Layout } from '../core/parcels/types';
import type { RingLanes } from '../core/network/roundabout';
import type { InterchangeForm, InterchangeTier } from '../core/network/interchangeTemplate';
import type { ScrollMode } from '../tools/wheelInput';
import {
  type NoticeTone,
  type JunctionLanesUi,
  type RoadModeUi,
  type SimSpeedUi,
  mixFromPercents,
  saveDemandRate,
  saveVehicleMix,
  DEFAULT_DEMAND,
  DEFAULT_MIX_PERCENT,
  DEFAULT_WALK_MULTIPLIER,
  DEFAULT_BIKE_MULTIPLIER,
  saveMultiplier,
  TRIP_KEY,
  WALK_KEY,
  BIKE_KEY,
  saveScrollMode,
  saveDevMode,
  saveSnapSettings,
  useUiStore,
  type InfoPage,
} from '../ui/store';
import type { AppApi, NewMapKind } from './AppApi';
import { junctionName } from '../api/labels';
import type { SectionApplyKind } from '../tools/roadEditActions';
import { type GeneratedTerrainJSON, groundFromTerrain } from '../core/terrain/terrain';
import { isCombinedSectionId } from '../core/network/combinedSection';
import { CUSTOM_ROAD_CLASSES, CUSTOM_SECTION_PREFIX, sectionEditProblem } from '../core/network/customSection';
import { type SectionDraft, toCrossSection } from '../ui/sectionDraft';
import { panelCardInfos } from './crossSectionInfo';
import type { AutoSave } from './AutoSave';
import { loadDemoCity } from './savedWorld';
import type { PerfReport } from './perfReport';
import { type Snapshot, type SnapshotTraffic, defaultSnapshotName, parseSnapshot, snapshotFileName, snapshotJSON } from './snapshot';
import { addSnapshot, listSnapshots, readSnapshot, removeSnapshot, snapshotText, STORAGE_FULL_TEXT } from './snapshotStore';
import { StatusText } from './StatusText';
import type { TrafficSim } from './TrafficSim';
import type { ParcelStatsResult } from '../sim/engine/trips/parcelStats';
import type { TrafficLayerBy, TrafficLayerKind } from './trafficLayer';
import type { RoadAnalysis } from './RoadAnalysis';
import type { VehicleSelection } from './VehicleSelection';
import { toThree } from '../render/coords';
import { frameWholeNetwork } from './worldSource';

export interface ToolMeta {
  /** 操作栏上的中文名 */
  readonly label: string;
  /** 归属的操作栏类别：有值时不单独显示按钮（见 ToolInfo.parent）。 */
  readonly parent?: string;
}

/** 撤销 / 重做的实际实现；返回是否撤销或重做了一步。 */
export interface HistoryHandlers {
  undo(): boolean;
  redo(): boolean;
}

/** 给界面和工具的操作（AppApi 的实现）：多数转给工具、模拟和状态栏。App（App.ts）继承它并负责创建这些对象。 */
/** 信息面板点最堵路口后镜头离路口的最大距离（米）：看得清路口和周围几个进口。 */
const FOCUS_DISTANCE = 120;

export abstract class AppActions implements AppApi {
  abstract perf(): PerfReport;
  abstract readonly renderer: SceneRenderer;
  abstract readonly tools: ToolManager;
  abstract readonly roadTool: RoadTool;
  abstract readonly roadEditor: RoadEditor;
  abstract readonly trafficTool: TrafficTool;
  abstract readonly junctionTool: TrafficTool;
  abstract readonly editTool: EditTool;
  abstract readonly interchangeTool: InterchangeTool;
  abstract readonly roundaboutTool: RoundaboutTool;
  abstract readonly zoningTool: ZoningTool;
  abstract readonly traffic: TrafficSim;
  abstract readonly network: RoadNetwork;
  protected abstract readonly selection: VehicleSelection;
  protected abstract readonly analysis: RoadAnalysis;
  protected abstract readonly save: AutoSave;
  protected abstract setWorld(network: RoadNetwork): void;

  protected readonly toolLabels = new Map<string, string>();
  protected readonly toolParents = new Map<string, string>();
  private history: HistoryHandlers | null = null;
  protected readonly status = new StatusText();

  /** 注册工具；操作栏按注册顺序显示（浏览工具除外）。 */
  registerTool(tool: Tool, meta: ToolMeta): void {
    this.toolLabels.set(tool.id, meta.label);
    if (meta.parent) this.toolParents.set(tool.id, meta.parent);
    this.tools.register(tool);
  }

  setActiveTool(id: string): void {
    this.tools.setActive(id);
  }

  /** 为 null 时 Ctrl+Z / Ctrl+Y 什么也不做。 */
  setHistoryHandlers(handlers: HistoryHandlers | null): void {
    this.history = handlers;
  }

  undo(): void {
    const prior = useUiStore.getState().notice;
    if (this.history?.undo() && prior !== null) this.status.clearNotice(prior.id);
  }

  redo(): void {
    const prior = useUiStore.getState().notice;
    if (this.history?.redo() && prior !== null) this.status.clearNotice(prior.id);
  }

  newMap(kind: NewMapKind, terrain?: GeneratedTerrainJSON): void {
    // 平地不写 terrain 字段，和没有这个字段的旧存档一致
    const empty = () => (terrain && terrain.preset !== 'flat' ? new RoadNetwork(groundFromTerrain(terrain), terrain) : new RoadNetwork());
    this.setWorld(kind === 'demo' ? loadDemoCity() : empty());
    if (kind === 'demo') {
      frameWholeNetwork(this.renderer, this.network, false);
      // 示例城市相当于一份存档，带默认的交通设置；新建空地图不动交通设置
      this.applyTraffic({
        demandPerMinute: DEFAULT_DEMAND,
        vehicleMixPercent: DEFAULT_MIX_PERCENT,
        walkMultiplier: DEFAULT_WALK_MULTIPLIER,
        bikeMultiplier: DEFAULT_BIKE_MULTIPLIER,
      });
    }
    this.save.flush(true);
    this.notify(kind === 'demo' ? '已载入示例城市' : '已新建空地图', 'info');
  }

  /** 读本地存储里的快照列表放进界面状态；开局调用一次，之后存、删时更新。 */
  protected refreshSnapshots(): void {
    try {
      useUiStore.setState({ snapshots: listSnapshots(localStorage) });
    } catch {
      /* 本地存储不可用：列表为空，存快照时再提示 */
    }
  }

  saveSnapshot(name: string): void {
    const data = snapshotJSON(this.currentSnapshot(name.trim() || defaultSnapshotName(new Date())));
    try {
      useUiStore.setState({ snapshots: addSnapshot(localStorage, data) });
      this.notify(`已存快照"${data.name}"`, 'info');
    } catch (err) {
      console.error('存快照失败', err);
      this.notify(err instanceof Error && err.message === STORAGE_FULL_TEXT ? STORAGE_FULL_TEXT : '存快照失败', 'error');
    }
  }

  loadSnapshot(id: number): void {
    let r;
    try {
      r = readSnapshot(localStorage, id);
    } catch (err) {
      console.error('读取快照失败', err);
      r = { ok: false as const, error: '无法读取本地存储' };
    }
    if (r.ok) this.applySnapshot(r.snapshot);
    else this.notify(`载入快照失败：${r.error}`, 'error');
  }

  deleteSnapshot(id: number): void {
    try {
      useUiStore.setState({ snapshots: removeSnapshot(localStorage, id) });
    } catch (err) {
      console.error('删除快照失败', err);
      this.notify('删除快照失败', 'error');
    }
  }

  exportSnapshot(id: number | null): void {
    let text: string | null;
    let name: string;
    if (id === null) {
      const data = snapshotJSON(this.currentSnapshot(defaultSnapshotName(new Date())));
      text = JSON.stringify(data);
      name = data.name;
    } else {
      const entry = useUiStore.getState().snapshots.find((e) => e.id === id);
      try {
        text = snapshotText(localStorage, id);
      } catch (err) {
        console.error('导出快照失败', err);
        this.notify('导出失败：无法读取本地存储', 'error');
        return;
      }
      if (text === null || !entry) {
        console.error('导出快照失败：本地存储里没有这份快照', id);
        this.notify('导出失败：快照数据已丢失', 'error');
        return;
      }
      name = entry.name;
    }
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = snapshotFileName(name);
    a.click();
    // 有的浏览器在 click 返回后才开始读这个地址，同步释放会取消下载
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  parseSnapshotFile(text: string): Snapshot | null {
    const r = parseSnapshot(text);
    if (r.ok) return r.snapshot;
    this.notify(`导入失败：${r.error}`, 'error');
    return null;
  }

  applySnapshot(snapshot: Snapshot): void {
    this.setWorld(snapshot.network);
    if (snapshot.camera) this.renderer.cameraController.setView(snapshot.camera, false);
    else frameWholeNetwork(this.renderer, this.network, false);
    if (snapshot.traffic) this.applyTraffic(snapshot.traffic);
    this.save.flush(true);
    this.notify(`已载入快照"${snapshot.name}"`, 'info');
  }

  /** 恢复交通设置并记进玩家偏好；URL 关掉了行人或自行车时（倍数为 null），不设置对应倍数。 */
  private applyTraffic(traffic: SnapshotTraffic): void {
    this.setDemandRate(traffic.demandPerMinute);
    const percents = [...traffic.vehicleMixPercent];
    this.traffic.setVehicleMix(mixFromPercents(percents));
    useUiStore.setState({ vehicleMixPercent: percents });
    saveVehicleMix(percents);
    if (traffic.walkMultiplier !== undefined && useUiStore.getState().walkMultiplier !== null) this.setWalkMultiplier(traffic.walkMultiplier);
    if (traffic.bikeMultiplier !== undefined && useUiStore.getState().bikeMultiplier !== null) this.setBikeMultiplier(traffic.bikeMultiplier);
  }

  /** 当前的现场：路网、交通设置、镜头。 */
  private currentSnapshot(name: string): Snapshot {
    const ui = useUiStore.getState();
    return {
      name,
      savedAt: new Date().toISOString(),
      network: this.network,
      traffic: {
        demandPerMinute: ui.demandPerMinute,
        vehicleMixPercent: ui.vehicleMixPercent,
        ...(ui.walkMultiplier !== null ? { walkMultiplier: ui.walkMultiplier } : {}),
        ...(ui.bikeMultiplier !== null ? { bikeMultiplier: ui.bikeMultiplier } : {}),
      },
      camera: this.renderer.cameraController.getView(),
    };
  }

  setRoadCrossSection(id: string): void {
    this.roadTool.setCrossSection(id);
  }

  newSectionDraft(baseId: string): SectionDraft | null {
    const base = this.network.getCrossSection(baseId);
    if (!base || !CUSTOM_ROAD_CLASSES.includes(base.roadClass) || isCombinedSectionId(baseId)) return null;
    const n = this.network.nextCustomSectionId().slice(CUSTOM_SECTION_PREFIX.length);
    return { name: `我的预设 ${n}`, roadClass: base.roadClass, speedLimitKmh: base.speedLimitKmh, elements: base.elements };
  }

  saveCustomSection(draft: SectionDraft): string | null {
    const cs = toCrossSection(draft, this.network.nextCustomSectionId());
    try {
      this.network.registerCrossSection(cs);
    } catch (err) {
      console.error('保存预设失败', err);
      this.notify('保存预设失败', 'error');
      return null;
    }
    this.refreshCrossSections();
    // 注册不进变更集，也要写进存档
    this.save.schedule();
    this.roadTool.setCrossSection(cs.id);
    this.notify(`已保存预设「${cs.name}」`, 'info');
    return cs.id;
  }

  editRoadSection(): void {
    const seed = this.roadEditor.selectedSeed;
    const seg = seed === null ? undefined : this.network.getSegment(seed);
    const cs = seg && this.network.getCrossSection(seg.crossSectionId);
    if (!cs) {
      this.notify('先选中一条道路', 'info');
      return;
    }
    const problem = sectionEditProblem(cs);
    if (problem !== null) {
      this.notify(problem, 'info');
      return;
    }
    useUiStore.setState({ sectionEditor: { seed: Date.now(), baseId: cs.id, apply: true } });
  }

  planSectionApply(targetId: string, kind: SectionApplyKind) {
    return this.roadEditor.planApplySection(targetId, kind);
  }

  applySection(targetId: string, kind: SectionApplyKind): void {
    if (this.roadEditor.applySection(targetId, kind)) useUiStore.setState({ sectionApply: null });
  }

  /** 路网换了或注册了新横断面后，重做修路面板的卡片列表；修路笔选的横断面不在新路网里时退回默认。 */
  refreshCrossSections(): void {
    const net = this.network;
    // 编辑器的起点和确认框里的规划都来自旧路网，换了路网就关掉
    useUiStore.setState({ crossSections: panelCardInfos((id) => net.getCrossSection(id), net.listCrossSections()), sectionEditor: null, sectionApply: null });
    if (this.roadTool && !net.getCrossSection(useUiStore.getState().road.crossSectionId)) this.roadTool.setCrossSection('collector-4');
  }

  setRoadTraffic(patch: SegmentTrafficPatch, label: string): void {
    this.roadEditor.changeTraffic(patch, label);
  }

  reverseRoad(): void {
    this.roadEditor.reverse();
  }

  selectRoadPart(part: number | null): void {
    this.roadEditor.selectPart(part);
  }

  renameRoad(name: string): void {
    this.roadEditor.rename(name);
  }

  splitRoad(): void {
    this.roadEditor.split();
  }

  makeMainSideRoad(): void {
    this.roadEditor.makeMainSideRoad();
  }

  restorePlainRoad(): void {
    this.roadEditor.restorePlainRoad();
  }

  joinRoad(): void {
    this.roadEditor.join();
  }

  setRoadSpeed(kmh: number): void {
    this.roadEditor.changeSpeed(kmh);
  }

  deleteSelectedRoad(): void {
    this.roadEditor.deleteSelected();
  }

  setRoadParallel(patch: Parameters<RoadTool['setParallel']>[0]): void {
    this.roadTool.setParallel(patch);
  }

  setJunctionLanes(lanes: JunctionLanesUi): void {
    this.roadTool.setJunctionLanes(lanes);
  }

  setRampSpeed(kmh: number): void {
    this.roadTool.setRampSpeed(kmh);
  }

  setInterchangeForm(form: InterchangeForm): void {
    this.interchangeTool.setForm(form);
  }

  setInterchangeTier(tier: InterchangeTier): void {
    this.interchangeTool.setTier(tier);
  }

  setRoundaboutRadius(radius: number): void {
    this.roundaboutTool.setRadius(radius);
  }

  setRoundaboutLanes(lanes: RingLanes): void {
    this.roundaboutTool.setLanes(lanes);
  }

  setZoningBrush(patch: ZoningBrushPatch): void {
    this.zoningTool.setBrush(patch);
  }

  setParcelUse(use: LandUse | 'none'): void {
    this.zoningTool.setSelectedUse(use);
  }

  setParcelShops(on: boolean): void {
    this.zoningTool.setSelectedShops(on);
  }

  setParcelIntensity(intensity: Intensity): void {
    this.zoningTool.setSelectedIntensity(intensity);
  }

  adjustParcelIndicators(delta: { readonly far?: number; readonly height?: number; readonly commercialShare?: number }): void {
    this.zoningTool.adjustSelectedIndicators(delta);
  }

  setParcelLayout(layout: Layout | null): void {
    this.zoningTool.setSelectedLayout(layout);
  }

  inspectParcelStats(callback: (stats: ParcelStatsResult | null) => void, marker?: number | null): void {
    this.traffic.inspectParcelStats(callback, marker);
  }

  resetParcelDoors(): void {
    this.zoningTool.resetSelectedDoors();
  }

  setRoadMode(mode: RoadModeUi): void {
    this.roadTool.setMode(mode);
  }

  setRoadCurveFree(free: boolean): void {
    this.roadTool.setCurveFree(free);
  }

  adjustRoadHeight(delta: number): void {
    this.roadTool.adjustHeight(delta);
  }

  selectProfileNode(id: NodeId): void {
    this.roadEditor.selectProfileNode(id);
  }

  previewProfileNode(id: NodeId, elevation: number): void {
    this.roadEditor.previewProfileNode(id, elevation);
  }

  commitProfileNode(id: NodeId, elevation: number): void {
    this.roadEditor.commitProfileNode(id, elevation);
  }

  cancelProfileDrag(): void {
    this.roadEditor.cancelProfileDrag();
  }

  setSnapSetting(key: keyof SnapSettings, value: boolean): void {
    const snap = { ...useUiStore.getState().snap, [key]: value };
    useUiStore.setState({ snap });
    saveSnapSettings(snap);
    this.roadTool.refresh();
  }

  setSimSpeed(speed: SimSpeedUi): void {
    this.traffic.setSpeed(speed);
    useUiStore.setState({ simSpeed: speed });
  }

  togglePause(): void {
    this.traffic.togglePause();
    useUiStore.setState({ simSpeed: this.traffic.simSpeed });
  }

  setClockTime(time: number): void {
    this.traffic.setClockTime(time);
    this.showClock();
  }

  setClockLocked(locked: boolean): void {
    this.traffic.setClockLocked(locked);
    this.showClock();
  }

  /** 写存档、立即改界面，按钮不等下一次界面刷新。 */
  private showClock(): void {
    const clock = this.traffic.clock();
    this.save.saveClock();
    const traffic = useUiStore.getState().traffic;
    if (traffic) useUiStore.setState({ traffic: { ...traffic, clock } });
  }

  setDemandRate(perMinute: number): void {
    this.traffic.setDemandRate(perMinute);
    useUiStore.setState({ demandPerMinute: perMinute });
    saveDemandRate(perMinute);
  }

  setVehicleMixShare(index: number, percent: number): void {
    this.setVehicleMix(setMixShare(useUiStore.getState().vehicleMixPercent, index, percent));
  }

  /** 设交通组成（整数百分比，和为 100），记进玩家偏好；界面拖滑块和游戏接口共用。 */
  setVehicleMix(percents: readonly number[]): void {
    this.traffic.setVehicleMix(mixFromPercents(percents));
    useUiStore.setState({ vehicleMixPercent: percents });
    saveVehicleMix(percents);
  }

  setXrayManual(on: boolean): void {
    useUiStore.setState({ xrayManual: on });
  }

  setInfoPage(page: InfoPage | null): void {
    useUiStore.setState({ infoPage: page });
    this.setTrafficLayer(page === 'flow' ? 'flow' : page === 'congestion' ? 'congestion' : null);
  }

  /** 浏览工具里没有选中任何东西时按 Esc：信息视图开着就先关它，否则打开菜单。 */
  protected onIdleEscape(): void {
    if (useUiStore.getState().infoPage !== null) this.setInfoPage(null);
    else useUiStore.setState({ menu: 'main' });
  }

  setWalkMultiplier(multiplier: number): void {
    // 服务水平叠加层的开关在步行出行一组里，倍数为 0 时这一组不显示，叠加层随之关掉
    if (multiplier === 0 && useUiStore.getState().walkLevelOverlay) this.setWalkLevelOverlay(false);
    this.traffic.setWalkMultiplier(multiplier);
    useUiStore.setState({ walkMultiplier: multiplier });
    saveMultiplier(WALK_KEY, multiplier);
  }

  setTripMultiplier(multiplier: number): void {
    this.traffic.setTripMultiplier(multiplier);
    useUiStore.setState({ tripMultiplier: multiplier });
    saveMultiplier(TRIP_KEY, multiplier);
  }

  setBikeMultiplier(multiplier: number): void {
    this.traffic.setBikeMultiplier(multiplier);
    useUiStore.setState({ bikeMultiplier: multiplier });
    saveMultiplier(BIKE_KEY, multiplier);
  }

  setWalkOverlay(on: boolean): void {
    this.traffic.setWalkOverlay(on);
    useUiStore.setState({ walkOverlay: on });
  }

  setWalkLevelOverlay(on: boolean): void {
    this.traffic.setWalkLevelOverlay(on);
    useUiStore.setState({ walkLevelOverlay: on });
  }

  setTrafficLayer(kind: TrafficLayerKind | null): void {
    this.traffic.setTrafficLayer(kind);
    useUiStore.setState({ trafficLayer: kind });
  }

  setTrafficLayerBy(by: TrafficLayerBy): void {
    this.traffic.setTrafficLayerBy(by);
    useUiStore.setState({ trafficLayerBy: by });
  }

  closeVehiclePanel(): void {
    this.selection.clear();
  }

  closeRoadAnalysis(): void {
    this.analysis.clear();
  }

  setVehicleFollow(on: boolean): void {
    this.selection.setFollow(on);
  }

  focusJunction(node: NodeId): void {
    const n = this.network.getNode(node);
    if (n) this.renderer.cameraController.flyTo(toThree({ x: n.position.x, y: n.position.y, z: n.elevation }), FOCUS_DISTANCE);
  }

  showJunction(node: NodeId): void {
    this.setActiveTool('edit');
    // 不是路口（清单里不会有）时编辑工具不选中，镜头也不动
    if (this.editTool.selectJunction(node)) this.focusJunction(node);
  }

  setTrafficColoring(on: boolean): void {
    useUiStore.setState({ trafficColoring: on });
  }

  faceNorth(): void {
    this.renderer.cameraController.faceNorth();
  }

  /** 交通工具开着时由它改，否则是浏览工具里选中的路口。 */
  private trafficEditor(): TrafficTool {
    return this.tools.activeToolId === 'traffic' ? this.trafficTool : this.junctionTool;
  }

  setJoinMode(target: JoinKind): void {
    this.editTool.setJoinMode(target);
  }

  convertToRoundabout(): void {
    const { radius, lanes } = this.roundaboutTool.getInfo();
    this.editTool.convertToRoundabout(radius, lanes);
  }

  setRadialGroup(group: string | null): void {
    this.editTool.openGroup(group);
  }

  closeEditSelection(): void {
    this.editTool.closeSelection();
  }

  junctionName(nodeId: NodeId): string {
    return junctionName(this.network, nodeId);
  }

  setTrafficMode(mode: TrafficMode): void {
    this.trafficTool.setMode(mode);
  }

  resetLaneLinks(): void {
    this.trafficEditor().resetLaneLinks();
  }

  setApproachWidening(end: SegmentEnd, turn: ApproachWidening['turn'] | null, change?: WideningChange): void {
    this.trafficEditor().setApproachWidening(end, turn, change);
  }

  setJunctionUturn(choice: UturnChoice, length?: number): void {
    this.trafficEditor().setJunctionUturn(choice, length);
  }

  setUturnDirection(segmentId: SegmentId, on: boolean): void {
    this.trafficEditor().setUturnDirection(segmentId, on);
  }

  removeUturnOpening(): void {
    this.trafficEditor().removeUturnOpening();
  }

  setMidCrossingControl(control: MidCrossingControl): void {
    this.trafficEditor().setMidCrossingControl(control);
  }

  removeMidCrossing(): void {
    this.trafficEditor().removeMidCrossing();
  }

  removeSideOpening(): void {
    this.trafficEditor().removeSideOpening();
  }

  selectSignalPhase(index: number): void {
    this.trafficEditor().selectSignalPhase(index);
  }

  editSignal(action: SignalEditAction): void {
    this.trafficEditor().editSignal(action);
  }

  editGreenWave(action: GreenWaveAction): void {
    this.trafficTool.editGreenWave(action);
  }

  removeGreenWave(id: GreenWaveId): void {
    this.trafficTool.removeGreenWave(id);
  }

  setRoadClassSpeedLimit(roadClass: RoadClass, speedKmh: number | null): void {
    this.trafficTool.setRoadClassSpeedLimit(roadClass, speedKmh);
  }

  setAutoSignalClass(value: AutoSignalClass): void {
    this.trafficTool.setAutoSignalClass(value);
  }

  setScrollMode(mode: ScrollMode): void {
    useUiStore.setState({ scrollMode: mode });
    saveScrollMode(mode);
  }

  setDevMode(on: boolean): void {
    useUiStore.setState({ devMode: on });
    saveDevMode(on);
    if (!on && useUiStore.getState().infoPage === 'perf') this.setInfoPage('overview');
  }

  /** 工具条上方的操作提示。 */
  setHint(text: HintText): void {
    this.status.setHint(text);
  }

  /** 屏幕顶部的通知；新通知替换旧通知，info 几秒后自动消失，warn 和 error 留到玩家关掉，撤销、重做时清掉。 */
  notify(text: string, tone: NoticeTone = 'warn', detail?: string): void {
    this.status.notify(text, tone, detail);
  }

  /** 全局快捷键：E 进出道路编辑，B 切到拆除工具，U 地下视图，空格暂停 / 继续，? 打开快捷键清单。 */
  protected onShortcut(e: KeyboardEvent): boolean {
    if (e.key === '?') {
      if (!e.repeat) useUiStore.setState({ menu: useUiStore.getState().menu === 'shortcuts' ? 'closed' : 'shortcuts' });
      return true;
    }
    if (e.code === 'Space') {
      if (!e.repeat) this.togglePause();
      return true;
    }
    if (e.code === 'KeyU') {
      if (!e.repeat) this.setXrayManual(!useUiStore.getState().xrayManual);
      return true;
    }
    if (e.code === 'KeyE') {
      this.setActiveTool(this.tools.activeToolId === 'edit' ? 'browse' : 'edit');
      return true;
    }
    if (e.code === 'KeyB') {
      this.setActiveTool('bulldoze');
      return true;
    }
    return false;
  }
}
