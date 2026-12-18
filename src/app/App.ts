import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ActionHost } from '../api';
import type { UndoStack } from '../core/commands/UndoStack';
import type { BlockCache } from '../core/blocks/BlockCache';
import type { ParcelCache } from '../core/parcels/ParcelCache';
import type { GeometryCache } from '../core/geometry/GeometryCache';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import { RoadRenderer } from '../render/roads/RoadRenderer';
import { SceneRenderer } from '../render/SceneRenderer';
import { TreeLayer } from '../render/trees/TreeLayer';
import { BuildingLayer } from '../render/buildings/BuildingLayer';
import { DoorLayer } from '../render/doors/DoorLayer';
import { DoorPlanner } from '../core/parcels/doors';
import { roadKeepOuts } from '../core/parcels/roadKeepOut';
import { simDoors } from '../sim/parcelDoorSync';
import { tripParcels } from '../core/trips/tripParcels';
import { ApproachSigns } from '../render/signs/ApproachSigns';
import { BrowseTool } from '../tools/BrowseTool';
import { EditTool } from '../tools/EditTool';
import { RoadEditor } from '../tools/RoadEditor';
import { BulldozeTool } from '../tools/BulldozeTool';
import type { EditorContext } from '../tools/EditorContext';
import { RoadTool } from '../tools/RoadTool';
import { ReplaceTool } from '../tools/ReplaceTool';
import { TrafficTool } from '../tools/TrafficTool';
import { InterchangeTool } from '../tools/InterchangeTool';
import { RoundaboutTool } from '../tools/RoundaboutTool';
import { ToolManager } from '../tools/ToolManager';
import { BROWSE_HINT } from '../ui/controlsHelp';
import { UiRoot } from '../ui/UiRoot';
import { BIKE_KEY, DEFAULT_BIKE_MULTIPLIER, DEFAULT_WALK_MULTIPLIER, WALK_KEY, type ToolInfo, type UiState, loadDemandRate, loadVehicleMix, loadMultiplier, loadTripMultiplier, mixFromPercents, readDevParam, useUiStore, wheelDeviceForHints } from '../ui/store';
import { AppActions } from './AppActions';
import { AutoSave } from './AutoSave';
import { createEditorContext } from './editorContext';
import { ZoningTool } from '../tools/ZoningTool';
import { FloatingLabel } from './FloatingLabel';
import { FrameLoop, UiPushTimer } from './frameLoop';
import { FramePerf } from './framePerf';
import { buildPerfReport, type PerfReport } from './perfReport';
import { showsGroundGrid } from './groundGrid';
import { waterDepthAt } from '../core/ground';
import { markLoad } from './loadMarks';
import { NorthAnglePush } from './northAngle';
import { SignalDisplay } from './SignalDisplay';
import { type StressStats, generateStress, stressNotice } from './stress';
import { TrafficSim, readTrafficParams } from './TrafficSim';
import { pedestrianSetting } from '../core/geometry/constants';
import { ViewReveal } from './ViewReveal';
import { JunctionDelayWatch } from './JunctionDelayWatch';
import { OverviewWatch } from './overviewWatch';
import { JunctionColoring } from './JunctionColoring';
import { TrafficPanelWatch } from './TrafficPanelWatch';
import { RoadAnalysis } from './RoadAnalysis';
import { VehicleSelection } from './VehicleSelection';
import { CrosswalkWatch } from './CrosswalkWatch';
import { type Corridor, corridorOf } from '../render/xray';
import { xrayDemandOf } from '../tools/xrayDemand';
import { World } from './World';
import { WorldLabels } from './WorldLabels';
import { type WorldSource, frameCamera, frameWholeNetwork, parseCamera, parseSource, startClock, startWorld } from './worldSource';

/** 镜头离地高于这么多米时不画人行道上的人（提案"行人和自行车全路径出行"第 8 节），模拟不写他们的快照记录。 */
const PEOPLE_VIEW_HEIGHT = 800;
/** 斜看时只写镜头水平距离这么远以内的人行道行人（米），更远处的人在画面上不到一个像素。 */
const PEOPLE_VIEW_REACH = 1500;

export type { HistoryHandlers, ToolMeta } from './AppActions';
export type { StressStats } from './stress';

/** 光标圆的半径：镜头距离的这个倍数约为屏幕高度的五分之一（竖直视角 45°，tan(22.5°) × 2 / 5）；近处不小于最小值。 */
const XRAY_RADIUS_PER_DISTANCE = 0.166;
const XRAY_MIN_RADIUS = 20;

/** 组装根：创建路网、几何缓存、撤销栈、渲染器、工具和 UI，驱动游戏循环。给界面的操作在父类 AppActions。 */
export class App extends AppActions {
  readonly renderer: SceneRenderer;
  readonly roads: RoadRenderer;
  readonly trees: TreeLayer;
  /** 地块的门。 */
  private readonly doors: DoorLayer;
  private readonly buildings: BuildingLayer;
  readonly tools: ToolManager;
  readonly roadTool: RoadTool;
  roadEditor!: RoadEditor;
  readonly trafficTool: TrafficTool;
  /** 浏览工具里点选路口用的那一份交通编辑（embedded）。 */
  readonly junctionTool: TrafficTool;
  readonly editTool: EditTool;
  readonly interchangeTool: InterchangeTool;
  readonly roundaboutTool: RoundaboutTool;
  readonly zoningTool: ZoningTool;
  readonly traffic: TrafficSim;
  protected readonly selection: VehicleSelection;
  protected readonly analysis: RoadAnalysis;
  private readonly crosswalkWatch: CrosswalkWatch;
  private readonly delayWatch: JunctionDelayWatch;
  /** 编辑模式选中的路口已交给路口统计（roadAnalysis）查询；null 为没有。 */
  private analysisNode: number | null = null;
  private readonly overviewWatch: OverviewWatch;
  private readonly trafficPanelWatch: TrafficPanelWatch;
  private readonly junctionColoring: JunctionColoring;
  /** 信号灯的显示和"取信号状态"的实现；?signals=off 的开关也在这里（autoSignals）。 */
  readonly signalDisplay: SignalDisplay;
  private readonly signs: ApproachSigns;
  private signsRevision = -1;
  stressStats: StressStats | null = null;

  private readonly world: World;
  private readonly uiRoot: Root;
  private readonly label: FloatingLabel;
  private readonly worldLabels: WorldLabels;
  private readonly reveal: ViewReveal;
  private readonly source: WorldSource;
  protected readonly save: AutoSave;
  private readonly disposers: (() => void)[] = [];
  private lastActiveTool: string | null = null;
  private readonly loop = new FrameLoop((dt, rawDt) => this.frame(dt, rawDt));
  private readonly uiPush = new UiPushTimer();
  private readonly framePerf = new FramePerf();
  private readonly northAnglePush = new NorthAnglePush();
  private xrayCorridorKey = '';
  private xrayCorridor: Corridor | null = null;

  constructor(viewport: HTMLElement, uiContainer: HTMLElement) {
    super();
    this.renderer = new SceneRenderer(viewport);
    this.roads = new RoadRenderer(this.renderer.layers, this.renderer.xray);
    this.trees = new TreeLayer(this.renderer.layers.ground, this.renderer.xray);
    this.doors = new DoorLayer(this.renderer.layers.ground);
    this.buildings = new BuildingLayer(this.renderer.layers.ground);
    this.signs = new ApproachSigns(this.renderer.layers.markings);
    this.tools = new ToolManager({
      surface: this.renderer.renderer.domElement,
      camera: this.renderer.cameraController,
      overlay: this.renderer.layers.overlay,
      onUndo: () => this.undo(),
      onRedo: () => this.redo(),
      onShortcut: (e) => this.onShortcut(e),
      onIdleEscape: () => this.onIdleEscape(),
      getScrollMode: () => useUiStore.getState().scrollMode,
      onWheelDeviceDetected: (device) => useUiStore.setState({ detectedWheel: device }),
    });
    this.tools.subscribe(() => this.onToolsChanged());
    this.label = new FloatingLabel(document.body, (text) => useUiStore.setState({ labelDetail: text }));
    this.worldLabels = new WorldLabels();
    const canvas = this.renderer.renderer.domElement;
    this.reveal = new ViewReveal(this.renderer.cameraController, uiContainer, canvas);
    const hideLabel = (): void => this.label.hide();
    canvas.addEventListener('pointerleave', hideLabel);
    this.disposers.push(() => canvas.removeEventListener('pointerleave', hideLabel));
    // 滚动操作切换或自动识别出另一种设备时，操作提示随之换成对应设备的写法
    this.disposers.push(
      useUiStore.subscribe((s, prev) => {
        if (wheelDeviceForHints(s) !== wheelDeviceForHints(prev)) this.status.refreshHint();
      }),
    );

    const trafficParams = readTrafficParams(location.search);
    if (readDevParam(location.search)) this.setDevMode(true);
    // 几何缓存不随这个开关失效，要在下面创建 World（GeometryCache）之前设好
    pedestrianSetting.enabled = trafficParams.pedestrians;
    const demand = trafficParams.demand ?? loadDemandRate();
    const vehicleMixPercent = loadVehicleMix();
    const walkMultiplier = trafficParams.walk ?? loadMultiplier(WALK_KEY, DEFAULT_WALK_MULTIPLIER);
    const bikeMultiplier = trafficParams.bike ?? loadMultiplier(BIKE_KEY, DEFAULT_BIKE_MULTIPLIER);
    const tripMultiplier = loadTripMultiplier();
    this.source = parseSource(location.search);
    const clock = startClock(trafficParams.clock, this.source);
    this.traffic = new TrafficSim({
      layer: this.renderer.layers.vehicles,
      overlayLayer: this.renderer.layers.overlay,
      notify: (text, tone) => this.notify(text, tone),
      seed: trafficParams.seed,
      demandPerMinute: demand,
      vehicleMix: mixFromPercents(vehicleMixPercent),
      walkMultiplier,
      bikeMultiplier,
      params: trafficParams,
      peopleView: () => this.renderer.cameraController.groundViewRect(PEOPLE_VIEW_HEIGHT, PEOPLE_VIEW_REACH),
      groundHeight: (x, y) => this.network.ground.heightAt(x, y),
      clock,
      parcelPlan: () => {
        const planned = new DoorPlanner(this.world.parcels, this.world.geometry).all();
        return { doors: simDoors(planned), parcels: tripParcels(planned) };
      },
      tripMultiplier,
    });
    this.selection = new VehicleSelection({
      traffic: this.traffic,
      camera: this.renderer.cameraController,
      overlay: this.renderer.layers.overlay,
      world: () => ({ network: this.network, geometry: this.geometry }),
      push: (vehicle) => useUiStore.setState({ vehicle }),
    });
    this.analysis = new RoadAnalysis({
      traffic: this.traffic,
      overlay: this.renderer.layers.overlay,
      world: () => ({ network: this.network, geometry: this.geometry }),
      push: (roadAnalysis) => useUiStore.setState({ roadAnalysis }),
    });
    this.delayWatch = new JunctionDelayWatch(this.traffic, (junctionDelay) => useUiStore.setState({ junctionDelay }));
    this.overviewWatch = new OverviewWatch(
      this.traffic,
      () => this.network,
      () => useUiStore.getState().traffic,
      (overview) => useUiStore.setState({ overview }),
    );
    this.trafficPanelWatch = new TrafficPanelWatch(
      this.traffic,
      () => ({ network: this.network, geometry: this.geometry, revision: this.world.revision }),
      () => this.signalDisplay.autoSignals,
      (trafficPanel) => useUiStore.setState({ trafficPanel }),
    );
    this.junctionColoring = new JunctionColoring(this.renderer.layers.overlay);
    this.crosswalkWatch = new CrosswalkWatch(this.traffic, (crosswalkReadings) => useUiStore.setState({ crosswalkReadings }));
    useUiStore.setState({ simSpeed: this.traffic.simSpeed, demandPerMinute: demand, vehicleMixPercent, tripMultiplier, walkMultiplier: trafficParams.pedestrians ? walkMultiplier : null, bikeMultiplier: trafficParams.bikes ? bikeMultiplier : null, traffic: null, vehicle: null });
    // ?signals=off：自动装的灯不画、信号模式里按无信号显示。模拟那一侧的 autoSignals 也取 trafficParams.autoSignals
    this.signalDisplay = new SignalDisplay(
      this.renderer.layers.markings,
      () => this.geometry,
      () => this.traffic.latestSnapshot(),
      trafficParams.autoSignals,
      trafficParams.pedestrians,
    );

    this.save = new AutoSave(
      this.source.kind === 'save',
      () => this.network,
      (text, tone) => this.notify(text, tone),
      () => this.traffic.clock(),
    );
    this.world = new World({
      replaced: (network, geometry) => {
        this.selection.clear();
        this.analysis.clear();
        this.traffic.reset(network, geometry);
      },
      changed: () => {
        this.traffic.markDirty();
        this.save.schedule();
      },
      parcelsChanged: () => {
        this.traffic.markDoorsDirty();
        this.save.schedule();
      },
      warn: (text) => this.notify(text, 'warn'),
    });
    const start = startWorld(this.source);
    markLoad('读档');
    this.setWorld(start.network);
    if (start.frameAll) frameWholeNetwork(this.renderer, this.network, true);
    const camera = parseCamera(location.search);
    if (camera) frameCamera(this.renderer, camera);
    if (this.source.kind === 'save') this.save.listenPageHide();
    useUiStore.setState({ saveStatus: this.source.kind === 'save' ? 'saved' : 'off' });
    this.refreshSnapshots();

    const editor = this.editorContext();
    this.roadTool = new RoadTool(
      editor,
      (s) => useUiStore.setState({ road: s }),
      () => useUiStore.getState().snap,
    );
    useUiStore.setState({ road: this.roadTool.getSettings() });
    this.roadEditor = new RoadEditor(editor, (edit) => useUiStore.setState({ edit }));
    this.roadTool.onBuilt = (sid) => {
      this.junctionTool.clearJunction();
      this.roadEditor.select(sid);
    };
    this.junctionTool = new TrafficTool(editor, (junctionEdit) => useUiStore.setState({ junctionEdit }), true);
    this.registerTool(new BrowseTool(editor), { label: '浏览' });
    this.editTool = new EditTool(editor, this.roadEditor, this.junctionTool, (stage, x, y, join, away) => useUiStore.setState({ radial: { stage, x, y, join, away } }));
    this.registerTool(this.editTool, { label: '编辑' });
    this.registerTool(this.roadTool, { label: '道路' });
    this.interchangeTool = new InterchangeTool(editor, (interchange) => useUiStore.setState({ interchange }));
    this.registerTool(this.interchangeTool, { label: '立交', parent: 'road' });
    this.roundaboutTool = new RoundaboutTool(editor, (roundabout) => useUiStore.setState({ roundabout }));
    this.registerTool(this.roundaboutTool, { label: '环岛', parent: 'road' });
    this.registerTool(new ReplaceTool(editor, (sid, ground) => this.roadEditor.replaceSection(sid, this.roadTool.getSettings().crossSectionId, ground), (sid, ground) => this.roadEditor.replaceArea(sid, ground)), { label: '替换', parent: 'road' });
    this.zoningTool = new ZoningTool(editor, (zoning) => useUiStore.setState({ zoning }));
    this.registerTool(this.zoningTool, { label: '区划' });
    this.registerTool(new BulldozeTool(editor), { label: '拆除' });
    this.trafficTool = new TrafficTool(editor, (trafficEdit) => useUiStore.setState({ trafficEdit }));
    this.registerTool(this.trafficTool, { label: '交通' });
    this.setActiveTool('browse');
    this.setHistoryHandlers({
      undo: () => this.world.undo(),
      redo: () => this.world.redo(),
    });

    this.uiRoot = createRoot(uiContainer);
    this.uiRoot.render(createElement(UiRoot, { app: this }));
    if (start.notice) this.notify(start.notice.text, start.notice.tone, start.notice.detail);
    if (this.source.kind === 'stress') {
      // 先让界面把"正在生成"画出来，再阻塞主线程生成
      setTimeout(() => this.buildStress(), 100);
    }
  }

  get network(): RoadNetwork {
    return this.world.network;
  }

  get geometry(): GeometryCache {
    return this.world.geometry;
  }

  get blocks(): BlockCache {
    return this.world.blocks;
  }

  get parcels(): ParcelCache {
    return this.world.parcels;
  }

  get undoStack(): UndoStack {
    return this.world.undoStack;
  }

  /** 游戏接口的操作目录用：当前撤销栈（读档换地图后会换）和运行设置（接 TrafficSim 和界面状态）。 */
  gameHost(): ActionHost {
    return {
      undoStack: this.world.undoStack,
      runtime: {
        get: () => ({
          demandPerMinute: this.traffic.demandPerMinute,
          speed: this.traffic.simSpeed,
          walkMultiplier: useUiStore.getState().walkMultiplier,
          bikeMultiplier: useUiStore.getState().bikeMultiplier,
          vehicleMixPercent: useUiStore.getState().vehicleMixPercent,
          time: this.traffic.latestTime(),
        }),
        setDemandPerMinute: (v) => this.setDemandRate(v),
        setSpeed: (v) => this.setSimSpeed(v),
        setWalkMultiplier: (v) => this.setWalkMultiplier(v),
        setBikeMultiplier: (v) => this.setBikeMultiplier(v),
        setVehicleMix: (v) => this.setVehicleMix(v),
        fastForward: (seconds) => this.traffic.fastForward(seconds),
      },
    };
  }

  start(): void {
    this.loop.start();
  }

  stop(): void {
    this.loop.stop();
  }

  /** 开发调试：当前 3D 画布的 PNG data URL，用法见 docs/process/playtest.md。 */
  screenshot(opts?: { maxWidth?: number }): string {
    return this.renderer.screenshot(opts);
  }

  /** 性能指标（定义见 docs/performance.md）：最近约 2 分钟的帧时间和分项耗时、绘制统计、模拟负载、内存、规模。 */
  perf(): PerfReport {
    return buildPerfReport(this.framePerf, this.renderer.stats(), this.traffic, this.network.segmentCount);
  }

  /** 清空帧统计，从现在起重新统计（量基线、对比前后用）。 */
  perfReset(): void {
    this.framePerf.reset();
  }

  dispose(): void {
    this.stop();
    this.save.dispose();
    for (const d of this.disposers) d();
    this.tools.dispose();
    this.world.dispose();
    this.selection.dispose();
    this.analysis.dispose();
    this.traffic.dispose();
    this.roads.dispose();
    this.trees.dispose();
    this.doors.dispose();
    this.buildings.dispose();
    this.junctionColoring.dispose();
    this.signs.dispose();
    this.signalDisplay.dispose();
    this.label.dispose();
    this.worldLabels.dispose();
    this.status.dispose();
    this.uiRoot.unmount();
    this.renderer.dispose();
  }

  /** 编辑模式选中路口时查路口统计，推给右侧路口面板；信息视图打开时浏览模式点路口、路段的统计由 vehicles.pickAt 负责。 */
  private syncJunctionAnalysis(): void {
    const node = this.tools.activeToolId === 'edit' ? this.junctionTool.selectedJunction : null;
    if (node === this.analysisNode) return;
    this.analysisNode = node;
    if (node === null) this.analysis.clear();
    else this.analysis.select({ kind: 'junction', id: node });
  }

  /** 地下视图：手动打开时整片透视；否则按当前工具的需求自动打开光标圆或选中路链的隧道沿线。 */
  private updateXray(): void {
    const demand = xrayDemandOf(this.tools.activeTool);
    const cursor = this.tools.cursorGround;
    const circle = !!demand?.circle && cursor !== null;
    const key = demand && demand.segments.length > 0 ? `${this.world.revision}:${demand.segments.join(',')}` : '';
    if (key !== this.xrayCorridorKey) {
      this.xrayCorridorKey = key;
      const tunnels = (demand?.segments ?? []).flatMap((id) => {
        const t = this.geometry.getSegment(id)?.tunnel;
        return t && t.pieces.length > 0 ? [t] : [];
      });
      this.xrayCorridor = corridorOf(tunnels);
    }
    const xray = this.renderer.xray;
    xray.configure(useUiStore.getState().xrayManual, circle, this.xrayCorridor);
    if (circle) xray.setCircle(cursor.x, cursor.y, Math.max(XRAY_MIN_RADIUS, this.renderer.cameraController.distance * XRAY_RADIUS_PER_DISTANCE));
  }

  private frame(dt: number, rawDt: number): void {
    // 编辑发生在两帧之间的指针事件里；先把网格更新好，工具这一帧的拾取才不会读到旧网格
    const perf = this.framePerf;
    perf.begin();
    markLoad('首帧开始');
    if (this.roads.flush()) markLoad('道路网格');
    if (this.signsRevision !== this.world.revision) {
      this.signsRevision = this.world.revision;
      this.signs.update(this.geometry);
      this.signalDisplay.rebuild();
    }
    perf.lap('roads');
    // 路网修改后的重新编译放在网格更新之后、推进模拟之前，同一帧内的多次修改只编译一次
    this.traffic.frame(dt);
    perf.lap('sim');
    perf.move('sim', 'instances', this.traffic.instanceMs);
    this.selection.frame(dt);
    this.analysis.frame(rawDt);
    this.tools.update(dt);
    // 修路等其他工具下，右侧编辑面板仍要跟着路网变化（撤销、重做）
    if (this.tools.activeToolId !== 'edit') this.roadEditor.syncPanel();
    this.crosswalkWatch.frame((this.trafficTool.signalNode ?? this.junctionTool.signalNode), rawDt);
    this.syncJunctionAnalysis();
    this.delayWatch.frame(this.tools.activeToolId === 'edit' ? this.junctionTool.selectedJunction : null, rawDt);
    this.overviewWatch.frame(useUiStore.getState().infoPage === 'overview', rawDt);
    const ui = useUiStore.getState();
    this.trafficPanelWatch.frame(ui.activeToolId === 'traffic' && ui.trafficEdit.mode === 'stats', rawDt);
    this.junctionColoring.frame(
      ui.trafficColoring && ui.activeToolId === 'traffic' && ui.trafficEdit.mode === 'stats',
      this.world.revision,
      this.geometry,
      this.signalDisplay.autoSignals,
    );
    this.reveal.frame();
    this.renderer.cameraController.update(dt);
    // 指北针按每帧的朝向判断，不走 10 Hz 的帧数据推送：转动时指针跟手，镜头不动时不推送
    const northAngle = this.northAnglePush.frame(this.renderer.cameraController.northScreenAngle);
    if (northAngle !== null) useUiStore.setState({ northAngle });
    this.signs.setCameraDistance(this.renderer.cameraController.distance);
    this.signalDisplay.frame(this.renderer.cameraController.distance);
    this.tools.syncPointerToCamera();
    this.updateXray();
    this.renderer.syncToCamera();
    this.trees.update(this.renderer.camera.position);
    if (this.doors.needsUpdate(this.world.revision) || this.buildings.needsUpdate(this.world.revision)) {
      const planned = new DoorPlanner(this.world.parcels, this.world.geometry).all();
      this.doors.update(this.world.revision, () => planned, this.network.ground);
      this.buildings.update(this.world.revision, () => planned, this.network.ground, (parcel) => roadKeepOuts(this.network, this.geometry, parcel.bounds));
    }
    perf.lap('tools');
    this.renderer.render();
    perf.lap('render');
    markLoad('首帧');
    this.worldLabels.update(this.renderer.camera, this.renderer.renderer.domElement, this.label.area);
    perf.lap('labels');

    const push = this.uiPush.frame(rawDt);
    if (push.push) this.pushUi(push.fps);
    perf.lap('ui');
    const stats = this.renderer.stats();
    perf.end(rawDt, this.traffic.simClient?.takeReceiveMs() ?? 0, stats.drawCalls, stats.triangles);
  }

  /** 光标在水面上时的水深；不在水面上为 null。 */
  private cursorWaterDepth(): number | null {
    const c = this.tools.cursorGround;
    if (!c) return null;
    const depth = waterDepthAt(this.world.network.ground, c.x, c.y);
    return depth > 0 ? depth : null;
  }

  private pushUi(fps: number | null): void {
    const patch: { -readonly [K in keyof UiState]?: UiState[K] } = {
      cursor: this.tools.cursorGround,
      cursorWaterDepth: this.cursorWaterDepth(),
      traffic: this.traffic.info(),
      signalCursor: this.signalDisplay.cursorOf((this.trafficTool.signalNode ?? this.junctionTool.signalNode)),
      // 压力场景会自动改出行率
      demandPerMinute: this.traffic.demandPerMinute,
    };
    if (fps !== null) {
      patch.fps = fps;
      patch.simLoad = this.traffic.loadInfo();
    }
    useUiStore.setState(patch);
  }

  /** 换上一个新路网：几何缓存、撤销栈、道路网格全部重建。 */
  protected setWorld(network: RoadNetwork): void {
    this.world.replace(network);
    // 玩家自己的横断面跟着存档变
    this.refreshCrossSections();
    this.roads.attach(this.geometry, network.ground);
    this.trees.attach(this.geometry, network.ground);
    this.renderer.setGround(network.ground);
    this.world.warnDegraded();
  }

  private editorContext(): EditorContext {
    return createEditorContext({
      network: () => this.network,
      geometry: () => this.geometry,
      parcels: () => this.world.parcels,
      revision: () => this.world.revision,
      renderer: this.renderer,
      roads: this.roads,
      autoSignals: this.signalDisplay.autoSignals,
      label: this.label,
      worldLabels: this.worldLabels,
      reveal: this.reveal,
      selection: this.selection,
      analysis: this.analysis,
      execute: (label, cs) => {
        // 先清再执行：工具成功后发的警告（"已修路：…"）要保留
        const tool = this.tools.activeToolId;
        if (tool !== null) this.status.clearToolNotice(tool);
        this.world.execute(label, cs);
      },
      setHint: (text) => this.setHint(text),
      setStatusReading: (reading) => this.status.setReading(reading),
      notify: (text, tone = 'warn', detail) => this.status.notify(text, tone, detail, this.tools.activeToolId),
      exitTool: () => this.setActiveTool('browse'),
    });
  }

  private buildStress(): void {
    const traffic = this.source.kind === 'stress' && this.source.traffic;
    this.stressStats = generateStress(
      traffic,
      this.traffic,
      (net) => this.setWorld(net),
      () => this.roads.flush(),
    );
    this.notify(stressNotice(this.stressStats), 'info');
  }

  private onToolsChanged(): void {
    const tools: ToolInfo[] = this.tools.tools.map((t) => ({
      id: t.id,
      label: this.toolLabels.get(t.id) ?? t.id,
      parent: this.toolParents.get(t.id),
    }));
    const active = this.tools.activeToolId;
    // 网格只在建造工具下显示。只改 uniform，来回切工具不重编译材质、不会闪
    this.renderer.ground.setGridVisible(showsGroundGrid(active));
    useUiStore.setState({ tools, activeToolId: active });
    if (active !== this.lastActiveTool) {
      if (this.lastActiveTool !== null) this.status.clearToolNotice(this.lastActiveTool);
      this.lastActiveTool = active;
      // 编辑工具在 activate 里写自己的操作说明；浏览时显示相机操作
      if (active === 'browse') this.setHint(BROWSE_HINT);
      this.status.setReading(null);
      this.label.hide();
      this.worldLabels.set([]);
    }
  }
}
