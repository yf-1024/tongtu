import type { LaneConnection } from '../core/geometry/types';
import type { Vec2 } from '../core/math/types';
import { planResetLaneLinks, planSetLaneLinks } from '../core/network/laneOperations';
import type { LaneLink, LaneRef, NodeId } from '../core/network/types';
import { LaneLinkOverlay } from '../render/LaneLinkOverlay';
import type { EditorContext } from './EditorContext';
import { resetNotice } from './hints';
import { type LaneDot, type LinkEditResult, addLaneLink, distanceToPath, junctionLaneDots, motorConnections, nearestDot, primaryLinks, removeLaneLink } from './laneLinkEdit';
import { JunctionPick } from './JunctionPick';
import type { ToolContext, ToolPointerEvent } from './Tool';
import type { JunctionEditInfo } from './trafficEditTypes';

// 车道连接（docs/modules/junction-detail.md"车道连接"）：选中路口后每条进口车道停止线处、每条出口车道起点各一个连接点，
// 画出全部连线；从进口连接点拖到出口连接点连上，点连线删除。路面导向箭头由 core 按连接画。

/** 按住进口连接点的判定半径（米）。 */
const IN_PICK = 1.6;
/** 拖动时吸到出口连接点的半径（米）。 */
const OUT_SNAP = 2.5;
/** 点中连线的判定距离（米）。 */
const CURVE_PICK = 0.9;

const TURN_NAMES = { uturn: '掉头', left: '左转', straight: '直行', right: '右转' } as const;

const sameLane = (a: LaneRef, b: LaneRef) => a.segment === b.segment && a.laneIndex === b.laneIndex;

type Hover = { readonly kind: 'in'; readonly dot: LaneDot } | { readonly kind: 'link'; readonly link: LaneConnection; readonly at: Vec2 };

export class LaneLinkEditor {
  private ctx: ToolContext | null = null;
  private overlay: LaneLinkOverlay | null = null;
  private readonly pick: JunctionPick;
  private dots: { inbound: readonly LaneDot[]; outbound: readonly LaneDot[] } = { inbound: [], outbound: [] };
  private links: LaneConnection[] = [];
  private hover: Hover | null = null;
  /** 正从进口连接点拖出的线：光标位置、吸到的出口连接点。 */
  private drag: { from: LaneDot; at: Vec2; target: LaneDot | null } | null = null;

  /** changed：选中状态或路口数据变了，交通工具据此更新提示和子面板。 */
  constructor(
    private readonly editor: EditorContext,
    private readonly changed: () => void,
  ) {
    this.pick = new JunctionPick(editor, '编辑车道连接', () => {
      this.hover = null;
      this.drag = null;
      this.refresh();
      this.redraw();
      this.changed();
    });
  }

  /** 选中的路口。 */
  get nodeId(): NodeId | null {
    return this.pick.nodeId;
  }

  /** 正在拖连线。 */
  get dragging(): boolean {
    return this.drag !== null;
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
    this.dots = { inbound: [], outbound: [] };
    this.links = [];
    this.hover = null;
    this.drag = null;
    this.ctx = null;
  }

  hint(): string {
    if (this.drag) return '拖到出口车道的连接点松手连上';
    if (this.hover?.kind === 'in') return '按住拖到出口车道的连接点，连上一条连线';
    if (this.hover?.kind === 'link') return `${TURN_NAMES[this.hover.link.turn]}连线 · 点击删除`;
    return this.nodeId === null ? '点路口查看和编辑车道连接' : '从进口车道的连接点拖到出口车道的连接点连上，点连线删除';
  }

  /** 光标样式：进口连接点能拖（抓手），连线能点（手指）。 */
  cursor(): 'pointer' | 'grab' | null {
    if (this.drag || this.hover?.kind === 'in') return 'grab';
    return this.hover?.kind === 'link' ? 'pointer' : null;
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.pick.move(e);
    const d = this.drag;
    if (!d) return;
    const g = this.ground(e);
    if (!g) return;
    d.at = g;
    d.target = nearestDot(this.dots.outbound, g, OUT_SNAP);
    this.redraw();
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0 || !this.ctx) return;
    if (this.nodeId !== null && this.press(e)) return;
    this.pick.press(e);
  }

  /** 按在进口连接点上开始拖，按在连线上删除它；都不是返回 false。 */
  press(e: ToolPointerEvent): boolean {
    const over = this.nodeId === null ? null : this.hitAt(e);
    if (!over) return false;
    if (over.kind === 'in') {
      this.drag = { from: over.dot, at: { x: over.dot.point.x, y: over.dot.point.y }, target: null };
      this.redraw();
      this.changed();
    } else this.commit(removeLaneLink(this.primary(), over.link.from, over.link.to), '删除车道连接');
    return true;
  }

  onPointerUp(): void {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    if (d.target) this.commit(addLaneLink(this.primary(), d.from.ref, d.target.ref), '增加车道连接');
    else this.editor.notify('没有连上：要拖到出口车道的连接点上松手', 'info');
    this.redraw();
    this.changed();
  }

  onPointerCancel(): void {
    if (!this.drag) return;
    this.drag = null;
    this.redraw();
  }

  /** 右键 / Esc：先放弃拖动，再取消选中的路口；都没有时返回 false。 */
  cancel(): boolean {
    if (this.drag) {
      this.onPointerCancel();
      return true;
    }
    if (this.nodeId === null) return false;
    this.pick.select(null);
    return true;
  }

  update(): void {
    const revised = this.pick.update();
    if (revised) {
      // 撤销、重做、修路之后选中的路口可能已经不在了；连线换了新对象，悬停要重新算
      this.hover = null;
      this.refresh();
      this.redraw();
      this.changed();
    }
    const p = this.pick.at;
    const over = p && this.nodeId !== null && !this.drag ? this.hitAt({ screenX: p.x, screenY: p.y }) : null;
    if (hoverKey(over) !== hoverKey(this.hover)) {
      this.hover = over;
      this.redraw();
      this.changed();
    } else if (over?.kind === 'link' && this.hover?.kind === 'link' && (over.at.x !== this.hover.at.x || over.at.y !== this.hover.at.y)) {
      // 还在同一条连线上：只挪"×"，提示不变
      this.hover = over;
      this.redraw();
    }
    this.pick.paintHover(revised, over !== null || this.drag !== null);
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

  select(id: NodeId | null): void {
    this.pick.select(id);
  }

  // ---------- 内部 ----------

  /** 改车道连接让信号配时恢复了自动（方案里的流向对不上了）时告诉玩家。 */
  private notifyReset(r: { readonly laneLinksReset: readonly unknown[]; readonly controlReset: readonly unknown[] }): void {
    const text = resetNotice(r);
    if (text) this.editor.notify(text, 'info');
  }

  private commit(t: LinkEditResult, label: string): void {
    if (!t.ok) {
      this.editor.notify(t.error, 'warn');
      return;
    }
    const r = planSetLaneLinks(this.editor.network, this.nodeId!, t.links);
    if (!r.ok) {
      this.editor.notify(r.errors.join('；'), 'error');
      return;
    }
    this.editor.execute(label, r.changeset);
    this.notifyReset(r);
  }

  private primary(): LaneLink[] {
    const j = this.editor.geometry.getJunction(this.nodeId!);
    return j ? primaryLinks(this.editor.network, j) : [];
  }

  /** 光标在路口高程平面上的位置。 */
  private ground(e: { screenX: number; screenY: number }): Vec2 | null {
    const j = this.nodeId === null ? undefined : this.editor.geometry.getJunction(this.nodeId);
    return (j && this.ctx?.pickGround(e.screenX, e.screenY, j.position.z)) ?? null;
  }

  /** 光标下的进口连接点（优先）或连线。 */
  private hitAt(e: { screenX: number; screenY: number }): Hover | null {
    const g = this.ground(e);
    if (!g) return null;
    const dot = nearestDot(this.dots.inbound, g, IN_PICK);
    if (dot) return { kind: 'in', dot };
    let best: LaneConnection | null = null;
    let bestD = CURVE_PICK;
    for (const c of this.links) {
      const d = distanceToPath(c.path.points, g);
      if (d <= bestD) {
        best = c;
        bestD = d;
      }
    }
    return best ? { kind: 'link', link: best, at: g } : null;
  }

  private refresh(): void {
    const j = this.nodeId === null ? undefined : this.editor.geometry.getJunction(this.nodeId);
    if (!j) {
      this.dots = { inbound: [], outbound: [] };
      this.links = [];
      return;
    }
    this.dots = junctionLaneDots(this.editor.network, this.editor.geometry, j.nodeId);
    this.links = motorConnections(this.editor.network, j).filter((c) => !c.alternate);
  }

  private redraw(): void {
    if (!this.ctx || !this.overlay) return;
    this.pick.paintSelected();
    if (this.nodeId === null || !this.editor.geometry.getJunction(this.nodeId)) {
      this.overlay.clear();
      return;
    }
    const h = this.hover;
    const from = this.drag?.from.ref ?? (h?.kind === 'in' ? h.dot.ref : null);
    this.overlay.show({
      curves: this.links.map((c) => ({
        points: c.path.points,
        turn: c.turn,
        look: h?.kind === 'link' && h.link === c ? 'hover' : from && !sameLane(c.from, from) ? 'faded' : undefined,
      })),
      inbound: this.dots.inbound.map((d) => ({ point: d.point, dir: d.dir, hover: from !== null && sameLane(d.ref, from) })),
      outbound: this.dots.outbound.map((d) => ({ point: d.point, dir: d.dir, hover: this.drag?.target === d })),
      drag: this.drag ? { from: this.drag.from.point, to: this.drag.target?.point ?? this.drag.at } : null,
      cross: h?.kind === 'link' ? h.at : null,
    });
  }
}

function hoverKey(h: Hover | null): string {
  if (!h) return '';
  if (h.kind === 'in') return `in${h.dot.ref.segment}:${h.dot.ref.laneIndex}`;
  return `link${h.link.from.segment}:${h.link.from.laneIndex}>${h.link.to.segment}:${h.link.to.laneIndex}`;
}
