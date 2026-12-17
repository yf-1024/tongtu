import type { Changeset } from '../core/commands/Changeset';
import { type CubicBezier, bezierTangent } from '../core/math/bezier';
import type { Vec2 } from '../core/math/types';
import { distance, normalize, sub } from '../core/math/vec';
import { BUILTIN_CROSS_SECTIONS, isCollectorSection } from '../core/network/crossSections';
import type { CrossingChoice, CrossingMark, WaterChoice } from '../core/network/crossingRoad';
import { isCombinedSectionId } from '../core/network/combinedSection';
import { type PlanResult, findSnap } from '../core/network/operations';
import { type ParallelGroup, type ParallelPlanResult, findParallelGroup, findParallelGroupNear } from '../core/network/parallelRoad';
import type { JunctionLanes } from '../core/network/rampTypes';
import { MIN_HEIGHT_ABOVE_GROUND } from '../core/network/rules';
import type { NodeId } from '../core/network/types';
import type { AlongPoint, PlacedPoint, SnapResult, SnapSettings } from '../core/snapping/types';
import type { EditorContext, HintText } from './EditorContext';
import { resetNotice } from './hints';
import { type XrayDemand, type XrayDemandSource } from './xrayDemand';
import { RampPen } from './RampPen';
import { computeHover, snapRadius } from './roadPenHover';
import { RoadToolOverlay } from './RoadToolOverlay';
import { RampStateView } from './roadRampState';
import type { RefLineCache } from './roadCurveSolve';
import { type CrossingNotes, planParallel, planSingle, roadPreview } from './roadPenPlan';
import { PenEntry, type EntryHost } from './roadPenEntry';
import { entryLines, penLabel } from './roadPenLabel';
import { curvePieces, freeChosen, freeOn, isRamp, parallelOn, penPieces, penRole, radiusPresets, rampPenOn } from './roadPenQueries';
import { MAX_DRAW_HEIGHT, MIN_PICK_DISTANCE, type CurveSolve, type DragEnd, type PenState, type PointerState, type RoadMode, type RoadToolSettings } from './roadPenTypes';
import { changesetPreview, plannedPreview, planProfile } from './roadPlanPreview';
import {
  CONTINUE_HINT, COLLECTOR_IDLE_HINT, CURVE_END_HINT, CURVE_IDLE_HINT, END_HINT, FREE_CONTROL_HINT, FREE_END_HINT, FREE_FALLBACK_HINT, FREE_IDLE_HINT,
  FREE_RAMP_NOTE, IDLE_HINT, PARALLEL_IDLE_HINT, RAMP_IDLE_HINT,
} from './roadToolHints';
import { screenDirectionTo } from './screenDirection';
import type { Tool, ToolContext, ToolPointerEvent } from './Tool';

/** 上一次规划耗时超过此值（毫秒）时降频。 */
const SLOW_PLAN_MS = 30;
const SLOW_PLAN_INTERVAL_MS = 150;
/** 修完一笔、终点节点被合掉时，在终点位置找合成后的路段（或一对端头）的半径（米）。 */
const CONTINUE_SNAP_RADIUS = 0.5;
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
  private readonly refLineCache: RefLineCache = { current: null };
  /** 曲线模式（单幅）随光标每次重新求的线形；折角（Shift）、两端都没有方向（第一笔）或还没到放终点时为 null。 */
  private curve: CurveSolve | null = null;
  /** Tab 切换的候选序号（0 是默认候选）。 */
  private candidateIndex = 0;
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
  /** 最近一次规划里的交叉信息（每个道路交点和每个水段），预览标签用。 */
  private readonly crossingNotes: CrossingNotes = { marks: [] };
  /** 这一笔各交点、各水段选定的交叉方式；修完一笔、放弃或复位时清空。 */
  private crossingChoices: CrossingChoice[] = [];
  private waterChoices: WaterChoice[] = [];
  /** 预览里当前显示的标签数据（和鼠标指向的序号）。 */
  private crossingMarks: readonly CrossingMark[] = [];
  private crossingActive = -1;
  private readonly typed = new PenEntry();
  private readonly rampState = new RampStateView();
  private readonly overlay: RoadToolOverlay;
  private readonly ramp: RampPen;
  /** 抽出去的规划、求解、标签函数读取本笔状态用的只读视图。 */
  private readonly pen: PenState;

  constructor(
    private readonly editor: EditorContext,
    private readonly onSettingsChange: (s: RoadToolSettings) => void,
    /** 吸附开关归界面所有（玩家偏好），每次查询时读取。 */
    private readonly getSnapSettings: () => SnapSettings,
  ) {
    this.overlay = new RoadToolOverlay(editor);
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const t = this;
    this.pen = {
      editor,
      get settings() { return t.settings; },
      get start() { return t.start; },
      get actualStart() { return t.actualStart; },
      get startAlong() { return t.startAlong; },
      get startGroup() { return t.startGroup; },
      get hover() { return t.hover; },
      get curve() { return t.curve; },
      get alongPath() { return t.alongPath; },
      get control() { return t.control; },
      get controlElevation() { return t.controlElevation; },
      get dragEnd() { return t.dragEnd; },
      get prevDir() { return t.prevDir; },
      get candidateIndex() { return t.candidateIndex; },
      get lockedRadius() { return t.typed.lockedRadius; },
      get gradePercent() { return t.typed.gradePercent; },
      get entry() { return t.typed.entry; },
      get freeFallback() { return t.freeFallback; },
      get alongSkipped() { return t.alongSkipped; },
      get crossingChoices() { return t.crossingChoices; },
      get waterChoices() { return t.waterChoices; },
    };
    this.ramp = new RampPen({
      editor,
      inputs: () => ({
        crossSectionId: this.settings.crossSectionId,
        junctionLanes: this.settings.junctionLanes,
        designSpeedKmh: this.settings.rampSpeedKmh,
        height: this.settings.height,
        lockedRadius: this.typed.lockedRadius,
        gradePercent: this.typed.gradePercent,
        snap: this.getSnapSettings(),
        extraLines: entryLines(this.pen),
      }),
      // 修完一条匝道：reset 里把过水快捷方式和已放下的起点一起复位
      done: () => this.reset(),
    });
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
    const wasRamp = isRamp(this.pen);
    const wasParallel = parallelOn(this.pen);
    this.updateSettings({ crossSectionId: id, rampSpeedKmh });
    // 主辅路卡片和普通卡片之间切换时平行是否生效会变，起点按旧方式放下的（整组路端、沿线）放弃
    if (wasParallel !== parallelOn(this.pen) && this.start) this.reset();
    this.candidateIndex = 0;
    this.control = null;
    // 升级工具也用这张卡片选目标：修路笔不是当前工具时不动提示
    if (this.ctx && !wasRamp && isRamp(this.pen) && freeChosen(this.pen)) this.editor.notify(FREE_RAMP_NOTE, 'info');
    // 换了横断面：正在画的匝道（按旧横断面规划）放弃
    this.ramp.reset();
    if (this.ctx && !this.start) this.editor.setHint(this.idleHint());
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
    if (curveFree && this.settings.mode === 'curve' && isRamp(this.pen)) this.editor.notify(FREE_RAMP_NOTE, 'info');
    this.editor.setHint(this.start ? this.drawHint() : this.idleHint());
  }

  /** 正在画的路的起点（核心坐标），给测试和外部查询用；没有时为 null。 */
  get startPoint(): PlacedPoint | null {
    return this.start;
  }

  /** 当前按坡度建造的坡度（%）；没设时为 null，给测试和外部查询用。 */
  get gradeSetting(): number | null {
    return this.typed.gradePercent;
  }

  /** 正在键入的坡度文本，没在输入坡度时为 null。 */
  get gradeInput(): string | null {
    return this.typed.entry?.kind === 'grade' ? this.typed.entry.text : null;
  }

  /** 锁定的圆弧半径（米）；自动时为 null。 */
  get radiusSetting(): number | null {
    return this.typed.lockedRadius;
  }

  /** 正在键入的半径文本，没在输入半径时为 null。 */
  get radiusInput(): string | null {
    return this.typed.entry?.kind === 'radius' ? this.typed.entry.text : null;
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
    this.overlay.attach(ctx);
    this.ramp.activate(ctx);
    this.reset();
    this.overlay.hideMarkers();
  }

  deactivate(): void {
    this.ramp.deactivate();
    this.overlay.detach();
    this.editor.hideLabel();
    this.profileStale = false;
    this.editor.showProfile(null);
    // app 切换工具时清掉状态栏读数，下次启用要重新写
    this.rampState.reading = null;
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
    // 点在交点标签上：只切换这一个交点（平交 / 下穿 / 上跨，水面桥 / 隧道），不落点
    if (this.toggleCrossingAt(e.screenX, e.screenY)) {
      this.markDirty();
      return;
    }
    if (rampPenOn(this.pen) && this.ramp.pointerDown(e, this.start)) {
      this.markDirty();
      return;
    }
    this.refreshHover();
    const h = this.hover;
    if (!h) return;

    const role = penRole(this.pen);
    if (role === 'start') {
      const group = parallelOn(this.pen) ? findParallelGroupNear(this.editor.network, h.position, snapRadius(this.editor), h.elevation) : null;
      if (group) {
        // 从一组平行路的路端续画：笔线从整组中心出发
        this.start = { target: { kind: 'point', position: group.position }, position: group.position, elevation: group.elevation };
      } else if (parallelOn(this.pen)) {
        // 平行路的起点只是空地上的点，不接单个路网对象
        this.start = { target: { kind: 'point', position: h.position }, position: h.position, elevation: h.elevation, ...(h.parallelTo ? { parallelTo: h.parallelTo } : {}) };
      } else {
        this.start = { target: h.target, position: h.position, elevation: h.elevation, ...(h.align ? { align: h.align } : {}), ...(h.parallelTo ? { parallelTo: h.parallelTo } : {}) };
      }
      this.startAlong = parallelOn(this.pen) ? null : (h.along ?? null);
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
    if (this.settings.mode === 'curve' && !freeOn(this.pen)) {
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
    if (parallelOn(this.pen)) this.confirmParallel(s, h);
    else this.confirmSingle(s, h);
  }

  private confirmSingle(s: PlacedPoint, h: SnapResult): void {
    const path = this.alongPath ?? curvePieces(this.pen);
    const result = planSingle(this.pen, this.crossingNotes, s, h);
    if (!result.ok) {
      this.editor.notify(result.blocker?.text ?? result.errors.join('；'), 'error', result.blocker?.detail);
      this.plan = result;
      this.planDirty = false;
      return;
    }
    const dir = path ? bezierTangent(path[path.length - 1]!, 1) : normalize(sub(h.position, s.position));
    this.editor.execute('修路', result.changeset);
    this.onBuilt?.(result.newSegmentIds[0]!);
    const reset = resetNotice(result);
    if (result.warnings.length > 0) {
      const detail = result.warnings.flatMap((w) => (result.warningDetails?.[w] ? [result.warningDetails[w]!] : [])).join('；');
      this.editor.notify(`已修路：${result.warnings.join('；')}${reset ? `；${reset}` : ''}`, 'warn', detail || undefined);
    } else if (reset) {
      this.editor.notify(reset, 'info');
    }
    this.clearCrossingChoices();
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
    if (this.ramp.cancel()) {
      if (!this.ramp.active) this.clearCrossingChoices();
      return;
    }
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
    if (this.typed.lockedRadius !== null) {
      this.typed.lockedRadius = null;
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
    const entryHost: EntryHost = {
      radiusAllowed: () => rampPenOn(this.pen) || this.settings.mode === 'curve',
      notify: (text) => this.editor.notify(text, 'info'),
      presets: () => radiusPresets(this.pen),
      changed: (resetCandidate) => {
        if (resetCandidate) this.candidateIndex = 0;
        this.markDirty();
      },
    };
    if (this.typed.handleKey(e, entryHost)) return true;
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
        return this.toggleFocusedCrossing();
      case 'Digit4':
      case 'Numpad4':
        // 出入口车道数只对 2 车道匝道有意义（面板上也只在这时出现开关）
        if (!isRamp(this.pen) || !this.ramp.isDoubleRamp()) return false;
        this.setJunctionLanes(this.settings.junctionLanes === 'double' ? 'single' : 'double');
        return true;
      case 'Tab':
        if (rampPenOn(this.pen) || this.settings.mode !== 'curve') return false;
        // 自由子模式只有一个解；在这里累加会让退回自动时直接跳到别的候选
        if (freeOn(this.pen) && !this.freeFallback) return true;
        this.candidateIndex++;
        this.markDirty();
        return true;
      case 'Digit1':
      case 'Numpad1':
        if (rampPenOn(this.pen)) return false;
        this.setMode('straight');
        return true;
      case 'Digit2':
      case 'Numpad2':
        if (rampPenOn(this.pen)) {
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
    if (rampPenOn(this.pen)) {
      this.profileStale = false;
      if (this.ramp.update(this.pointer, this.start, this.overCrossingLabel())) {
        this.showRampState();
        this.updateCrossingFocus();
        return;
      }
    } else if (this.ramp.mode !== 'none') {
      this.ramp.reset();
      this.ramp.update(null, null);
    }
    if (this.rampState.hide(this.editor, this.overlay)) {
      // 匝道笔不再认领：普通路的悬停、预览、标签重新算
      this.editor.setHint(this.start ? this.continueHint() : this.idleHint());
      this.crossingMarks = [];
      this.crossingActive = -1;
      this.overlay.setCrossingLabels([], -1);
      this.markDirty();
    }
    if (this.inputDirty) {
      this.inputDirty = false;
      // 指针移到交点标签上时不动终点：标签在交点上，光标落到标签处会让终点跟着靠近交点、标签消失，点不到它
      if (!this.overCrossingLabel()) {
        this.refreshHover();
        this.refreshPreview();
      }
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
    this.updateCrossingFocus();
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
    if (rampPenOn(this.pen)) return isCollectorSection(this.settings.crossSectionId) ? COLLECTOR_IDLE_HINT : RAMP_IDLE_HINT;
    if (parallelOn(this.pen)) return PARALLEL_IDLE_HINT;
    if (this.settings.mode !== 'curve') return IDLE_HINT;
    return this.settings.curveFree ? FREE_IDLE_HINT : CURVE_IDLE_HINT;
  }

  /** 放下起点之后的提示。 */
  private drawHint(): HintText {
    if (freeOn(this.pen)) return this.freeHint();
    return this.settings.mode === 'curve' ? CURVE_END_HINT : END_HINT;
  }

  /** 修完一笔、接着画时的提示。 */
  private continueHint(): HintText {
    if (freeOn(this.pen)) return this.freeHint();
    return this.settings.mode === 'curve' ? CURVE_END_HINT : CONTINUE_HINT;
  }

  /** 自由子模式放下起点之后：放控制点、放终点，或终点接路端按自动求。 */
  private freeHint(): HintText {
    if (!this.control) return FREE_CONTROL_HINT;
    return this.freeFallback ? FREE_FALLBACK_HINT : FREE_END_HINT;
  }

  private reset(): void {
    this.clearCrossingChoices();
    this.ramp.reset();
    this.overlay.setRampCrossings([]);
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
    this.crossingMarks = [];
    this.crossingActive = -1;
    if (this.overlay.hasCrossingLabels) this.overlay.setCrossingLabels([], -1);
    this.markDirty();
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

  private refreshHover(): void {
    const r = computeHover(this.pen, { pointer: this.pointer, ctx: this.ctx, snap: this.getSnapSettings(), startOnGrid: this.startOnGrid, refLineCache: this.refLineCache });
    this.actualStart = r.actualStart;
    this.hover = r.hover;
    this.alongPath = r.alongPath;
    this.curve = r.curve;
    this.alongSkipped = r.alongSkipped;
    if (r.freeFallback !== this.freeFallback) {
      this.freeFallback = r.freeFallback;
      if (this.start) this.editor.setHint(this.drawHint());
    }
  }

  private refreshPreview(): void {
    const h = this.hover;
    this.overlay.showHover(h, penRole(this.pen), this.settings.crossSectionId);
    const s = this.actualStart;
    this.overlay.showTangentLines(s, h, penRole(this.pen), this.control, this.controlElevation);
    const cs = this.editor.network.getCrossSection(this.settings.crossSectionId);
    // 放控制点时还没有路：只画切线
    if (!s || !h || !cs || penRole(this.pen) === 'control' || distance(s.position, h.position) < MIN_PICK_DISTANCE) {
      this.overlay.setPreview([]);
      if (!s) this.plan = null;
      return;
    }
    const p = roadPreview(this.pen, s, h, cs);
    this.overlay.setPreview(p?.geoms ?? [], p?.underground ?? false);
  }

  /** 地下视图自动打开：高度为负、这一笔预览有隧道部分，或某个交点是下穿、水段是隧道。 */
  xrayDemand(): XrayDemand | null {
    const marks = rampPenOn(this.pen) ? this.ramp.waterMarks : this.crossingNotes.marks;
    const under = marks.some((m) => m.mode === 'under');
    return this.settings.height < 0 || this.overlay.previewUnderground || under ? { circle: true, segments: [] } : null;
  }

  private confirmParallel(s: PlacedPoint, h: SnapResult): void {
    const result = planParallel(this.pen, this.crossingNotes, s, h);
    if (!result.ok) {
      this.editor.notify(result.blocker?.text ?? result.errors.join('；'), 'error', result.blocker?.detail);
      this.plan = result;
      this.planDirty = false;
      return;
    }
    const pieces = penPieces(this.pen, s, h);
    const dir = bezierTangent(pieces[pieces.length - 1]!, 1);
    this.clearCrossingChoices();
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
    this.crossingNotes.marks = [];
    const h = this.hover;
    const s = this.actualStart;
    if (!s || !h || penRole(this.pen) !== 'end' || distance(s.position, h.position) < MIN_PICK_DISTANCE) {
      this.plan = null;
      this.taperLengths = [];
      this.overlay.setTone('info');
      this.editor.showProfile(null);
      return;
    }
    const t0 = performance.now();
    this.plan = parallelOn(this.pen) ? planParallel(this.pen, this.crossingNotes, s, h) : planSingle(this.pen, this.crossingNotes, s, h);
    this.lastPlanMs = performance.now() - t0;
    this.publishProfile();
    const tone = !this.plan.ok ? 'error' : this.plan.warnings.length > 0 ? 'warn' : 'ok';
    this.overlay.setTone(tone);
    this.taperLengths = [];
    // 自动合幅时虚影换成规划结果：组合路段和合幅点只在规划里才有
    if (this.plan.ok && this.plan.changeset.segments.added.some((x) => isCombinedSectionId(x.crossSectionId))) this.showChangesetPreview(this.plan.changeset);
    else if (this.plan.ok && !parallelOn(this.pen)) this.showPlannedPreview(this.plan as PlanResult & { ok: true }, !!(s.align || h.align));
    else if (this.plan.ok && (this.plan as ParallelPlanResult & { ok: true }).roads.some((r) => r.ramp)) this.showChangesetPreview(this.plan.changeset);
  }

  /** 这一笔不全在地面上（离地高度不为 0、用了坡度、有立体交叉）时显示只读的纵断面图。平行和匝道笔不显示。 */
  private publishProfile(): void {
    const plan = this.plan;
    if (!plan || !plan.ok || parallelOn(this.pen) || isRamp(this.pen)) {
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
    this.editor.showProfile(planProfile(this.editor.network, plan as PlanResult & { ok: true }));
  }

  /** 虚影换成规划结果里的几何：自动合幅、平行匝道有出入口时用 changesetPreview，变宽点和弯道用 plannedPreview。 */
  private showChangesetPreview(changeset: Changeset): void {
    const p = changesetPreview(this.editor.network, changeset);
    this.overlay.setPreview(p.geoms, p.underground);
  }

  private showPlannedPreview(plan: PlanResult & { ok: true }, transition: boolean): void {
    const p = plannedPreview(this.editor.network, plan, transition);
    if (!p) return;
    this.taperLengths.push(...p.tapers);
    this.overlay.setPreview(p.geoms);
  }

  /** 匝道笔认领指针时：隐藏普通路的悬停标记、引导线和预览，显示匝道笔的状态栏提示和高差标注。 */
  private showRampState(): void {
    if (this.rampState.show(this.ramp, this.editor, this.overlay, penRole(this.pen), this.settings.crossSectionId)) {
      this.hover = null;
      this.plan = null;
    }
    const marks = this.ramp.waterMarks;
    if (marks !== this.crossingMarks) {
      this.crossingMarks = marks;
      this.crossingActive = -1;
      this.overlay.setCrossingLabels(marks, -1);
    }
  }

  private refreshLabel(): void {
    const p = this.pointer;
    const h = this.hover;
    if (!p || !h) {
      this.editor.hideLabel();
      this.overlay.blockerRing.hide();
      this.crossingMarks = [];
      this.crossingActive = -1;
      if (this.overlay.hasCrossingLabels) this.overlay.setCrossingLabels([]);
      return;
    }
    const label = penLabel(this.pen, h, this.plan, this.crossingNotes, this.taperLengths);
    this.crossingMarks = label.crossings;
    this.crossingActive = -1;
    this.overlay.setCrossingLabels(label.crossings, -1);
    const plan = this.plan;
    const s = this.actualStart;
    this.overlay.blockerRing.show(this.ctx?.overlay ?? null, plan && !plan.ok && 'blocker' in plan ? plan.blocker : null, this.editor.network.ground);
    this.editor.showLabel(p.x, p.y, label.lines, s ? screenDirectionTo(this.ctx, p, h.elevation, s.position) : null);
  }

  /** 清掉这一笔的逐交点选择（修完一笔、放弃或复位）。 */
  private clearCrossingChoices(): void {
    this.crossingChoices = [];
    this.waterChoices = [];
  }

  /** 指针在哪个交点标签上（标签画在交点正上方，命中范围按标签大小留余量）；没有时为 -1。 */
  private crossingAt(x: number, y: number): number {
    let best = -1;
    let bestD = 28;
    this.crossingMarks.forEach((m, i) => {
      const p = this.overlay.screenPoint(m.position, Math.max(m.newElevation, m.otherElevation));
      if (!p) return;
      const d = Math.hypot(x - p.x, y - (p.y - 14));
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  }

  /** 正在画终点（或匝道笔有可点水段标签）且指针在某个交点标签上（这时保留上一次悬停和标签，只切换交点）。 */
  private overCrossingLabel(): boolean {
    if (!this.pointer || this.crossingMarks.length === 0) return false;
    if (!rampPenOn(this.pen) && (!this.start || penRole(this.pen) !== 'end')) return false;
    return this.crossingAt(this.pointer.x, this.pointer.y) >= 0;
  }

  /** 每帧更新鼠标指向的交点标签（高亮并显示 3）。 */
  private updateCrossingFocus(): void {
    if (this.crossingMarks.length === 0) return;
    const p = this.pointer;
    const active = p ? this.crossingAt(p.x, p.y) : -1;
    if (active === this.crossingActive) return;
    this.crossingActive = active;
    this.overlay.setCrossingActive(active);
  }

  /** 切换预览里第 index 个交点（标签、按 3 都走这里）；没指向任何交点时返回 false。 */
  toggleCrossing(index: number): boolean {
    const m = this.crossingMarks[index];
    if (!m) return false;
    this.toggleMark(m);
    this.markDirty();
    return true;
  }

  /** 按 3：切换鼠标指向的交点；没有指向的返回 false。 */
  private toggleFocusedCrossing(): boolean {
    const p = this.pointer;
    if (!p) return false;
    return this.toggleCrossing(this.crossingAt(p.x, p.y));
  }

  /** 点在标签上：切换这个交点，返回 true（这一下不落点）。 */
  private toggleCrossingAt(x: number, y: number): boolean {
    return this.toggleCrossing(this.crossingAt(x, y));
  }

  /** 道路交点：平交 → 下穿 → 上跨 → 平交；水段：桥 ⇄ 隧道。 */
  private toggleMark(m: CrossingMark): void {
    if (m.water !== undefined) {
      if (rampPenOn(this.pen)) {
        this.ramp.toggleWater(m.index);
        return;
      }
      const mode = m.water === 'bridge' ? 'tunnel' : 'bridge';
      this.waterChoices = [...this.waterChoices.filter((c) => c.index !== m.index), { index: m.index, mode }];
      return;
    }
    if (m.segmentId === undefined) return;
    const mode = m.mode === 'level' ? 'under' : m.mode === 'under' ? 'over' : 'level';
    this.crossingChoices = [
      ...this.crossingChoices.filter((c) => !(c.segmentId === m.segmentId && c.index === m.index)),
      { segmentId: m.segmentId, index: m.index, mode },
    ];
  }
}
