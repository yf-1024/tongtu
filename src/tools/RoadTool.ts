import {
  BufferGeometry,
  CircleGeometry,
  Float32BufferAttribute,
  Group,
  Line,
  LineBasicMaterial,
  LineDashedMaterial,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  type Object3D,
  PlaneGeometry,
  RingGeometry,
  Vector3,
} from 'three';
import { type XrayDemand, type XrayDemandSource } from './xrayDemand';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { computeSegmentGeometry } from '../core/geometry/GeometryCache';
import { buildJunctionGeometry } from '../core/geometry/junction';
import type { JunctionGeometry } from '../core/geometry/types';
import { heightAboveGround } from '../core/ground';
import { type CubicBezier, bezierTangent, straightBezier } from '../core/math/bezier';
import { buildSampledCurve } from '../core/math/curve';
import type { Vec2 } from '../core/math/types';
import { add, distance, normalize, scale, signedAngle, sub } from '../core/math/vec';
import { TANGENT_SHAPE_NAMES, type TangentCandidate, pickTangentCandidate, tangentCandidates, vertexArc } from '../core/math/tangentPath';
import { isCombinedSectionId, parseCombinedSectionId, partOffsets } from '../core/network/combinedSection';
import { BUILTIN_CROSS_SECTIONS, isCollectorSection, totalWidth } from '../core/network/crossSections';
import {
  type ParallelGroup,
  type ParallelPlanResult,
  type ParallelRoadSpec,
  findParallelGroup,
  findParallelGroupNear,
  groupRoads,
  layoutParallel,
  parallelLines,
  planParallelRoads,
} from '../core/network/parallelRoad';
import type { Changeset } from '../core/commands/Changeset';
import { rampPreviewGeometry } from '../core/network/rampSite';
import { withMainCrossings } from '../core/network/mainCross';
import { CROSSING_MODE_NAMES, type CrossingMark, type CrossingMode, planCrossingRoad, withCrossingHintResult } from '../core/network/crossingRoad';
import { type AddRoadRequest, type PlanResult, alignedEndPoint, computeRoadPreview, findSnap, planAddRoad } from '../core/network/operations';
import { RADIUS_TOLERANCE, rampCurveRadius, urbanCurveLength, urbanCurveRadius, urbanMaxGrade } from '../core/network/alignment';
import { rampCodeOf, targetSegments } from '../core/network/rampCode';
import { toPlanBase } from '../core/network/planBase';
import type { JunctionLanes } from '../core/network/rampTypes';
import { GRADE_MAX, GRADE_WARN, MIN_CLEARANCE, MIN_HEIGHT_ABOVE_GROUND, STANDARD_CLEARANCE, MIN_RADIUS_MARGIN, MIN_SEGMENT_LENGTH } from '../core/network/rules';
import type { CrossSection, NodeId, SegmentId } from '../core/network/types';
import { OverlayView } from '../core/network/view';
import { buildProfile, chainFromSegments, profileOffGround } from '../core/network/longitudinalProfile';
import { canHugTerrain } from '../core/network/terrainSegment';
import { alongRoadPath, planAlongRoad } from '../core/snapping/alongRoad';
import { OFFSET_SNAP_REACH, type PathLine, locateOnLine, mergeShortPieces, parallelRefLine, pointAtLength, sliceLine } from '../core/snapping/offsetLine';
import { outgoingTangent } from '../core/snapping/roadWalk';
import {
  ALIGN_NOTES,
  alignHalfCellStart,
  computeSnap,
  extendFromRoadEnd,
  measureRoad,
  roadEndAlignPoints,
} from '../core/snapping/snap';
import type { AlongPoint, GuideLine, RoadCrossing, PlacedPoint, SnapResult, SnapRole, SnapSettings } from '../core/snapping/types';
import { THREE_UP, layFlat, toThreeXY } from '../render/coords';
import { junctionOverlayGeometry, segmentOverlayGeometry } from '../render/roads/overlayGeometry';
import { projectOntoRay } from './drawConstraints';
import type { EditorContext, HintText, LabelLine, StatusReading, WorldLabel } from './EditorContext';
import { GuideLineMaterial, type ScreenXY, curvedGuideWindow, guideWindow, isRayGuide } from './guideLine';
import { angleText, bearingText, clearanceText, gradeText, lengthText, limitLine, radiusText, turnText, widthText } from './format';
import { HEIGHT_KEYS, cancelKeys, resetNotice } from './hints';
import { BlockerRing } from './BlockerRing';
import { PreviewMeshes } from './PreviewMeshes';
import { RampPen } from './RampPen';
import type { Tool, ToolContext, ToolPointerEvent } from './Tool';

/** 形状：直线（任意方向，可折角），或曲线（自动子模式线形全自动，见 solveCurve；自由子模式手放控制点，见 solveFree）。 */
export type RoadMode = 'straight' | 'curve';

export interface RoadToolSettings {
  readonly crossSectionId: string;
  /** 平行开关：一笔同时修 2～4 条平行路，笔线是整组中心线。 */
  readonly parallel: boolean;
  /** 相邻平行路红线之间的间距（米），0 为贴合。 */
  readonly parallelGap: number;
  /** 整组从左到右的横断面，null 表示与主笔（crossSectionId）相同；长度就是条数（2～4）。 */
  readonly parallelSections: readonly (string | null)[];
  readonly mode: RoadMode;
  /**
   * 曲线模式的子模式：false 为自动（两端相切自动求），true 为自由（起点、控制点、终点，控制点是两条切线的交点）。
   * 切到直线、换横断面后保留；匝道笔、平行修路不用它（按自动）。
   */
  readonly curveFree: boolean;
  /** 匝道出入口车道数：选 2 车道匝道时 'double' 为两条车道宽的变速车道；1 车道匝道忽略。 */
  readonly junctionLanes: JunctionLanes;
  /** 匝道设计速度（km/h，RAMP_DESIGN_SPEEDS 之一）；null 表示按所选匝道横断面的预设限速。只对匝道类横断面生效。 */
  readonly rampSpeedKmh: number | null;
  /** 当前绘制的离地高度（米）：新放的点高程 = 该处地面 + 它。吸附到已有道路时用道路的高程。 */
  readonly height: number;
  /** 交叉方式：平交（默认）、下穿、上跨。下穿、上跨时这一笔与已有道路的平交点（或净空不足处）自动算纵断面做立体交叉。 */
  readonly crossing: CrossingMode;
  /** 纵断面方式：贴地（默认，两端在地面上时路面沿平顺后的地形起伏）或直线（两端高程连直线，跨谷的桥用它）。 */
  readonly profile: 'terrain' | 'straight';
}

/** 绘制离地高度的上限（米）。 */
export const MAX_DRAW_HEIGHT = 30;
/** 终点在不在起点那条偏移线上的判断误差（米）。 */
const ON_OFFSET_LINE = 0.05;
/** 上一次规划耗时超过此值（毫秒）时降频。 */
const SLOW_PLAN_MS = 30;
const SLOW_PLAN_INTERVAL_MS = 150;
/** 两次点击离得太近时不算放下控制点。 */
const MIN_PICK_DISTANCE = 1;
/** 修完一笔、终点节点被合掉时，在终点位置找合成后的路段（或一对端头）的半径（米）。 */
const CONTINUE_SNAP_RADIUS = 0.5;
/** 键入的锁定半径上限（米）。 */
const MAX_LOCK_RADIUS = 20000;

const IDLE_HINT: HintText = (d) =>
  `点击放下起点 · 1 直线 / 2 曲线 · ${HEIGHT_KEYS} · R 半径 · G 按坡度建造 · 按住 Alt 自由放置 · ${cancelKeys(d)} 退出`;
const CURVE_IDLE_HINT: HintText = (d) =>
  `曲线·自动：点击放下起点 · 1 直线 / 2 切到自由（手放控制点）· ${HEIGHT_KEYS} · R 半径 · G 按坡度建造 · ${cancelKeys(d)} 退出`;
const FREE_IDLE_HINT: HintText = (d) =>
  `曲线·自由：点击放下起点 · 1 直线 / 2 切回自动 · ${HEIGHT_KEYS} · R 半径 · G 按坡度建造 · ${cancelKeys(d)} 退出`;
const FREE_CONTROL_HINT: HintText = (d) =>
  `自由曲线：点击放下控制点（两条切线的交点）· 2 切回自动 · R 半径 · Shift 本笔折角 · ${cancelKeys(d)} 撤回起点`;
const FREE_END_HINT: HintText = (d) => `点击放下终点 · R 半径 · G 坡度 · ${cancelKeys(d)} 撤回控制点`;
const FREE_FALLBACK_HINT: HintText = (d) => `终点接路端：两端相切，按自动求 · Tab 切线形 · R 半径 · ${cancelKeys(d)} 撤回控制点`;
const FREE_RAMP_NOTE = '匝道的线形按两端相切自动求，没有自由曲线';
const CURVE_END_HINT: HintText = (d) =>
  `点击放下终点，按住拖出终点方向 · Tab 切线形 · R 半径 · G 坡度 · Shift 本笔折角 · ${cancelKeys(d)} 结束这条路`;
const END_HINT: HintText = (d) => `点击放下终点 · 按住 Alt 自由放置 · ${cancelKeys(d)} 取消`;
const CONTINUE_HINT: HintText = (d) => `继续点击延长 · ${cancelKeys(d)} 结束这条路`;
const RAMP_IDLE_HINT: HintText = (d) =>
  `匝道：点单幅快速路起点修出口（点左侧是左侧出口）；点空地起点、终点点快速路修入口；两点分别在两处主线上修连接匝道；点双车道匝道的断头修分岔 · ${HEIGHT_KEYS} · ${cancelKeys(d)} 退出`;
const COLLECTOR_IDLE_HINT: HintText = (d) =>
  `集散车道：在单幅快速路右侧先点起点（从这里分出），再在同一条主线右侧下游点终点（从这里汇回）· ${HEIGHT_KEYS} · ${cancelKeys(d)} 退出`;
const PARALLEL_IDLE_HINT: HintText = (d) =>
  `平行：点击放下整组中心线的起点，靠近一组平行路的路端时整组续画 · 1 直线 / 2 曲线 · ${HEIGHT_KEYS} · G 按坡度建造 · ${cancelKeys(d)} 退出`;

const TONE_COLORS = { ok: 0x3ccf6e, warn: 0xf0a830, error: 0xe04848, info: 0x5aa0f0 } as const;
/** 吸到单条引导线时的吸附点标记（琥珀色圆点，与路段的白色圆点区分）。 */
const GUIDE_MARKER_COLOR = 0xf0a830;
/** 引导虚线：浅暖白，屏幕宽度（CSS 像素）。 */
const GUIDE_COLOR = 0xfff3d6;
const GUIDE_WIDTH_PX = 2;
/** 虚线外的一圈柔边暗晕：很淡，只在浅色背景（路面标线、琥珀色警告虚影）上给虚线勾出边。 */
const GUIDE_HALO_COLOR = 0x0b0f14;
const GUIDE_HALO_WIDTH_PX = 9;
const GUIDE_HALO_OPACITY = 0.35;
/** 虚线的实、空长度（屏幕像素）。 */
const GUIDE_DASH_PX = 9;
const GUIDE_GAP_PX = 6;
/** 标记和引导线比路面略高，免得陷进路面里。 */
const OVERLAY_LIFT = 0.3;
/** 离地高度超过此值（米）才画高度提示线。 */
const HEIGHT_LINE_MIN = 0.5;

interface PointerState {
  readonly x: number;
  readonly y: number;
  readonly alt: boolean;
  readonly shift: boolean;
}

/** 曲线模式的求解结果：选中的候选（含全部候选里的序号、个数），或求不出的原因。 */
type CurveSolve = { readonly ok: true; readonly cand: TangentCandidate; readonly index: number; readonly count: number } | { readonly ok: false; readonly error: string };

/** 键入框：R 半径（米）或 G 坡度（%）共用。preset 是按 R 切到的规范档位名。 */
interface EntryState {
  readonly kind: 'grade' | 'radius';
  readonly text: string;
  readonly preset?: string;
}

/** 折角超过此值（度）时标签提示车辆在节点处减速。 */
const FOLD_WARN_DEG = 15;
/** 折角小于此值（度）时不写折角。 */
const FOLD_SHOW_DEG = 0.5;

/** 曲线模式终点按住拖动：终点固定在按下处，拖出的方向作为到达方向。 */
interface DragEnd {
  readonly hover: SnapResult;
  dir: Vec2 | null;
}

/** 两次建纵断面图的最短间隔（毫秒）。 */
const PROFILE_INTERVAL_MS = 100;

/** 修路工具：直线（起点、终点）或曲线（线形自动求解，或自由子模式手放控制点），连续绘制。所有点都经过吸附引擎。 */
export class RoadTool implements Tool, XrayDemandSource {
  readonly id = 'road';
  private settings: RoadToolSettings = {
    crossSectionId: 'collector-4',
    parallel: false,
    parallelGap: 0,
    parallelSections: [null, null],
    mode: 'straight',
    curveFree: false,
    junctionLanes: 'double',
    rampSpeedKmh: null,
    height: 0,
    crossing: 'level',
    profile: 'terrain',
  };
  private ctx: ToolContext | null = null;

  private start: PlacedPoint | null = null;
  /**
   * 吸附、测量和修路实际使用的起点：起点在断头附近的路面上、新路沿路往外时换成断头节点，否则就是 start。
   * 随光标每次重新计算、不写回 start，光标转回别的方向时恢复原来的起点。
   */
  private actualStart: PlacedPoint | null = null;
  /** 起点吸在空地格点上：半格宽的单幅路方向定下来后起点可能横向挪半格（alignHalfCellStart）。 */
  private startOnGrid = false;
  /** 起点在已有道路中心线正上方（或正下方）时，那条路段上的点。 */
  private startAlong: AlongPoint | null = null;
  /**
   * 新路沿已有曲线走时的曲线（依次相接）：起点、终点都在同一条已有道路正上方，或都吸在同一条平行线、偏移线上；
   * 否则为 null。随光标每次重新计算。
   */
  private alongPath: CubicBezier[] | null = null;
  /** 起点所在偏移线的缓存：键是路网版本、路段和偏移量。 */
  private refLineCache: { key: string; line: PathLine | null } | null = null;
  /** 曲线模式（单幅）随光标每次重新求的线形；折角（Shift）、两端都没有方向（第一笔）或还没到放终点时为 null。 */
  private curve: CurveSolve | null = null;
  /** Tab 切换的候选序号（0 是默认候选）。 */
  private candidateIndex = 0;
  /** R 锁定的圆弧半径（米）；null 为自动。 */
  private lockedRadius: number | null = null;
  private dragEnd: DragEnd | null = null;
  /** 自由子模式已放下的控制点（两条切线的交点）；还没放、或不在自由子模式时为 null。 */
  private control: Vec2 | null = null;
  /** 控制点放下时的高程：预览的菱形和虚线顶点不随终点光标的高度跳。 */
  private controlElevation = 0;
  /** 自由子模式的终点吸在路端上，这一笔按自动求（状态栏换提示）。 */
  private freeFallback = false;
  /** 自由子模式下终点本可沿已有路或偏移线走、但按自由曲线修：标签提示。 */
  private alongSkipped = false;
  /** 上一段的终点切向，给吸附引擎做角度参考、给测量算转角。 */
  private prevDir: Vec2 | null = null;
  private pointer: PointerState | null = null;
  private hover: SnapResult | null = null;
  /** 平行：起点是一组平行路的路端时为这一组，笔线从整组中心沿 direction 出发。 */
  private startGroup: ParallelGroup | null = null;

  private inputDirty = true;
  private planDirty = true;
  private lastRevision = -1;
  private profileAt = -Infinity;
  private profileStale = false;
  private lastPlanAt = 0;
  private lastPlanMs = 0;
  /** 上一次规划慢时，两次规划之间至少隔这么久（毫秒）；测试里设为 0，让每次移动都重新规划。 */
  slowPlanIntervalMs = SLOW_PLAN_INTERVAL_MS;
  /** 修完一条路后调用（交给调整工具显示手柄）。 */
  onBuilt?: (segmentId: number) => void;
  private plan: PlanResult | ParallelPlanResult | null = null;
  /** 新路接在宽度不同的路端上、规划通过时，变宽点两侧路段的渐变段长度（米），给浮动标签用。 */
  private taperLengths: number[] = [];

  private readonly previewMaterial = new MeshBasicMaterial({
    color: TONE_COLORS.ok,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -8,
  });
  private readonly preview = new PreviewMeshes(this.previewMaterial);
  private previewUnderground = false;
  private readonly blockerRing = new BlockerRing();
  private readonly markerMaterial = new MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true });
  /** 吸附标记：节点为圆环，路段为圆点，格点为小十字，引导线交点为菱形，单条引导线和角度锁定为琥珀色圆点。 */
  private readonly markers: Readonly<Record<MarkerName, Object3D>>;
  private readonly heightLine: Line;
  /** 所有引导线共用的几何：从原点到 (1, 0, 0) 的单位线段，每条线靠物体的位置、旋转和缩放摆到位。 */
  private readonly guideGeometry = new LineGeometry();
  private readonly guideLines: GuideLineObject[] = [];
  /** 宽度不同的路端的三个吸附点（中心、左右红线），光标吸在其中一个上时都显示出来。 */
  private readonly alignDots: Mesh[];
  private readonly ramp: RampPen;
  /** 自由子模式的切线预览：起点 → 控制点 → 终点的细虚线，和控制点处的菱形。 */
  private readonly tangentLine: Line;
  private readonly controlMarker: Mesh;

  constructor(
    private readonly editor: EditorContext,
    private readonly onSettingsChange: (s: RoadToolSettings) => void,
    /** 吸附开关归界面所有（玩家偏好），每次查询时读取。 */
    private readonly getSnapSettings: () => SnapSettings,
  ) {
    const flat = layFlat;
    const ring = new Mesh(flat(new RingGeometry(0.7, 1, 24)), this.markerMaterial);
    const dot = new Mesh(flat(new CircleGeometry(0.45, 16)), this.markerMaterial);
    // 4 段的圆就是菱形
    const diamond = new Mesh(flat(new CircleGeometry(0.9, 4)), this.markerMaterial);
    const cross = new Group();
    cross.add(
      new Mesh(flat(new PlaneGeometry(1.4, 0.18)), this.markerMaterial),
      new Mesh(flat(new PlaneGeometry(0.18, 1.4)), this.markerMaterial),
    );
    const guideMarkerMaterial = new MeshBasicMaterial({ color: GUIDE_MARKER_COLOR, depthTest: false, transparent: true });
    const guideDot = new Mesh(flat(new CircleGeometry(0.4, 16)), guideMarkerMaterial);
    this.markers = { ring, dot, cross, diamond, guideDot };
    const alignDotGeometry = flat(new CircleGeometry(0.3, 12));
    this.alignDots = [0, 1, 2].map(() => {
      const m = new Mesh(alignDotGeometry, this.markerMaterial);
      m.renderOrder = 10;
      m.visible = false;
      return m;
    });
    for (const m of Object.values(this.markers)) {
      m.renderOrder = 10;
      m.traverse((o) => (o.renderOrder = 10));
    }
    const lineGeom = new BufferGeometry();
    lineGeom.setAttribute('position', new Float32BufferAttribute([0, 0, 0, THREE_UP.x, THREE_UP.y, THREE_UP.z], 3));
    this.heightLine = new Line(lineGeom, new LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7 }));
    this.guideGeometry.setPositions([0, 0, 0, 1, 0, 0]);
    this.tangentLine = new Line(new BufferGeometry(), new LineDashedMaterial({ color: GUIDE_COLOR, depthTest: false, transparent: true }));
    this.tangentLine.renderOrder = 9;
    this.tangentLine.visible = false;
    this.controlMarker = new Mesh(flat(new CircleGeometry(0.7, 4)), guideMarkerMaterial);
    this.controlMarker.renderOrder = 10;
    this.controlMarker.visible = false;
    this.ramp = new RampPen({
      editor,
      inputs: () => ({
        crossSectionId: this.settings.crossSectionId,
        junctionLanes: this.settings.junctionLanes,
        designSpeedKmh: this.settings.rampSpeedKmh,
        height: this.settings.height,
        lockedRadius: this.lockedRadius,
        gradePercent: this.gradePercent,
        snap: this.getSnapSettings(),
        extraLines: this.entryLines(),
      }),
      done: () => this.reset(),
    });
  }

  /** 选了主辅路卡片时平行开关不生效：主辅路用单条笔一笔修成。 */
  private parallelOn(): boolean {
    return this.settings.parallel && !this.isMainSide();
  }

  /** 选了主辅路卡片（组合横断面）。 */
  private isMainSide(): boolean {
    return isCombinedSectionId(this.settings.crossSectionId);
  }

  /** 线形规范按哪个限速查：主辅路按主路（组合横断面的限速取各幅最低，是辅路的）。 */
  private penSpeed(cs: CrossSection): number {
    const parsed = parseCombinedSectionId(cs.id);
    if (!parsed) return cs.speedLimitKmh;
    const net = this.editor.network;
    return Math.max(...parsed.parts.map((p) => net.getCrossSection(p.crossSectionId)!.speedLimitKmh));
  }

  /** 笔下的各条路和中线偏移（向右为正）：平行时是整组，主辅路是各幅，否则只有本路。 */
  private penRoads(): { crossSectionId: string; offset: number }[] {
    if (this.parallelOn()) return this.parallelRoads();
    const parsed = parseCombinedSectionId(this.settings.crossSectionId);
    if (!parsed) return [{ crossSectionId: this.settings.crossSectionId, offset: 0 }];
    const net = this.editor.network;
    const offsets = partOffsets((id) => net.getCrossSection(id), parsed.parts, parsed.gaps);
    return parsed.parts.map((p, i) => ({ crossSectionId: p.crossSectionId, offset: offsets[i]! }));
  }

  /** 匝道笔接管点击：选了匝道类横断面且没开平行。开平行时匝道类路按平行路修，端点落在主线侧的那条修成出入口（planParallelRoads）。 */
  private rampPenOn(): boolean {
    return this.isRamp() && !this.settings.parallel;
  }

  /** 选了匝道类横断面：点的位置触发出口、入口、连接匝道、分岔（RampPen）。 */
  private isRamp(): boolean {
    return this.editor.network.getCrossSection(this.settings.crossSectionId)?.roadClass === 'ramp';
  }

  /** 匝道笔，给测试用。 */
  get rampPen(): RampPen {
    return this.ramp;
  }

  getSettings(): RoadToolSettings {
    return this.settings;
  }

  /** 平行开关、间距、条数和每条的横断面；起点含义不同（路网对象 / 整组中心线上的点），开关变了就放弃正在画的路。 */
  setParallel(patch: Partial<Pick<RoadToolSettings, 'parallel' | 'parallelGap' | 'parallelSections'>>): void {
    const sections = patch.parallelSections ?? this.settings.parallelSections;
    if (patch.parallel !== undefined && patch.parallel !== this.settings.parallel && this.start) this.reset();
    this.updateSettings({ ...patch, parallelSections: sections });
    this.ramp.reset();
    if (!this.start) this.editor.setHint(this.idleHint());
  }

  setCrossSection(id: string): void {
    const cs = BUILTIN_CROSS_SECTIONS.find((c) => c.id === id) ?? this.editor.network.getCrossSection(id);
    if (!cs) return;
    // 选的匝道设计速度等于新横断面的预设时记为按预设，同一速度不因先选哪张卡片而不同（分岔分支按预设走）
    const rampSpeedKmh = this.settings.rampSpeedKmh === cs.speedLimitKmh ? null : this.settings.rampSpeedKmh;
    const wasRamp = this.isRamp();
    const wasParallel = this.parallelOn();
    this.updateSettings({ crossSectionId: id, rampSpeedKmh });
    // 主辅路卡片和普通卡片之间切换时平行是否生效会变，起点按旧方式放下的（整组路端、沿线）放弃
    if (wasParallel !== this.parallelOn() && this.start) this.reset();
    this.candidateIndex = 0;
    this.control = null;
    // 升级工具也用这张卡片选目标：修路笔不是当前工具时不动提示
    if (this.ctx && !wasRamp && this.isRamp() && this.freeChosen()) this.editor.notify(FREE_RAMP_NOTE, 'info');
    // 换了横断面：正在画的匝道（按旧横断面规划）放弃
    this.ramp.reset();
    if (this.ctx && !this.start) this.editor.setHint(this.idleHint());
  }

  /** 交叉方式。匝道类横断面、平行修路、沿已有道路修（双层）不支持，设置照存但规划时不生效。 */
  setCrossing(crossing: CrossingMode): void {
    if (crossing === this.settings.crossing) return;
    this.updateSettings({ crossing });
    if (this.isRamp() && !this.parallelOn()) this.editor.notify(`交叉方式「${CROSSING_MODE_NAMES[crossing]}」只对单幅的普通道路生效`, 'info');
    else if (this.parallelOn() && crossing !== 'level') this.editor.notify(`修平行路时「${CROSSING_MODE_NAMES[crossing]}」只作用于主路，辅路与横路平交`, 'info');
    else if (this.isMainSide() && crossing !== 'level') this.editor.notify(`修主辅路时「${CROSSING_MODE_NAMES[crossing]}」只作用于主路，辅路与横路平交`, 'info');
  }

  /** 纵断面方式：贴地或直线。匝道、平行修路、下穿上跨不用，设置照存。 */
  setProfile(profile: 'terrain' | 'straight'): void {
    if (profile === this.settings.profile) return;
    this.updateSettings({ profile });
  }

  setJunctionLanes(junctionLanes: JunctionLanes): void {
    if (junctionLanes === this.settings.junctionLanes) return;
    this.updateSettings({ junctionLanes });
  }

  /** 匝道设计速度：选的就是当前横断面的预设时记为 null（按预设），换横断面时同样归一（setCrossSection）。 */
  setRampSpeed(kmh: number): void {
    const id = this.settings.crossSectionId;
    const preset = (BUILTIN_CROSS_SECTIONS.find((c) => c.id === id) ?? this.editor.network.getCrossSection(id))!.speedLimitKmh;
    const rampSpeedKmh = kmh === preset ? null : kmh;
    if (rampSpeedKmh === this.settings.rampSpeedKmh) return;
    // 与出入口车道数相同：正在画的匝道不放弃，按新速度重新规划（updateSettings 标记重算）
    this.updateSettings({ rampSpeedKmh });
  }

  /** 规范对照用的设计速度：匝道类按选的匝道设计速度，其余是横断面限速。 */
  private designSpeed(cs: CrossSection): number {
    return cs.roadClass === 'ramp' ? (this.settings.rampSpeedKmh ?? cs.speedLimitKmh) : cs.speedLimitKmh;
  }

  /** 纵断面方式：选了贴地、两端在地面带内时写 terrain（匝道笔不写）；平地上 planAddRoad 不写。下穿上跨用它取贴地基线。 */
  private profileField(s: PlacedPoint, h: SnapResult): { profile?: 'terrain' } {
    if (this.settings.profile !== 'terrain' || this.isRamp()) return {};
    return canHugTerrain(this.editor.network.ground, [s, h]) ? { profile: 'terrain' } : {};
  }

  /** 匝道类横断面按选的设计速度修时写进路段的限速。 */
  private rampSpeedField(): { speedLimitKmh?: number } {
    return this.isRamp() && this.settings.rampSpeedKmh !== null ? { speedLimitKmh: this.settings.rampSpeedKmh } : {};
  }

  setMode(mode: RoadMode): void {
    if (mode === this.settings.mode) return;
    this.candidateIndex = 0;
    this.control = null;
    this.dragEnd = null;
    this.updateSettings({ mode });
    this.editor.setHint(this.start ? this.drawHint() : this.idleHint());
  }

  /** 曲线模式的子模式（自动 / 自由）。正在放点时切换：已放的控制点丢弃，起点保留。匝道、平行时只记下选择，提示按自动修。 */
  setCurveFree(curveFree: boolean): void {
    if (curveFree === this.settings.curveFree) return;
    this.control = null;
    // 自动下按住拖终点时切到自由：丢掉这次拖动，否则松手会修一条没放控制点的路
    this.dragEnd = null;
    this.candidateIndex = 0;
    this.updateSettings({ curveFree });
    if (curveFree && this.settings.mode === 'curve' && this.isRamp()) this.editor.notify(FREE_RAMP_NOTE, 'info');
    this.editor.setHint(this.start ? this.drawHint() : this.idleHint());
  }

  /** 选了曲线·自由（不管眼下能不能用）。 */
  private freeChosen(): boolean {
    return this.settings.mode === 'curve' && this.settings.curveFree;
  }

  /** 自由子模式生效：选了曲线·自由，且不是匝道类横断面（平行时笔线是整组中心线，控制点定中心线）。 */
  private freeOn(): boolean {
    return this.freeChosen() && !this.isRamp();
  }

  /** 正在画的路的起点（核心坐标），给测试和外部查询用；没有时为 null。 */
  get startPoint(): PlacedPoint | null {
    return this.start;
  }

  /** 按坡度建造：终点高程 = 起点高程 + 坡度 × 弧长；null 表示按离地高度。 */
  private gradePercent: number | null = null;
  /** 正在键入的数值（半径或坡度）；null 表示没在输入。 */
  private entry: EntryState | null = null;

  /** 当前按坡度建造的坡度（%）；没设时为 null，给测试和外部查询用。 */
  get gradeSetting(): number | null {
    return this.gradePercent;
  }

  /** 正在键入的坡度文本，没在输入坡度时为 null。 */
  get gradeInput(): string | null {
    return this.entry?.kind === 'grade' ? this.entry.text : null;
  }

  /** 锁定的圆弧半径（米）；自动时为 null。 */
  get radiusSetting(): number | null {
    return this.lockedRadius;
  }

  /** 正在键入的半径文本，没在输入半径时为 null。 */
  get radiusInput(): string | null {
    return this.entry?.kind === 'radius' ? this.entry.text : null;
  }

  /** 用匝道横断面修路时匝道指标用哪本规范：按起点、终点吸附到的道路判定（rampCode.ts）。 */
  private rampCode(s: PlacedPoint | null, h: SnapResult | null) {
    const net = this.editor.network;
    return rampCodeOf(net, [...(s ? targetSegments(net, s.target) : []), ...(h ? targetSegments(net, h.target) : [])]);
  }

  /** 当前横断面的半径规范档位（极限值、一般值），按 R 在键入框里切换。 */
  private radiusPresets(): { name: string; value: number }[] {
    const cs = this.editor.network.getCrossSection(this.settings.crossSectionId);
    if (!cs) return [];
    const l = cs.roadClass === 'ramp' ? rampCurveRadius(this.designSpeed(cs), this.rampCode(this.actualStart, this.hover)) : urbanCurveRadius(this.penSpeed(cs));
    return [
      { name: '极限值', value: l.limit },
      { name: '一般值', value: l.general },
    ];
  }

  /** R、G 共用一个键入框：没在输入时 G 开始键入坡度，R 开始键入半径（已锁定时取消锁定）；输入中按 R、G 切换对象。 */
  private handleEntryKey(e: KeyboardEvent): boolean {
    const entry = this.entry;
    const isR = e.code === 'KeyR';
    const isG = e.code === 'KeyG';
    if (!entry) {
      if (isG) this.entry = { kind: 'grade', text: '' };
      else if (isR) {
        if (!this.rampPenOn() && this.settings.mode !== 'curve') {
          this.editor.notify('半径只在曲线模式（2）下用', 'info');
          return true;
        }
        if (this.lockedRadius !== null) {
          this.lockedRadius = null;
          this.candidateIndex = 0;
        } else this.entry = { kind: 'radius', text: '' };
      } else return false;
      this.markDirty();
      return true;
    }
    if (e.code === 'Enter' || e.code === 'NumpadEnter') {
      const v = Number(entry.text);
      if (entry.kind === 'grade') {
        this.gradePercent = entry.text === '' || !Number.isFinite(v) ? null : Math.max(-GRADE_MAX * 100, Math.min(GRADE_MAX * 100, v));
      } else if (entry.text !== '' && Number.isFinite(v) && v > 0) {
        this.lockedRadius = Math.min(MAX_LOCK_RADIUS, v);
        this.candidateIndex = 0;
      }
      this.entry = null;
    } else if (e.code === 'Escape') {
      this.entry = null;
    } else if (e.code === 'Backspace') {
      this.entry = { kind: entry.kind, text: entry.text.slice(0, -1) };
    } else if (isR) {
      if (entry.kind === 'radius') {
        const presets = this.radiusPresets();
        const at = presets.findIndex((p) => p.name === entry.preset);
        const next = presets[(at + 1) % presets.length];
        if (next) this.entry = { kind: 'radius', text: String(next.value), preset: next.name };
      } else this.entry = { kind: 'radius', text: '' };
    } else if (isG) {
      this.entry = { kind: 'grade', text: '' };
    } else if (/^[0-9]$/.test(e.key) || (e.key === '.' && !entry.text.includes('.')) || (e.key === '-' && entry.kind === 'grade' && entry.text === '')) {
      this.entry = { kind: entry.kind, text: entry.text + e.key };
    } else {
      return true;
    }
    this.markDirty();
    return true;
  }

  adjustHeight(delta: number): void {
    const h = Math.min(MAX_DRAW_HEIGHT, Math.max(MIN_HEIGHT_ABOVE_GROUND, this.settings.height + delta));
    this.updateSettings({ height: h });
  }

  /** 吸附开关等外部条件变了：下一帧重新吸附和规划。 */
  refresh(): void {
    this.markDirty();
  }

  // ---------- Tool ----------

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    ctx.overlay.add(this.heightLine, this.tangentLine, this.controlMarker, ...Object.values(this.markers), ...this.alignDots);
    this.ramp.activate(ctx);
    this.reset();
    this.showMarker(null);
  }

  deactivate(): void {
    this.ramp.deactivate();
    this.heightLine.removeFromParent();
    this.tangentLine.removeFromParent();
    this.controlMarker.removeFromParent();
    for (const m of Object.values(this.markers)) m.removeFromParent();
    for (const m of this.alignDots) m.removeFromParent();
    this.crossingLabels = [];
    this.blockerRing.hide();
    this.setGuides([], 0, null);
    this.preview.clear();
    this.editor.hideLabel();
    this.profileStale = false;
    this.editor.showProfile(null);
    // app 切换工具时清掉状态栏读数，下次启用要重新写
    this.rampReading = null;
    this.pointer = null;
    this.hover = null;
    this.ctx = null;
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.pointer = { x: e.screenX, y: e.screenY, alt: e.altKey, shift: e.shiftKey };
    this.inputDirty = true;
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0) return;
    this.pointer = { x: e.screenX, y: e.screenY, alt: e.altKey, shift: e.shiftKey };
    if (this.rampPenOn() && this.ramp.pointerDown(e, this.start)) {
      this.markDirty();
      return;
    }
    this.refreshHover();
    const h = this.hover;
    if (!h) return;

    const role = this.role();
    if (role === 'start') {
      const group = this.parallelOn() ? findParallelGroupNear(this.editor.network, h.position, this.snapRadius(), h.elevation) : null;
      if (group) {
        // 从一组平行路的路端续画：笔线从整组中心出发
        this.start = { target: { kind: 'point', position: group.position }, position: group.position, elevation: group.elevation };
      } else if (this.parallelOn()) {
        // 平行路的起点只是空地上的点，不接单个路网对象
        this.start = { target: { kind: 'point', position: h.position }, position: h.position, elevation: h.elevation, ...(h.parallelTo ? { parallelTo: h.parallelTo } : {}) };
      } else {
        this.start = { target: h.target, position: h.position, elevation: h.elevation, ...(h.align ? { align: h.align } : {}), ...(h.parallelTo ? { parallelTo: h.parallelTo } : {}) };
      }
      this.startAlong = this.parallelOn() ? null : (h.along ?? null);
      this.startOnGrid = h.kind === 'grid';
      this.startGroup = group;
      this.prevDir = group?.direction ?? null;
      this.editor.setHint(this.drawHint());
      this.markDirty();
      return;
    }
    const s = this.actualStart ?? this.start!;
    if (distance(h.position, s.position) < MIN_PICK_DISTANCE) return;
    if (role === 'control') {
      this.control = h.position;
      this.controlElevation = h.elevation;
      this.editor.setHint(this.drawHint());
      this.markDirty();
      return;
    }
    if (this.control && distance(h.position, this.control) < MIN_PICK_DISTANCE) return;
    // 曲线·自动：按下定终点位置，按住拖出终点方向，松开时修（onPointerUp）；自由子模式的终点方向由控制点定，按下即修
    if (this.settings.mode === 'curve' && !this.freeOn()) {
      this.dragEnd = { hover: h, dir: null };
      this.markDirty();
      return;
    }
    this.confirmEnd(s, h);
  }

  onPointerUp(e: ToolPointerEvent): void {
    if (e.button !== 0 || !this.dragEnd) return;
    this.pointer = { x: e.screenX, y: e.screenY, alt: e.altKey, shift: e.shiftKey };
    this.refreshHover();
    const h = this.hover;
    const s = this.actualStart;
    this.dragEnd = null;
    if (h && s && this.start) this.confirmEnd(s, h);
    else this.markDirty();
  }

  private confirmEnd(s: PlacedPoint, h: SnapResult): void {
    if (this.parallelOn()) this.confirmParallel(s, h);
    else this.confirmSingle(s, h);
  }

  private confirmSingle(s: PlacedPoint, h: SnapResult): void {
    const path = this.alongPath ?? this.curvePieces();
    const result = this.planSingle(s, h);
    if (!result.ok) {
      this.editor.notify(result.blocker?.text ?? result.errors.join('；'), 'error');
      this.plan = result;
      this.planDirty = false;
      return;
    }
    const dir = path ? bezierTangent(path[path.length - 1]!, 1) : normalize(sub(h.position, s.position));
    this.editor.execute('修路', result.changeset);
    this.onBuilt?.(result.newSegmentIds[0]!);
    const reset = resetNotice(result);
    if (result.warnings.length > 0) {
      this.editor.notify(`已修路：${result.warnings.join('；')}${reset ? `；${reset}` : ''}`, 'warn');
    } else if (reset) {
      this.editor.notify(reset, 'info');
    }
    this.start = this.continueFrom(result.endNodeId, h);
    // 终点在已有道路正上方：新节点不与下层相连，接着画时仍从下层的这一点沿路走
    this.startAlong = this.start ? (h.along ?? null) : null;
    this.startOnGrid = false;
    this.candidateIndex = 0;
    this.control = null;
    this.prevDir = dir;
    this.editor.setHint(this.start ? this.continueHint() : this.idleHint());
    this.markDirty();
  }

  /**
   * 修完一笔后接着画的起点：终点节点。笔直画到已有路的断头上时，规划把两条路合成一段（planAddRoad 的 mergeSeams），
   * 终点节点被合掉了：改从合成路段上的同一点接着画（下一笔从那里接出路口，与没合成时从那个节点接出一样）。
   */
  private continueFrom(endNodeId: NodeId, h: SnapResult): PlacedPoint | null {
    const net = this.editor.network;
    const node = net.getNode(endNodeId);
    if (node) return { target: { kind: 'node', nodeId: node.id }, position: node.position, elevation: node.elevation };
    const hit = findSnap(net, h.position, CONTINUE_SNAP_RADIUS, h.elevation);
    return hit ? { target: hit.target, position: hit.position, elevation: hit.elevation } : null;
  }

  /** 有选中的车时先取消选中；再按一次才逐级退回：拖出的终点方向、控制点、锁定的半径、起点，最后回到浏览。 */
  onCancel(): void {
    if (this.editor.vehicles.hasSelection) {
      this.editor.vehicles.clear();
      return;
    }
    if (this.ramp.cancel()) return;
    if (this.dragEnd) {
      this.dragEnd = null;
      this.markDirty();
      return;
    }
    if (this.control) {
      this.control = null;
      this.editor.setHint(this.drawHint());
      this.markDirty();
      return;
    }
    if (this.lockedRadius !== null) {
      this.lockedRadius = null;
      this.candidateIndex = 0;
      this.markDirty();
      return;
    }
    if (this.start) {
      this.reset();
      return;
    }
    this.editor.exitTool();
  }

  onKeyDown(e: KeyboardEvent): boolean {
    if (e.ctrlKey || e.metaKey) return false;
    if (this.handleEntryKey(e)) return true;
    switch (e.code) {
      case 'ShiftLeft':
      case 'ShiftRight':
        // 只有按键、没有指针移动时也要立刻按折角重算
        if (this.pointer) this.pointer = { ...this.pointer, shift: true };
        this.markDirty();
        return false;
      case 'Enter':
      case 'NumpadEnter':
        return this.ramp.finish();
      case 'Backspace':
        return this.ramp.back();
      case 'Digit3':
      case 'Numpad3':
        this.setCrossing(this.settings.crossing === 'level' ? 'under' : this.settings.crossing === 'under' ? 'over' : 'level');
        return true;
      case 'Digit4':
      case 'Numpad4':
        // 出入口车道数只对 2 车道匝道有意义（面板上也只在这时出现开关）
        if (!this.isRamp() || !this.ramp.isDoubleRamp()) return false;
        this.setJunctionLanes(this.settings.junctionLanes === 'double' ? 'single' : 'double');
        return true;
      case 'Tab':
        if (this.rampPenOn() || this.settings.mode !== 'curve') return false;
        // 自由子模式只有一个解；在这里累加会让退回自动时直接跳到别的候选
        if (this.freeOn() && !this.freeFallback) return true;
        this.candidateIndex++;
        this.markDirty();
        return true;
      case 'Digit1':
      case 'Numpad1':
        if (this.rampPenOn()) return false;
        this.setMode('straight');
        return true;
      case 'Digit2':
      case 'Numpad2':
        if (this.rampPenOn()) {
          if (this.settings.mode !== 'curve') return false;
          this.editor.notify(FREE_RAMP_NOTE, 'info');
          return true;
        }
        // 已在曲线模式：在自动、自由之间切换
        if (this.settings.mode !== 'curve') this.setMode('curve');
        else this.setCurveFree(!this.settings.curveFree);
        return true;
      case 'PageUp':
        this.adjustHeight(e.shiftKey ? 5 : 1);
        return true;
      case 'PageDown':
        this.adjustHeight(e.shiftKey ? -5 : -1);
        return true;
    }
    return false;
  }

  update(): void {
    if (!this.ctx) return;
    if (this.editor.revision !== this.lastRevision) {
      this.lastRevision = this.editor.revision;
      this.validateStart();
      this.markDirty();
    }
    if (this.rampPenOn()) {
      this.profileStale = false;
      if (this.ramp.update(this.pointer, this.start)) {
        this.showRampState();
        return;
      }
    } else if (this.ramp.mode !== 'none') {
      this.ramp.reset();
      this.ramp.update(null, null);
    }
    if (this.rampShown) {
      // 匝道笔不再认领：普通路的悬停、预览、标签重新算
      this.rampShown = false;
      this.rampCrossings = null;
      this.rampReading = null;
      this.editor.setStatusReading(null);
      this.setCrossingLabels([]);
      this.editor.setHint(this.start ? this.continueHint() : this.idleHint());
      this.markDirty();
    }
    if (this.inputDirty) {
      this.inputDirty = false;
      this.refreshHover();
      this.refreshPreview();
      this.planDirty = true;
    }
    if (this.planDirty) {
      const now = performance.now();
      const interval = this.lastPlanMs > SLOW_PLAN_MS ? this.slowPlanIntervalMs : 0;
      if (now - this.lastPlanAt >= interval) {
        this.planDirty = false;
        this.lastPlanAt = now;
        this.runPlan();
        this.refreshLabel();
      }
    }
    // 节流时跳过的最后一次纵断面，鼠标停下后补上
    if (this.profileStale && performance.now() - this.profileAt >= PROFILE_INTERVAL_MS) this.publishProfile();
  }

  // ---------- 内部 ----------

  private updateSettings(patch: Partial<RoadToolSettings>): void {
    this.settings = { ...this.settings, ...patch };
    this.onSettingsChange(this.settings);
    this.markDirty();
  }

  private markDirty(): void {
    this.inputDirty = true;
    this.planDirty = true;
    this.ramp.markDirty();
  }

  private idleHint(): HintText {
    if (this.rampPenOn()) return isCollectorSection(this.settings.crossSectionId) ? COLLECTOR_IDLE_HINT : RAMP_IDLE_HINT;
    if (this.parallelOn()) return PARALLEL_IDLE_HINT;
    if (this.settings.mode !== 'curve') return IDLE_HINT;
    return this.settings.curveFree ? FREE_IDLE_HINT : CURVE_IDLE_HINT;
  }

  /** 放下起点之后的提示。 */
  private drawHint(): HintText {
    if (this.freeOn()) return this.freeHint();
    return this.settings.mode === 'curve' ? CURVE_END_HINT : END_HINT;
  }

  /** 修完一笔、接着画时的提示。 */
  private continueHint(): HintText {
    if (this.freeOn()) return this.freeHint();
    return this.settings.mode === 'curve' ? CURVE_END_HINT : CONTINUE_HINT;
  }

  /** 自由子模式放下起点之后：放控制点、放终点，或终点接路端按自动求。 */
  private freeHint(): HintText {
    if (!this.control) return FREE_CONTROL_HINT;
    return this.freeFallback ? FREE_FALLBACK_HINT : FREE_END_HINT;
  }

  private reset(): void {
    this.ramp.reset();
    this.editor.setHint(this.idleHint());
    this.start = null;
    this.startGroup = null;
    this.actualStart = null;
    this.startAlong = null;
    this.startOnGrid = false;
    this.alongPath = null;
    this.curve = null;
    this.dragEnd = null;
    this.control = null;
    this.freeFallback = false;
    this.candidateIndex = 0;
    this.prevDir = null;
    this.plan = null;
    this.markDirty();
  }

  /** 正在放哪个点：自由子模式在起点、终点之间多一个控制点。 */
  private role(): SnapRole {
    if (!this.start) return 'start';
    return this.freeOn() && !this.control ? 'control' : 'end';
  }

  /** 起点的行进方向：续画时是上一笔的终点切向，起点在路端时是路端向外的方向，否则没有。 */
  private startDirection(s: PlacedPoint): Vec2 | null {
    return this.prevDir ?? roadEndOutward(this.editor.network, s);
  }

  /** 撤销等操作之后，起点引用的对象可能已经不存在了。 */
  private validateStart(): void {
    const s = this.start;
    if (!s) return;
    const net = this.editor.network;
    if (this.startAlong && !net.getSegment(this.startAlong.segmentId)) this.startAlong = null;
    if (this.startGroup) {
      const group = findParallelGroup(net, this.startGroup.ends[0]!.nodeId);
      if (!group) return this.reset();
      this.startGroup = group;
      this.start = { ...s, position: group.position, elevation: group.elevation };
      return;
    }
    if (s.target.kind === 'node') {
      const n = net.getNode(s.target.nodeId);
      if (!n) return this.reset();
      this.start = { ...s, position: n.position, elevation: n.elevation };
    } else if (s.target.kind === 'segment' && !net.getSegment(s.target.segmentId)) {
      this.reset();
    }
  }

  /** 吸附半径（米）：随相机距离变化，屏幕上大致是固定的像素数。 */
  private snapRadius(): number {
    return Math.min(30, Math.max(3, this.editor.camera.distance * 0.02));
  }

  private refreshHover(): void {
    const p = this.pointer;
    const ctx = this.ctx;
    this.actualStart = this.start;
    this.alongPath = null;
    this.curve = null;
    if (!p || !ctx) {
      this.hover = null;
      return;
    }
    const cursor = ctx.pickAboveGround(p.x, p.y, this.settings.height);
    if (!cursor) {
      this.hover = null;
      return;
    }
    const z = this.editor.network.ground.heightAt(cursor.x, cursor.y) + this.settings.height;
    const role = this.role();
    const parallel = this.parallelOn();
    // 拖终点方向时光标不再代表终点位置，终点固定在按下处
    const dragEnd = this.dragEnd;
    if (dragEnd) {
      const d = sub(cursor, dragEnd.hover.position);
      dragEnd.dir = Math.hypot(d.x, d.y) > this.snapRadius() ? normalize(d) : null;
    }
    // Alt 只保留对已有道路的吸附，不挪起点；平行路的起点是整组中心线上的点，不换成断头
    if (this.start && !p.alt && !parallel) {
      const toward = dragEnd?.hover.position ?? this.control ?? cursor;
      const net = this.editor.network;
      this.actualStart =
        extendFromRoadEnd(net, this.start, toward) ??
        (this.startOnGrid ? alignHalfCellStart(net, this.start, toward, this.settings.crossSectionId) : null) ??
        this.start;
    }
    this.hover = dragEnd?.hover ?? computeSnap(this.editor.network, {
      cursor,
      elevation: z,
      radius: this.snapRadius(),
      role,
      crossSectionId: this.settings.crossSectionId,
      start: this.actualStart,
      control: this.control,
      // 控制点：起点有方向时吸在切线射线上（吸附引擎的 tangent 锁定）；Shift 本笔折角，不给方向
      previousDirection: role === 'control' ? (p.shift || !this.actualStart ? null : this.startDirection(this.actualStart)) : this.prevDir,
      settings: this.getSnapSettings(),
      free: p.alt,
      ...(parallel ? { width: this.parallelTotalWidth() } : {}),
    });
    // 吸附引擎的切线锁定只在角度吸附打开、没按 Alt 时生效，吸到已有道路时也不在射线上：相切是硬约束，这里再投一次
    if (role === 'control' && !p.shift && this.actualStart) {
      const s = this.actualStart;
      const dir = this.startDirection(s);
      const q = dir ? projectOntoRay(s.position, dir, this.hover.position, MIN_PICK_DISTANCE) : null;
      if (q && distance(q, this.hover.position) > 1e-6) {
        const net = this.editor.network;
        this.hover = {
          position: q,
          elevation: net.ground.heightAt(q.x, q.y) + this.settings.height,
          kind: 'extension',
          target: { kind: 'point', position: q },
          guides: [{ kind: 'extension', from: s.position, to: q, label: '与上一段相切' }],
          notes: [],
        };
      }
    }
    // 平行匝道：笔线是整组中心线，吸到已有路上会让贴主线那条压进主线中间；端点要落在主线右侧边缘才修出入口，所以不吸已有道路
    if (parallel && this.isRamp() && (this.hover.kind === 'node' || this.hover.kind === 'segment' || this.hover.kind === 'junction-align')) {
      this.hover = { position: cursor, elevation: z, kind: 'free', target: { kind: 'point', position: cursor }, guides: [], notes: [] };
    }
    // 从一组平行路续画、直线模式：终点约束在已有路的方向上，各条路才能接上
    const g = this.startGroup;
    if (g && parallel && role === 'end' && this.settings.mode === 'straight' && !dragEnd) {
      const net = this.editor.network;
      const q = projectOntoRay(g.position, g.direction, this.hover.position, MIN_PICK_DISTANCE);
      this.hover = {
        position: q,
        elevation: net.ground.heightAt(q.x, q.y) + (this.hover.elevation - net.ground.heightAt(this.hover.position.x, this.hover.position.y)),
        kind: 'extension',
        target: { kind: 'point', position: q },
        guides: [{ kind: 'extension', from: g.position, to: q, label: '沿已有路的方向' }],
        notes: [],
      };
    }
    // 起点、终点都在已有道路正上方（起点没有换成断头）：沿那条路走，不用直线或控制点
    const endAlong = role === 'end' ? this.hover.along : undefined;
    const offsetPath = role === 'end' && this.actualStart === this.start ? this.offsetPathTo(this.hover) : null;
    const alongRoad = !!endAlong && !!this.startAlong && this.actualStart === this.start && !parallel;
    const free = this.freeOn();
    // 自由子模式：控制点是玩家放的，不沿已有路或偏移线走
    this.alongSkipped = free && (alongRoad || !!offsetPath);
    // 平行修路不接单个路端（solveCurve 同样不取路端方向），没有"终点接路端按自动"
    const fallback = free && !parallel && role === 'end' && this.endRoadEnd(this.hover) !== null;
    if (alongRoad && !free) {
      this.alongPath = alongRoadPath(this.editor.network, this.startAlong!, endAlong!);
    } else if (offsetPath && !free) {
      this.alongPath = offsetPath;
    } else if (this.settings.mode === 'curve' && role === 'end' && this.actualStart) {
      this.curve = free ? this.solveFree(this.actualStart, this.hover, fallback) : this.solveCurve(this.actualStart, this.hover, p.shift);
    }
    if (fallback !== this.freeFallback) {
      this.freeFallback = fallback;
      if (this.start) this.editor.setHint(this.drawHint());
    }
    this.applyGrade();
  }

  /**
   * 起点、终点吸在同一条平行线或偏移线上（终点落在起点那条线上）：沿线截取的一段，短于最短路段的分段并进相邻一段；否则 null。
   */
  private offsetPathTo(h: SnapResult): CubicBezier[] | null {
    const s = this.start;
    const ref = s?.parallelTo;
    if (!s || !ref || !h.parallelTo) return null;
    const key = `${this.editor.revision}:${ref.segmentId}:${ref.offset}`;
    if (this.refLineCache?.key !== key) {
      const net = this.editor.network;
      this.refLineCache = { key, line: parallelRefLine(net, ref) ?? parallelRefLine(net, ref, OFFSET_SNAP_REACH) };
    }
    const line = this.refLineCache.line;
    if (!line) return null;
    const a = locateOnLine(line, s.position);
    const b = locateOnLine(line, h.position);
    if (a.distance > ON_OFFSET_LINE || b.distance > ON_OFFSET_LINE) return null;
    // 环路的偏移线首尾相接、从参考路段起点断开：两点隔着断开处时截出的是绕远的一段，不沿线修
    const closed = distance(pointAtLength(line, 0).point, pointAtLength(line, line.length).point) < ON_OFFSET_LINE;
    if (closed && Math.abs(b.s - a.s) > line.length / 2) return null;
    const slice = sliceLine(line, a.s, b.s);
    if (!slice) return null;
    // 沿直路平行线的一段就是两点间的直线，照常按直线、曲线模式修
    const o = slice.start.point;
    const d = normalize(sub(slice.end.point, o));
    const off = (q: Vec2) => Math.abs(d.x * (q.y - o.y) - d.y * (q.x - o.x));
    if (slice.pieces.every((bz) => [bz.p1, bz.p2, bz.p3].every((q) => off(q) <= ON_OFFSET_LINE))) return null;
    return mergeShortPieces(slice.pieces, MIN_SEGMENT_LENGTH);
  }

  /** 按坡度建造：终点是自由点时，把终点高程改成起点高程加坡度乘弧长（吸附到已有道路或节点的终点保持原高程）。 */
  private applyGrade(): void {
    const s = this.actualStart;
    const h = this.hover;
    if (this.gradePercent === null || !s || !h || this.role() !== 'end' || h.target.kind !== 'point') return;
    if (distance(s.position, h.position) < MIN_PICK_DISTANCE) return;
    const m = measureRoad(this.editor.network, {
      start: s,
      end: { position: h.position, elevation: h.elevation, target: h.target },
      control: null,
      previousDirection: this.prevDir,
      ...(this.alongPath ?? this.curvePieces() ? { path: (this.alongPath ?? this.curvePieces())! } : {}),
    });
    this.hover = { ...h, elevation: s.elevation + (this.gradePercent / 100) * m.length };
  }

  /**
   * 曲线模式（单幅）的线形，按 tangentCandidates 求。起向：续画时是上一笔的终点切向，否则是起点路端向外的方向；
   * 终向：终点吸在路端上时是顺着那条路往里走的方向，否则是拖出的方向。两个方向都没有（第一笔）、按住 Shift（本笔折角）时
   * 返回 null，按直线修。起点或终点按宽度对齐（变宽点）时线形端点是对齐后的中心线端点，方向仍取那条路的方向。最小半径取横断面限速的规范一般值（普通路 CJJ 37 表 6.2.2，
   * 匝道按 rampCode.ts 取 CJJ 152 表 5.3.2-1 或 JTG/T D21 表 8.2.1），放不下时取能放下的最大半径，由规划按档位警告；比"半路宽 + 2 m"还小就求不出。
   * Tab 在候选间循环（默认候选排第一）。
   */
  private solveCurve(s: PlacedPoint, h: SnapResult, shift: boolean, startDirection?: Vec2): CurveSolve | null {
    if (shift) return null;
    const net = this.editor.network;
    const startNode = s.target.kind === 'node' ? net.getNode(s.target.nodeId) : null;
    const startDir = startDirection ?? this.startDirection(s);
    const endNode = this.parallelOn() ? null : this.endRoadEnd(h);
    const nodeDir = endNode ? outgoingTangent(net, endNode.segments[0]!, endNode.id) : null;
    const endDir = nodeDir ?? this.dragEnd?.dir ?? null;
    if (!startDir && !endDir) return null;
    const cs = net.getCrossSection(this.settings.crossSectionId)!;
    const limit = cs.roadClass === 'ramp' ? rampCurveRadius(this.designSpeed(cs), this.rampCode(s, h)) : urbanCurveRadius(this.penSpeed(cs));
    // 主辅路不知道向哪边转，两侧都按最内的一幅要求
    const minRadius = this.isMainSide() ? Math.max(...[true, false].map((left) => this.innerLimit(left)).map((l) => l.limit.general + l.offset)) : limit.general;
    const list = tangentCandidates({
      start: startNode ? (s.align ? alignedEndPoint(net, startNode.id, cs.id, s.align, 'start') ?? startNode.position : startNode.position) : s.position,
      ...(startDir ? { startDirection: startDir } : {}),
      end: nodeDir && endNode ? (h.align ? alignedEndPoint(net, endNode.id, cs.id, h.align, 'end') ?? endNode.position : endNode.position) : h.position,
      ...(endDir ? { endDirection: endDir } : {}),
      minRadius,
      floorRadius: totalWidth(cs) / 2 + MIN_RADIUS_MARGIN,
      ...(this.lockedRadius !== null ? { radius: this.lockedRadius } : {}),
      minPieceLength: MIN_SEGMENT_LENGTH,
    });
    const pick = pickTangentCandidate(list);
    if (!pick) {
      const error =
        this.lockedRadius !== null
          ? `锁定半径 ${this.lockedRadius.toFixed(0)} m 放不下（R 取消锁定）`
          : endDir
            ? '两端太近或方向相背，接不上（Tab 换线形，Shift 本笔折角）'
            : '终点在起点方向的侧后方，圆弧半径太小（Shift 本笔折角，或换个位置）';
      return { ok: false, error };
    }
    const ordered = [pick, ...list.filter((c) => c !== pick)];
    const index = this.candidateIndex % ordered.length;
    return { ok: true, cand: ordered[index]!, index, count: ordered.length };
  }

  /** 终点吸在路端（只连一条路段、不是起点）上时为那个节点，否则 null。 */
  private endRoadEnd(h: SnapResult) {
    if (h.target.kind !== 'node') return null;
    const s = this.actualStart;
    const n = this.editor.network.getNode(h.target.nodeId);
    if (!n || n.segments.length !== 1) return null;
    return s?.target.kind === 'node' && s.target.nodeId === n.id ? null : n;
  }

  /**
   * 自由子模式的线形：交点法圆弧（vertexArc），起点沿"起点 → 控制点"出发、终点沿"控制点 → 终点"到达，
   * 不锁半径时取能放下的最大半径，R 锁定时按锁定值（切线不够长时求不出）。半径低于"半路宽 + 2 m"时由规划拒绝。
   * 终点吸在路端上时两端方向都定了、控制点没有自由度：按自动求（fallback），起向取"起点 → 控制点"，Tab 候选照常。
   */
  private solveFree(s: PlacedPoint, h: SnapResult, fallback: boolean): CurveSolve | null {
    const control = this.control!;
    if (fallback) return this.solveCurve(s, h, false, normalize(sub(control, s.position)));
    const net = this.editor.network;
    const cs = net.getCrossSection(this.settings.crossSectionId)!;
    const startNode = s.target.kind === 'node' ? net.getNode(s.target.nodeId) : null;
    const start = startNode ? (s.align ? alignedEndPoint(net, startNode.id, cs.id, s.align, 'start') ?? startNode.position : startNode.position) : s.position;
    // 转向一侧最内的那条路决定要求的中心线半径（非平行时就是本路自己）
    const left = signedAngle(normalize(sub(control, s.position)), normalize(sub(h.position, control))) > 0;
    const inner = this.innerLimit(left);
    const cand = vertexArc({
      start,
      // 变宽路端的对齐点相对路端横移，切线射线随之平移，控制点跟着移才仍在真实切线上
      vertex: add(control, sub(start, s.position)),
      end: h.position,
      minRadius: inner.limit.general + inner.offset,
      ...(this.lockedRadius !== null ? { radius: this.lockedRadius } : {}),
      minPieceLength: MIN_SEGMENT_LENGTH,
    });
    if (!cand) {
      const error = this.lockedRadius !== null ? `锁定半径 ${this.lockedRadius.toFixed(0)} m 放不下（R 取消锁定）` : '终点折回到控制点后面，接不上（换个位置，或撤回控制点）';
      return { ok: false, error };
    }
    return { ok: true, cand, index: 0, count: 1 };
  }

  /**
   * 转向内侧最苛刻的那条路：平行修路、主辅路时每条路（幅）的半径是笔线半径减去它在转向内侧的偏移（外侧为负），
   * 要求的中心线半径 = 该路一般值 + 内侧偏移，取最大的那条。其余只有本路，偏移为 0。
   * left：笔线向左转。offset 向右为正（ParallelRoadSpec.offset）。
   */
  private innerLimit(left: boolean): { offset: number; limit: ReturnType<typeof urbanCurveRadius> } {
    const net = this.editor.network;
    const roads = this.penRoads();
    let best: { offset: number; limit: ReturnType<typeof urbanCurveRadius> } | null = null;
    for (const r of roads) {
      const limit = urbanCurveRadius(net.getCrossSection(r.crossSectionId)!.speedLimitKmh);
      const offset = left ? -r.offset : r.offset;
      if (!best || limit.general + offset > best.limit.general + best.offset) best = { offset, limit };
    }
    return best!;
  }

  /** 曲线求出的贝塞尔分段；没有时为 null。 */
  private curvePieces(): CubicBezier[] | null {
    return this.curve?.ok ? [...this.curve.cand.pieces] : null;
  }

  /** 单幅修路的规划：沿已有道路正上方时按 alongPath 逐段规划。 */
  private planSingle(s: PlacedPoint, h: SnapResult): PlanResult {
    if (this.curve && !this.curve.ok) return { ok: false, errors: [this.curve.error], warnings: [] };
    const path = this.alongPath ?? this.curvePieces();
    const mode = this.settings.crossing;
    if (this.isMainSide()) {
      // 交叉方式只作用于主路：整条按平交修，新成的主辅路路口做主路下穿或上跨
      const plan = path ? this.planAlong(s, h, path) : planAddRoad(this.editor.network, this.request(s, h));
      if (!plan.ok || mode === 'level') return plan;
      const crossed = withMainCrossings(this.editor.network, plan, mode);
      if (crossed.ok && crossed.changeset === plan.changeset) this.crossingNone = true;
      return crossed;
    }
    if (mode !== 'level' && !this.alongPath && !s.align && !h.align && !this.isRamp()) {
      const crossed = planCrossingRoad(this.editor.network, {
        start: s.target,
        end: h.target,
        path: path ?? [straightBezier(s.position, h.position)],
        crossSectionId: this.settings.crossSectionId,
        startElevation: s.elevation,
        endElevation: h.elevation,
        ...(this.gradePercent !== null ? { grade: Math.abs(this.gradePercent) / 100 } : {}),
        kind: mode,
        ...this.profileField(s, h),
        ...this.rampSpeedField(),
      });
      if (crossed) {
        this.crossingMarks = crossed.marks;
        return crossed;
      }
      this.crossingNone = true;
    }
    const hint = mode === 'level' && !this.alongPath && !this.isRamp();
    if (!path) {
      const plain = planAddRoad(this.editor.network, this.request(s, h));
      return plain.ok || !hint ? plain : withCrossingHintResult(plain);
    }
    const along = this.planAlong(s, h, path);
    return along.ok || !hint ? along : withCrossingHintResult(along);
  }

  private planAlong(s: PlacedPoint, h: SnapResult, path: readonly CubicBezier[]): PlanResult {
    return planAlongRoad(this.editor.network, {
      start: s.target,
      end: h.target,
      path,
      crossSectionId: this.settings.crossSectionId,
      startElevation: s.elevation,
      endElevation: h.elevation,
      ...(s.align ? { startAlign: s.align } : {}),
      ...(h.align ? { endAlign: h.align } : {}),
      ...this.rampSpeedField(),
      ...this.profileField(s, h),
    });
  }

  /** 最近一次规划里按下穿、上跨处理的交点，预览标签用。 */
  private crossingMarks: readonly CrossingMark[] = [];
  /** 最近一次规划按下穿、上跨查过交点，但这一笔没有要处理的。 */
  private crossingNone = false;

  private request(s: PlacedPoint, h: SnapResult): AddRoadRequest {
    return {
      start: s.target,
      end: h.target,
      control: null,
      crossSectionId: this.settings.crossSectionId,
      startElevation: s.elevation,
      endElevation: h.elevation,
      // 吸附到宽度不同的路端时按吸到的点对齐（变宽点，M5-T12b）
      ...(s.align ? { startAlign: s.align } : {}),
      ...(h.align ? { endAlign: h.align } : {}),
      ...this.rampSpeedField(),
      ...this.profileField(s, h),
    };
  }

  /** 标记、引导线和道路的大小随相机距离缩放，屏幕上大致不变。 */
  private screenScale(): number {
    return Math.min(12, Math.max(1, this.editor.camera.distance * 0.012));
  }

  private showMarker(h: SnapResult | null): void {
    const which = h ? markerFor(h) : null;
    const k = this.screenScale() * 1.6;
    for (const [name, m] of Object.entries(this.markers)) {
      m.visible = name === which;
      if (m.visible && h) {
        toThreeXY(h.position, h.elevation + OVERLAY_LIFT, m.position);
        m.scale.setScalar(k);
      }
    }
    // 吸在路端的某个对齐点上：同一路端的三个点都画出来，玩家看得出还能吸到哪里
    const points =
      h?.align && h.target.kind === 'node' && this.role() !== 'control'
        ? roadEndAlignPoints(this.editor.network, h.target.nodeId, this.settings.crossSectionId, this.role() === 'start' ? 'start' : 'end')
        : [];
    this.alignDots.forEach((m, i) => {
      const p = points[i];
      m.visible = !!p && !!h;
      if (!p || !h) return;
      toThreeXY(p.position, h.elevation + OVERLAY_LIFT, m.position);
      m.scale.setScalar(k);
    });
  }

  private refreshPreview(): void {
    const h = this.hover;
    this.showMarker(h);
    this.setGuides(h?.guides ?? [], h ? h.elevation : 0, h?.position ?? null);
    if (h) {
      // 高度提示线：从地面竖到吸附点
      const groundZ = this.editor.network.ground.heightAt(h.position.x, h.position.y);
      const above = h.elevation - groundZ;
      this.heightLine.visible = above > HEIGHT_LINE_MIN;
      if (this.heightLine.visible) {
        toThreeXY(h.position, groundZ, this.heightLine.position);
        this.heightLine.scale.setScalar(above);
      }
    } else {
      this.heightLine.visible = false;
    }

    const s = this.actualStart;
    this.showTangentLines(s, h);
    const cs = this.editor.network.getCrossSection(this.settings.crossSectionId);
    // 放控制点时还没有路：只画切线
    if (!s || !h || !cs || this.role() === 'control' || distance(s.position, h.position) < MIN_PICK_DISTANCE) {
      this.setPreview([]);
      if (!s) this.plan = null;
      return;
    }
    const ground = this.editor.network.ground;
    const req = {
      start: s.position,
      end: h.position,
      control: null,
      crossSection: cs,
      startElevation: s.elevation,
      endElevation: h.elevation,
      ground,
      speedLimitKmh: cs.speedLimitKmh,
      ...this.profileField(s, h),
    };
    try {
      const path = this.alongPath ?? this.curvePieces();
      if (this.curve && !this.curve.ok) {
        this.setPreview([]);
        return;
      }
      const geoms = this.parallelOn()
        ? this.parallelPreview(s, h)
        : path
          ? alongPreview(path, req)
          : [computeRoadPreview(req)];
      this.setPreview(
        geoms.map((g) => segmentOverlayGeometry(g, ground)),
        geoms.some((g) => g.tunnel),
      );
    } catch {
      // 退化的曲线（如控制点与端点重合）算不出几何：只是不显示虚影，规划会给出错误原因
      this.setPreview([]);
    }
  }

  /** 自由子模式的切线：起点 → 控制点（放控制点时是光标）→ 终点两条细虚线，控制点处画菱形。 */
  private showTangentLines(s: PlacedPoint | null, h: SnapResult | null): void {
    const role = this.role();
    const pts = s && h && (role === 'control' || this.control) ? (this.control ? [s, { position: this.control, elevation: this.controlElevation }, h] : [s, h]) : [];
    this.tangentLine.visible = pts.length > 0;
    const k = this.screenScale();
    if (this.tangentLine.visible) {
      this.tangentLine.geometry.dispose();
      this.tangentLine.geometry = new BufferGeometry().setFromPoints(pts.map((q) => toThreeXY(q.position, q.elevation + OVERLAY_LIFT)));
      this.tangentLine.computeLineDistances();
      const m = this.tangentLine.material as LineDashedMaterial;
      m.dashSize = 1.2 * k;
      m.gapSize = 0.8 * k;
    }
    this.controlMarker.visible = !!this.control && !!h;
    if (this.control && h) {
      toThreeXY(this.control, this.controlElevation + OVERLAY_LIFT, this.controlMarker.position);
      this.controlMarker.scale.setScalar(k * 1.6);
    }
  }

  /**
   * 引导线：浅色细虚线加柔边暗晕，只画吸附点附近一段、两端渐隐（guideLine.ts），画在当前绘制高程上；
   * 说明文字交给 app 显示在画面上。WebGL 的普通线只有 1 像素宽，所以用按屏幕像素定宽的 Line2。
   */
  private setGuides(guides: readonly GuideLine[], elevation: number, snapPoint: Vec2 | null): void {
    while (this.guideLines.length < guides.length) this.guideLines.push(this.createGuideLine());
    const z = elevation + OVERLAY_LIFT;
    const project = guides.length > 0 ? this.screenProjector(z) : null;
    const labels: WorldLabel[] = [];
    this.guideLines.forEach((line, i) => {
      const g = guides[i];
      if (g?.path && snapPoint && project && this.ctx) {
        // 弯曲的偏移线：几何就是这一段折线（米），不靠缩放单位线段
        const cw = curvedGuideWindow(g.path, snapPoint, project);
        if (cw) {
          // 渲染器按第一次绘制时的实例数缓存几何的最大实例数，点数变化后换一个新几何
          if (cw.points.length !== line.curvedPoints) {
            line.curved.dispose();
            line.curved = new LineGeometry();
            line.curvedPoints = cw.points.length;
          }
          line.curved.setPositions(cw.points.flatMap((q) => toThreeXY(q, z).toArray()));
          for (const l of line.lines) l.geometry = line.curved;
          line.lines[1].computeLineDistances();
          line.group.position.set(0, 0, 0);
          line.group.quaternion.identity();
          line.group.scale.set(1, 1, 1);
          this.styleGuide(line, cw.length, cw.fadeStart, cw.fadeEnd, cw.metersPerPixel, cw.phase, 1);
          if (!line.group.parent) this.ctx.overlay.add(line.group);
          labels.push({ position: cw.labelAt, elevation, text: g.label, line: cw.labelLine });
          return;
        }
      }
      const w = g && !g.path && snapPoint && project && this.ctx ? guideWindow(g, isRayGuide(g.kind), snapPoint, project) : null;
      if (!g || !w || !this.ctx) {
        line.group.removeFromParent();
        return;
      }
      for (const l of line.lines) l.geometry = this.guideGeometry;
      const a = toThreeXY(w.from, z);
      const d = toThreeXY(w.to, z).sub(a);
      const len = d.length();
      line.group.position.copy(a);
      line.group.quaternion.setFromUnitVectors(UNIT_X, len > 1e-9 ? d.divideScalar(len) : UNIT_X);
      line.group.scale.set(Math.max(len, 1e-6), 1, 1);
      // 几何上的沿线距离是 0–1，乘以长度换回米
      this.styleGuide(line, len, w.fadeStart, w.fadeEnd, w.metersPerPixel, w.phase, len);
      if (!line.group.parent) this.ctx.overlay.add(line.group);
      // 光标旁是浮动标签：说明文字放在画出的一段上离吸附点一段距离处；仍被盖住时由 app 在这一段上挪开
      labels.push({ position: w.labelAt, elevation, text: g.label, line: w.labelLine });
    });
    this.guideLabels = labels;
    this.flushWorldLabels();
  }

  private guideLabels: WorldLabel[] = [];
  private crossingLabels: WorldLabel[] = [];

  private flushWorldLabels(): void {
    this.editor.showWorldLabels([...this.guideLabels, ...this.crossingLabels]);
  }

  /** 新路与已有道路的交叉点：标出两条路在该处的高程和高差，高差低于最小净空时用警告色（标签文字里带"不足"）。 */
  private setCrossingLabels(crossings: readonly RoadCrossing[], name = '交叉'): void {
    this.crossingLabels = crossings.map((c) => ({
      position: c.position,
      elevation: Math.max(c.newElevation, c.otherElevation),
      text: `${name} 本路 ${c.newElevation.toFixed(1)} m · 对方 ${c.otherElevation.toFixed(1)} m · ${clearanceText(c.clearance, MIN_CLEARANCE, STANDARD_CLEARANCE)}${c.clearance < MIN_CLEARANCE ? '（不足）' : c.clearance < STANDARD_CLEARANCE ? '（低于规范）' : ''}`,
    }));
    this.flushWorldLabels();
  }

  /** 同一高程上的 core 点 → 屏幕像素（原点在画面中心，y 向上），在相机背后时为 null。 */
  private screenProjector(z: number): (q: Vec2) => ScreenXY | null {
    const cam = this.editor.camera;
    const camera = cam.camera;
    // 画面高度的一半（像素）= tan(fov/2) / 视线 1 m 处每像素的米数
    const halfH = Math.tan(MathUtils.degToRad(camera.fov) / 2) / cam.metersPerPixel(1);
    const halfW = halfH * camera.aspect;
    return (q) => {
      const v = toThreeXY(q, z, PROJECT_TMP).project(camera);
      if (v.z > 1 || v.z < -1) return null;
      return { x: v.x * halfW, y: v.y * halfH };
    };
  }

  /** 虚线长短按吸附点处的像素换算，相位跟着整条线走；dashScale 把几何上的沿线距离换成米。 */
  private styleGuide(line: GuideLineObject, len: number, fadeStart: number, fadeEnd: number, metersPerPixel: number, phase: number, dashScale: number): void {
    for (const m of [line.dash, line.halo]) {
      m.dashScale = dashScale;
      m.setRun(len, fadeStart, fadeEnd);
    }
    const period = (GUIDE_DASH_PX + GUIDE_GAP_PX) * metersPerPixel;
    line.dash.dashSize = GUIDE_DASH_PX * metersPerPixel;
    line.dash.gapSize = GUIDE_GAP_PX * metersPerPixel;
    line.dash.dashOffset = period > 0 ? phase - Math.floor(phase / period) * period : 0;
    line.halo.dashSize = len + 1;
    line.halo.gapSize = 0;
  }

  private createGuideLine(): GuideLineObject {
    const halo = new GuideLineMaterial({
      color: GUIDE_HALO_COLOR,
      linewidth: GUIDE_HALO_WIDTH_PX,
      opacity: GUIDE_HALO_OPACITY,
      soft: true,
    });
    const dash = new GuideLineMaterial({ color: GUIDE_COLOR, linewidth: GUIDE_WIDTH_PX, opacity: 1, soft: false });
    const haloLine = new Line2(this.guideGeometry, halo);
    const line = new Line2(this.guideGeometry, dash);
    haloLine.renderOrder = 8;
    line.renderOrder = 9;
    line.computeLineDistances();
    const group = new Group();
    group.add(haloLine, line);
    return { group, dash, halo, lines: [haloLine, line], curved: new LineGeometry(), curvedPoints: 0 };
  }

  /** 地下视图自动打开：离地高度为负、这一笔预览有隧道部分，或交叉方式是下穿（对单幅普通道路和主辅路的主路生效）。 */
  xrayDemand(): XrayDemand | null {
    const underpass = this.settings.crossing === 'under' && !this.isRamp() && !this.parallelOn();
    return this.settings.height < 0 || this.previewUnderground || underpass ? { circle: true, segments: [] } : null;
  }

  /** underground：预览里有隧道。隧道在草地下面，虚影不做深度测试，否则被草地挡住看不见。 */
  private setPreview(geoms: readonly BufferGeometry[], underground = false): void {
    this.previewUnderground = underground;
    this.previewMaterial.depthTest = !underground;
    this.preview.set(this.ctx?.overlay ?? null, geoms);
  }

  // ---------- 平行 ----------

  /** 整组各条路的横断面（从左到右）：null 的用主笔横断面。 */
  private parallelSectionList(): CrossSection[] {
    const net = this.editor.network;
    const main = net.getCrossSection(this.settings.crossSectionId)!;
    return this.settings.parallelSections.map((id) => (id ? net.getCrossSection(id)! : main));
  }

  /** 整组总宽（米）：各条路的宽度加相邻红线间距。 */
  private parallelTotalWidth(): number {
    const list = this.parallelSectionList();
    return list.reduce((a, cs) => a + totalWidth(cs), 0) + (list.length - 1) * this.settings.parallelGap;
  }

  /** 平行路的各条：从路端续画时照已有的，否则按设置布局。 */
  private parallelRoads(): ParallelRoadSpec[] {
    if (this.startGroup) return groupRoads(this.startGroup);
    const list = this.parallelSectionList();
    return layoutParallel(list, this.settings.parallelGap).map((l, i) => ({ crossSectionId: list[i]!.id, ...l }));
  }

  /** 笔线：沿偏移线时取偏移线的一段，曲线模式取求解的线形，否则两点间的直线。 */
  private penPieces(s: PlacedPoint, h: SnapResult): CubicBezier[] {
    return this.alongPath ?? this.curvePieces() ?? [straightBezier(s.position, h.position)];
  }

  private planParallel(s: PlacedPoint, h: SnapResult): ParallelPlanResult {
    if (this.curve && !this.curve.ok) return { ok: false, errors: [this.curve.error], warnings: [] };
    const plan = planParallelRoads(this.editor.network, {
      pieces: this.penPieces(s, h),
      roads: this.parallelRoads(),
      startElevation: s.elevation,
      endElevation: h.elevation,
      junctionLanes: this.settings.junctionLanes,
      ...(this.settings.rampSpeedKmh !== null ? { rampSpeedKmh: this.settings.rampSpeedKmh } : {}),
      ...this.profileField(s, h),
    });
    // 交叉方式只作用于主幅：整组平交，新成的主辅路路口做主路下穿或上跨
    const crossing = this.settings.crossing;
    return plan.ok && crossing !== 'level' ? withMainCrossings(this.editor.network, plan, crossing) : plan;
  }

  /** 各条路的虚影：先算偏移线，折叠时没有虚影（规划会报原因）。 */
  private parallelPreview(s: PlacedPoint, h: SnapResult) {
    const roads = this.parallelRoads();
    const lines = parallelLines(this.penPieces(s, h), roads);
    if (typeof lines === 'string') return [];
    const net = this.editor.network;
    return lines.flatMap((line, i) => {
      const cs = net.getCrossSection(roads[i]!.crossSectionId)!;
      const [z0, z1] = line.reversed ? [h.elevation, s.elevation] : [s.elevation, h.elevation];
      // 与 planParallelRoads 相同：两端都在地面带内的普通路才写贴地，虚影照建成后的剖面画
      const first = line.pieces[0]!;
      const last = line.pieces[line.pieces.length - 1]!;
      const hug = cs.roadClass !== 'ramp' && canHugTerrain(net.ground, [{ position: first.p0, elevation: z0 }, { position: last.p3, elevation: z1 }]);
      return alongPreview(line.pieces, { start: s.position, end: h.position, control: null, crossSection: cs, startElevation: z0, endElevation: z1, ground: net.ground, speedLimitKmh: cs.speedLimitKmh, ...(hug ? { profile: 'terrain' as const } : {}) });
    });
  }

  private confirmParallel(s: PlacedPoint, h: SnapResult): void {
    const result = this.planParallel(s, h);
    if (!result.ok) {
      this.editor.notify(result.blocker?.text ?? result.errors.join('；'), 'error');
      this.plan = result;
      this.planDirty = false;
      return;
    }
    const pieces = this.penPieces(s, h);
    const dir = bezierTangent(pieces[pieces.length - 1]!, 1);
    this.editor.execute('修平行路', result.changeset);
    const reset = resetNotice(result);
    if (result.warnings.length > 0) {
      this.editor.notify(`已修路：${result.warnings.join('；')}${reset ? `；${reset}` : ''}`, 'warn');
    } else if (reset) {
      this.editor.notify(reset, 'info');
    }
    // 接着从新的一组路端画
    const group = findParallelGroup(this.editor.network, result.roads[0]!.endNodeId);
    this.candidateIndex = 0;
    this.control = null;
    if (!group) {
      this.reset();
      return;
    }
    this.startGroup = group;
    this.start = { target: { kind: 'point', position: group.position }, position: group.position, elevation: group.elevation };
    this.startAlong = null;
    this.startOnGrid = false;
    this.prevDir = dir;
    this.editor.setHint(this.continueHint());
    this.markDirty();
  }

  private runPlan(): void {
    this.profileStale = false;
    this.crossingMarks = [];
    this.crossingNone = false;
    const h = this.hover;
    const s = this.actualStart;
    if (!s || !h || this.role() !== 'end' || distance(s.position, h.position) < MIN_PICK_DISTANCE) {
      this.plan = null;
      this.taperLengths = [];
      this.previewMaterial.color.setHex(TONE_COLORS.info);
      this.editor.showProfile(null);
      return;
    }
    const t0 = performance.now();
    this.plan = this.parallelOn() ? this.planParallel(s, h) : this.planSingle(s, h);
    this.lastPlanMs = performance.now() - t0;
    this.publishProfile();
    const tone = !this.plan.ok ? 'error' : this.plan.warnings.length > 0 ? 'warn' : 'ok';
    this.previewMaterial.color.setHex(TONE_COLORS[tone]);
    this.taperLengths = [];
    // 自动合幅时虚影换成规划结果：组合路段和合幅点只在规划里才有
    if (this.plan.ok && this.plan.changeset.segments.added.some((x) => isCombinedSectionId(x.crossSectionId))) this.showChangesetPreview(this.plan.changeset);
    else if (this.plan.ok && !this.parallelOn()) this.showPlannedPreview(this.plan as PlanResult & { ok: true }, !!(s.align || h.align));
    else if (this.plan.ok && (this.plan as ParallelPlanResult & { ok: true }).roads.some((r) => r.ramp)) this.showChangesetPreview(this.plan.changeset);
  }

  /** 这一笔不全在地面上（离地高度不为 0、用了坡度、有立体交叉）时显示只读的纵断面图。平行和匝道笔不显示。 */
  private publishProfile(): void {
    const plan = this.plan;
    if (!plan || !plan.ok || this.parallelOn() || this.isRamp()) {
      this.profileStale = false;
      this.editor.showProfile(null);
      return;
    }
    // 建纵断面要采样和查交叉，拖动时每次规划都建太费；间隔内只记下"过期"，由 update 补建
    const now = performance.now();
    if (now - this.profileAt < PROFILE_INTERVAL_MS) {
      this.profileStale = true;
      return;
    }
    this.profileStale = false;
    this.profileAt = now;
    const net = this.editor.network;
    const view = new OverlayView(toPlanBase(net), plan.changeset);
    const chain = chainFromSegments(view, (plan as PlanResult & { ok: true }).newSegmentIds);
    if (!chain) {
      this.editor.showProfile(null);
      return;
    }
    const data = buildProfile(view, chain, (box) => net.querySegments(box));
    this.editor.showProfile(profileOffGround(data) ? { data, editable: false, selectedNode: null, error: null, warnings: [] } : null);
  }

  /**
   * 虚影换成规划结果里新增、修改的路段和它们两端的节点（在"路网 + 变更集"上算）：平行匝道有一条修成了出入口时
   * （匝道线形和主线变速车道都与按笔线偏移的不同），以及自动合幅时（组合路段、各幅靠外的一截、合幅点和路口）。
   */
  private showChangesetPreview(changeset: Changeset): void {
    const ground = this.editor.network.ground;
    const g = rampPreviewGeometry(this.editor.network, changeset);
    this.setPreview(
      [...g.segments.map((x) => segmentOverlayGeometry(x, ground)), ...g.junctions.map((j) => junctionOverlayGeometry(j, ground))],
      g.segments.some((x) => x.tunnel),
    );
  }

  /**
   * 虚影换成规划结果里的几何（在"路网 + 变更集"上算），两种情况：
   * - 接在宽度不同的路端上（transition）：渐变段画在较宽一条里、节点按规划的位置，已有的较宽路段也一起画出来；
   * - 新路一端与已有的路成同一条路的转弯（按弯道画，M5-P4）：画出弯道和两侧路段，端口处不画端面，与建成后一致（M5-P9）。
   * 两种都不是时保留按画线算的虚影。只在规划通过时做，失败时也保留按画线算的虚影。
   */
  private showPlannedPreview(plan: PlanResult & { ok: true }, transition: boolean): void {
    const net = this.editor.network;
    const view = new OverlayView(toPlanBase(net), plan.changeset);
    // 合成一段时被合掉的端点在规划结果里不存在
    const ends = [plan.startNodeId, plan.endNodeId].filter((nid) => view.getNode(nid));
    const bends = new Map<NodeId, JunctionGeometry>();
    for (const nid of ends) {
      if (view.getNode(nid)!.segments.length !== 2) continue;
      const j = buildJunctionGeometry(view, nid);
      if (j?.bend) bends.set(nid, j);
    }
    if (!transition && bends.size === 0) return;
    const ids = new Set<SegmentId>(plan.newSegmentIds);
    for (const nid of ends) for (const sid of view.getNode(nid)!.segments) ids.add(sid);
    const endSet = new Set(ends);
    const meshes: BufferGeometry[] = [];
    for (const id of [...ids].sort((a, b) => a - b)) {
      const g = computeSegmentGeometry(view, id);
      if (!g) continue;
      const seg = view.getSegment(id)!;
      // 只报新路两端的变宽点：已有较宽路段另一端的渐变段与这次修路无关
      for (const t of g.tapers) if (endSet.has(t.end === 'start' ? seg.start : seg.end)) this.taperLengths.push(t.length);
      meshes.push(segmentOverlayGeometry(g, net.ground, { start: bends.get(seg.start), end: bends.get(seg.end), segment: () => undefined }));
    }
    for (const j of bends.values()) meshes.push(junctionOverlayGeometry(j, net.ground));
    this.setPreview(meshes);
  }

  /** R、G 键入框的提示，以及半径锁定、按坡度建造的状态（匝道笔的标签也用）。 */
  private entryLines(showGrade = true): LabelLine[] {
    const lines: LabelLine[] = [];
    if (this.entry?.kind === 'grade') lines.push({ text: `输入坡度 ${this.entry.text}% · 回车确认，空值回车取消按坡度建造 · R 改输半径`, tone: 'info' });
    else if (this.entry?.kind === 'radius') {
      const preset = this.entry.preset ? `（${this.entry.preset}）` : '';
      lines.push({ text: `输入半径 ${this.entry.text} m${preset} · 回车锁定 · R 在规范档位间切换 · G 改输坡度`, tone: 'info' });
    } else if (this.lockedRadius !== null && (this.settings.mode === 'curve' || this.rampPenOn())) {
      lines.push({ text: `半径已锁定 ${this.lockedRadius.toFixed(0)} m（R 取消锁定）`, tone: 'info' });
    }
    // 匝道笔的标签自己写"按坡度建造"
    if (!this.entry && this.gradePercent !== null && showGrade && !this.rampPenOn()) lines.push({ text: `按坡度建造 ${gradeText(this.gradePercent)}（G 修改）`, tone: 'info' });
    return lines;
  }

  private rampShown = false;
  private rampHintKey = '';
  private rampCrossings: unknown = null;
  private rampReading: StatusReading | null = null;

  /** 匝道笔认领指针时：隐藏普通路的悬停标记、引导线和预览，显示匝道笔的状态栏提示和高差标注。 */
  private showRampState(): void {
    if (!this.rampShown) {
      this.rampShown = true;
      this.showMarker(null);
      this.setGuides([], 0, null);
      this.heightLine.visible = false;
      this.setPreview([]);
      this.showTangentLines(null, null);
      this.hover = null;
      this.plan = null;
      this.editor.showProfile(null);
      this.rampHintKey = '';
    }
    const key = this.ramp.hintKey;
    if (key !== this.rampHintKey) {
      this.rampHintKey = key;
      const h = this.ramp.hint();
      if (h) this.editor.setHint(h);
    }
    if (this.ramp.crossings !== this.rampCrossings) {
      this.rampCrossings = this.ramp.crossings;
      this.setCrossingLabels(this.ramp.crossings);
    }
    const reading = this.ramp.statusReading;
    if (reading?.text !== this.rampReading?.text) {
      this.rampReading = reading;
      this.editor.setStatusReading(reading);
    }
  }

  /** 起点有方向、控制点不在切线上（Shift 折角）时的折角一行；超过 FOLD_WARN_DEG 加减速提示。 */
  private foldLine(s: PlacedPoint, control: Vec2): LabelLine | null {
    const dir = this.startDirection(s);
    if (!dir || distance(s.position, control) < MIN_PICK_DISTANCE) return null;
    const deg = Math.abs((signedAngle(dir, normalize(sub(control, s.position))) * 180) / Math.PI);
    if (deg < FOLD_SHOW_DEG) return null;
    return deg > FOLD_WARN_DEG
      ? { text: `节点处折角 ${deg.toFixed(0)}°，车辆在这里会减速`, tone: 'warn' }
      : { text: `节点处折角 ${deg.toFixed(0)}°`, tone: 'info' };
  }

  /** 自由子模式的线形标签：半径、切线长；半径低于一般值时写出达到一般值要的切线长；本笔折角。 */
  private freeLines(s: PlacedPoint, c: TangentCandidate): LabelLine[] {
    const out: LabelLine[] = [];
    const fold = this.foldLine(s, this.control!);
    if (!Number.isFinite(c.radius)) {
      out.push({ text: '自由曲线 · 直线（控制点在两点连线上）', tone: 'info' });
      return fold ? [...out, fold] : out;
    }
    const half = Math.tan(c.turnAngle / 2);
    out.push({ text: `自由曲线 · 交点法圆弧 · 半径 ${c.radius.toFixed(0)} m · 切线长 ${(c.radius * half).toFixed(1)} m`, tone: 'info' });
    const parallel = this.parallelOn();
    const inner = this.innerLimit(signedAngle(c.startDirection, c.endDirection) > 0);
    // 平行时中心线半径不是各路的半径：按最内侧那条路（笔线半径减内侧偏移）对照
    const innerRadius = c.radius - inner.offset;
    if (parallel && inner.offset > 0) out.push({ text: `最内侧路半径 ${innerRadius.toFixed(0)} m`, tone: 'info' });
    if (c.belowMin) {
      const tone = limitLine('半径', innerRadius, 'm', inner.limit, RADIUS_TOLERANCE).tone;
      const need = inner.limit.general + inner.offset;
      out.push({ text: `控制点离起点、终点各至少 ${(need * half).toFixed(0)} m 才能达到${parallel ? '最内侧路的' : ''}一般值 ${inner.limit.general} m`, tone });
    }
    if (fold) out.push(fold);
    return out;
  }

  private refreshLabel(): void {
    const p = this.pointer;
    const h = this.hover;
    if (!p || !h) {
      this.editor.hideLabel();
      this.blockerRing.hide();
      if (this.crossingLabels.length > 0) this.setCrossingLabels([]);
      return;
    }
    const lines: LabelLine[] = [];
    let crossings: readonly RoadCrossing[] = [];
    const s = this.actualStart;
    const role = this.role();
    const path = this.alongPath ?? this.curvePieces();
    if (s && role === 'control' && distance(s.position, h.position) >= MIN_PICK_DISTANCE) {
      // 放控制点：只有第一条切线
      lines.push({ text: `切线长 ${lengthText(distance(s.position, h.position))}` });
      lines.push({ text: `方向 ${bearingText((Math.atan2(h.position.x - s.position.x, h.position.y - s.position.y) * 180) / Math.PI)}` });
      const fold = this.foldLine(s, h.position);
      if (fold) lines.push(fold);
    } else if (s && distance(s.position, h.position) >= MIN_PICK_DISTANCE && !(this.curve && !this.curve.ok)) {
      const curve = null;
      const m = measureRoad(this.editor.network, {
        start: s,
        end: { position: h.position, elevation: h.elevation, target: h.target },
        control: curve,
        previousDirection: this.prevDir,
        ...(path ? { path } : {}),
      });
      // 曲线的 length 本来就是采样弧长（P65 交付说明），曲线时写成"弧长"，并补圆心角
      const isCurve = m.minRadius !== null;
      lines.push({ text: `${isCurve ? '弧长' : '长度'} ${lengthText(m.length)}` });
      const cs = this.editor.network.getCrossSection(this.settings.crossSectionId);
      // 平行时红线宽度是整组的总宽
      if (cs) lines.push({ text: `宽度 ${widthText(this.parallelOn() ? this.parallelTotalWidth() : totalWidth(cs))}` });
      const dir = curve || path
        ? `${bearingText(m.startBearing)} → ${bearingText(m.endBearing)}`
        : bearingText(m.startBearing);
      lines.push({ text: `方向 ${dir}` });
      const solved = this.curve?.ok ? this.curve : null;
      if (isCurve && !solved) lines.push({ text: `圆心角 ${angleText(m.includedAngle)}` });
      if (solved && this.freeOn() && !this.freeFallback) lines.push(...this.freeLines(s, solved.cand));
      else if (solved) {
        const c = solved.cand;
        const radius = Number.isFinite(c.radius) ? ` · 半径 ${c.radius.toFixed(0)} m` : '';
        const turn = c.turnAngle > 0 ? ` · 总转角 ${angleText((c.turnAngle * 180) / Math.PI)}` : '';
        const tab = solved.count > 1 ? ` · 线形 ${solved.index + 1}/${solved.count}（Tab 切换）` : '';
        lines.push({ text: `曲线 · ${TANGENT_SHAPE_NAMES[c.shape]}${radius}${turn}${tab}`, tone: 'info' });
      }
      const angles = [m.startJunctionAngle, m.endJunctionAngle].filter((a): a is number => a !== null);
      if (angles.length > 0) {
        const a = Math.min(...angles);
        lines.push({ text: `交角 ${a.toFixed(0)}°`, });
      }
      // 交角和转角是两个量：接上路口时也要让玩家看到这一笔转了多少
      if (m.turnAngle !== null) lines.push({ text: `转角 ${turnText(m.turnAngle)}` });
      if (isCurve) {
        if (cs && cs.roadClass !== 'ramp') {
          const speed = this.penSpeed(cs);
          const radius = solved && Number.isFinite(solved.cand.radius) ? solved.cand.radius : m.minRadius!;
          lines.push(limitLine(solved ? '半径' : '最小半径', radius, 'm', urbanCurveRadius(speed), RADIUS_TOLERANCE));
          lines.push(limitLine('平曲线长度', m.length, 'm', urbanCurveLength(speed)));
        } else {
          lines.push({ text: `最小半径 ${radiusText(m.minRadius!)}` });
        }
      }
      const gradeWarn = cs && cs.roadClass !== 'ramp' ? urbanMaxGrade(this.penSpeed(cs)).general : GRADE_WARN * 100;
      const gradeTone = Math.abs(m.grade) / 100 > GRADE_MAX ? 'error' : Math.abs(m.grade) > gradeWarn ? 'warn' : undefined;
      lines.push({ text: `坡度 ${gradeText(m.grade)}`, tone: gradeTone });
      if (m.clearance !== null) lines.push({ text: `净空 ${clearanceText(m.clearance, MIN_CLEARANCE, STANDARD_CLEARANCE)}` });
      crossings = m.crossings;
    }
    lines.push(...this.entryLines(role === 'end'));
    const attached = h.target.kind !== 'point';
    const above = heightAboveGround(this.editor.network, h.position, h.elevation);
    lines.push({ text: `离地 ${above.toFixed(1)} m${attached ? '（吸附）' : ''}` });
    if (s && s !== this.start) lines.push({ text: '从路端延长', tone: 'info' });
    if (s?.align && role !== 'start') lines.push({ text: `起点${ALIGN_NOTES[s.align]}`, tone: 'info' });
    for (const t of this.taperLengths) lines.push({ text: `渐变段 ${t.toFixed(0)} m`, tone: 'info' });
    if (this.parallelOn() && s) lines.push({ text: `平行 ${this.parallelRoads().length} 条${this.startGroup ? ' · 从已有路端续画整组' : ` · 间距 ${this.settings.parallelGap} m`}`, tone: 'info' });
    for (const n of h.notes) lines.push({ text: n, tone: 'info' });
    if (this.freeFallback && role === 'end') lines.push({ text: '终点接路端：两端相切，按自动求', tone: 'info' });
    if (this.alongSkipped) lines.push({ text: '自由曲线不沿已有路走（2 切回自动可沿线修）', tone: 'info' });
    const plan = this.plan;
    if (plan) {
      if (!plan.ok) {
        // 有冲突对象时写差值和方向，地图上圈出对象；没有就写规划的原因
        const blocker = 'blocker' in plan ? plan.blocker : undefined;
        if (blocker) lines.push({ text: blocker.text, tone: 'error' });
        else for (const e of plan.errors) lines.push({ text: e, tone: 'error' });
      }
      for (const w of plan.warnings) {
        // 半径、平曲线长度的对照已经在上面按档位上了色，不再重复贴同一句规划警告；其它警告照常显示。
        // 平行时上面按笔线对照，规划按每条路判（内侧那条半径更小），句子要留着
        if (!this.parallelOn() && (w.startsWith('最小半径 ') || w.startsWith('平曲线长度 '))) continue;
        lines.push({ text: w, tone: 'warn' });
      }
    }
    const marks = this.crossingMarks;
    if (marks.length > 0) {
      const name = CROSSING_MODE_NAMES[marks[0]!.kind];
      lines.push({ text: `${name} ${marks.length} 处（3 切换交叉方式）`, tone: 'info' });
      this.setCrossingLabels(
        marks.map((m) => ({ position: m.position, newElevation: m.newElevation, otherElevation: m.otherElevation, clearance: Math.abs(m.newElevation - m.otherElevation) })),
        name,
      );
    } else {
      if (this.crossingNone && this.plan) lines.push({ text: `交叉方式 ${CROSSING_MODE_NAMES[this.settings.crossing]}：这一笔没有要立体交叉的交点`, tone: 'info' });
      this.setCrossingLabels(crossings);
    }
    this.blockerRing.show(this.ctx?.overlay ?? null, plan && !plan.ok && 'blocker' in plan ? plan.blocker : null, this.editor.network.ground);
    this.editor.showLabel(p.x, p.y, lines, s ? this.screenDirectionTo(p, s.position, h.elevation) : null);
  }

  /** 屏幕上从光标 p 指向地面点 target 的方向（单位向量）：用光标处屏幕右、下各 40 像素在地面上的位移换算；取不到地面点时为 null。 */
  private screenDirectionTo(p: { x: number; y: number }, target: Vec2, elevation: number): { x: number; y: number } | null {
    const pick = this.ctx?.pickGround.bind(this.ctx);
    if (!pick) return null;
    const o = pick(p.x, p.y, elevation);
    const ex = pick(p.x + 40, p.y, elevation);
    const ey = pick(p.x, p.y + 40, elevation);
    if (!o || !ex || !ey) return null;
    // 解 d = a * (ex - o) + b * (ey - o)，(a, b) 就是屏幕方向（右、下为正）
    const ax = ex.x - o.x;
    const ay = ex.y - o.y;
    const bx = ey.x - o.x;
    const by = ey.y - o.y;
    const det = ax * by - ay * bx;
    if (Math.abs(det) < 1e-9) return null;
    const dx = target.x - o.x;
    const dy = target.y - o.y;
    const a = (dx * by - dy * bx) / det;
    const b = (ax * dy - ay * dx) / det;
    const len = Math.hypot(a, b);
    return len < 1e-9 ? null : { x: a / len, y: b / len };
  }
}

/** 路端（只连一条路段的节点）向外的方向；不是路端时为 null。 */
function roadEndOutward(net: EditorContext['network'], p: Pick<PlacedPoint, 'target'>): Vec2 | null {
  if (p.target.kind !== 'node') return null;
  const n = net.getNode(p.target.nodeId);
  if (!n || n.segments.length !== 1) return null;
  return scale(outgoingTangent(net, n.segments[0]!, n.id), -1);
}

/** 沿已有道路正上方的新路虚影：每段一个，高程与 planAlongRoad 相同（贴地时中间节点落在地面上）。 */
function alongPreview(path: readonly CubicBezier[], req: Parameters<typeof computeRoadPreview>[0]) {
  const lengths = path.map((bz) => buildSampledCurve(bz).length);
  const total = lengths.reduce((a, b) => a + b, 0);
  const zs = [req.startElevation];
  let acc = 0;
  for (const l of lengths) {
    acc += l;
    zs.push(req.startElevation + ((req.endElevation - req.startElevation) * acc) / total);
  }
  zs[zs.length - 1] = req.endElevation;
  if (req.profile === 'terrain') for (let k = 1; k < path.length; k++) zs[k] = req.ground.heightAt(path[k - 1]!.p3.x, path[k - 1]!.p3.y);
  return path.map((bz, k) => computeRoadPreview({ ...req, start: bz.p0, end: bz.p3, cubic: [bz.p1, bz.p2], control: null, startElevation: zs[k]!, endElevation: zs[k + 1]! }));
}

type MarkerName = 'ring' | 'dot' | 'cross' | 'diamond' | 'guideDot';

interface GuideLineObject {
  /** 暗晕和虚线，一起摆放。 */
  readonly group: Group;
  readonly dash: GuideLineMaterial;
  readonly halo: GuideLineMaterial;
  /** 暗晕、虚线两条线：直线引导线共用单位线段几何，弯曲的偏移线换成 curved。 */
  readonly lines: readonly [Line2, Line2];
  curved: LineGeometry;
  /** curved 的点数。 */
  curvedPoints: number;
}

const UNIT_X = new Vector3(1, 0, 0);
const PROJECT_TMP = new Vector3();

function markerFor(h: SnapResult): MarkerName | null {
  switch (h.kind) {
    case 'node':
    case 'junction-align':
      return 'ring';
    case 'segment':
    case 'along-segment':
      return 'dot';
    case 'grid':
      return 'cross';
    case 'guide-intersection':
      return 'diamond';
    case 'extension':
    case 'perpendicular':
    case 'parallel':
    case 'angle':
      return 'guideDot';
    case 'free':
      return null;
  }
}
