import { DoubleSide, Mesh, MeshBasicMaterial, RingGeometry } from 'three';
import { layFlat, toThreeXY } from '../render/coords';
import type { SegmentTrafficPatch } from '../core/network/laneOperations';
import type { ApproachWidening, MidCrossingControl, NodeId, SegmentId } from '../core/network/types';
import type { SegmentEnd } from '../core/geometry/types';
import type { EditorContext } from './EditorContext';
import type { GreenWaveAction } from './greenWaveInfo';
import type { CrosswalkChange, UturnChoice } from '../core/network/junctionDetail';
import { JunctionDetailEditor } from './JunctionDetailEditor';
import { LaneLinkEditor } from './LaneLinkEditor';
import { type SegmentMode, SegmentTrafficEditor, isSegmentMode } from './SegmentTrafficEditor';
import { SignalEditor } from './SignalEditor';
import { MidCrossingEditor } from './MidCrossingEditor';
import { UturnOpeningEditor } from './UturnOpeningEditor';
import type { SignalEditAction } from './signalEditTypes';
import type { Tool, ToolContext, ToolPointerEvent } from './Tool';
import type { TrafficEditInfo, TrafficMode, WideningChange } from './trafficEditTypes';

// 交通工具（docs/modules/traffic-edit.md"模式""交通统计页"）：地图上标出出入口；交通面板的页（模式）决定点击做什么——
// 交通统计页点车查看路线，路口设置、路段设置各页编辑路口和路段。

/** 交通统计页的操作提示：只写这一页独有的操作，退出等快捷键在菜单"快捷键说明"里。 */
const HINT = '左键点车查看路线 · 快捷键见菜单';
/** 出入口标记圆环的外径和环宽（米）。 */
const RING_RADIUS = 4;
const RING_WIDTH = 0.7;
/** 抬高一点，免得与路面深度冲突。 */
const RING_LIFT = 0.05;

/** 交通工具各页（模式）的子编辑器共有的方法。SegmentTrafficEditor 的 enter 多一个模式参数，由 setMode 单独调用。 */
interface ModeEditor {
  enter(ctx: ToolContext, mode?: SegmentMode): void;
  leave(): void;
  hint(): string;
  onPointerMove(e: ToolPointerEvent): void;
  onPointerDown(e: ToolPointerEvent): void;
  onPointerUp?(): void;
  onPointerCancel?(): void;
  cancel(): boolean;
  update(): void;
}

export class TrafficTool implements Tool {
  readonly id = 'traffic';
  private ctx: ToolContext | null = null;
  private lastRevision = -1;
  private readonly markers: Mesh[] = [];
  private readonly geometry = layFlat(new RingGeometry(RING_RADIUS - RING_WIDTH, RING_RADIUS, 40));
  private readonly material = new MeshBasicMaterial({
    color: 0x2ecc71,
    side: DoubleSide,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -8,
  });

  private mode: TrafficMode = 'stats';
  private readonly links: LaneLinkEditor;
  private readonly details: JunctionDetailEditor;
  private readonly segments: SegmentTrafficEditor;
  private readonly signals: SignalEditor;
  private readonly uturns: UturnOpeningEditor;
  private readonly crossings: MidCrossingEditor;

  /**
   * push：把子面板要显示的数据交给 app。
   * embedded 为 true 时是浏览工具里"点选路口"用的那一份：不画出入口环、不改操作提示，选中的路口由浏览工具的点击决定。
   */
  constructor(
    private readonly editor: EditorContext,
    private readonly push: (info: TrafficEditInfo) => void,
    private readonly embedded = false,
  ) {
    this.links = new LaneLinkEditor(editor, () => this.changed());
    this.details = new JunctionDetailEditor(editor, () => this.changed());
    this.segments = new SegmentTrafficEditor(editor, () => this.changed());
    this.signals = new SignalEditor(editor, () => this.changed());
    this.uturns = new UturnOpeningEditor(editor, () => this.changed());
    this.crossings = new MidCrossingEditor(editor, () => this.changed());
  }

  /** 信号模式下选中的路口；其他模式为 null。 */
  get signalNode(): NodeId | null {
    return this.mode === 'signal' ? this.signals.selected : null;
  }

  /** 信号、车道功能、掉头与人行横道页下选中的路口，掉头、横道页下选中的小节点；没有选中为 null。 */
  get selectedJunction(): NodeId | null {
    if (this.mode === 'signal') return this.signals.selected;
    if (this.mode === 'links') return this.links.nodeId;
    if (this.mode === 'detail') return this.details.selected;
    if (this.mode === 'uturn') return this.uturns.selected;
    if (this.mode === 'crossing') return this.crossings.selected;
    return null;
  }

  /** 点到路段上的掉头开口或人行横道节点：切到对应页并选中它。 */
  pickSmallNode(mode: 'uturn' | 'crossing', e: ToolPointerEvent): void {
    if (this.mode !== mode) this.setMode(mode);
    this.current()!.onPointerDown(e);
  }

  /** 编辑工具转来的松开：结束掉头开口、人行横道的按住拖动。 */
  releasePointer(): void {
    this.current()?.onPointerUp?.();
  }

  /** 编辑工具转来的指针取消：放弃正在拖的东西。 */
  cancelPointer(): void {
    this.current()?.onPointerCancel?.();
  }

  /** 点到路口（至少三条路相交）：页签沿用当前的信号或车道功能页，没有就从信号页开始，由该页的编辑器选中并移镜头。 */
  pickJunction(e: ToolPointerEvent): void {
    if (this.mode !== 'signal' && this.mode !== 'links' && this.mode !== 'detail') this.setMode('signal');
    this.current()!.onPointerDown(e);
  }

  private selectIn(id: NodeId): void {
    if (this.mode === 'signal') this.signals.select(id);
    else if (this.mode === 'links') this.links.select(id);
    else if (this.mode === 'detail') this.details.select(id);
  }

  /** 浏览工具把指针移动转来：高亮光标下的路口。 */
  hoverJunction(e: ToolPointerEvent): void {
    if (this.mode === 'signal' || this.mode === 'links' || this.mode === 'detail') this.current()!.onPointerMove(e);
  }

  /** 换页签，保持选中的路口。 */
  switchJunctionPage(mode: TrafficMode): void {
    const id = this.selectedJunction;
    this.setMode(mode);
    if (id !== null) this.selectIn(id);
  }

  /** 车道功能页里点中了车道圆点（并处理了）。 */
  clickLaneDot(e: ToolPointerEvent): boolean {
    return this.mode === 'links' && this.links.nodeId !== null && this.links.clickDot(e);
  }

  /** 取消选中的路口，回到没有选中的状态；原来没有选中返回 false。 */
  clearJunction(): boolean {
    const had = this.selectedJunction !== null;
    // 选中的路口被撤销删掉后模式仍是信号或车道功能，叠加层要一起收掉
    this.setMode('stats');
    return had;
  }

  /** 右键 / Esc：先退选中的车道，再退选中的路口；都没有返回 false。 */
  cancelJunction(): boolean {
    if (this.selectedJunction === null) {
      this.setMode('stats');
      return false;
    }
    if (this.current()!.cancel() && this.selectedJunction !== null) return true;
    this.setMode('stats');
    return true;
  }

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    this.lastRevision = -1;
    this.mode = 'stats';
    this.changed();
  }

  deactivate(): void {
    this.leaveMode();
    this.mode = 'stats';
    this.clearMarkers();
    this.ctx = null;
    this.changed();
  }

  setMode(mode: TrafficMode): void {
    if (!this.ctx || mode === this.mode) return;
    this.leaveMode();
    this.mode = mode;
    this.current()?.enter(this.ctx, isSegmentMode(mode) ? mode : undefined);
    this.changed();
  }

  setTurnBan(segmentId: SegmentId, turn: 'left' | 'uturn', banned: boolean): void {
    if (this.mode === 'links') this.links.setTurnBan(segmentId, turn, banned);
  }

  resetLaneLinks(): void {
    if (this.mode === 'links') this.links.resetLinks();
  }

  setJunctionUturn(choice: UturnChoice, length?: number): void {
    if (this.mode === 'detail') this.details.setUturn(choice, length);
  }

  setJunctionCrosswalk(segmentId: SegmentId, change: CrosswalkChange): void {
    if (this.mode === 'detail') this.details.setCrosswalk(segmentId, change);
  }

  editSignal(action: SignalEditAction): void {
    if (this.mode === 'signal') this.signals.apply(action);
  }

  editGreenWave(action: GreenWaveAction): void {
    if (this.mode !== 'signal') return;
    this.signals.applyWave(action);
    // 交通工具里信号页只用来放绿波；退出绿波回到交通统计，免得点路口选中了却没有面板
    if (action.kind === 'exit' && !this.embedded) this.setMode('stats');
  }

  setSegmentTraffic(patch: SegmentTrafficPatch): void {
    if (isSegmentMode(this.mode)) this.segments.apply(patch);
  }

  setApproachWidening(end: SegmentEnd, turn: ApproachWidening['turn'] | null, change?: WideningChange): void {
    if (this.mode === 'widen') this.segments.setWidening(end, turn, change);
  }

  setUturnDirection(segmentId: SegmentId, on: boolean): void {
    if (this.mode === 'uturn') this.uturns.setDirection(segmentId, on);
  }

  removeUturnOpening(): void {
    if (this.mode === 'uturn') this.uturns.remove();
  }

  setMidCrossingControl(control: MidCrossingControl): void {
    if (this.mode === 'crossing') this.crossings.setControl(control);
  }

  removeMidCrossing(): void {
    if (this.mode === 'crossing') this.crossings.remove();
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.current()?.onPointerMove(e);
  }

  onPointerDown(e: ToolPointerEvent): void {
    const editor = this.current();
    if (editor) editor.onPointerDown(e);
    else this.editor.vehicles.pickAt(e.screenX, e.screenY);
  }

  onPointerUp(): void {
    this.current()?.onPointerUp?.();
  }

  onPointerCancel(): void {
    this.current()?.onPointerCancel?.();
  }

  /** 一级一级退回：选中的车 → 选中的车道 → 选中的路口或路段 → 交通统计页 → 浏览工具。 */
  onCancel(): void {
    if (this.editor.vehicles.hasSelection) {
      this.editor.vehicles.clear();
      return;
    }
    if (this.current()?.cancel()) {
      if (this.mode === 'signal' && this.signals.waveInfo() === null) this.setMode('stats');
      return;
    }
    if (this.mode !== 'stats') this.setMode('stats');
    else this.editor.exitTool();
  }

  update(): void {
    if (!this.ctx) return;
    this.current()?.update();
    // 路网修改、撤销重做、换地图都会让 revision 变化
    if (this.editor.revision === this.lastRevision) return;
    this.lastRevision = this.editor.revision;
    this.clearMarkers();
    if (this.embedded) return;
    const net = this.editor.network;
    for (const id of net.nodeIds()) {
      const node = net.getNode(id)!;
      // 只连着一条路段的节点就是模拟里的出入口
      if (node.segments.length !== 1) continue;
      const mesh = new Mesh(this.geometry, this.material);
      toThreeXY(node.position, node.elevation + RING_LIFT, mesh.position);
      mesh.renderOrder = 5;
      this.ctx.overlay.add(mesh);
      this.markers.push(mesh);
    }
  }

  private leaveMode(): void {
    this.current()?.leave();
  }

  /** 当前模式对应的子编辑器；交通统计页没有。 */
  private current(): ModeEditor | null {
    switch (this.mode) {
      case 'stats':
        return null;
      case 'links':
        return this.links;
      case 'detail':
        return this.details;
      case 'signal':
        return this.signals;
      case 'uturn':
        return this.uturns;
      case 'crossing':
        return this.crossings;
      default:
        return this.segments;
    }
  }

  /** 模式、选中状态或路网变了：更新操作提示和子面板。 */
  private changed(): void {
    if (!this.ctx) {
      this.push({ mode: 'stats', junction: null, detail: null, segment: null, signal: null, greenWave: null, uturn: null, crossing: null });
      return;
    }
    if (!this.embedded) this.editor.setHint(this.current()?.hint() ?? HINT);
    this.push({
      mode: this.mode,
      junction: this.mode === 'links' ? this.links.info() : null,
      detail: this.mode === 'detail' ? this.details.info() : null,
      segment: isSegmentMode(this.mode) ? this.segments.info() : null,
      signal: this.mode === 'signal' ? this.signals.info() : null,
      greenWave: this.mode === 'signal' ? this.signals.waveInfo() : null,
      uturn: this.mode === 'uturn' ? this.uturns.info() : null,
      crossing: this.mode === 'crossing' ? this.crossings.info() : null,
    });
  }

  private clearMarkers(): void {
    for (const m of this.markers) m.removeFromParent();
    this.markers.length = 0;
  }
}
