import { planResetLaneLinks, planSetLaneLinks } from '../core/network/laneOperations';
import type { NodeId } from '../core/network/types';
import { ARROW_PLATE, LaneLinkOverlay, arrowCenter } from '../render/LaneLinkOverlay';
import type { EditorContext } from './EditorContext';
import { resetNotice } from './hints';
import { type LaneTurns, junctionLaneTurns, motorConnections, nextTurns, setLaneTurns } from './laneLinkEdit';
import { JunctionPick } from './JunctionPick';
import type { ToolContext, ToolPointerEvent } from './Tool';
import type { JunctionEditInfo } from './trafficEditTypes';

// 车道转向（docs/modules/traffic-edit.md"车道转向"）：选中路口后每条驶入车道在停止线前画一个转向箭头，点一下换到下一个转向组合。

const TURN_NAMES = { uturn: '掉头', left: '左转', straight: '直行', right: '右转' } as const;

export class LaneLinkEditor {
  private ctx: ToolContext | null = null;
  private overlay: LaneLinkOverlay | null = null;
  private readonly pick: JunctionPick;
  /** 光标下的车道箭头：lanes 的序号。 */
  private hover: number | null = null;
  private lanes: LaneTurns[] = [];

  /** changed：选中状态或路口数据变了，交通工具据此更新提示和子面板。 */
  constructor(
    private readonly editor: EditorContext,
    private readonly changed: () => void,
  ) {
    this.pick = new JunctionPick(editor, '编辑车道转向', () => {
      this.hover = null;
      this.refreshLanes();
      this.redraw();
      this.changed();
    });
  }

  /** 选中的路口。 */
  get nodeId(): NodeId | null {
    return this.pick.nodeId;
  }

  enter(ctx: ToolContext): void {
    this.ctx = ctx;
    this.overlay = new LaneLinkOverlay(ctx.overlay);
    this.pick.start(ctx);
  }

  leave(): void {
    this.overlay?.dispose();
    this.overlay = null;
    this.pick.stop();
    this.lanes = [];
    this.hover = null;
    this.ctx = null;
  }

  hint(): string {
    if (this.hover !== null) {
      const lane = this.lanes[this.hover]!;
      const next = nextTurns(lane);
      return `${lane.current.map((t) => TURN_NAMES[t]).join('、')}${next ? ` · 点击改为${next.map((t) => TURN_NAMES[t]).join('、')}` : ''}`;
    }
    return this.nodeId === null ? '点路口查看和编辑车道转向' : '点车道前的箭头切换转向';
  }

  /** 光标是否在箭头上（编辑工具据此显示手形光标）。 */
  get overArrow(): boolean {
    return this.hover !== null;
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.pick.move(e);
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0 || !this.ctx) return;
    if (this.nodeId !== null && this.clickArrow(e)) return;
    this.pick.press(e);
  }

  /** 右键 / Esc：取消选中的路口；没有选中时返回 false。 */
  cancel(): boolean {
    if (this.nodeId === null) return false;
    this.pick.select(null);
    return true;
  }

  update(): void {
    const revised = this.pick.update();
    if (revised) {
      // 撤销、重做、修路之后选中的路口可能已经不在了
      this.refreshLanes();
      this.redraw();
      this.changed();
    }
    const p = this.pick.at;
    const over = p && this.nodeId !== null ? this.arrowAt(p.x, p.y) : null;
    if (over !== this.hover) {
      this.hover = over;
      this.redraw();
      this.changed();
    }
    this.pick.paintHover(revised, over !== null);
  }

  info(): JunctionEditInfo | null {
    if (this.nodeId === null) return null;
    const node = this.editor.network.getNode(this.nodeId);
    return node ? { nodeId: this.nodeId, edited: node.laneLinks !== undefined } : null;
  }

  resetLinks(): void {
    if (this.nodeId === null) return;
    const r = planResetLaneLinks(this.editor.network, this.nodeId);
    if (!r.ok) {
      this.editor.notify(r.errors.join('；'), 'error');
      return;
    }
    this.editor.execute('恢复默认车道连接', r.changeset);
    this.notifyReset(r);
  }

  /** 改车道连接让信号配时恢复了自动（方案里的流向对不上了）时告诉玩家。 */
  private notifyReset(r: { readonly laneLinksReset: readonly unknown[]; readonly controlReset: readonly unknown[] }): void {
    const text = resetNotice(r);
    if (text) this.editor.notify(text, 'info');
  }

  // ---------- 内部 ----------

  /** 屏幕位置下的箭头（lanes 的序号）：路口高程平面上，落在箭头底板里。 */
  private arrowAt(x: number, y: number): number | null {
    const j = this.nodeId === null ? undefined : this.editor.geometry.getJunction(this.nodeId);
    if (!j || !this.ctx) return null;
    const g = this.ctx.pickGround(x, y, j.position.z);
    if (!g) return null;
    let best: number | null = null;
    let bestD = Infinity;
    this.lanes.forEach((lane, i) => {
      const c = arrowCenter(lane);
      const dx = g.x - c.x;
      const dy = g.y - c.y;
      const along = Math.abs(dx * lane.dir.x + dy * lane.dir.y);
      const side = Math.abs(-dx * lane.dir.y + dy * lane.dir.x);
      if (along > ARROW_PLATE.length / 2 || side > ARROW_PLATE.width / 2) return;
      const d = Math.hypot(dx, dy);
      if (d < bestD) {
        best = i;
        bestD = d;
      }
    });
    return best;
  }

  /** 点到箭头就换转向并返回 true。 */
  clickArrow(e: ToolPointerEvent): boolean {
    const j = this.nodeId === null ? undefined : this.editor.geometry.getJunction(this.nodeId);
    const i = this.arrowAt(e.screenX, e.screenY);
    if (!j || i === null) return false;
    const lane = this.lanes[i]!;
    const next = nextTurns(lane);
    if (!next) return true;
    const links = setLaneTurns(this.editor.network, this.editor.geometry, j, lane, next);
    const r = planSetLaneLinks(this.editor.network, j.nodeId, links);
    if (!r.ok) {
      this.editor.notify(r.errors.join('；'), 'error');
      return true;
    }
    this.editor.execute(`车道转向改为${next.map((t) => TURN_NAMES[t]).join('、')}`, r.changeset);
    this.notifyReset(r);
    return true;
  }

  select(id: NodeId | null): void {
    this.pick.select(id);
  }

  private refreshLanes(): void {
    const j = this.nodeId === null ? undefined : this.editor.geometry.getJunction(this.nodeId);
    this.lanes = j ? junctionLaneTurns(this.editor.network, this.editor.geometry, j) : [];
    if (this.hover !== null && this.hover >= this.lanes.length) this.hover = null;
  }

  private redraw(): void {
    if (!this.ctx || !this.overlay) return;
    const id = this.nodeId;
    this.pick.paintSelected();
    const j = id === null ? undefined : this.editor.geometry.getJunction(id);
    if (!j) {
      this.overlay.clear();
      return;
    }
    const hovered = this.hover === null ? null : this.lanes[this.hover]!;
    const curves = hovered
      ? motorConnections(this.editor.network, j)
          .filter((c) => c.from.segment === hovered.ref.segment && c.from.laneIndex === hovered.ref.laneIndex)
          .map((c) => ({ points: c.path.points, turn: c.turn }))
      : [];
    this.overlay.show({
      curves,
      arrows: this.lanes.map((l, i) => ({ point: l.point, dir: l.dir, turns: l.current, hover: i === this.hover })),
    });
  }
}
