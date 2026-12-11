import { type Changeset, combineChangesets, emptyChangeset } from '../core/commands/Changeset';
import { planSetJunctionControl } from '../core/network/controlOperations';
import { GREEN_WAVE_SPEED_MAX, GREEN_WAVE_SPEED_MIN, greenWaveCorridor, planGreenWave, planSignature } from '../core/network/greenWave';
import { cycleLength } from '../core/network/signals';
import { settingsChange, withGreenWaves } from '../core/network/trafficSettings';
import type { GreenWaveId, NodeId } from '../core/network/types';
import { junctionOverlayGeometry } from '../render/roads/overlayGeometry';
import type { EditorContext } from './EditorContext';
import { type GreenWaveAction, type GreenWaveInfo, defaultWaveSpeed, greenWaveInfo } from './greenWaveInfo';
import { OverlayHighlight } from './OverlayHighlight';
import { waveRevealPoints } from './revealPoints';
import { editPlan } from './signalPlanEdit';
import type { ToolContext } from './Tool';

// 信号模式里的绿波工具（docs/modules/green-wave.md"绿波工具"）：依次点选相邻的信号路口，设车速，生成绿波。
// 选中的路口在模式里保留：退出绿波去改单个路口的配时，再回来时时距图按新方案画。

const HIGHLIGHT = 0x2ecc71;

export class GreenWaveEditor {
  private ctx: ToolContext | null = null;
  private nodeIds: NodeId[] = [];
  /** 玩家调过的车速；没调过时用第一段路的限速。 */
  private speed: number | null = null;
  /** 正在编辑已有的绿波记录；新建时为 null。生成后变成本次新建的记录，再改相位差也更新它。 */
  private editingId: GreenWaveId | null = null;
  private active = false;
  private marks: OverlayHighlight[] = [];

  constructor(
    private readonly editor: EditorContext,
    private readonly changed: () => void,
  ) {}

  get on(): boolean {
    return this.active;
  }

  enter(ctx: ToolContext): void {
    this.ctx = ctx;
  }

  /** 离开信号模式：选的路口也清掉。 */
  leave(): void {
    this.setActive(false);
    this.nodeIds = [];
    this.speed = null;
    this.editingId = null;
    this.ctx = null;
  }

  setActive(on: boolean): void {
    this.active = on;
    this.redraw();
  }

  hint(): string {
    if (this.nodeIds.length === 0) return '绿波：依次点选沿一条路相邻的信号路口';
    return '绿波：点下一个相邻的信号路口，再点最后一个可取消';
  }

  /** 绿波模式里点了路口 id。 */
  click(id: NodeId): void {
    const net = this.editor.network;
    if (this.nodeIds[this.nodeIds.length - 1] === id) {
      this.nodeIds.pop();
    } else if (this.nodeIds.includes(id)) {
      this.editor.notify('这个路口已经选了；只能从最后一个往回取消', 'info');
      return;
    } else if (this.editor.geometry.getJunction(id)?.control?.kind !== 'signal') {
      this.editor.notify('绿波只能选信号路口：这个路口不是信号灯', 'warn');
      return;
    } else if (this.nodeIds.length > 0) {
      const c = greenWaveCorridor(net, [...this.nodeIds, id]);
      if (typeof c === 'string') {
        // 新点的路口总是最后一个，"第 n 个和第 n+1 个不相邻"说成"和上一个"更直接；其余原因里的序号与地图上"绿波 n"的标签一致
        this.editor.notify(/不沿路相邻/.test(c) ? '选不上：这个路口和上一个选的路口不沿路相邻' : `选不上：${c}`, 'warn');
        return;
      }
      this.nodeIds.push(id);
    } else {
      this.nodeIds.push(id);
    }
    this.redraw();
    this.changed();
    // 选中的路口变多后面板变高，会盖住接下来要点的路口：让最后一个和沿路往前的一段露在面板上方
    if (this.nodeIds[this.nodeIds.length - 1] === id) this.revealLast();
  }

  apply(action: GreenWaveAction): void {
    switch (action.kind) {
      case 'enter':
        this.editingId = null;
        this.setActive(true);
        break;
      case 'edit': {
        const wave = this.editor.network.settings.greenWaves?.find((w) => w.id === action.waveId);
        if (!wave) return;
        this.editingId = wave.id;
        this.nodeIds = [...wave.nodes];
        this.speed = wave.speedKmh;
        this.setActive(true);
        this.revealLast();
        break;
      }
      case 'exit':
        this.setActive(false);
        break;
      case 'clear':
        this.nodeIds = [];
        this.speed = null;
        this.redraw();
        break;
      case 'removeLast':
        this.nodeIds.pop();
        this.redraw();
        break;
      case 'speed':
        this.speed = Math.max(GREEN_WAVE_SPEED_MIN, Math.min(GREEN_WAVE_SPEED_MAX, this.speedKmh() + action.delta));
        break;
      case 'offset':
        this.offset(action.index, action.delta);
        return;
      case 'generate': {
        const r = planGreenWave(this.editor.network, this.nodeIds, this.speedKmh(), this.editingId);
        if (!r.ok) {
          this.editor.notify(r.errors.join('；'), 'error');
          return;
        }
        const n = this.nodeIds.length;
        const kmh = this.speedKmh();
        this.editor.execute(`${this.editingId === null ? '新建' : '更新'}绿波（${n} 个路口，${kmh} km/h）`, r.changeset);
        this.editingId = r.waveId;
        const first = this.editor.geometry.getJunction(this.nodeIds[0]!)?.control;
        const cycle = first?.kind === 'signal' ? `，周期 ${cycleLength(first.plan)} s` : '';
        this.editor.notify(`已生成绿波：${n} 个路口${cycle}，车速 ${kmh} km/h`, 'info');
        return;
      }
    }
    this.changed();
  }

  /** 路网变了：去掉不再是路口的点，重画高亮。 */
  revised(): void {
    this.nodeIds = this.nodeIds.filter((id) => !!this.editor.geometry.getJunction(id));
    this.redraw();
  }

  info(): GreenWaveInfo | null {
    return this.active ? greenWaveInfo(this.editor.network, this.nodeIds, this.speedKmh(), this.editingId) : null;
  }

  // ---------- 内部 ----------

  /** 让最后选的路口和沿路往前的一段露在面板上方。 */
  private revealLast(): void {
    const geometry = this.editor.geometry;
    this.editor.reveal(waveRevealPoints(this.nodeIds.flatMap((n) => geometry.getJunction(n) ?? [])));
  }

  private speedKmh(): number {
    return this.speed ?? defaultWaveSpeed(this.editor.network, this.nodeIds) ?? 50;
  }

  private offset(index: number, delta: number): void {
    const id = this.nodeIds[index];
    const j = id === undefined ? undefined : this.editor.geometry.getJunction(id);
    if (id === undefined || j?.control?.kind !== 'signal') return;
    const plan = editPlan(j, j.control.plan, { kind: 'offset', delta });
    if (typeof plan === 'string') {
      this.editor.notify(plan, 'warn');
      return;
    }
    const r = planSetJunctionControl(this.editor.network, id, { kind: 'signal', plan });
    if (!r.ok) {
      this.editor.notify(r.errors.join('；'), 'error');
      return;
    }
    // 编辑已有记录时把新的配时指纹一起存下，这条记录才不会立刻变成"配时已改"
    const net = this.editor.network;
    const wave = this.editingId === null ? undefined : net.settings.greenWaves?.find((w) => w.id === this.editingId);
    const after = r.changeset.nodes.modified[0]?.after;
    const newPlan = after?.control?.kind === 'signal' ? after.control.plan : undefined;
    let changeset: Changeset = r.changeset;
    if (wave && newPlan) {
      const stops = wave.stops.map((s, i) => (i === index ? { node: id, signature: planSignature(newPlan) } : s));
      const afterSettings = withGreenWaves(net.settings, (net.settings.greenWaves ?? []).map((w) => (w.id === wave.id ? { ...wave, stops } : w)));
      const change = settingsChange(net.settings, afterSettings);
      if (change) changeset = combineChangesets(changeset, { ...emptyChangeset(), ...change });
    }
    this.editor.execute('改相位差', changeset);
  }

  private redraw(): void {
    for (const m of this.marks) m.dispose();
    this.marks = [];
    const shown = this.active && this.ctx ? this.nodeIds : [];
    for (const id of shown) {
      const mark = new OverlayHighlight(HIGHLIGHT, 0.35);
      mark.set(this.ctx!.overlay, String(id), () => {
        const j = this.editor.geometry.getJunction(id);
        return j ? junctionOverlayGeometry(j, this.editor.network.ground) : null;
      });
      this.marks.push(mark);
    }
    this.editor.showWorldLabels(
      shown.flatMap((id, i) => {
        const node = this.editor.network.getNode(id);
        return node ? [{ position: node.position, elevation: node.elevation, text: `绿波 ${i + 1}` }] : [];
      }),
    );
  }
}
