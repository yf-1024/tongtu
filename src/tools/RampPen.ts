import { distance } from '../core/math/vec';
import { isCollectorSection } from '../core/network/crossSections';
import type { RampRadiusSpan } from '../core/network/rampPath';
import type { RampForkResult } from '../core/network/rampFork';
import type { RampSiteCheck } from '../core/network/rampSite';
import type { RampPlanResult } from '../core/network/rampTypes';
import type { PlacedPoint, RoadCrossing, SnapResult } from '../core/snapping/types';
import type { HintText, StatusReading } from './EditorContext';
import { HEIGHT_KEYS, cancelKeys } from './hints';
import type { ToolContext, ToolPointerEvent } from './Tool';
import { addVia, confirmConnect, confirmEntry, confirmFar, finishAtLastVia, pickStart } from './rampPenConfirm';
import { refreshHover, validateSite } from './rampPenHover';
import { refreshLabel, refreshMarkers } from './rampPenLabel';
import { clearVisuals, refreshReading, runPlan } from './rampPenPlan';
import { type ConnectPlan, FINISH_PICK_DISTANCE, type PointerState, type RampMode, type RampPenHost, RampPenState, SLOW_PLAN_MS, type Solve } from './rampPenState';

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
export class RampPen {
  private readonly pen: RampPenState;

  constructor(host: RampPenHost) {
    this.pen = new RampPenState(host);
  }

  get mode(): RampMode {
    return this.pen.mode;
  }

  /** 上一次规划慢时，两次规划之间至少隔这么久（毫秒）；测试里设为 0，让每次移动都重新规划。 */
  get slowPlanIntervalMs(): number {
    return this.pen.slowPlanIntervalMs;
  }

  set slowPlanIntervalMs(ms: number) {
    this.pen.slowPlanIntervalMs = ms;
  }

  markDirty(): void {
    this.pen.markDirty();
  }

  /** 放弃正在画的匝道，回到没选起点的状态。 */
  reset(): void {
    this.pen.reset();
  }

  /** 选的匝道横断面是 2 车道：出入口车道数可选。 */
  isDoubleRamp(crossSectionId?: string): boolean {
    return this.pen.isDoubleRamp(crossSectionId);
  }

  /** 出口或分岔已经选了起点、正在画。 */
  get active(): boolean {
    return this.pen.site !== null || this.pen.fork !== null;
  }

  /** 匝道笔认领当前指针：RoadTool 不再按普通路处理。 */
  get claims(): boolean {
    return this.pen.mode !== 'none';
  }

  /** 已放下的中间点个数，给测试用。 */
  get viaCount(): number {
    return this.pen.strokes.length;
  }

  get lastPlan(): RampPlanResult | null {
    return this.pen.plan;
  }

  get lastConnectPlan(): ConnectPlan | null {
    return this.pen.connectPlan;
  }

  get lastForkPlan(): RampForkResult | null {
    return this.pen.forkPlan;
  }

  get lastSiteCheck(): RampSiteCheck | null {
    return this.pen.siteCheck;
  }

  get lastRadiusSpans(): readonly RampRadiusSpan[] {
    return this.pen.radiusSpans;
  }

  /** 最近一次线形求解，给测试和 RoadTool 的标签用。 */
  get lastSolve(): Solve | null {
    return this.pen.solve;
  }

  /** 预览线形与已有道路的立体交叉，给 RoadTool 画高差标注。 */
  get crossings(): readonly RoadCrossing[] {
    return this.pen.crossingList;
  }

  /** 状态栏的立交占地：本笔规划通过时含预览中的匝道，否则是起点或光标处主线附近的那座；没有时 null。 */
  get statusReading(): StatusReading | null {
    return this.pen.reading;
  }

  /** 提示随它变（模式、分岔的第几条分支）。 */
  get hintKey(): string {
    return `${this.pen.mode}:${this.pen.forkFirst ? 2 : 1}:${this.pen.hoverFork !== null}:${this.pen.collectorStart()}:${this.pen.mode === 'connect' && this.pen.hoverSite !== null && this.pen.isCollector(this.pen.hoverSite)}`;
  }

  /** 状态栏提示；不认领时 null。 */
  hint(): HintText | null {
    switch (this.pen.mode) {
      case 'none':
        return null;
      case 'site':
        if (isCollectorSection(this.pen.host.inputs().crossSectionId) && !this.pen.hoverFork) {
          return (d) =>
            `修集散车道：点击放下起点（单幅快速路右侧，从这里分出；靠近对面匝道口时对齐，按住 Alt 不对齐）· 点在中心线左侧是左侧出口，不是集散车道 · 点双车道匝道的断头修分岔 · ${HEIGHT_KEYS} · ${cancelKeys(d)} 退出`;
        }
        return (d) => `点击放下分流点修出口（单幅快速路或匝道上，点左侧是左侧出口；右侧靠近对面匝道口时对齐，按住 Alt 不对齐）· 点双车道匝道的断头修分岔 · ${cancelKeys(d)} 退出`;
      case 'entry':
        return (d) => `点击放下合流点，修入口 · 靠近对面匝道口时对齐 · R 半径 · ${cancelKeys(d)} 取消`;
      case 'connect':
        if (this.pen.hoverSite !== null && this.pen.isCollector(this.pen.hoverSite)) return (d) => `点击放下终点，修集散车道 · ${cancelKeys(d)} 撤回`;
        return (d) => `点击放下合流点，修连接匝道（两端相切）· R 半径 · ${cancelKeys(d)} 撤回`;
      case 'fork':
        return (d) =>
          `修匝道分岔 第 ${this.pen.forkFirst ? 2 : 1} 条分支：点空地放中间点；点在已有道路上或双击、Enter 画完这条分支 · ${HEIGHT_KEYS} · Backspace 或 ${cancelKeys(d)} 撤回`;
      case 'draft':
        return (d) =>
          `修匝道：点空地放中间点；点主线修入口（光标点在路面上就接主线，用主线高程；上跨、下穿的中间点放在路面外）；不接主线时点已有道路、双击或 Enter 在空地完成 · R 半径 · G 坡度 · ${HEIGHT_KEYS} · Backspace 或 ${cancelKeys(d)} 撤回`;
      case 'exit':
        if (this.pen.collectorStart()) {
          return (d) => `修集散车道：在同一条主线右侧下游点击放下终点（从这里汇回主线）；点空地按出口画 · ${HEIGHT_KEYS} · Backspace 或 ${cancelKeys(d)} 撤回`;
        }
        return (d) =>
          `修出口：点空地放中间点、接着画下一笔；点已有道路的端头、路段，双击或 Enter 在空地完成；点另一处主线修连接匝道（光标点在路面上就接主线；上跨、下穿的中间点放在路面外）· R 半径 · G 坡度 · ${HEIGHT_KEYS} · Backspace 或 ${cancelKeys(d)} 撤回`;
    }
  }

  activate(ctx: ToolContext): void {
    this.pen.ctx = ctx;
    ctx.overlay.add(...Object.values(this.pen.markers));
    this.pen.lastRevision = this.pen.editor.revision;
    this.pen.reset();
  }

  deactivate(): void {
    for (const m of Object.values(this.pen.markers)) m.removeFromParent();
    for (const m of this.pen.viaMarkers) m.removeFromParent();
    this.pen.viaMarkers.length = 0;
    clearVisuals(this.pen);
    this.pen.pointer = null;
    this.pen.mode = 'none';
    this.pen.ctx = null;
  }

  /** 返回 true：事件已处理，RoadTool 不再按普通路处理。 */
  pointerDown(e: ToolPointerEvent, start: PlacedPoint | null): boolean {
    this.pen.pointer = { x: e.screenX, y: e.screenY, alt: e.altKey };
    this.pen.start = start;
    refreshHover(this.pen);
    switch (this.pen.mode) {
      case 'none':
        return false;
      case 'site':
        pickStart(this.pen);
        return true;
      case 'entry':
        confirmEntry(this.pen);
        return true;
      case 'connect':
        confirmConnect(this.pen);
        return true;
      case 'exit':
      case 'fork':
      case 'draft': {
        const far = this.pen.hoverFar;
        if (!far) return true;
        if (far.target.kind !== 'point') {
          confirmFar(this.pen, far);
          return true;
        }
        // 在最后一个中间点上再点一次：在那里完成
        if (this.onLastVia(far)) {
          finishAtLastVia(this.pen);
          return true;
        }
        addVia(this.pen, far);
        return true;
      }
    }
  }

  /** Enter：在最后一个中间点或光标处完成。 */
  finish(): boolean {
    refreshHover(this.pen);
    if (!this.active && this.pen.mode !== 'draft' && this.pen.mode !== 'entry') return false;
    if (this.pen.mode === 'connect') {
      confirmConnect(this.pen);
      return true;
    }
    if (this.pen.mode === 'entry') {
      confirmEntry(this.pen);
      return true;
    }
    const far = this.pen.hoverFar;
    // 光标还停在最后一个中间点上：在光标处完成会是一笔零长度的路，按在那个中间点完成
    if (this.pen.strokes.length > 0 && (!far || (far.target.kind === 'point' && this.onLastVia(far)))) {
      finishAtLastVia(this.pen);
      return true;
    }
    if (far) confirmFar(this.pen, far);
    return true;
  }

  /** 吸附后的远端是空地上的点、并且就在最后一个中间点上（按光标或落点的距离判断）。 */
  private onLastVia(far: SnapResult): boolean {
    const last = this.pen.strokes[this.pen.strokes.length - 1]?.end;
    if (!last) return false;
    const tol = Math.max(FINISH_PICK_DISTANCE, this.pen.snapRadius() * 0.5);
    return (this.pen.lastViaCursor !== null && this.pen.hoverCursor !== null && distance(this.pen.lastViaCursor, this.pen.hoverCursor) <= tol) || distance(last.position, far.position) <= tol;
  }

  /** Backspace：撤回最后放下的一个中间点或第一条分支；不退出起点。撤回了返回 true。 */
  back(): boolean {
    if (this.pen.strokes.length > 0) {
      this.pen.strokes.pop();
      this.pen.viaDirections.pop();
      this.pen.lastViaCursor = null;
    } else if (this.pen.forkFirst) {
      this.pen.forkFirst = null;
    } else {
      return false;
    }
    this.pen.markDirty();
    return true;
  }

  /** 右键、Esc：先撤回中间点，没有了就放弃起点。处理了返回 true。 */
  cancel(): boolean {
    if (this.back()) return true;
    if (this.active) {
      this.pen.reset();
      return true;
    }
    return false;
  }

  /** 每帧调用：刷新悬停、规划和预览；返回是否认领指针（false 时 RoadTool 按普通路处理）。 */
  update(pointer: PointerState | null, start: PlacedPoint | null): boolean {
    if (!this.pen.ctx) return false;
    const moved = pointer?.x !== this.pen.pointer?.x || pointer?.y !== this.pen.pointer?.y || pointer?.alt !== this.pen.pointer?.alt;
    this.pen.pointer = pointer;
    if (start !== this.pen.start) {
      this.pen.start = start;
      // 起点换了（修完、取消或撤销）：draft 的中间点属于原来的起点
      if (!this.active) {
        this.pen.strokes = [];
        this.pen.viaDirections = [];
        this.pen.lastViaCursor = null;
      }
      this.pen.markDirty();
    }
    if (moved) this.pen.markDirty();
    if (this.pen.editor.revision !== this.pen.lastRevision) {
      this.pen.lastRevision = this.pen.editor.revision;
      validateSite(this.pen);
      this.pen.markDirty();
    }
    if (this.pen.inputDirty) {
      this.pen.inputDirty = false;
      refreshHover(this.pen);
      this.pen.planDirty = true;
      if (this.pen.mode === 'none') {
        if (this.pen.wasClaiming) clearVisuals(this.pen);
        this.pen.wasClaiming = false;
        return false;
      }
      this.pen.wasClaiming = true;
      refreshMarkers(this.pen);
    }
    if (this.pen.mode === 'none') return false;
    if (this.pen.planDirty) {
      const now = performance.now();
      const interval = this.pen.lastPlanMs > SLOW_PLAN_MS ? this.pen.slowPlanIntervalMs : 0;
      if (now - this.pen.lastPlanAt >= interval) {
        this.pen.planDirty = false;
        this.pen.lastPlanAt = now;
        runPlan(this.pen);
        refreshReading(this.pen);
        refreshLabel(this.pen);
      }
    }
    return true;
  }
}
