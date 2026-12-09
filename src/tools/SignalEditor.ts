import { defaultSignalPlan } from '../core/geometry/junctionControl';
import { timedCrosswalks } from '../core/geometry/pedestrianSignal';
import { type JunctionKind, isIntersection } from '../core/geometry/types';
import { planSetApproachSign, planSetJunctionControl } from '../core/network/controlOperations';
import type { JunctionControl, NodeId } from '../core/network/types';
import { junctionOverlayGeometry } from '../render/roads/overlayGeometry';
import { cycleLength } from '../core/network/signals';
import { LaneLinkOverlay } from '../render/LaneLinkOverlay';
import { JunctionControlOverlay } from '../render/signals/JunctionControlOverlay';
import { displayedControl } from '../render/signals/displayControl';
import type { EditorContext } from './EditorContext';
import { GreenWaveEditor } from './GreenWaveEditor';
import type { GreenWaveAction, GreenWaveInfo } from './greenWaveInfo';
import { OverlayHighlight } from './OverlayHighlight';
import { junctionRevealPoints } from './revealPoints';
import { SIGNAL_TEMPLATE_LABELS, type SignalControlChoice, type SignalEditAction, type SignalEditInfo } from './signalEditTypes';
import { allYieldSigns, pedestrianInfo, priorityRoadSigns, signalEditInfo } from './signalEditInfo';
import { editPlan, planActionLabel } from './signalPlanEdit';
import type { ToolContext, ToolPointerEvent } from './Tool';

/** 改控制方式的撤销记录名。 */
const CONTROL_LABELS: Readonly<Record<SignalControlChoice, string>> = {
  auto: '路口控制恢复自动',
  signal: '改为信号灯',
  allYield: '改为让行',
  priority: '改为主路优先',
  none: '改为无控制',
};

/** 点到的节点不是路口时的提示。分合流点、分幅点是车流直通的节点，没有冲突车流，单独说明。 */
export function notJunctionText(kind: JunctionKind | undefined, what: string): string {
  if (kind === 'diverge' || kind === 'merge') return `分合流点不是路口，不能${what}`;
  if (kind === 'dual-split') return `分幅点不是路口，不能${what}`;
  if (kind === 'ramp-fork') return `匝道分岔节点不是路口，不能${what}`;
  if (kind === 'transition') return `变宽点不是路口，不能${what}`;
  return `这里不是路口（至少 3 条路相交才能${what}）`;
}

// 交通工具的"信号"模式（docs/modules/traffic-edit.md"信号与让行页"）：地图上按控制方式给路口着色，选中路口后在子面板里
// 切换控制方式、设让行标志、编辑配时。每次修改是一条撤销记录。

export class SignalEditor {
  private ctx: ToolContext | null = null;
  private colors: JunctionControlOverlay | null = null;
  private readonly hoverMark = new OverlayHighlight(0xffffff, 0.18);
  private readonly selectMark = new OverlayHighlight(0xffffff, 0.3);
  private nodeId: NodeId | null = null;
  /** 时间条上选中的相位：地图上亮出这个相位放行的流向；没选为 null。 */
  private phase: number | null = null;
  private phaseOverlay: LaneLinkOverlay | null = null;
  private pointer: { x: number; y: number } | null = null;
  private hoverDirty = false;
  private lastRevision = -1;
  private readonly wave: GreenWaveEditor;

  constructor(
    private readonly editor: EditorContext,
    private readonly changed: () => void,
  ) {
    this.wave = new GreenWaveEditor(editor, changed);
  }

  /** 绿波工具的面板数据；不在绿波工具里时为 null。 */
  waveInfo(): GreenWaveInfo | null {
    return this.wave.info();
  }

  applyWave(action: GreenWaveAction): void {
    if (!this.ctx) return;
    // 进绿波时取消选中的路口：地图上的点击改为点选绿波路口，子面板换成绿波
    if (action.kind === 'enter') this.select(null);
    this.wave.apply(action);
  }

  /** 选中的路口（app 据此给时间条推当前时刻）。 */
  get selected(): NodeId | null {
    return this.nodeId;
  }

  enter(ctx: ToolContext): void {
    this.ctx = ctx;
    this.colors = new JunctionControlOverlay(ctx.overlay);
    this.phaseOverlay = new LaneLinkOverlay(ctx.overlay);
    this.wave.enter(ctx);
    this.lastRevision = -1;
  }

  leave(): void {
    this.wave.leave();
    this.colors?.dispose();
    this.colors = null;
    this.phaseOverlay?.dispose();
    this.phaseOverlay = null;
    this.phase = null;
    this.hoverMark.clear();
    this.selectMark.clear();
    this.nodeId = null;
    this.pointer = null;
    this.ctx = null;
  }

  hint(): string {
    if (this.wave.on) return this.wave.hint();
    if (this.nodeId !== null) return `在面板里改控制方式和${this.info()?.plan ? '配时' : '让行标志'}`;
    return '点路口设定信号灯或让行标志';
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.pointer = { x: e.screenX, y: e.screenY };
    this.hoverDirty = true;
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0 || !this.ctx) return;
    const pick = this.editor.pickRoad(e.screenX, e.screenY);
    if (pick?.kind === 'junction' && this.isJunction(pick.id)) {
      if (this.wave.on) this.wave.click(pick.id);
      else if (pick.id !== this.nodeId) {
        this.select(pick.id);
        this.editor.reveal(junctionRevealPoints(this.editor.geometry.getJunction(pick.id)));
      }
      return;
    }
    if (pick?.kind === 'junction') this.editor.notify(notJunctionText(this.editor.geometry.getJunction(pick.id)?.kind, '装信号灯或设让行标志'), 'info');
  }

  cancel(): boolean {
    if (this.wave.on) {
      this.applyWave({ kind: 'exit' });
      return true;
    }
    if (this.nodeId === null) return false;
    this.select(null);
    return true;
  }

  update(): void {
    if (!this.ctx) return;
    const revised = this.editor.revision !== this.lastRevision;
    if (revised) {
      this.lastRevision = this.editor.revision;
      if (this.nodeId !== null && !this.isJunction(this.nodeId)) this.nodeId = null;
      this.colors?.update(this.editor.geometry, this.editor.autoSignals);
      this.wave.revised();
      this.drawPhase();
      this.selectMark.set(this.ctx.overlay, this.nodeId === null ? null : String(this.nodeId), () => this.junctionMesh(this.nodeId!), true);
      this.changed();
    }
    if (this.hoverDirty || revised) {
      this.hoverDirty = false;
      const p = this.pointer;
      const pick = p ? this.editor.pickRoad(p.x, p.y) : null;
      const id = pick?.kind === 'junction' && pick.id !== this.nodeId && this.isJunction(pick.id) ? pick.id : null;
      this.hoverMark.set(this.ctx.overlay, id === null ? null : String(id), () => this.junctionMesh(id!), revised);
    }
  }

  info(): SignalEditInfo | null {
    if (this.nodeId === null) return null;
    const j = this.editor.geometry.getJunction(this.nodeId);
    const crosswalks = this.editor.geometry.getCrosswalks(this.nodeId);
    const info = j ? signalEditInfo(this.editor.network, j, this.editor.autoSignals, crosswalks) : null;
    if (!j || !info) return null;
    const level = this.editor.network.getNode(this.nodeId)!.pedestrianLevel ?? 'medium';
    return { ...info, pedestrians: pedestrianInfo(j, crosswalks, level), phase: this.phase };
  }

  apply(action: SignalEditAction, nodeId: NodeId | null = this.nodeId): void {
    const id = nodeId;
    if (id === null) return;
    const j = this.editor.geometry.getJunction(id);
    const net = this.editor.network;
    if (!j?.control) return;
    if (action.kind === 'sign') {
      this.run(action.sign ? (action.sign === 'yield' ? '设减速让行' : '设停车让行') : '去掉让行标志', () =>
        planSetApproachSign(net, id, action.approach, action.sign),
      );
      return;
    }
    if (action.kind === 'control') {
      let control: JunctionControl | null = null;
      const c = action.choice;
      if (c === 'signal') {
        if (!defaultSignalPlan(j) && !(j.control.kind === 'signal' && !j.control.autoPlan)) {
          this.editor.notify('这个路口没有能放进相位的流向，装不了信号灯', 'warn');
          return;
        }
        control = { kind: 'signal' };
      } else if (c === 'none') control = { kind: 'unsignalized', signs: [] };
      else if (c === 'allYield') control = { kind: 'unsignalized', signs: allYieldSigns(net, id) };
      else if (c === 'priority') control = { kind: 'unsignalized', signs: priorityRoadSigns(net, j) };
      // 手动设置过配时的信号灯改成别的控制方式，配时会丢掉
      const lostPlan = j.control.kind === 'signal' && !j.control.autoPlan && c !== 'signal' ? j.control.plan.phases.length : 0;
      if (!this.run(CONTROL_LABELS[c], () => planSetJunctionControl(net, id, control))) return;
      const undo = lostPlan > 0 ? `，原来手动设置的信号配时（${lostPlan} 个相位）已丢掉，Ctrl+Z 可撤销` : '';
      if (c === 'auto') this.notifyResult('已恢复自动', true, undo);
      else if (c === 'signal') this.notifyResult('已改为信号灯', false);
      else this.editor.notify(`已${CONTROL_LABELS[c]}${undo}`, lostPlan > 0 ? 'warn' : 'info');
      return;
    }
    // ?signals=off 下按无信号显示的自动灯也能编辑配时：面板上看不到相位表，这里不会走到
    if (j.control.kind !== 'signal') return;
    const plan = editPlan({ ...j, crosswalks: timedCrosswalks(this.editor.geometry.getCrosswalks(id)) }, j.control.plan, action);
    if (typeof plan === 'string') {
      this.editor.notify(plan, 'warn');
      return;
    }
    const done = this.run(planActionLabel(action), () => planSetJunctionControl(net, id, { kind: 'signal', plan }));
    // 一次改很多值的操作在状态栏说一句结果
    if (done && action.kind === 'template') this.notifyResult(`已套用${SIGNAL_TEMPLATE_LABELS[action.template]}模板`, false);
  }

  /** 状态栏里说一句修改的结果：信号灯时带相位数和周期；withKind 时先说现在是信号灯还是无信号。 */
  private notifyResult(what: string, withKind: boolean, suffix = ''): void {
    const j = this.nodeId === null ? undefined : this.editor.geometry.getJunction(this.nodeId);
    const shown = j ? displayedControl(j, this.editor.autoSignals) : null;
    if (!shown) return;
    const plan = shown.kind === 'signal' ? `${shown.plan.phases.length} 个相位，周期 ${cycleLength(shown.plan)} s` : null;
    const now = withKind ? (plan ? `信号灯，${plan}` : '无信号') : plan;
    this.editor.notify(`${now ? `${what}：${now}` : what}${suffix}`, suffix ? 'warn' : 'info');
  }

  // ---------- 内部 ----------

  /** 执行成功时返回 true。 */
  private run(label: string, plan: () => ReturnType<typeof planSetJunctionControl>): boolean {
    const r = plan();
    if (!r.ok) {
      this.editor.notify(r.errors.join('；'), 'error');
      return false;
    }
    this.editor.execute(label, r.changeset);
    return true;
  }

  /** 点时间条上的相位：选中并在地图上亮出它放行的流向，再点一次取消。 */
  togglePhase(index: number): void {
    this.phase = this.phase === index ? null : index;
    this.drawPhase();
    this.changed();
  }

  private drawPhase(): void {
    if (!this.phaseOverlay) return;
    const j = this.nodeId === null ? undefined : this.editor.geometry.getJunction(this.nodeId);
    const phase = j?.control?.kind === 'signal' && this.phase !== null ? j.control.plan.phases[this.phase] : undefined;
    if (!j || !phase) {
      this.phase = null;
      this.phaseOverlay.clear();
      return;
    }
    const curves = [];
    for (const m of phase.movements) {
      const move = j.movements.find((x) => x.from === m.from && x.to === m.to);
      for (const k of move?.connections ?? []) curves.push({ points: j.connections[k]!.path.points, turn: j.connections[k]!.turn });
    }
    this.phaseOverlay.show({ curves });
  }

  select(id: NodeId | null): void {
    this.phase = null;
    this.drawPhase();
    this.nodeId = id;
    this.hoverDirty = true;
    if (this.ctx) this.selectMark.set(this.ctx.overlay, id === null ? null : String(id), () => this.junctionMesh(id!), true);
    this.changed();
  }

  private isJunction(id: NodeId): boolean {
    const j = this.editor.geometry.getJunction(id);
    return !!j && isIntersection(j) && !!j.control;
  }

  private junctionMesh(id: NodeId) {
    const j = this.editor.geometry.getJunction(id);
    return j ? junctionOverlayGeometry(j, this.editor.network.ground) : null;
  }
}
