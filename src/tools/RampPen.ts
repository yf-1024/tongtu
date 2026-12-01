import { BufferAttribute, BufferGeometry, CircleGeometry, DoubleSide, Mesh, MeshBasicMaterial, type Object3D, RingGeometry, Vector3 } from 'three';
import type { Changeset } from '../core/commands/Changeset';
import { combineChangesets } from '../core/commands/Changeset';
import type { SegmentGeometry } from '../core/geometry/types';
import { heightAboveGround } from '../core/ground';
import { type CubicBezier, reverseBezier } from '../core/math/bezier';
import { TANGENT_SHAPE_NAMES, type TangentAvoid, type TangentCandidate, pickTangentCandidate, tangentCandidates } from '../core/math/tangentPath';
import type { Vec2, Vec3 } from '../core/math/types';
import { addScaled, distance, normalize, rightNormal, scale, sub } from '../core/math/vec';
import { RADIUS_TOLERANCE, rampCurveRadius, rampMaxGrade } from '../core/network/alignment';
import { rampCodeOf, targetSegments } from '../core/network/rampCode';
import { bypassObstacles } from '../core/network/bypassObstacles';
import { BUILTIN_CROSS_SECTIONS, isCollectorSection, isMotorUse, laneInfos, totalWidth } from '../core/network/crossSections';
import { planCollectorLane } from '../core/network/collectorLane';
import { computeRoadPreview } from '../core/network/operations';
import { controlResetBy } from '../core/network/controlLinkage';
import { laneLinksResetBy } from '../core/network/laneLinks';
import { extendBase, toPlanBase } from '../core/network/planBase';
import { type ConnectRampResult, planConnectRamp } from '../core/network/rampConnect';
import { type RampPathPiece, type RampPoint, type RampRadiusSpan, type RampStroke, rampPath, rampRadiusSpans, splitMiddle } from '../core/network/rampPath';
import { type ForkSide, type RampForkBranch, type RampForkResult, type RampForkSite, findRampForkSite, forkDrawStart, forkSideOf, planRampFork } from '../core/network/rampFork';
import { planRamp } from '../core/network/rampPlan';
import { canHugTerrain } from '../core/network/terrainSegment';
import { type Interchange, findInterchanges, interchangeNear, interchangeWith } from '../core/network/interchangeFootprint';
import { OverlayView } from '../core/network/view';
export { splitMiddle };
import { type RampLaneStrip, type RampSite, type RampSiteCheck, alignRampSiteToOpposite, checkRampSite, findRampSite, rampDrawStart, rampPreviewGeometry, rampSiteRanges } from '../core/network/rampSite';
import { type JunctionLanes, type LaneChange, type RampKind, type RampPlanResult, type RampRequest, type RampSide, SINGLE_LANE_RAMP } from '../core/network/rampTypes';
import { MIN_CLEARANCE, MIN_RADIUS_MARGIN, MIN_SEGMENT_LENGTH } from '../core/network/rules';
import { planAlongRoad } from '../core/snapping/alongRoad';
import { measureRoad } from '../core/snapping/measure';
import { outgoingTangent } from '../core/snapping/roadWalk';
import { computeSnap } from '../core/snapping/snap';
import type { PlacedPoint, RoadCrossing, SnapResult, SnapSettings } from '../core/snapping/types';
import type { SnapTarget } from '../core/network/operations';
import type { CrossSection } from '../core/network/types';
import { layFlat, toThree, toThreeXY } from '../render/coords';
import { junctionOverlayGeometry, segmentOverlayGeometry } from '../render/roads/overlayGeometry';
import type { EditorContext, HintText, LabelLine, StatusReading } from './EditorContext';
import { angleText, clearanceText, gradeLimitLine, gradeText, interchangeReading, lengthText, limitLine } from './format';
import { HEIGHT_KEYS, cancelKeys, resetNotice } from './hints';
import { PreviewMeshes } from './PreviewMeshes';
import type { ToolContext, ToolPointerEvent } from './Tool';

const SLOW_PLAN_MS = 30;
const SLOW_PLAN_INTERVAL_MS = 150;
const OVERLAY_LIFT = 0.3;
/** 附加车道范围条带高出路面的距离（米）。 */
const STRIP_LIFT = 0.05;
/** 半径超限条带的绘制顺序：在预览（5）和附加车道范围（6）之后。 */
const RADIUS_SPAN_ORDER = 7;
/** 半径超限条带比匝道路面每侧宽出的距离（米），让条带从半透明的预览两边露出来。 */
const RADIUS_SPAN_MARGIN = 1;
const TONE_COLORS = { ok: 0x3ccf6e, warn: 0xf0a830, error: 0xe04848, info: 0x5aa0f0 } as const;
/** 选分合流点时，光标前后各标出多远（米）和每隔多远（米）试一次分合流点的档位。 */
const SITE_RANGE_REACH = 200;
const SITE_RANGE_STEP = 20;
/** 在最后一个中间点上再点一次（双击）就在那里结束：两次点击的距离不超过它（米，与吸附半径取大）。 */
const FINISH_PICK_DISTANCE = 2;

/** 主线车道数增减的说明（写明来源：城市快速路参照公路规范，提案第 4 条）。 */
const LANE_CHANGE_TEXT: Readonly<Record<LaneChange, string>> = {
  add: '加速车道延伸为主线新增车道（参照公路规范 JTG/T D21 第 10.6.4 条）',
  drop: '主线收掉的车道延续为出口车道（GB 51038 第 12.11.4 条）',
};

const KIND_NAMES: Readonly<Record<RampKind, { ramp: string; point: string }>> = {
  exit: { ramp: '出口', point: '分流点' },
  entry: { ramp: '入口', point: '合流点' },
};

/**
 * 匝道笔当前认领的操作：site 是还没有起点、光标在主线上或匝道断头上（点下去开始修）；
 * draft 是 RoadTool 已放下起点、光标不在主线上（点空地放中间点，点主线变成入口）。
 */
export type RampMode = 'none' | 'site' | 'exit' | 'entry' | 'connect' | 'fork' | 'draft';

/** RoadTool 每帧交给匝道笔的输入（R、G、Tab 等键由 RoadTool 处理，匝道笔只读结果）。 */
export interface RampPenInputs {
  readonly crossSectionId: string;
  readonly junctionLanes: JunctionLanes;
  /** 玩家选的匝道设计速度（km/h）；null 表示按横断面预设（RampRequest.designSpeedKmh）。 */
  readonly designSpeedKmh: number | null;
  /** 绘制离地高度（米）。 */
  readonly height: number;
  readonly lockedRadius: number | null;
  readonly candidateIndex: number;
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
  /** 开始画新的一笔（选起点、放下或撤回中间点、换分支、放弃匝道）：Tab 的候选序号从默认候选重新数。 */
  newStroke(): void;
}

interface PointerState {
  readonly x: number;
  readonly y: number;
  readonly alt: boolean;
}

interface DrawPoint {
  readonly position: Vec2;
  /** 绘制方向；从空地或路口起画的第一笔没有，这一笔是直线。 */
  readonly direction: Vec2 | null;
  readonly elevation: number;
}

/** 不接主线的匝道类路（draft 模式下沿中间点修完）的规划结果。 */
type DraftPlan =
  | { readonly ok: true; readonly changeset: Changeset; readonly warnings: string[]; readonly laneLinksReset: readonly unknown[]; readonly controlReset: readonly unknown[] }
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[] };

/** limit：这个候选的圆弧半径取规范极限值（排在候选末尾的极限值候选，M5-P191）。 */
type Solve =
  | { readonly ok: true; readonly cand: TangentCandidate; readonly limit: boolean; readonly index: number; readonly count: number } | { readonly ok: false; readonly error: string };

type ConnectPlan = ConnectRampResult;

/**
 * 匝道笔：选了匝道类横断面时，RoadTool 把指针交给它。按点的位置决定修什么（docs/design/roads.md "立交与匝道"）：
 * - 起点点在单幅快速路（或单向匝道）上：出口（点在中心线左边是左侧出口），从分流点往远端一笔一笔画，点空地放中间点，
 *   点已有道路、双击最后一个中间点或按 Enter 完成；
 * - 起点在空地或路端（由 RoadTool 放下）：点空地放中间点，点主线修入口（点在中心线左边是左侧入口）；不接主线时点已有道路、
 *   双击最后一个中间点或按 Enter，沿中间点修一条匝道类路；
 * - 出口画到另一处主线上：连接匝道，一条两端相切的线形，在中间节点分成一条出口和一条入口，一次提交；
 * - 点双车道匝道的断头：分岔，先后画两条单车道分支，第二条画完后一起提交。
 * 线形一律按两端相切求（tangentCandidates），Tab 切候选；预览、校验都交给 core（planRamp、rampPreviewGeometry），
 * 确认后作为一条可撤销的命令执行。匝道各笔都是 path 笔（线形已求好的贝塞尔分段）。
 */
export class RampPen {
  private ctx: ToolContext | null = null;
  private pointer: PointerState | null = null;
  /** RoadTool 已放下的起点（入口用）。 */
  private start: PlacedPoint | null = null;

  private site: RampSite | null = null;
  private fork: RampForkSite | null = null;
  private forkFirst: RampForkBranch | null = null;
  private forkSide: ForkSide = 'right';
  /** 已放下的笔（都带终点，即中间点），按绘制顺序；viaDirections 是各中间点处的切向。 */
  private strokes: RampStroke[] = [];
  private viaDirections: Vec2[] = [];

  mode: RampMode = 'none';
  /** 光标处的主线位置（idle 时是起点候选；入口、连接匝道时是终点）。 */
  private hoverSite: RampSite | null = null;
  private hoverFork: RampForkSite | null = null;
  private hoverAligned = false;
  private hoverFar: SnapResult | null = null;
  private hoverCursor: Vec2 | null = null;
  /** 光标下有主线、但与笔的高差够净空：这一点当中间点（跨线或下穿），dz 为笔高程减主线高程。 */
  private hoverOver: { readonly site: RampSite; readonly dz: number } | null = null;
  private lastViaCursor: Vec2 | null = null;

  private inputDirty = true;
  private planDirty = true;
  private lastRevision = -1;
  private lastPlanAt = 0;
  private lastPlanMs = 0;
  private solve: Solve | null = null;
  private plan: RampPlanResult | null = null;
  private connectPlan: ConnectPlan | null = null;
  private draftPlan: DraftPlan | null = null;
  /** 分合流节点实际位置（checkRampSite 的 at）的缓存：键含路网版本、主线位置、出入口和横断面。 */
  private readonly siteAt = new Map<string, RampSite>();
  private forkPlan: RampForkResult | null = null;
  private siteCheck: RampSiteCheck | null = null;
  private radiusSpans: readonly RampRadiusSpan[] = [];
  private crossingList: readonly RoadCrossing[] = [];
  /** 路网上已有的立交，路网每变一次重算。 */
  private interchanges: { readonly revision: number; readonly list: readonly Interchange[] } | null = null;
  private reading: StatusReading | null = null;
  private wasClaiming = false;
  /** 上一次规划慢时，两次规划之间至少隔这么久（毫秒）；测试里设为 0，让每次移动都重新规划。 */
  slowPlanIntervalMs = SLOW_PLAN_INTERVAL_MS;

  private readonly previewMaterial = new MeshBasicMaterial({
    color: TONE_COLORS.info,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -8,
  });
  private readonly preview = new PreviewMeshes(this.previewMaterial);
  private readonly laneMaterial = (color: number, opacity: number) =>
    new MeshBasicMaterial({ color, side: DoubleSide, transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 });
  private readonly laneFitMaterial = this.laneMaterial(TONE_COLORS.ok, 0.55);
  private readonly laneShortMaterial = this.laneMaterial(TONE_COLORS.warn, 0.6);
  private readonly laneBadMaterial = this.laneMaterial(TONE_COLORS.error, 0.7);
  /** 分合流点处的附加车道范围：放得下的部分、偏短的部分、放不下（标红）的部分。 */
  private readonly laneFit = new PreviewMeshes(this.laneFitMaterial, 6);
  private readonly laneShort = new PreviewMeshes(this.laneShortMaterial, 6);
  private readonly laneBad = new PreviewMeshes(this.laneBadMaterial, 6);
  /** 光标附近主线上各处作为分合流点的档位（够长、偏短、放不下），画在路面右缘内侧。 */
  private readonly rangeFit = new PreviewMeshes(this.laneFitMaterial, 7);
  private readonly rangeShort = new PreviewMeshes(this.laneShortMaterial, 7);
  private readonly rangeBad = new PreviewMeshes(this.laneBadMaterial, 7);
  private readonly radiusMaterials = {
    general: new MeshBasicMaterial({ color: TONE_COLORS.warn, side: DoubleSide, transparent: true, opacity: 0.75, depthTest: false, depthWrite: false }),
    limit: new MeshBasicMaterial({ color: TONE_COLORS.error, side: DoubleSide, transparent: true, opacity: 0.75, depthTest: false, depthWrite: false }),
  };
  private readonly radiusMeshes = {
    general: new PreviewMeshes(this.radiusMaterials.general, RADIUS_SPAN_ORDER),
    limit: new PreviewMeshes(this.radiusMaterials.limit, RADIUS_SPAN_ORDER),
  };
  private readonly markerMaterial = new MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true });
  private readonly errorMarkerMaterial = new MeshBasicMaterial({ color: TONE_COLORS.error, depthTest: false, transparent: true });
  /** 分合流点（圆环）、连接匝道的终点（圆环）、吸附点（圆环）。 */
  private readonly markers: { site: Mesh; end: Mesh; far: Mesh };
  private readonly viaMarkers: Mesh[] = [];

  constructor(private readonly host: RampPenHost) {
    const ring = () => new Mesh(layFlat(new RingGeometry(0.7, 1, 24)), this.markerMaterial);
    this.markers = { site: ring(), end: ring(), far: ring() };
    for (const m of Object.values(this.markers) as Object3D[]) m.renderOrder = 10;
  }

  private get editor(): EditorContext {
    return this.host.editor;
  }

  // ---------- 状态 ----------

  /** 出口或分岔已经选了起点、正在画。 */
  get active(): boolean {
    return this.site !== null || this.fork !== null;
  }

  /** 匝道笔认领当前指针：RoadTool 不再按普通路处理。 */
  get claims(): boolean {
    return this.mode !== 'none';
  }

  /** 已放下的中间点个数，给测试用。 */
  get viaCount(): number {
    return this.strokes.length;
  }

  get lastPlan(): RampPlanResult | null {
    return this.plan;
  }

  get lastConnectPlan(): ConnectPlan | null {
    return this.connectPlan;
  }

  get lastForkPlan(): RampForkResult | null {
    return this.forkPlan;
  }

  get lastSiteCheck(): RampSiteCheck | null {
    return this.siteCheck;
  }

  get lastRadiusSpans(): readonly RampRadiusSpan[] {
    return this.radiusSpans;
  }

  /** 最近一次线形求解，给测试和 RoadTool 的标签用。 */
  get lastSolve(): Solve | null {
    return this.solve;
  }

  /** 预览线形与已有道路的立体交叉，给 RoadTool 画高差标注。 */
  get crossings(): readonly RoadCrossing[] {
    return this.crossingList;
  }

  /** 状态栏的立交占地：本笔规划通过时含预览中的匝道，否则是起点或光标处主线附近的那座；没有时 null。 */
  get statusReading(): StatusReading | null {
    return this.reading;
  }

  /** 提示随它变（模式、分岔的第几条分支）。 */
  get hintKey(): string {
    return `${this.mode}:${this.forkFirst ? 2 : 1}:${this.hoverFork !== null}:${this.collectorStart()}:${this.mode === 'connect' && this.hoverSite !== null && this.isCollector(this.hoverSite)}`;
  }

  /** 选了集散车道横断面、起点（或光标下的起点）在主线右侧：这一笔修集散车道。 */
  private collectorStart(): boolean {
    const s = this.site ?? (this.mode === 'site' ? this.hoverSite : null);
    return isCollectorSection(this.host.inputs().crossSectionId) && s !== null && s.rightSide;
  }

  /** 状态栏提示；不认领时 null。 */
  hint(): HintText | null {
    switch (this.mode) {
      case 'none':
        return null;
      case 'site':
        if (isCollectorSection(this.host.inputs().crossSectionId) && !this.hoverFork) {
          return (d) =>
            `修集散车道：点击放下起点（单幅快速路右侧，从这里分出；靠近对面匝道口时对齐，按住 Alt 不对齐）· 点在中心线左侧是左侧出口，不是集散车道 · 点双车道匝道的断头修分岔 · ${HEIGHT_KEYS} · ${cancelKeys(d)} 退出`;
        }
        return (d) => `点击放下分流点修出口（单幅快速路或匝道上，点左侧是左侧出口；右侧靠近对面匝道口时对齐，按住 Alt 不对齐）· 点双车道匝道的断头修分岔 · ${cancelKeys(d)} 退出`;
      case 'entry':
        return (d) => `点击放下合流点，修入口 · 靠近对面匝道口时对齐 · Tab 换线形 · R 半径 · ${cancelKeys(d)} 取消`;
      case 'connect':
        if (this.hoverSite !== null && this.isCollector(this.hoverSite)) return (d) => `点击放下终点，修集散车道 · ${cancelKeys(d)} 撤回`;
        return (d) => `点击放下合流点，修连接匝道（两端相切）· Tab 切外侧、环形 · R 半径 · ${cancelKeys(d)} 撤回`;
      case 'fork':
        return (d) =>
          `修匝道分岔 第 ${this.forkFirst ? 2 : 1} 条分支：点空地放中间点；点在已有道路上或双击、Enter 画完这条分支 · Tab 换线形 · ${HEIGHT_KEYS} · Backspace 或 ${cancelKeys(d)} 撤回`;
      case 'draft':
        return (d) =>
          `修匝道：点空地放中间点；点主线修入口（光标点在路面上就接主线，用主线高程；上跨、下穿的中间点放在路面外）；不接主线时点已有道路、双击或 Enter 在空地完成 · Tab 换线形 · R 半径 · G 坡度 · ${HEIGHT_KEYS} · Backspace 或 ${cancelKeys(d)} 撤回`;
      case 'exit':
        if (this.collectorStart()) {
          return (d) => `修集散车道：在同一条主线右侧下游点击放下终点（从这里汇回主线）；点空地按出口画 · ${HEIGHT_KEYS} · Backspace 或 ${cancelKeys(d)} 撤回`;
        }
        return (d) =>
          `修出口：点空地放中间点、接着画下一笔；点已有道路的端头、路段，双击或 Enter 在空地完成；点另一处主线修连接匝道（光标点在路面上就接主线；上跨、下穿的中间点放在路面外）· Tab 换线形 · R 半径 · G 坡度 · ${HEIGHT_KEYS} · Backspace 或 ${cancelKeys(d)} 撤回`;
    }
  }

  // ---------- 生命周期 ----------

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    ctx.overlay.add(...Object.values(this.markers));
    this.lastRevision = this.editor.revision;
    this.reset();
  }

  deactivate(): void {
    for (const m of Object.values(this.markers)) m.removeFromParent();
    for (const m of this.viaMarkers) m.removeFromParent();
    this.viaMarkers.length = 0;
    this.clearVisuals();
    this.pointer = null;
    this.mode = 'none';
    this.ctx = null;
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
    this.plan = null;
    this.connectPlan = null;
    this.draftPlan = null;
    this.solve = null;
    this.siteCheck = null;
    this.host.newStroke();
    this.markDirty();
  }

  // ---------- 指针、按键 ----------

  /** 返回 true：事件已处理，RoadTool 不再按普通路处理。 */
  pointerDown(e: ToolPointerEvent, start: PlacedPoint | null): boolean {
    this.pointer = { x: e.screenX, y: e.screenY, alt: e.altKey };
    this.start = start;
    this.refreshHover();
    switch (this.mode) {
      case 'none':
        return false;
      case 'site':
        this.pickStart();
        return true;
      case 'entry':
        this.confirmEntry();
        return true;
      case 'connect':
        this.confirmConnect();
        return true;
      case 'exit':
      case 'fork':
      case 'draft': {
        const far = this.hoverFar;
        if (!far) return true;
        if (far.target.kind !== 'point') {
          this.confirmFar(far);
          return true;
        }
        // 在最后一个中间点上再点一次：在那里完成
        if (this.onLastVia(far)) {
          this.finishAtLastVia();
          return true;
        }
        this.addVia(far);
        return true;
      }
    }
  }

  /** Enter：在最后一个中间点或光标处完成。 */
  finish(): boolean {
    this.refreshHover();
    if (!this.active && this.mode !== 'draft' && this.mode !== 'entry') return false;
    if (this.mode === 'connect') {
      this.confirmConnect();
      return true;
    }
    if (this.mode === 'entry') {
      this.confirmEntry();
      return true;
    }
    const far = this.hoverFar;
    // 光标还停在最后一个中间点上：在光标处完成会是一笔零长度的路，按在那个中间点完成
    if (this.strokes.length > 0 && (!far || (far.target.kind === 'point' && this.onLastVia(far)))) {
      this.finishAtLastVia();
      return true;
    }
    if (far) this.confirmFar(far);
    return true;
  }

  /** 吸附后的远端是空地上的点、并且就在最后一个中间点上（按光标或落点的距离判断）。 */
  private onLastVia(far: SnapResult): boolean {
    const last = this.strokes[this.strokes.length - 1]?.end;
    if (!last) return false;
    const tol = Math.max(FINISH_PICK_DISTANCE, this.snapRadius() * 0.5);
    return (this.lastViaCursor !== null && this.hoverCursor !== null && distance(this.lastViaCursor, this.hoverCursor) <= tol) || distance(last.position, far.position) <= tol;
  }

  /** Backspace：撤回最后放下的一个中间点或第一条分支；不退出起点。撤回了返回 true。 */
  back(): boolean {
    if (this.strokes.length > 0) {
      this.strokes.pop();
      this.viaDirections.pop();
      this.lastViaCursor = null;
    } else if (this.forkFirst) {
      this.forkFirst = null;
    } else {
      return false;
    }
    this.host.newStroke();
    this.markDirty();
    return true;
  }

  /** 右键、Esc：先撤回中间点，没有了就放弃起点。处理了返回 true。 */
  cancel(): boolean {
    if (this.back()) return true;
    if (this.active) {
      this.reset();
      return true;
    }
    return false;
  }

  // ---------- 每帧 ----------

  /** 每帧调用：刷新悬停、规划和预览；返回是否认领指针（false 时 RoadTool 按普通路处理）。 */
  update(pointer: PointerState | null, start: PlacedPoint | null): boolean {
    if (!this.ctx) return false;
    const moved = pointer?.x !== this.pointer?.x || pointer?.y !== this.pointer?.y || pointer?.alt !== this.pointer?.alt;
    this.pointer = pointer;
    if (start !== this.start) {
      this.start = start;
      // 起点换了（修完、取消或撤销）：draft 的中间点属于原来的起点
      if (!this.active) {
        this.strokes = [];
        this.viaDirections = [];
        this.lastViaCursor = null;
      }
      this.markDirty();
    }
    if (moved) this.markDirty();
    if (this.editor.revision !== this.lastRevision) {
      this.lastRevision = this.editor.revision;
      this.validateSite();
      this.markDirty();
    }
    if (this.inputDirty) {
      this.inputDirty = false;
      this.refreshHover();
      this.planDirty = true;
      if (this.mode === 'none') {
        if (this.wasClaiming) this.clearVisuals();
        this.wasClaiming = false;
        return false;
      }
      this.wasClaiming = true;
      this.refreshMarkers();
    }
    if (this.mode === 'none') return false;
    if (this.planDirty) {
      const now = performance.now();
      const interval = this.lastPlanMs > SLOW_PLAN_MS ? this.slowPlanIntervalMs : 0;
      if (now - this.lastPlanAt >= interval) {
        this.planDirty = false;
        this.lastPlanAt = now;
        this.runPlan();
        this.refreshReading();
        this.refreshLabel();
      }
    }
    return true;
  }

  // ---------- 悬停 ----------

  private snapRadius(): number {
    return Math.min(30, Math.max(3, this.editor.camera.distance * 0.02));
  }

  private cs(): string {
    return this.host.inputs().crossSectionId;
  }

  /** 交给匝道规划的设计速度：没选时不给，规划按横断面预设。 */
  private speedField(): { designSpeedKmh?: number } {
    const v = this.host.inputs().designSpeedKmh;
    return v !== null ? { designSpeedKmh: v } : {};
  }

  /** 规范对照用的设计速度：选了就用选的，否则是横断面预设（与 planRamp、planRampFork 相同）。 */
  private designSpeed(cs: CrossSection): number {
    return this.host.inputs().designSpeedKmh ?? cs.speedLimitKmh;
  }

  private rampSection(id: string) {
    return this.editor.network.getCrossSection(id) ?? BUILTIN_CROSS_SECTIONS.find((c) => c.id === id);
  }

  /** 选的匝道横断面是 2 车道：出入口车道数可选。 */
  isDoubleRamp(crossSectionId = this.cs()): boolean {
    const cs = this.rampSection(crossSectionId);
    return cs !== undefined && cs.roadClass === 'ramp' && laneInfos(cs).filter((l) => isMotorUse(l.use)).length === 2;
  }

  private refreshHover(): void {
    const p = this.pointer;
    const ctx = this.ctx;
    this.hoverSite = null;
    this.hoverFork = null;
    this.hoverAligned = false;
    this.hoverFar = null;
    this.hoverCursor = null;
    this.hoverOver = null;
    this.mode = 'none';
    if (!p || !ctx) return;
    const inputs = this.host.inputs();
    const net = this.editor.network;
    if (this.fork) {
      this.mode = 'fork';
      this.refreshFar(p);
      return;
    }
    if (this.site) {
      const picked = this.pickSite(p.x, p.y);
      const b = picked?.site ?? null;
      // 同一路段同侧的两点是集散车道（M5-P152）：选集散车道横断面、两点都在右侧时修集散车道，否则按出口画
      const collector = b !== null && this.isCollector(b);
      if (b && (b.segmentId !== this.site.segmentId || collector) && (picked!.direct || !this.passesOver(b, p))) {
        const aligned = b.rightSide && !p.alt && !collector ? alignRampSiteToOpposite(net, b, this.snapRadius()) : null;
        this.hoverSite = aligned?.site ?? b;
        this.hoverAligned = aligned !== null;
        this.mode = 'connect';
        return;
      }
      this.mode = 'exit';
      this.refreshFar(p);
      return;
    }
    // 没有选起点：先看有没有断头（修分岔），再看主线
    const c = ctx.pickAboveGround(p.x, p.y, inputs.height);
    this.hoverFork = this.start
      ? null
      : this.pickFork(p.x, p.y) ?? (c ? findRampForkSite(net, c, this.snapRadius(), 'exit') ?? findRampForkSite(net, c, this.snapRadius(), 'entry') : null);
    if (this.hoverFork) {
      this.mode = 'site';
      return;
    }
    const picked = this.pickSite(p.x, p.y);
    const site = picked?.site ?? null;
    if (this.start) {
      // 起点已经放下：主线上的点是入口的终点（左侧是左侧入口），别处放中间点或修不接主线的匝道类路
      if (site && (picked!.direct || !this.passesOver(site, p))) {
        const aligned = site.rightSide && !p.alt ? alignRampSiteToOpposite(net, site, this.snapRadius()) : null;
        this.hoverSite = aligned?.site ?? site;
        this.hoverAligned = aligned !== null;
        this.mode = 'entry';
        return;
      }
      this.mode = 'draft';
      this.refreshFar(p);
      return;
    }
    if (!site) return;
    const aligned = site.rightSide && !p.alt ? alignRampSiteToOpposite(net, site, this.snapRadius()) : null;
    this.hoverSite = aligned?.site ?? site;
    this.hoverAligned = aligned !== null;
    this.mode = 'site';
  }

  /**
   * 光标没有直接落在主线的画面上、而是按绘制高度吸到主线的平面位置时：与主线（笔处的离地高度）高差不小于 MIN_CLEARANCE，
   * 这一点是跨线或下穿的中间点，不是分合流点；记下高差给标签用。光标直接落在主线上（`direct`）一律接主线，不走这里。
   */
  private passesOver(site: RampSite, p: PointerState): boolean {
    const height = this.host.inputs().height;
    const c = this.ctx!.pickAboveGround(p.x, p.y, height);
    if (!c) return false;
    const dz = this.editor.network.ground.heightAt(c.x, c.y) + height - site.elevation;
    if (Math.abs(dz) < MIN_CLEARANCE) return false;
    this.hoverOver = { site, dz };
    return true;
  }

  /** exit、fork、draft 模式：吸附后的远端。 */
  private refreshFar(p: PointerState): void {
    const ctx = this.ctx!;
    const inputs = this.host.inputs();
    const net = this.editor.network;
    const base = this.chainStart();
    if (!base) return;
    // 修分岔的第一条分支：还没有中间点时按光标在主干的哪一侧定这条分支画在哪侧
    const fork = this.fork;
    if (fork && !this.forkFirst && this.strokes.length === 0) {
      const g = ctx.pickGround(p.x, p.y, fork.elevation);
      if (g) this.forkSide = forkSideOf(fork, g);
    }
    const cursor = ctx.pickAboveGround(p.x, p.y, inputs.height);
    if (!cursor) return;
    this.hoverCursor = cursor;
    const z = net.ground.heightAt(cursor.x, cursor.y) + inputs.height;
    const far = computeSnap(net, {
      cursor,
      elevation: z,
      radius: this.snapRadius(),
      role: 'end',
      crossSectionId: fork ? SINGLE_LANE_RAMP : inputs.crossSectionId,
      start: { position: base.position, elevation: base.elevation, target: { kind: 'point', position: base.position } },
      control: null,
      previousDirection: base.direction,
      settings: inputs.snap,
      free: p.alt,
    });
    // 匝道远端不按变宽点对齐（planRamp 只接节点本身）：吸到路端的对齐点时就是那个节点
    const node = far.align && far.target.kind === 'node' ? net.getNode(far.target.nodeId) : null;
    this.hoverFar = node ? { ...far, position: node.position, notes: [], align: undefined } : far;
  }

  /**
   * 光标下的主线位置。主线可能是高架：先用画面拾取到的路段的高程求光标处的点（`direct`：光标就在这条路上，接它，用它的高程），
   * 拾取不到再按绘制高度求（`direct` 为 false）。
   */
  private pickSite(x: number, y: number): { readonly site: RampSite; readonly direct: boolean } | null {
    const ctx = this.ctx!;
    const net = this.editor.network;
    const r = this.snapRadius();
    const pick = this.editor.pickRoad(x, y);
    if (pick?.kind === 'segment') {
      const seg = net.getSegment(pick.id);
      if (seg) {
        const z0 = (net.getNode(seg.start)!.elevation + net.getNode(seg.end)!.elevation) / 2;
        const p0 = ctx.pickGround(x, y, z0);
        const first = p0 ? findRampSite(net, p0, r) : null;
        if (first) {
          const p1 = ctx.pickGround(x, y, first.elevation);
          const site = (p1 && findRampSite(net, p1, r)) ?? first;
          if (site.segmentId === pick.id) return { site, direct: true };
        }
      }
    }
    const c = ctx.pickAboveGround(x, y, this.host.inputs().height);
    const site = c ? findRampSite(net, c, r) : null;
    return site ? { site, direct: false } : null;
  }

  /** 光标下画面拾取到的路段端点里能修分岔的断头。 */
  private pickFork(x: number, y: number): RampForkSite | null {
    const net = this.editor.network;
    const pick = this.editor.pickRoad(x, y);
    if (pick?.kind !== 'segment') return null;
    const seg = net.getSegment(pick.id);
    if (!seg) return null;
    const z = (net.getNode(seg.start)!.elevation + net.getNode(seg.end)!.elevation) / 2;
    const c = this.ctx!.pickGround(x, y, z);
    if (!c) return null;
    return findRampForkSite(net, c, this.snapRadius(), 'exit') ?? findRampForkSite(net, c, this.snapRadius(), 'entry');
  }

  /** 撤销、重做等修改之后，分合流点所在的路段可能被切分或删掉：按原位置重新找主线，找不到就回到选点。 */
  private validateSite(): void {
    if (this.fork) {
      const again = findRampForkSite(this.editor.network, this.fork.position, 0.5, this.fork.kind);
      if (!again || again.nodeId !== this.fork.nodeId) this.reset();
      else this.fork = again;
      return;
    }
    const s = this.site;
    if (!s) return;
    const again = findRampSite(this.editor.network, s.position, 0.5);
    if (!again || distance(again.position, s.position) > 0.5) {
      this.reset();
      return;
    }
    this.site = { ...again, rightSide: s.rightSide };
  }

  // ---------- 线形 ----------

  /** 匝道第一笔的起点和绘制方向（与规划一致）；draft 模式是 RoadTool 放下的起点。 */
  private drawStart(): DrawPoint | null {
    const net = this.editor.network;
    if (this.fork) return forkDrawStart(net, this.fork, this.forkFirst ? (this.forkFirst.side === 'left' ? 'right' : 'left') : this.forkSide);
    const inputs = this.host.inputs();
    if (this.site) return rampDrawStart(net, this.drawSite(this.site, 'exit'), 'exit', inputs.crossSectionId, inputs.junctionLanes);
    return this.draftStart();
  }

  /** RoadTool 放下的起点：路端从节点出发、沿路的方向续画；空地、路口、路身上没有方向。 */
  private draftStart(): DrawPoint | null {
    const s = this.start;
    if (!s) return null;
    const node = s.target.kind === 'node' ? this.editor.network.getNode(s.target.nodeId) : null;
    const into = this.endDirectionAt(s.target);
    return { position: node?.position ?? s.position, direction: into ? scale(into, -1) : null, elevation: node?.elevation ?? s.elevation };
  }

  /**
   * 线形从哪里画：分合流节点实际落在的位置（吸到接缝或附近节点上时与选的点不同，planRamp 也从那里接匝道）。
   * 请求里仍用选的点（segmentId、s），规划按同样的规则吸附。
   */
  private drawSite(site: RampSite, kind: RampKind): RampSite {
    const key = this.siteKey(site, kind);
    const hit = this.siteAt.get(key);
    if (hit) return hit;
    return this.rememberSite(key, site, this.checkSite(site, kind));
  }

  private siteKey(site: RampSite, kind: RampKind): string {
    const inputs = this.host.inputs();
    return `${this.editor.revision}|${site.segmentId}|${site.s}|${kind}|${inputs.crossSectionId}|${inputs.junctionLanes}`;
  }

  private rememberSite(key: string, site: RampSite, check: RampSiteCheck): RampSite {
    const at = check.at ? { ...site, position: check.at.position, tangent: check.at.tangent, elevation: check.at.elevation } : site;
    if (this.siteAt.size > 16) this.siteAt.clear();
    this.siteAt.set(key, at);
    return at;
  }

  /** 正在画的这一笔的起点和方向：上一个中间点（还没有时是匝道起点）。 */
  private chainStart(): DrawPoint | null {
    const n = this.strokes.length;
    if (n > 0) {
      const end = this.strokes[n - 1]!.end!;
      return { position: end.position, direction: this.viaDirections[n - 1]!, elevation: end.elevation };
    }
    return this.drawStart();
  }

  /** 匝道最小半径（规范一般值、极限值）和能修的最小半径，横断面取选的匝道（分岔取单车道分支）。 */
  private radii(): { min: number; limit: number; floor: number } {
    const cs = this.rampSection(this.fork ? SINGLE_LANE_RAMP : this.cs())!;
    const spec = rampCurveRadius(this.designSpeed(cs), this.rampCode());
    return { min: spec.general, limit: spec.limit, floor: totalWidth(cs) / 2 + MIN_RADIUS_MARGIN };
  }

  /**
   * 求线形和预览用哪本规范：按分合流处的主线（或分岔的主干）和光标处吸附到的道路判定（rampCode.ts）。
   * 与规划的判定（主线加远端）一致，规划结果的标签用 RampShape.code。
   */
  private rampCode() {
    return rampCodeOf(this.editor.network, this.attachedSegments());
  }

  /** 匝道接的路段：分岔的主干、分合流处的主线、光标处吸附到的道路。 */
  private attachedSegments() {
    const net = this.editor.network;
    const ids = [this.fork?.trunkId, this.site?.segmentId, this.hoverSite?.segmentId].filter((x) => x !== undefined);
    if (this.start) ids.push(...targetSegments(net, this.start.target));
    if (this.hoverFar) ids.push(...targetSegments(net, this.hoverFar.target));
    return ids;
  }

  /** 绕行候选要避开的已有匝道和匝道所接主线链（两端附近除外，见 bypassObstacles），按绕行半径 radius 定查找范围。 */
  private bypassAvoid(from: DrawPoint, end: Vec2, endElevation: number, radius: number): TangentAvoid[] {
    const cs = this.rampSection(this.fork ? SINGLE_LANE_RAMP : this.cs())!;
    return bypassObstacles(this.editor.network, {
      start: from.position,
      end,
      startElevation: from.elevation,
      endElevation,
      width: totalWidth(cs),
      attached: this.attachedSegments(),
      radius,
    });
  }

  /** 路端（只连一条路段的节点）进入这条路的方向：线形在这里的终向。 */
  private endDirectionAt(target: SnapResult['target']): Vec2 | undefined {
    if (target.kind !== 'node') return undefined;
    const net = this.editor.network;
    const node = net.getNode(target.nodeId);
    if (!node || node.segments.length !== 1) return undefined;
    return outgoingTangent(net, node.segments[0]!, node.id);
  }

  private candidatesFor(from: DrawPoint, end: Vec2, endDirection: Vec2 | undefined, avoid: TangentAvoid[] | null, radius: number | null): TangentCandidate[] {
    const r = this.radii();
    return tangentCandidates({
      start: from.position,
      ...(from.direction ? { startDirection: from.direction } : {}),
      end,
      ...(endDirection ? { endDirection } : {}),
      minRadius: r.min,
      floorRadius: r.floor,
      ...(radius !== null ? { radius } : {}),
      minPieceLength: MIN_SEGMENT_LENGTH,
      ...(avoid ? { avoid } : {}),
    });
  }

  /** endElevation 是终点高程，只用来判断哪些已有匝道挡着绕行候选（能上跨、下穿的不算）。 */
  private solvePath(from: DrawPoint, end: Vec2, endDirection: Vec2 | undefined, endElevation = from.elevation): Solve {
    const inputs = this.host.inputs();
    const r = this.radii();
    const avoid = endDirection && from.direction ? this.bypassAvoid(from, end, endElevation, inputs.lockedRadius ?? r.min) : null;
    const list = this.candidatesFor(from, end, endDirection, avoid, inputs.lockedRadius);
    const pick = pickTangentCandidate(list);
    if (!pick) {
      const error =
        inputs.lockedRadius !== null
          ? `锁定半径 ${inputs.lockedRadius.toFixed(0)} m 放不下（R 取消锁定）`
          : endDirection
            ? '两端太近或方向相背，接不上（Tab 换线形）'
            : '终点在起点方向的侧后方，圆弧半径太小（换个位置）';
      return { ok: false, error };
    }
    const ordered = [pick, ...list.filter((c) => c !== pick)];
    const limits = inputs.lockedRadius === null ? this.limitCandidates(from, end, endDirection, endElevation, r) : [];
    const all = [...ordered, ...limits];
    const index = inputs.candidateIndex % all.length;
    return { ok: true, cand: all[index]!, limit: index >= ordered.length, index, count: all.length };
  }

  /**
   * 极限值候选（M5-P191）：圆弧半径锁定为规范极限值，给受限场合用，排在全部候选之后，默认候选和其余顺序不变。
   * 最多两个：普通候选里按默认规则挑一个，有绕行时再加一个按极限值半径绕行的。
   * 极限值不小于一般值（CJJ 152 低速档两者相同）或放不下时没有；锁定半径时也没有，锁定值已由玩家给定。
   */
  private limitCandidates(from: DrawPoint, end: Vec2, endDirection: Vec2 | undefined, endElevation: number, r: { min: number; limit: number; floor: number }): TangentCandidate[] {
    const R = Math.max(r.limit, r.floor);
    if (R >= r.min) return [];
    const avoid = endDirection && from.direction ? this.bypassAvoid(from, end, endElevation, R) : null;
    const list = this.candidatesFor(from, end, endDirection, avoid, R);
    const pick = pickTangentCandidate(list);
    const bypass = list.find((c) => c.shape === 'bypass');
    return [...(pick && pick.shape !== 'bypass' ? [pick] : []), ...(bypass ? [bypass] : [])];
  }

  /** 按坡度建造：远端是空地时，高程 = 起点高程 + 坡度 × 线形长度。 */
  private farElevation(far: SnapResult, from: DrawPoint, length: number): number {
    const g = this.host.inputs().gradePercent;
    return g !== null && far.target.kind === 'point' ? from.elevation + (g / 100) * length : far.elevation;
  }

  private path(beziers: readonly CubicBezier[]): RampStroke {
    return { type: 'path', beziers };
  }

  // ---------- 确认 ----------

  /** 起点：点主线是出口（左侧是左侧出口），点断头是分岔。 */
  private pickStart(): void {
    if (this.hoverFork) {
      this.fork = this.hoverFork;
      this.forkFirst = null;
      this.strokes = [];
      this.viaDirections = [];
      this.siteCheck = null;
      this.clearLane();
      this.host.newStroke();
      this.markDirty();
      return;
    }
    const s = this.hoverSite;
    if (!s) return;
    // 选点阶段就能判断的错误：不进入下一步
    const check = this.checkSite(s, 'exit');
    if (check.errors.length > 0) {
      this.siteCheck = check;
      this.editor.notify(check.errors.join('；'), 'error');
      return;
    }
    this.site = s;
    this.strokes = [];
    this.viaDirections = [];
    this.siteCheck = null;
    this.clearLane();
    this.host.newStroke();
    this.markDirty();
  }

  /** 在空地上放中间点：这一笔画不出来时提示，不放。 */
  private addVia(far: SnapResult): void {
    const from = this.chainStart();
    if (!from) return;
    const solved = this.solvePath(from, far.position, undefined);
    if (!solved.ok) {
      this.editor.notify(solved.error, 'error');
      return;
    }
    const z = this.farElevation(far, from, solved.cand.length);
    const strokes = [...this.strokes, { ...this.path(solved.cand.pieces), end: { position: far.position, elevation: z } }];
    // 先试画：整条放不下（半径太小等）时不放
    const check = this.pathPieces(strokes, { position: far.position, elevation: z }, 'exit');
    if (check && !check.ok) {
      this.editor.notify(check.error, 'error');
      return;
    }
    this.strokes = strokes;
    this.viaDirections = [...this.viaDirections, solved.cand.endDirection];
    this.lastViaCursor = this.hoverCursor;
    this.host.newStroke();
    this.markDirty();
  }

  private finishAtLastVia(): void {
    const last = this.strokes[this.strokes.length - 1]!.end!;
    const far: SnapResult = { kind: 'free', guides: [], notes: [], position: last.position, elevation: last.elevation, target: { kind: 'point', position: last.position } };
    if (this.fork) {
      this.confirmFork(far.target, far.elevation, this.strokes);
      return;
    }
    if (this.mode === 'draft') {
      this.confirmDraft(far.target, far.elevation, this.strokes);
      return;
    }
    this.confirmExit(far.target, far.elevation, this.strokes);
  }

  /** 画完一笔：远端是已有道路的端头、路段，或空地（Enter）。 */
  private confirmFar(far: SnapResult): void {
    const from = this.chainStart();
    if (!from) return;
    const solved = this.solvePath(from, far.position, this.endDirectionAt(far.target), far.elevation);
    if (!solved.ok) {
      this.editor.notify(solved.error, 'error');
      return;
    }
    const strokes = [...this.strokes, this.path(solved.cand.pieces)];
    const z = this.farElevation(far, from, solved.cand.length);
    if (this.fork) this.confirmFork(far.target, z, strokes);
    else if (this.mode === 'draft') this.confirmDraft(far.target, z, strokes);
    else this.confirmExit(far.target, z, strokes);
  }

  /**
   * draft 模式不接主线就完成：沿各笔修一条匝道类路，每笔一次 planAlongRoad（中间点的高程各自保留），合成一个变更集。
   * strokes 里除最后一笔外都带终点，最后一笔的终点是 far。
   */
  private planDraft(far: SnapTarget, farElevation: number, strokes: readonly RampStroke[]): DraftPlan {
    const from = this.draftStart();
    const s = this.start;
    if (!from || !s) return { ok: false, errors: ['没有起点'], warnings: [] };
    let current = toPlanBase(this.editor.network);
    let changeset: Changeset | null = null;
    let prev: SnapTarget = s.target;
    let z0 = from.elevation;
    const warnings: string[] = [];
    // 不接主线的匝道类路：选的设计速度写成路段限速
    const designSpeed = this.host.inputs().designSpeedKmh;
    const speed = designSpeed !== null ? { speedLimitKmh: designSpeed } : {};
    for (let k = 0; k < strokes.length; k++) {
      const st = strokes[k]!;
      const last = k === strokes.length - 1;
      const end: SnapTarget = last ? far : { kind: 'point', position: st.end!.position };
      const z1 = last ? farElevation : st.end!.elevation;
      const bz = st.beziers!;
      const hug = canHugTerrain(current.ground, [{ position: bz[0]!.p0, elevation: z0 }, { position: bz[bz.length - 1]!.p3, elevation: z1 }]);
      const res = planAlongRoad(current, { start: prev, end, path: bz, crossSectionId: this.cs(), startElevation: z0, endElevation: z1, ...speed, ...(hug ? { profile: 'terrain' as const } : {}) });
      warnings.push(...res.warnings);
      if (!res.ok) return { ok: false, errors: res.errors, warnings: [...new Set(warnings)] };
      changeset = changeset ? combineChangesets(changeset, res.changeset) : res.changeset;
      current = extendBase(current, res.changeset);
      prev = { kind: 'node', nodeId: res.endNodeId };
      z0 = z1;
    }
    return { ok: true, changeset: changeset!, warnings: [...new Set(warnings)], laneLinksReset: laneLinksResetBy(changeset!), controlReset: controlResetBy(changeset!) };
  }

  private confirmDraft(far: SnapTarget, farElevation: number, strokes: readonly RampStroke[]): void {
    const result = this.planDraft(far, farElevation, strokes);
    this.draftPlan = result;
    this.planDirty = false;
    if (!result.ok) {
      this.editor.notify(result.errors.join('；'), 'error');
      return;
    }
    this.editor.execute('修路', result.changeset);
    const reset = resetNotice(result as Parameters<typeof resetNotice>[0]);
    const notes = [...result.warnings, ...(reset ? [reset] : [])];
    if (notes.length > 0) this.editor.notify(`已修路：${notes.join('；')}`, result.warnings.length > 0 ? 'warn' : 'info');
    this.reset();
    this.host.done();
  }

  private exitRequest(far: SnapResult['target'], farElevation: number, strokes: readonly RampStroke[]): RampRequest {
    const inputs = this.host.inputs();
    const site = this.site!;
    return { kind: 'exit', segmentId: site.segmentId, s: site.s, far, farElevation, strokes, crossSectionId: inputs.crossSectionId, junctionLanes: inputs.junctionLanes, side: sideOf(site), ...this.speedField() };
  }

  private confirmExit(far: SnapResult['target'], farElevation: number, strokes: readonly RampStroke[]): void {
    const result = planRamp(this.editor.network, this.exitRequest(far, farElevation, strokes));
    this.plan = result;
    this.planDirty = false;
    this.commitRamp(result, '出口');
  }

  private commitRamp(result: RampPlanResult, name: string): void {
    if (!result.ok) {
      this.editor.notify(result.errors.join('；'), 'error');
      return;
    }
    this.editor.execute(`修${name}`, result.changeset);
    const notes = [...result.warnings];
    if (result.through) notes.unshift('已与相邻匝道的变速车道贯通成辅助车道');
    if (result.laneChange) notes.unshift(LANE_CHANGE_TEXT[result.laneChange]);
    const reset = resetNotice(result);
    if (reset) notes.push(reset);
    this.notifyBuilt(name, notes, result.warnings.length > 0);
    this.reset();
    this.host.done();
  }

  private notifyBuilt(name: string, notes: readonly string[], hasWarning: boolean): void {
    this.editor.notify(`已修${name}（Ctrl+Z 撤销）${notes.length > 0 ? `：${notes.join('；')}` : ''}`, hasWarning ? 'warn' : 'info');
  }

  private confirmEntry(): void {
    const req = this.entryRequest();
    if (!req || !req.ok) {
      if (req && !req.ok) this.editor.notify(req.error, 'error');
      return;
    }
    const result = planRamp(this.editor.network, req.request);
    this.plan = result;
    this.commitRamp(result, '入口');
  }

  /**
   * 入口的请求：主线上的合流点作为匝道起点（绘制顺序从合流点往远端），远端是 RoadTool 放下的起点。
   * 没有中间点时从合流点往远端求一笔；有中间点时按放的顺序从远端求到合流点（最后一笔两端相切），再整串倒过来。
   */
  private entryRequest(): { ok: true; request: RampRequest; pieces: CubicBezier[]; from: DrawPoint } | { ok: false; error: string } | null {
    const site = this.hoverSite;
    const start = this.start;
    if (!site || !start) return null;
    const inputs = this.host.inputs();
    const from = rampDrawStart(this.editor.network, this.drawSite(site, 'entry'), 'entry', inputs.crossSectionId, inputs.junctionLanes);
    if (!from) return null;
    const request = (strokes: RampStroke[]): RampRequest => ({
      kind: 'entry',
      segmentId: site.segmentId,
      s: site.s,
      far: start.target,
      farElevation: this.draftStart()!.elevation,
      strokes,
      crossSectionId: inputs.crossSectionId,
      junctionLanes: inputs.junctionLanes,
      ...this.speedField(),
      side: sideOf(site),
    });
    if (this.strokes.length === 0) {
      // 起点吸在对齐点上时位置不是节点位置，线形终点要落在远端节点上
      const solved = this.solvePath(from, this.draftStart()!.position, this.endDirectionAt(start.target), this.draftStart()!.elevation);
      this.solve = solved;
      if (!solved.ok) return { ok: false, error: solved.error };
      return { ok: true, pieces: [...solved.cand.pieces], from, request: request([this.path(solved.cand.pieces)]) };
    }
    const solved = this.solvePath(this.chainStart()!, from.position, scale(from.direction, -1), from.elevation);
    this.solve = solved;
    if (!solved.ok) return { ok: false, error: solved.error };
    const forward = [...this.strokes.map((st) => st.beziers!), solved.cand.pieces];
    const strokes = forward
      .map((bz, j): RampStroke => ({ type: 'path', beziers: [...bz].reverse().map(reverseBezier), ...(j > 0 ? { end: this.strokes[j - 1]!.end! } : {}) }))
      .reverse();
    return { ok: true, pieces: forward.flat(), from, request: request(strokes) };
  }

  private confirmFork(far: SnapResult['target'], farElevation: number, strokes: readonly RampStroke[]): void {
    const req = this.forkRequest(far, farElevation, strokes);
    if (!req) return;
    const result = planRampFork(this.editor.network, req);
    this.forkPlan = result;
    this.planDirty = false;
    if (!result.ok) {
      this.editor.notify(result.errors.join('；'), 'error');
      return;
    }
    if (!this.forkFirst) {
      this.forkFirst = req.branches[0]!;
      this.strokes = [];
      this.viaDirections = [];
      this.lastViaCursor = null;
      this.host.newStroke();
      this.markDirty();
      return;
    }
    const what = this.fork!.kind === 'exit' ? '匝道分岔' : '匝道汇合';
    this.editor.execute(`修${what}`, result.changeset);
    const reset = resetNotice(result);
    const notes = [...result.warnings, ...(reset ? [reset] : [])];
    this.notifyBuilt(what, notes, result.warnings.length > 0);
    this.reset();
    this.host.done();
  }

  private forkRequest(far: SnapResult['target'], farElevation: number, strokes: readonly RampStroke[]) {
    const fork = this.fork;
    if (!fork) return null;
    const side: ForkSide = this.forkFirst ? (this.forkFirst.side === 'left' ? 'right' : 'left') : this.forkSide;
    const branch: RampForkBranch = { side, far, farElevation, strokes };
    return { kind: fork.kind, nodeId: fork.nodeId, branches: this.forkFirst ? [this.forkFirst, branch] : [branch], ...this.speedField() };
  }

  // ---------- 连接匝道 ----------

  /**
   * 连接匝道：从分流点 A 到合流点 B 求一条两端相切的线形，在中间节点分成出口（A 到中间节点）和入口（B 到中间节点）两条，
   * 依次规划（入口在出口的变更集之上规划）、合并成一个变更集。数据与分两次修出口、入口相同，不新增存档字段。
   */
  private connectRequest(): { from: DrawPoint; end: DrawPoint & { direction: Vec2 }; endSite: RampSite } | null {
    const a = this.chainStart();
    const b = this.hoverSite;
    if (!a || !b) return null;
    const inputs = this.host.inputs();
    const end = rampDrawStart(this.editor.network, this.drawSite(b, 'entry'), 'entry', inputs.crossSectionId, inputs.junctionLanes);
    return end ? { from: a, end, endSite: b } : null;
  }

  /** 起点已选、终点落在 b：选的是集散车道横断面且两点都在主线右侧时修集散车道（planCollectorLane）。 */
  private isCollector(b: RampSite): boolean {
    return isCollectorSection(this.host.inputs().crossSectionId) && this.site !== null && this.site.rightSide && b.rightSide;
  }

  private planConnect(): ConnectPlan {
    const inputs = this.host.inputs();
    if (this.hoverSite && this.isCollector(this.hoverSite)) {
      this.solve = null;
      return planCollectorLane(this.editor.network, { exit: this.site!, entry: this.hoverSite, crossSectionId: inputs.crossSectionId, junctionLanes: inputs.junctionLanes });
    }
    const req = this.connectRequest();
    if (!req) return { ok: false, errors: ['找不到连接匝道的起点或终点'], warnings: [] };
    const solved = this.solvePath(req.from, req.end.position, scale(req.end.direction, -1), req.end.elevation);
    this.solve = solved;
    if (!solved.ok) return { ok: false, errors: [solved.error], warnings: [] };
    const site = this.site!;
    return planConnectRamp(this.editor.network, {
      exitSegmentId: site.segmentId,
      exitS: site.s,
      entryPosition: req.endSite.position,
      strokes: this.strokes,
      pieces: solved.cand.pieces,
      startElevation: req.from.elevation,
      endElevation: req.end.elevation,
      crossSectionId: inputs.crossSectionId,
      junctionLanes: inputs.junctionLanes,
      ...this.speedField(),
      exitSide: sideOf(site),
      entrySide: sideOf(req.endSite),
    });
  }

  private confirmConnect(): void {
    const result = this.planConnect();
    this.connectPlan = result;
    this.planDirty = false;
    if (!result.ok) {
      this.editor.notify(result.errors.join('；'), 'error');
      return;
    }
    const name = this.hoverSite && this.isCollector(this.hoverSite) ? '集散车道' : '连接匝道';
    this.editor.execute(`修${name}`, result.changeset);
    const notes = [...result.warnings];
    const reset = resetNotice({ laneLinksReset: [...result.first.laneLinksReset, ...result.second.laneLinksReset], controlReset: [...result.first.controlReset, ...result.second.controlReset] });
    if (reset) notes.push(reset);
    this.notifyBuilt(name, notes, result.warnings.length > 0);
    this.reset();
    this.host.done();
  }

  // ---------- 规划、预览 ----------

  private checkSite(s: RampSite, kind: RampKind): RampSiteCheck {
    const inputs = this.host.inputs();
    return checkRampSite(this.editor.network, { kind, segmentId: s.segmentId, s: s.s, crossSectionId: inputs.crossSectionId, junctionLanes: inputs.junctionLanes, side: sideOf(s) });
  }

  private clearLane(): void {
    this.laneFit.clear();
    this.laneShort.clear();
    this.laneBad.clear();
    this.rangeFit.clear();
    this.rangeShort.clear();
    this.rangeBad.clear();
  }

  private clearPreview(): void {
    this.preview.clear();
    this.clearRadiusSpans();
  }

  private clearRadiusSpans(): void {
    this.radiusSpans = [];
    this.radiusMeshes.general.clear();
    this.radiusMeshes.limit.clear();
  }

  private refreshReading(): void {
    const net = this.editor.network;
    if (this.interchanges?.revision !== this.editor.revision) {
      this.interchanges = { revision: this.editor.revision, list: findInterchanges(net, net.segmentIds()) };
    }
    const list = this.interchanges.list;
    const cs = this.planChangeset();
    let ic = cs ? interchangeWith(new OverlayView(net, cs), list, cs) : null;
    if (!ic) {
      const p = this.site?.position ?? this.fork?.position ?? this.start?.position ?? this.hoverSite?.position ?? this.hoverFork?.position;
      ic = p ? interchangeNear(list, p) : null;
    }
    this.reading = ic ? interchangeReading(ic) : null;
  }

  /** 本帧规划通过的变更集；规划失败或没有规划时 null。 */
  private planChangeset(): Changeset | null {
    switch (this.mode) {
      case 'exit':
      case 'entry':
        return this.plan?.ok ? this.plan.changeset : null;
      case 'draft':
        return this.draftPlan?.ok ? this.draftPlan.changeset : null;
      case 'connect':
        return this.connectPlan?.ok ? this.connectPlan.changeset : null;
      case 'fork':
        return this.forkPlan?.ok ? this.forkPlan.changeset : null;
      default:
        return null;
    }
  }

  /** 认领结束或退出：清掉所有预览、标记和标签。 */
  private clearVisuals(): void {
    this.preview.clear();
    this.clearLane();
    this.clearRadiusSpans();
    for (const m of Object.values(this.markers)) m.visible = false;
    for (const m of this.viaMarkers) m.visible = false;
    this.crossingList = [];
    this.clearance = null;
    this.plan = null;
    this.connectPlan = null;
    this.forkPlan = null;
    this.siteCheck = null;
    this.reading = null;
    this.editor.hideLabel();
  }

  private showRadiusSpans(spans: readonly RampRadiusSpan[]): void {
    this.radiusSpans = spans;
    const cs = this.rampSection(this.fork ? SINGLE_LANE_RAMP : this.cs());
    const half = (cs ? totalWidth(cs) : 8) / 2 + RADIUS_SPAN_MARGIN;
    const overlay = this.ctx?.overlay ?? null;
    for (const level of ['general', 'limit'] as const) {
      this.radiusMeshes[level].set(
        overlay,
        spans.filter((x) => x.level === level).map((x) => stripGeometry(ribbon(x.points, half))),
      );
    }
  }

  /** 在主线上画出附加车道（加速、减速车道连渐变段）的范围，放不下的部分标红；同时标出光标附近各处的档位。 */
  private runSiteCheck(s: RampSite, kind: RampKind): void {
    const t0 = performance.now();
    this.siteCheck = this.checkSite(s, kind);
    this.rememberSite(this.siteKey(s, kind), s, this.siteCheck);
    this.lastPlanMs = performance.now() - t0;
    const overlay = this.ctx?.overlay ?? null;
    const by = (strips: readonly RampLaneStrip[], level: RampLaneStrip['level']) => strips.filter((x) => x.level === level).map(stripGeometry);
    const { strips } = this.siteCheck;
    this.laneFit.set(overlay, by(strips, 'ok'));
    this.laneShort.set(overlay, by(strips, 'short'));
    this.laneBad.set(overlay, by(strips, 'blocked'));
    const inputs = this.host.inputs();
    const ranges = rampSiteRanges(this.editor.network, { kind, segmentId: s.segmentId, s: s.s, crossSectionId: inputs.crossSectionId, junctionLanes: inputs.junctionLanes, side: sideOf(s) }, SITE_RANGE_REACH, SITE_RANGE_STEP);
    this.rangeFit.set(overlay, by(ranges, 'ok'));
    this.rangeShort.set(overlay, by(ranges, 'short'));
    this.rangeBad.set(overlay, by(ranges, 'blocked'));
  }

  private setTone(tone: keyof typeof TONE_COLORS): void {
    this.previewMaterial.color.setHex(TONE_COLORS[tone]);
  }

  private runPlan(): void {
    // 本帧没量交叉点的模式（集散车道、规划失败等）不能留着上一帧的结果
    this.crossingList = [];
    this.clearance = null;
    switch (this.mode) {
      case 'none':
        return;
      case 'site':
        this.plan = null;
        this.clearPreview();
        if (this.hoverSite) this.runSiteCheck(this.hoverSite, 'exit');
        else {
          this.siteCheck = null;
          this.clearLane();
        }
        return;
      case 'entry':
        this.runEntryPlan();
        return;
      case 'connect':
        this.runConnectPlan();
        return;
      case 'fork':
        this.runForkPlan();
        return;
      case 'exit':
        this.runExitPlan();
        return;
      case 'draft':
        this.runDraftPlan();
        return;
    }
  }

  private runExitPlan(): void {
    this.clearLane();
    const ready = this.solveToCursor((failed) => {
      this.plan = failed;
      if (!failed) this.solve = null;
    });
    if (!ready) return;
    const { far, z, strokes } = ready;
    const t0 = performance.now();
    this.plan = planRamp(this.editor.network, this.exitRequest(far.target, z, strokes));
    this.lastPlanMs = performance.now() - t0;
    this.showRampPlan(this.plan, 'exit', strokes, far.position, z);
    this.computeCrossings(this.pathPieces(strokes, { position: far.position, elevation: z }, 'exit'));
  }

  /**
   * 三种规划（出口、中间点、分岔）共用的开头：取光标远端和起点，解线形，算远端高程和笔画。
   * 没有光标或起点时清空预览，线形解不出时把失败结果交给 setFailed，都返回 null。
   */
  private solveToCursor(setFailed: (failed: { ok: false; errors: string[]; warnings: [] } | null) => void): { far: SnapResult; z: number; strokes: RampStroke[] } | null {
    const far = this.hoverFar;
    const from = this.chainStart();
    if (!far || !from) {
      setFailed(null);
      this.clearPreview();
      return null;
    }
    const solved = this.solvePath(from, far.position, this.endDirectionAt(far.target), far.elevation);
    this.solve = solved;
    if (!solved.ok) {
      setFailed({ ok: false, errors: [solved.error], warnings: [] });
      this.setTone('error');
      this.clearPreview();
      return null;
    }
    const z = this.farElevation(far, from, solved.cand.length);
    return { far, z, strokes: [...this.strokes, this.path(solved.cand.pieces)] };
  }

  private runEntryPlan(): void {
    const site = this.hoverSite;
    const start = this.start;
    if (!site || !start) return;
    this.runSiteCheck(site, 'entry');
    const req = this.entryRequest();
    if (!req || !req.ok) {
      this.plan = req && !req.ok ? { ok: false, errors: [req.error], warnings: [] } : null;
      if (req && !req.ok) this.setTone('error');
      this.clearPreview();
      return;
    }
    const t0 = performance.now();
    this.plan = planRamp(this.editor.network, req.request);
    this.lastPlanMs = performance.now() - t0;
    const far = this.draftStart()!;
    this.showRampPlan(this.plan, 'entry', req.request.strokes!, far.position, far.elevation);
    this.computeCrossings(this.pathPieces(req.request.strokes!, far, 'entry'));
  }

  /** draft 模式：已放的中间点加上到光标这一笔，按不接主线的匝道类路规划和预览。 */
  private runDraftPlan(): void {
    this.plan = null;
    const ready = this.solveToCursor((failed) => (this.draftPlan = failed));
    if (!ready) return;
    const { far, z, strokes } = ready;
    const t0 = performance.now();
    const plan = this.planDraft(far.target, z, strokes);
    this.draftPlan = plan;
    this.lastPlanMs = performance.now() - t0;
    this.setTone(!plan.ok ? 'error' : plan.warnings.length > 0 ? 'warn' : 'ok');
    if (plan.ok) {
      this.showPreviewOf(plan.changeset);
      this.clearRadiusSpans();
    } else {
      this.showRough(strokes, far.position, z, 'exit');
    }
    this.computeCrossings(this.pathPieces(strokes, { position: far.position, elevation: z }, 'exit'));
  }

  private runConnectPlan(): void {
    const t0 = performance.now();
    const plan = this.planConnect();
    this.connectPlan = plan;
    const planMs = performance.now() - t0;
    const site = this.hoverSite;
    if (site) this.runSiteCheck(site, 'entry');
    this.lastPlanMs = planMs;
    this.plan = null;
    if (!plan.ok) {
      this.setTone('error');
      this.clearPreview();
      return;
    }
    this.setTone(plan.warnings.length > 0 ? 'warn' : 'ok');
    this.showPreviewOf(plan.changeset);
    this.showRadiusSpans([...plan.first.shape.radiusSpans, ...plan.second.shape.radiusSpans]);
    const req = this.connectRequest();
    const solved = this.solve;
    if (req && solved?.ok) this.computeCrossings(this.pathPieces([...this.strokes, this.path(solved.cand.pieces)], req.end, 'exit'));
  }

  private runForkPlan(): void {
    this.plan = null;
    const ready = this.solveToCursor((failed) => (this.forkPlan = failed));
    if (!ready) return;
    const { far, z, strokes } = ready;
    const req = this.forkRequest(far.target, z, strokes)!;
    const t0 = performance.now();
    const plan = planRampFork(this.editor.network, req);
    this.forkPlan = plan;
    this.lastPlanMs = performance.now() - t0;
    this.setTone(!plan.ok ? 'error' : plan.warnings.length > 0 ? 'warn' : 'ok');
    if (plan.ok) {
      this.showPreviewOf(plan.changeset);
      this.showRadiusSpans(plan.shapes.flatMap((sh) => sh.radiusSpans));
    } else {
      this.showRough(strokes, far.position, z, 'exit');
    }
  }

  private showPreviewOf(changeset: Changeset): void {
    const ground = this.editor.network.ground;
    const g = rampPreviewGeometry(this.editor.network, changeset);
    this.preview.set(this.ctx?.overlay ?? null, [...g.segments.map((s) => segmentOverlayGeometry(s, ground)), ...g.junctions.map((j) => junctionOverlayGeometry(j, ground))]);
  }

  /** 出口、入口的预览：规划通过时画规划结果；失败时画线形大致的形状（不含附加车道和三角区），让玩家看出问题在哪。 */
  private showRampPlan(plan: RampPlanResult, kind: RampKind, strokes: readonly RampStroke[], farPosition: Vec2, farElevation: number): void {
    this.setTone(!plan.ok ? 'error' : plan.warnings.length > 0 ? 'warn' : 'ok');
    if (plan.ok) {
      this.showPreviewOf(plan.changeset);
      this.showRadiusSpans(plan.shape.radiusSpans);
      return;
    }
    this.showRough(strokes, farPosition, farElevation, kind);
  }

  private showRough(strokes: readonly RampStroke[], farPosition: Vec2, farElevation: number, kind: RampKind): void {
    const net = this.editor.network;
    const cs = net.getCrossSection(this.fork ? SINGLE_LANE_RAMP : this.cs());
    const path = this.pathPieces(strokes, { position: farPosition, elevation: farElevation }, kind);
    if (!cs || !path?.ok) {
      this.clearPreview();
      return;
    }
    const ground = net.ground;
    const exit = kind === 'exit';
    try {
      const geoms: SegmentGeometry[] = path.pieces.map((p) =>
        computeRoadPreview({
          start: exit ? p.bezier.p0 : p.bezier.p3,
          end: exit ? p.bezier.p3 : p.bezier.p0,
          cubic: exit ? [p.bezier.p1, p.bezier.p2] : [p.bezier.p2, p.bezier.p1],
          crossSection: cs,
          startElevation: exit ? p.z0 : p.z1,
          endElevation: exit ? p.z1 : p.z0,
          ground,
        }),
      );
      this.preview.set(this.ctx?.overlay ?? null, geoms.map((g) => segmentOverlayGeometry(g, ground)));
    } catch {
      this.preview.clear();
    }
    const spec = rampCurveRadius(this.designSpeed(cs), this.rampCode());
    const hard = totalWidth(cs) / 2 + MIN_RADIUS_MARGIN;
    this.showRadiusSpans(rampRadiusSpans(path.pieces, { general: Math.max(spec.general, hard), limit: Math.max(spec.limit, hard) }));
  }

  /**
   * 各笔按绘制顺序的分段和两端高程（与 planRamp 相同的 rampPath）：入口从合流处画起，其余从 drawStart 画起。
   * 起点求不出时 null。
   */
  private pathPieces(strokes: readonly RampStroke[], far: RampPoint, kind: RampKind) {
    const net = this.editor.network;
    const inputs = this.host.inputs();
    const st = kind === 'entry' && this.hoverSite ? rampDrawStart(net, this.drawSite(this.hoverSite, 'entry'), 'entry', inputs.crossSectionId, inputs.junctionLanes) : this.drawStart();
    if (!st) return null;
    // 没有方向的起点（draft 从空地起画）各笔都是 path 笔，rampPath 不用这个方向
    const direction = st.direction ?? normalize(sub(far.position, st.position));
    return rampPath({ start: st.position, direction, elevation: st.elevation, strokes, far, farDirection: null, exit: kind === 'exit' });
  }

  /** 预览线形与已有道路的立体交叉（净空、高差标注）：逐笔量，每笔两端用这一笔自己的高程（中间点的高程各自保留）。 */
  private computeCrossings(path: ReturnType<RampPen['pathPieces']>): void {
    this.crossingList = [];
    this.clearance = null;
    if (!path?.ok) return;
    const byStroke = new Map<number, RampPathPiece[]>();
    for (const piece of path.pieces) {
      const list = byStroke.get(piece.stroke) ?? [];
      list.push(piece);
      byStroke.set(piece.stroke, list);
    }
    const crossings: RoadCrossing[] = [];
    for (const list of byStroke.values()) {
      const a = list[0]!;
      const b = list[list.length - 1]!;
      try {
        const m = measureRoad(this.editor.network, {
          start: { position: a.bezier.p0, elevation: a.z0, target: { kind: 'point', position: a.bezier.p0 } },
          end: { position: b.bezier.p3, elevation: b.z1, target: { kind: 'point', position: b.bezier.p3 } },
          control: null,
          previousDirection: null,
          path: list.map((x) => x.bezier),
        });
        crossings.push(...m.crossings);
        if (m.clearance !== null) this.clearance = this.clearance === null ? m.clearance : Math.min(this.clearance, m.clearance);
      } catch {
        // 量不出的一笔（太短等）不标
      }
    }
    this.crossingList = crossings;
  }

  private clearance: number | null = null;

  // ---------- 标记 ----------

  private placeMarker(m: Mesh, p: Vec2 | null, elevation: number): void {
    m.visible = p !== null;
    if (!p) return;
    toThreeXY(p, elevation + OVERLAY_LIFT, m.position);
    m.scale.setScalar(Math.min(12, Math.max(1, this.editor.camera.distance * 0.012)) * 1.6);
  }

  private attachPoint(site: RampSite): Vec2 {
    const net = this.editor.network;
    const cs = net.getCrossSection(net.getSegment(site.segmentId)?.crossSectionId ?? '');
    return addScaled(site.position, rightNormal(site.tangent), (cs ? totalWidth(cs) / 2 : 0) * (site.rightSide ? 1 : -1));
  }

  private refreshMarkers(): void {
    const fork = this.fork ?? (this.site ? null : this.hoverFork);
    const site = fork ? null : this.mode === 'entry' ? this.hoverSite : (this.site ?? this.hoverSite);
    const at = fork ? fork.position : site ? this.attachPoint(site) : null;
    this.placeMarker(this.markers.site, at, (fork ?? site)?.elevation ?? 0);
    const bad = site && this.mode === 'site' && (this.siteCheck?.errors.length ?? 0) > 0;
    this.markers.site.material = bad ? this.errorMarkerMaterial : this.markerMaterial;
    const end = this.mode === 'connect' ? this.hoverSite : null;
    this.placeMarker(this.markers.end, end ? this.attachPoint(end) : null, end?.elevation ?? 0);
    const far = this.hoverFar;
    this.placeMarker(this.markers.far, far && far.kind !== 'free' ? far.position : null, far?.elevation ?? 0);
    while (this.viaMarkers.length < this.strokes.length) {
      const m = new Mesh(layFlat(new CircleGeometry(0.45, 16)), this.markerMaterial);
      m.renderOrder = 10;
      this.ctx?.overlay.add(m);
      this.viaMarkers.push(m);
    }
    this.viaMarkers.forEach((m, i) => {
      const e = this.strokes[i]?.end;
      this.placeMarker(m, e?.position ?? null, e?.elevation ?? 0);
    });
  }

  // ---------- 标签 ----------

  /** 变速车道的名字：两条车道宽时带"双车道"。 */
  private laneName(kind: RampKind): string {
    const cs = this.editor.network.getCrossSection(this.cs());
    const double = this.host.inputs().junctionLanes === 'double' && cs !== undefined && laneInfos(cs).filter((l) => isMotorUse(l.use)).length === 2;
    if (double) return kind === 'exit' ? '双车道减速车道' : '双车道加速车道';
    return kind === 'exit' ? '减速车道渐变段' : '加速车道';
  }

  private refreshLabel(): void {
    const p = this.pointer;
    if (!p) {
      this.editor.hideLabel();
      return;
    }
    const net = this.editor.network;
    const lines: LabelLine[] = [];
    if (this.mode === 'site') {
      if (this.hoverFork) {
        lines.push({ text: `双车道匝道${this.hoverFork.kind === 'exit' ? '终点' : '起点'}的断头：修匝道${this.hoverFork.kind === 'exit' ? '分岔' : '汇合'}（两条单车道分支）` });
      } else {
        this.siteLines(lines, this.hoverSite, 'exit');
      }
    } else if (this.mode === 'fork') {
      this.forkLabel(lines);
    } else if (this.mode === 'connect') {
      this.connectLines(lines);
    } else if (this.mode === 'draft') {
      this.draftLines(lines);
    } else {
      const kind: RampKind = this.mode === 'entry' ? 'entry' : 'exit';
      const far = this.mode === 'entry' ? null : this.hoverFar;
      const cs = net.getCrossSection(this.cs());
      if (this.mode === 'entry') {
        lines.push({ text: `入口 · 匝道 ${cs?.name ?? ''}` });
        this.siteLines(lines, this.hoverSite, 'entry', true);
      } else {
        lines.push({ text: `出口 · 匝道 ${cs?.name ?? ''}${this.strokes.length > 0 ? ` · 第 ${this.strokes.length + 1} 笔` : ''}` });
        if (this.collectorStart() && this.strokes.length === 0) lines.push({ text: '集散车道：在同一条主线右侧下游点终点', tone: 'info' });
        if (far) {
          const attached = far.target.kind !== 'point';
          lines.push({ text: `${attached ? '终点' : '光标处'}离地 ${heightAboveGround(net, far.position, far.elevation).toFixed(1)} m${attached ? '（吸附）' : ''}` });
        }
        this.overLines(lines);
      }
      this.solveLines(lines);
      this.spanLines(lines);
      const plan = this.plan;
      if (plan?.ok) {
        const sh = plan.shape;
        lines.push({ text: `匝道长度 ${lengthText(sh.length)}` });
        if (sh.minRadius !== null) {
          lines.push({ text: `转角 ${angleText(sh.turnDeg)}` });
          lines.push(limitLine('最小半径', sh.minRadius, 'm', rampCurveRadius(sh.speedKmh, sh.code), RADIUS_TOLERANCE));
        } else {
          lines.push({ text: '最小半径 直线' });
        }
        lines.push(gradeLimitLine(sh.grade, rampMaxGrade(sh.speedKmh, kind, sh.code), kind));
        lines.push({ text: `出入口 ${sh.junctionLanes === 'double' ? '双车道' : '单车道'}变速车道` });
        lines.push({ text: `${this.laneName(kind)} ${plan.length.toFixed(0)} m` });
        if (plan.through) lines.push({ text: '与相邻匝道贯通成辅助车道', tone: 'info' });
        if (plan.laneChange) lines.push({ text: LANE_CHANGE_TEXT[plan.laneChange], tone: 'info' });
      }
      if (plan) {
        if (!plan.ok) for (const e of plan.errors) lines.push({ text: e, tone: 'error' });
        for (const w of plan.warnings) {
          // 半径、纵坡的对照已经在上面按档位上了色，不再重复贴同一句规划警告
          if (w.startsWith('最小半径 ') || w.startsWith('纵坡 ')) continue;
          lines.push({ text: w, tone: 'warn' });
        }
      }
    }
    if (this.clearance !== null && this.mode !== 'site') lines.push({ text: `净空 ${clearanceText(this.clearance)}` });
    lines.push(...this.host.inputs().extraLines);
    this.editor.showLabel(p.x, p.y, lines);
  }

  /** draft 模式：中间点笔数、远端离地高度、线形和不接主线时的规划结果。 */
  private draftLines(lines: LabelLine[]): void {
    const cs = this.editor.network.getCrossSection(this.cs());
    lines.push({ text: `匝道 ${cs?.name ?? ''}${this.strokes.length > 0 ? ` · 第 ${this.strokes.length + 1} 笔` : ''} · 点主线修入口` });
    const far = this.hoverFar;
    if (far) {
      const attached = far.target.kind !== 'point';
      lines.push({ text: `${attached ? '终点' : '光标处'}离地 ${heightAboveGround(this.editor.network, far.position, far.elevation).toFixed(1)} m${attached ? '（吸附）' : ''}` });
    }
    this.overLines(lines);
    this.solveLines(lines);
    const plan = this.draftPlan;
    if (!plan) return;
    if (!plan.ok) for (const e of plan.errors) lines.push({ text: e, tone: 'error' });
    for (const w of plan.warnings) lines.push({ text: w, tone: 'warn' });
  }

  /** 光标在主线上方或下方、高差够净空：说明这一点是中间点，以及怎样改成接主线。 */
  private overLines(lines: LabelLine[]): void {
    const o = this.hoverOver;
    if (!o) return;
    const cs = this.editor.network.getCrossSection(this.editor.network.getSegment(o.site.segmentId)?.crossSectionId ?? '');
    const where = o.dz > 0 ? '上方' : '下方';
    lines.push({ text: `中间点：在「${cs?.name ?? '主线'}」${where} ${Math.abs(o.dz).toFixed(1)} m（不小于净空 ${MIN_CLEARANCE} m）`, tone: 'info' });
    lines.push({ text: `要接这条主线，把光标直接点在它的路面上`, tone: 'info' });
  }

  /** 分合流点的校验、附加车道长度和主线车道数增减。 */
  private siteLines(lines: LabelLine[], s: RampSite | null, kind: RampKind, hasStart = false): void {
    const n = KIND_NAMES[kind];
    if (!s) {
      lines.push({ text: `移到单幅快速路上选${n.point}`, tone: 'info' });
      return;
    }
    lines.push({ text: `${n.point} · 离地 ${heightAboveGround(this.editor.network, s.position, s.elevation).toFixed(1)} m` });
    if (this.hoverAligned) lines.push({ text: '对齐对面匝道口', tone: 'info' });
    const check = this.siteCheck;
    if (check?.length != null) lines.push({ text: `${this.laneName(kind)} ${check.length.toFixed(0)} m` });
    if (check?.laneChange && !hasStart) lines.push({ text: LANE_CHANGE_TEXT[check.laneChange], tone: 'info' });
    for (const e of check?.errors ?? []) lines.push({ text: e, tone: 'error' });
    if (!hasStart) for (const w of check?.warnings ?? []) lines.push({ text: w, tone: 'warn' });
  }

  private solveLines(lines: LabelLine[]): void {
    const solved = this.solve;
    if (!solved?.ok) return;
    const c = solved.cand;
    const radius = Number.isFinite(c.radius) ? ` · 半径 ${c.radius.toFixed(0)} m` : '';
    const turn = c.turnAngle > 0 ? ` · 总转角 ${angleText((c.turnAngle * 180) / Math.PI)}` : '';
    const tab = solved.count > 1 ? ` · 线形 ${solved.index + 1}/${solved.count}（Tab 切换）` : '';
    const limit = solved.limit ? ' · 极限值' : '';
    lines.push({ text: `曲线 · ${TANGENT_SHAPE_NAMES[c.shape]}${limit}${radius}${turn}${tab}`, tone: solved.limit ? 'warn' : 'info' });
    if (this.host.inputs().gradePercent !== null) lines.push({ text: `按坡度建造 ${gradeText(this.host.inputs().gradePercent!)}（G 修改）`, tone: 'info' });
  }

  private spanLines(lines: LabelLine[]): void {
    const levels = new Set(this.radiusSpans.map((x) => x.level));
    if (levels.size > 0) {
      const parts = [...(levels.has('general') ? ['琥珀色：半径低于一般值'] : []), ...(levels.has('limit') ? ['红色：半径低于极限值'] : [])];
      lines.push({ text: `预览条带 ${parts.join(' · ')}`, tone: levels.has('limit') ? 'error' : 'warn' });
    }
  }

  private connectLines(lines: LabelLine[]): void {
    const plan = this.connectPlan;
    const collector = this.hoverSite !== null && this.isCollector(this.hoverSite);
    lines.push({ text: collector ? '集散车道 · 隔 2 m 分隔带沿主线，两端以出口、入口接主线' : '连接匝道 · 出口 + 入口，中间节点相接' });
    this.siteLines(lines, this.hoverSite, 'entry', true);
    this.solveLines(lines);
    this.spanLines(lines);
    if (!plan) return;
    if (plan.ok) {
      const shapes = [plan.first.shape, plan.second.shape];
      lines.push({ text: `${collector ? '集散车道' : '匝道'}长度 ${lengthText(shapes[0]!.length + shapes[1]!.length)}` });
      const radii = shapes.map((s) => s.minRadius).filter((x): x is number => x !== null);
      if (radii.length > 0) {
        lines.push({ text: `转角 ${angleText(shapes[0]!.turnDeg + shapes[1]!.turnDeg)}` });
        lines.push(limitLine('最小半径', Math.min(...radii), 'm', rampCurveRadius(shapes[0]!.speedKmh, shapes[0]!.code), RADIUS_TOLERANCE));
      } else {
        lines.push({ text: '最小半径 直线' });
      }
      lines.push({ text: `${this.laneName('exit')} ${plan.first.length.toFixed(0)} m · ${this.laneName('entry')} ${plan.second.length.toFixed(0)} m` });
    } else {
      for (const e of plan.errors) lines.push({ text: e, tone: 'error' });
    }
    for (const w of plan.warnings) {
      if (w.startsWith('最小半径 ') || w.startsWith('纵坡 ')) continue;
      lines.push({ text: w, tone: 'warn' });
    }
  }

  /** 修分岔时的浮动标签：第几条分支、在哪一侧、这条分支的线形和规划的错误、警告。 */
  private forkLabel(lines: LabelLine[]): void {
    const fork = this.fork!;
    const second = this.forkFirst !== null;
    const side = second ? (this.forkFirst!.side === 'left' ? 'right' : 'left') : this.forkSide;
    lines.push({ text: `匝道${fork.kind === 'exit' ? '分岔' : '汇合'} · 第 ${second ? 2 : 1} 条分支（${side === 'left' ? '左' : '右'}侧，单车道匝道）` });
    this.solveLines(lines);
    this.spanLines(lines);
    const plan = this.forkPlan;
    if (!plan) return;
    if (plan.ok) {
      const sh = plan.shapes[plan.shapes.length - 1]!;
      lines.push({ text: `分支长度 ${lengthText(sh.length)}` });
      if (sh.minRadius !== null) lines.push(limitLine('最小半径', sh.minRadius, 'm', rampCurveRadius(sh.speedKmh, sh.code), RADIUS_TOLERANCE));
      lines.push(gradeLimitLine(sh.grade, rampMaxGrade(sh.speedKmh, fork.kind, sh.code), fork.kind));
    } else {
      for (const e of plan.errors) lines.push({ text: e, tone: 'error' });
    }
    for (const w of plan.warnings) {
      if (w.startsWith('最小半径 ') || w.startsWith('纵坡 ')) continue;
      lines.push({ text: w, tone: 'warn' });
    }
  }
}

/** 附加车道范围条带的网格：inner、outer 两两连成三角形，略高出路面。 */
function stripGeometry(strip: Pick<RampLaneStrip, 'inner' | 'outer'>): BufferGeometry {
  const n = strip.inner.length;
  const pos = new Float32Array(n * 2 * 3);
  const v = new Vector3();
  for (let i = 0; i < n; i++) {
    for (const [k, p] of [
      [0, strip.inner[i]!],
      [1, strip.outer[i]!],
    ] as const) {
      toThree({ x: p.x, y: p.y, z: p.z + STRIP_LIFT }, v);
      pos.set([v.x, v.y, v.z], (i * 2 + k) * 3);
    }
  }
  const index: number[] = [];
  for (let i = 0; i + 1 < n; i++) {
    const a = i * 2;
    index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setIndex(index);
  g.computeBoundingSphere();
  return g;
}

/** 沿折线两侧各偏 half 的条带边线（每点的法向取前后两点连线的方向）。 */
function ribbon(points: readonly Vec3[], half: number): { inner: Vec3[]; outer: Vec3[] } {
  const inner: Vec3[] = [];
  const outer: Vec3[] = [];
  points.forEach((p, i) => {
    const a = points[Math.max(0, i - 1)]!;
    const b = points[Math.min(points.length - 1, i + 1)]!;
    const n = rightNormal(normalize(sub(b, a)));
    inner.push({ x: p.x - n.x * half, y: p.y - n.y * half, z: p.z });
    outer.push({ x: p.x + n.x * half, y: p.y + n.y * half, z: p.z });
  });
  return { inner, outer };
}

/** 分合流点在主线哪一侧：光标在中心线左边是左侧出入口。 */
function sideOf(site: RampSite): RampSide {
  return site.rightSide ? 'right' : 'left';
}
