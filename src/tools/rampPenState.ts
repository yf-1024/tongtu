import { DoubleSide, Mesh, MeshBasicMaterial, type Object3D, RingGeometry } from 'three';
import type { Changeset } from '../core/commands/Changeset';
import type { TangentCandidate } from '../core/math/tangentPath';
import type { Vec2 } from '../core/math/types';
import { BUILTIN_CROSS_SECTIONS, isCollectorSection, isMotorUse, laneInfos } from '../core/network/crossSections';
import type { ConnectRampResult } from '../core/network/rampConnect';
import type { WaterSpan } from '../core/network/waterCrossing';
import type { CrossingMark, WaterChoice } from '../core/network/crossingRoad';
import type { RampRadiusSpan, RampStroke } from '../core/network/rampPath';
import type { ForkSide, RampForkBranch, RampForkResult, RampForkSite } from '../core/network/rampFork';
import type { Interchange } from '../core/network/interchangeFootprint';
import type { RampSite, RampSiteCheck } from '../core/network/rampSite';
import type { JunctionLanes, LaneChange, RampKind, RampPlanResult } from '../core/network/rampTypes';
import type { PlacedPoint, RoadCrossing, SnapResult, SnapSettings } from '../core/snapping/types';
import type { CrossSection } from '../core/network/types';
import { layFlat } from '../render/coords';
import type { EditorContext, LabelLine, StatusReading } from './EditorContext';
import { PreviewMeshes } from './PreviewMeshes';
import type { ToolContext } from './Tool';

export const SLOW_PLAN_MS = 30;
export const SLOW_PLAN_INTERVAL_MS = 150;
export const OVERLAY_LIFT = 0.3;
/** 附加车道范围条带高出路面的距离（米）。 */
export const STRIP_LIFT = 0.05;
/** 半径超限条带的绘制顺序：在预览（5）和附加车道范围（6）之后。 */
export const RADIUS_SPAN_ORDER = 7;
/** 半径超限条带比匝道路面每侧宽出的距离（米），让条带从半透明的预览两边露出来。 */
export const RADIUS_SPAN_MARGIN = 1;
export const TONE_COLORS = { ok: 0x3ccf6e, warn: 0xf0a830, error: 0xe04848, info: 0x5aa0f0 } as const;
/** 选分合流点时，光标前后各标出多远（米）和每隔多远（米）试一次分合流点的档位。 */
export const SITE_RANGE_REACH = 200;
export const SITE_RANGE_STEP = 20;
/** 在最后一个中间点上再点一次（双击）就在那里结束：两次点击的距离不超过它（米，与吸附半径取大）。 */
export const FINISH_PICK_DISTANCE = 2;

/** 主线车道数增减的说明（写明来源：城市快速路参照公路规范，提案第 4 条）。 */
export const LANE_CHANGE_TEXT: Readonly<Record<LaneChange, string>> = {
  add: '加速车道延伸为主线新增车道',
  drop: '主线收掉的车道延续为出口车道',
};

export const KIND_NAMES: Readonly<Record<RampKind, { ramp: string; point: string }>> = {
  exit: { ramp: '出口', point: '分流点' },
  entry: { ramp: '入口', point: '合流点' },
};

/**
 * 匝道笔当前认领的操作：site 是还没有起点、光标在主线上或匝道断头上（点下去开始修）；
 * draft 是 RoadTool 已放下起点、光标不在主线上（点空地放中间点，点主线变成入口）。
 */
export type RampMode = 'none' | 'site' | 'exit' | 'entry' | 'connect' | 'fork' | 'draft';

/** RoadTool 每帧交给匝道笔的输入（R、G 等键由 RoadTool 处理，匝道笔只读结果）。 */
export interface RampPenInputs {
  readonly crossSectionId: string;
  readonly junctionLanes: JunctionLanes;
  /** 玩家选的匝道设计速度（km/h）；null 表示按横断面预设（RampRequest.designSpeedKmh）。 */
  readonly designSpeedKmh: number | null;
  /** 绘制离地高度（米）。 */
  readonly height: number;
  readonly lockedRadius: number | null;
  readonly gradePercent: number | null;
  readonly snap: SnapSettings;
  /** 浮动标签末尾追加的行（R、G 键入框的提示）。 */
  readonly extraLines: readonly LabelLine[];
}

export interface RampPenHost {
  readonly editor: EditorContext;
  inputs(): RampPenInputs;
  /** 入口、连接匝道修完后调用：RoadTool 放弃已放下的起点。 */
  done(): void;
}

export interface PointerState {
  readonly x: number;
  readonly y: number;
  readonly alt: boolean;
}

export interface DrawPoint {
  readonly position: Vec2;
  /** 绘制方向；从空地或路口起画的第一笔没有，这一笔是直线。 */
  readonly direction: Vec2 | null;
  readonly elevation: number;
}

/** 不接主线的匝道类路（draft 模式下沿中间点修完）的规划结果。 */
export type DraftPlan =
  | { readonly ok: true; readonly changeset: Changeset; readonly warnings: string[]; readonly laneLinksReset: readonly unknown[]; readonly controlReset: readonly unknown[] }
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[] };

/** limit：这个候选的圆弧半径取规范极限值（排在候选末尾的极限值候选，M5-P191）。 */
export type Solve =
  | { readonly ok: true; readonly cand: TangentCandidate } | { readonly ok: false; readonly error: string };

export type ConnectPlan = ConnectRampResult;

/**
 * 匝道笔：选了匝道类横断面时，RoadTool 把指针交给它。按点的位置决定修什么（docs/design/roads.md "立交与匝道"）：
 * - 起点点在单幅快速路（或单向匝道）上：出口（点在中心线左边是左侧出口），从分流点往远端一笔一笔画，点空地放中间点，
 *   点已有道路、双击最后一个中间点或按 Enter 完成；
 * - 起点在空地或路端（由 RoadTool 放下）：点空地放中间点，点主线修入口（点在中心线左边是左侧入口）；不接主线时点已有道路、
 *   双击最后一个中间点或按 Enter，沿中间点修一条匝道类路；
 * - 出口画到另一处主线上：连接匝道，一条两端相切的线形，在中间节点分成一条出口和一条入口，一次提交；
 * - 点双车道匝道的断头：分岔，先后画两条单车道分支，第二条画完后一起提交。
 * 线形一律按两端相切求（tangentCandidates）；预览、校验都交给 core（planRamp、rampPreviewGeometry），
 * 确认后作为一条可撤销的命令执行。匝道各笔都是 path 笔（线形已求好的贝塞尔分段）。
 */

/** 匝道笔的全部可变状态和预览网格；各个 rampPen*.ts 的函数读写它，RampPen 持有一个。 */
export class RampPenState {
  ctx: ToolContext | null = null;
  pointer: PointerState | null = null;
  /** RoadTool 已放下的起点（入口用）。 */
  start: PlacedPoint | null = null;

  site: RampSite | null = null;
  fork: RampForkSite | null = null;
  forkFirst: RampForkBranch | null = null;
  forkSide: ForkSide = 'right';
  /** 已放下的笔（都带终点，即中间点），按绘制顺序；viaDirections 是各中间点处的切向。 */
  strokes: RampStroke[] = [];
  viaDirections: Vec2[] = [];

  mode: RampMode = 'none';
  /** 光标处的主线位置（idle 时是起点候选；入口、连接匝道时是终点）。 */
  hoverSite: RampSite | null = null;
  hoverFork: RampForkSite | null = null;
  hoverAligned = false;
  hoverFar: SnapResult | null = null;
  hoverCursor: Vec2 | null = null;
  /** 光标下有主线、但与笔的高差够净空：这一点当中间点（跨线或下穿），dz 为笔高程减主线高程。 */
  hoverOver: { readonly site: RampSite; readonly dz: number } | null = null;
  lastViaCursor: Vec2 | null = null;

  inputDirty = true;
  planDirty = true;
  lastRevision = -1;
  lastPlanAt = 0;
  lastPlanMs = 0;
  solve: Solve | null = null;
  plan: RampPlanResult | null = null;
  connectPlan: ConnectPlan | null = null;
  draftPlan: DraftPlan | null = null;
  /** 分合流节点实际位置（checkRampSite 的 at）的缓存：键含路网版本、主线位置、出入口和横断面。 */
  readonly siteAt = new Map<string, RampSite>();
  forkPlan: RampForkResult | null = null;
  siteCheck: RampSiteCheck | null = null;
  radiusSpans: readonly RampRadiusSpan[] = [];
  crossingList: readonly RoadCrossing[] = [];
  /** 路网上已有的立交，路网每变一次重算。 */
  interchanges: { readonly revision: number; readonly list: readonly Interchange[] } | null = null;
  reading: StatusReading | null = null;
  wasClaiming = false;
  /** 上一次规划慢时，两次规划之间至少隔这么久（毫秒）；测试里设为 0，让每次移动都重新规划。 */
  slowPlanIntervalMs = SLOW_PLAN_INTERVAL_MS;

  /** 预览线形与已有道路立体交叉处的最小净空（米）。 */
  clearance: number | null = null;
  /** 预览线形经过的水段；标签写水段和最大水深。 */
  waterSpans: readonly WaterSpan[] = [];
  /** 逐水段的桥 / 隧道选择；序号是水段沿绘制顺序从起点数的序号。 */
  waterChoices: WaterChoice[] = [];
  /** 各水段的标签位置和过水方式，RoadTool 显示可点标签。 */
  waterMarks: readonly CrossingMark[] = [];

  readonly previewMaterial = new MeshBasicMaterial({
    color: TONE_COLORS.info,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -8,
  });
  readonly preview = new PreviewMeshes(this.previewMaterial);
  readonly laneMaterial = (color: number, opacity: number) =>
    new MeshBasicMaterial({ color, side: DoubleSide, transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 });
  readonly laneFitMaterial = this.laneMaterial(TONE_COLORS.ok, 0.55);
  readonly laneBadMaterial = this.laneMaterial(TONE_COLORS.error, 0.7);
  /** 分合流点处的附加车道范围：放得下的部分、放不下（标红）的部分。 */
  readonly laneFit = new PreviewMeshes(this.laneFitMaterial, 6);
  readonly laneBad = new PreviewMeshes(this.laneBadMaterial, 6);
  /** 光标附近主线上各处作为分合流点的档位（放得下、放不下），画在路面右缘内侧。 */
  readonly rangeFit = new PreviewMeshes(this.laneFitMaterial, 7);
  readonly rangeBad = new PreviewMeshes(this.laneBadMaterial, 7);
  readonly radiusMaterials = {
    general: new MeshBasicMaterial({ color: TONE_COLORS.warn, side: DoubleSide, transparent: true, opacity: 0.75, depthTest: false, depthWrite: false }),
    limit: new MeshBasicMaterial({ color: TONE_COLORS.error, side: DoubleSide, transparent: true, opacity: 0.75, depthTest: false, depthWrite: false }),
  };
  readonly radiusMeshes = {
    general: new PreviewMeshes(this.radiusMaterials.general, RADIUS_SPAN_ORDER),
    limit: new PreviewMeshes(this.radiusMaterials.limit, RADIUS_SPAN_ORDER),
  };
  readonly markerMaterial = new MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true });
  readonly errorMarkerMaterial = new MeshBasicMaterial({ color: TONE_COLORS.error, depthTest: false, transparent: true });
  /** 分合流点（圆环）、连接匝道的终点（圆环）、吸附点（圆环）。 */
  readonly markers: { site: Mesh; end: Mesh; far: Mesh };
  readonly viaMarkers: Mesh[] = [];

  constructor(readonly host: RampPenHost) {
    const ring = () => new Mesh(layFlat(new RingGeometry(0.7, 1, 24)), this.markerMaterial);
    this.markers = { site: ring(), end: ring(), far: ring() };
    for (const m of Object.values(this.markers) as Object3D[]) m.renderOrder = 10;
  }

  get editor(): EditorContext {
    return this.host.editor;
  }

  markDirty(): void {
    this.inputDirty = true;
    this.planDirty = true;
  }

  /** 放弃正在画的匝道，回到没选起点的状态。 */
  reset(): void {
    this.site = null;
    this.fork = null;
    this.forkFirst = null;
    this.forkPlan = null;
    this.strokes = [];
    this.viaDirections = [];
    this.lastViaCursor = null;
    this.waterChoices = [];
    this.waterMarks = [];
    this.plan = null;
    this.connectPlan = null;
    this.draftPlan = null;
    this.solve = null;
    this.siteCheck = null;
    this.markDirty();
  }

  /** 切换第 index 个水段的桥 / 隧道。 */
  toggleWater(index: number): void {
    const cur = this.waterChoices.find((c) => c.index === index)?.mode ?? 'bridge';
    const mode = cur === 'bridge' ? 'tunnel' : 'bridge';
    this.waterChoices = [...this.waterChoices.filter((c) => c.index !== index), { index, mode }];
    this.markDirty();
  }

  snapRadius(): number {
    return Math.min(30, Math.max(3, this.editor.camera.distance * 0.02));
  }

  cs(): string {
    return this.host.inputs().crossSectionId;
  }

  /** 交给匝道规划的设计速度：没选时不给，规划按横断面预设。 */
  speedField(): { designSpeedKmh?: number } {
    const v = this.host.inputs().designSpeedKmh;
    return v !== null ? { designSpeedKmh: v } : {};
  }

  /** 规范对照用的设计速度：选了就用选的，否则是横断面预设（与 planRamp、planRampFork 相同）。 */
  designSpeed(cs: CrossSection): number {
    return this.host.inputs().designSpeedKmh ?? cs.speedLimitKmh;
  }

  rampSection(id: string) {
    return this.editor.network.getCrossSection(id) ?? BUILTIN_CROSS_SECTIONS.find((c) => c.id === id);
  }

  /** 选的匝道横断面是 2 车道：出入口车道数可选。 */
  isDoubleRamp(crossSectionId = this.cs()): boolean {
    const cs = this.rampSection(crossSectionId);
    return cs !== undefined && cs.roadClass === 'ramp' && laneInfos(cs).filter((l) => isMotorUse(l.use)).length === 2;
  }

  /** 起点已选、终点落在 b：选的是集散车道横断面且两点都在主线右侧时修集散车道（planCollectorLane）。 */
  isCollector(b: RampSite): boolean {
    return isCollectorSection(this.host.inputs().crossSectionId) && this.site !== null && this.site.rightSide && b.rightSide;
  }

  /** 选了集散车道横断面、起点（或光标下的起点）在主线右侧：这一笔修集散车道。 */
  collectorStart(): boolean {
    const s = this.site ?? (this.mode === 'site' ? this.hoverSite : null);
    return isCollectorSection(this.host.inputs().crossSectionId) && s !== null && s.rightSide;
  }
}
