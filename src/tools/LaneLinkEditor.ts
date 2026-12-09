import type { LaneConnection } from '../core/geometry/types';
import type { Vec2 } from '../core/math/types';
import { planResetLaneLinks, planSetLaneLinks } from '../core/network/laneOperations';
import type { LaneLink, LaneRef, NodeId } from '../core/network/types';
import { LaneLinkOverlay, coloredRibbonGeometry } from '../render/LaneLinkOverlay';
import type { EditorContext } from './EditorContext';
import { resetNotice } from './hints';
import { type LaneDot, type LinkEditResult, addLaneLink, distanceToPath, junctionLaneDots, laneEndShape, motorConnections, nearestDot, primaryLinks, removeLaneLink } from './laneLinkEdit';
import { JunctionPick } from './JunctionPick';
import { OverlayHighlight } from './OverlayHighlight';
import type { ToolContext, ToolPointerEvent } from './Tool';
import type { JunctionEditInfo } from './trafficEditTypes';

// 车道连接（docs/modules/junction-detail.md"车道连接"）：选中路口后每条进口车道停止线处、每条出口车道起点各一个连接点，
// 画出全部连线；点进口连接点选中这条车道，再点出口连接点连上，点连线删除。路面导向箭头由 core 按连接画。

/** 点中连接点的判定半径（米）。 */
const DOT_PICK = 1.6;
/** 点中连线的判定距离（米）。 */
const CURVE_PICK = 0.9;
/** 选中进口车道时，高亮它从停止线往上游的一段（米）。 */
const PICKED_LANE_LENGTH = 14;
/** 选中的进口车道的高亮色。 */
const PICKED_COLOR = 0x3d8bf0;

const TURN_NAMES = { uturn: '掉头', left: '左转', straight: '直行', right: '右转' } as const;

const sameLane = (a: LaneRef, b: LaneRef) => a.segment === b.segment && a.laneIndex === b.laneIndex;

type Hover =
  | { readonly kind: 'in'; readonly dot: LaneDot }
  | { readonly kind: 'out'; readonly dot: LaneDot }
  | { readonly kind: 'link'; readonly link: LaneConnection; readonly at: Vec2 };

export class LaneLinkEditor {
  private ctx: ToolContext | null = null;
  private overlay: LaneLinkOverlay | null = null;
  private readonly pick: JunctionPick;
  private readonly pickedMark = new OverlayHighlight(PICKED_COLOR, 0.45);
  private dots: { inbound: readonly LaneDot[]; outbound: readonly LaneDot[] } = { inbound: [], outbound: [] };
  private links: LaneConnection[] = [];
  private hover: Hover | null = null;
  /** 选中的进口车道连接点：再点出口连接点连上，点空白或 Esc 取消。 */
  private picked: LaneDot | null = null;

  /** changed：选中状态或路口数据变了，交通工具据此更新提示和子面板。 */
  constructor(
    private readonly editor: EditorContext,
    private readonly changed: () => void,
  ) {
    this.pick = new JunctionPick(editor, '编辑车道连接', () => {
      this.hover = null;
      this.picked = null;
      this.refresh();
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
    this.pickedMark.clear();
    this.pick.stop();
    this.dots = { inbound: [], outbound: [] };
    this.links = [];
    this.hover = null;
    this.picked = null;
    this.ctx = null;
  }

  hint(): string {
    if (this.nodeId === null) return '点路口查看和编辑车道连接';
    const dead = this.deadLanes();
    if (dead.inbound + dead.outbound > 0 && !this.picked) {
      const parts = [...(dead.inbound ? [`${dead.inbound} 条进口车道没有去向`] : []), ...(dead.outbound ? [`${dead.outbound} 条出口车道没有车驶入`] : [])];
      return `${parts.join('、')}（红色）· 点进口连接点选中，再点出口连接点连上`;
    }
    if (this.hover?.kind === 'link') return `${TURN_NAMES[this.hover.link.turn]}连线 · 点击删除`;
    if (this.picked) {
      return this.hover?.kind === 'out'
        ? '点击这条出口车道的连接点连上'
        : '点出口车道的连接点连上 · 点连线删除 · 点空白或 Esc 取消';
    }
    if (this.hover?.kind === 'in' || this.hover?.kind === 'out') return '点进口车道的连接点选中它，再点出口车道的连接点连上';
    return '点进口车道的连接点选中，再点出口车道的连接点连上；点连线删除';
  }

  /** 光标样式：连接点和连线都能点。 */
  cursor(): 'pointer' | null {
    return this.hover ? 'pointer' : null;
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.pick.move(e);
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0 || !this.ctx) return;
    if (this.nodeId !== null && this.press(e)) return;
    this.pick.press(e);
  }

  /** 点选：点进口连接点选中（再点同一个取消），选中后点出口连接点连上，点连线删除，点空白取消选中。都不是返回 false。 */
  press(e: ToolPointerEvent): boolean {
    if (this.nodeId === null) return false;
    const over = this.hitAt(e);
    if (!over) {
      if (!this.picked) return false;
      // 点本路口范围内的空白（或别的路口、路段）时先取消选中的车道：点空白就此停住，
      // 点别的对象把这一下交给编辑工具换选，不用点两次
      const hit = this.editor.pickRoad(e.screenX, e.screenY);
      this.pickLane(null);
      return hit === null || (hit.kind === 'junction' && hit.id === this.nodeId);
    }
    if (over.kind === 'in') {
      this.pickLane(this.picked && sameLane(this.picked.ref, over.dot.ref) ? null : over.dot);
      return true;
    }
    if (over.kind === 'out') {
      this.connect(over.dot);
      return true;
    }
    this.commit(removeLaneLink(this.primary(), over.link.from, over.link.to), '删除车道连接');
    this.redraw();
    return true;
  }

  /** 右键 / Esc：先取消选中的进口车道，再取消选中的路口；都没有时返回 false。 */
  cancel(): boolean {
    if (this.cancelPick()) return true;
    if (this.nodeId === null) return false;
    this.pick.select(null);
    return true;
  }

  /** 取消选中的进口车道（保留选中的路口）；没有选中时返回 false。 */
  cancelPick(): boolean {
    if (!this.picked) return false;
    this.pickLane(null);
    return true;
  }

  update(): void {
    const revised = this.pick.update();
    if (revised) {
      // 撤销、重做、修路之后选中的路口可能已经不在了；连线换了新对象，悬停要重新算
      this.hover = null;
      this.refresh();
      const picked = this.picked;
      if (picked && !this.dots.inbound.some((d) => sameLane(d.ref, picked.ref))) this.picked = null;
      // 车道几何可能变了，高亮要按新的车道位置重建
      this.pickedMark.clear();
      this.redraw();
      this.changed();
    }
    const p = this.pick.at;
    const over = p && this.nodeId !== null ? this.hitAt({ screenX: p.x, screenY: p.y }) : null;
    if (hoverKey(over) !== hoverKey(this.hover)) {
      this.hover = over;
      this.redraw();
      this.changed();
    } else if (over?.kind === 'link' && this.hover?.kind === 'link' && (over.at.x !== this.hover.at.x || over.at.y !== this.hover.at.y)) {
      // 还在同一条连线上：只挪"×"，提示不变
      this.hover = over;
      this.redraw();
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

  select(id: NodeId | null): void {
    this.pick.select(id);
  }

  // ---------- 内部 ----------

  /** 选中一条进口车道（null 取消选中）。 */
  private pickLane(dot: LaneDot | null): void {
    this.picked = dot;
    this.redraw();
    this.changed();
  }

  /** 选中的进口车道连到这条出口车道；已经连着或 core 拒绝时说明原因，选中保持不变。 */
  private connect(to: LaneDot): void {
    const from = this.picked;
    if (!from) {
      this.editor.notify('先点进口车道的连接点选中它，再点出口车道的连接点', 'info');
      return;
    }
    this.commit(addLaneLink(this.primary(), from.ref, to.ref), '增加车道连接');
    this.redraw();
  }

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

  /** 选中的进口车道是不是已经连着这条出口车道。 */
  private linked(from: LaneDot, to: LaneDot): boolean {
    return this.links.some((c) => sameLane(c.from, from.ref) && sameLane(c.to, to.ref));
  }

  /** 光标在路口高程平面上的位置。 */
  private ground(e: { screenX: number; screenY: number }): Vec2 | null {
    const j = this.nodeId === null ? undefined : this.editor.geometry.getJunction(this.nodeId);
    return (j && this.ctx?.pickGround(e.screenX, e.screenY, j.position.z)) ?? null;
  }

  /** 光标下的进口连接点（优先）、出口连接点或连线。 */
  private hitAt(e: { screenX: number; screenY: number }): Hover | null {
    const g = this.ground(e);
    if (!g) return null;
    const inDot = nearestDot(this.dots.inbound, g, DOT_PICK);
    if (inDot) return { kind: 'in', dot: inDot };
    const outDot = nearestDot(this.dots.outbound, g, DOT_PICK);
    if (outDot) return { kind: 'out', dot: outDot };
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

  /** 没有连线的进口车道（车开到停止线没有去处）和出口车道（没有车驶入）。 */
  private deadLanes(): { inbound: number; outbound: number } {
    const inbound = this.dots.inbound.filter((d) => !this.links.some((c) => sameLane(c.from, d.ref))).length;
    const outbound = this.dots.outbound.filter((d) => !this.links.some((c) => sameLane(c.to, d.ref))).length;
    return { inbound, outbound };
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
    const picked = this.picked;
    if (this.nodeId === null || !this.editor.geometry.getJunction(this.nodeId)) {
      this.overlay.clear();
      this.pickedMark.clear();
      return;
    }
    const h = this.hover;
    const from = picked?.ref ?? null;
    this.overlay.show({
      curves: this.links.map((c) => ({
        points: c.path.points,
        turn: c.turn,
        look: h?.kind === 'link' && h.link === c ? 'hover' : from && !sameLane(c.from, from) ? 'faded' : undefined,
      })),
      inbound: this.dots.inbound.map((d) => ({
        point: d.point,
        dir: d.dir,
        look:
          picked && sameLane(d.ref, picked.ref)
            ? 'picked'
            : h?.kind === 'in' && sameLane(h.dot.ref, d.ref)
              ? 'hover'
              : this.links.some((c) => sameLane(c.from, d.ref))
                ? undefined
                : 'dead',
      })),
      outbound: this.dots.outbound.map((d) => ({
        point: d.point,
        dir: d.dir,
        look:
          h?.kind === 'out' && sameLane(h.dot.ref, d.ref)
            ? 'hover'
            : picked
              ? this.linked(picked, d)
                ? 'linked'
                : 'available'
              : this.links.some((c) => sameLane(c.to, d.ref))
                ? undefined
                : 'dead',
      })),
      cross: h?.kind === 'link' ? h.at : null,
    });
    // 选中的进口车道整条高亮，比连接点更能看出选的是哪条
    this.pickedMark.set(
      this.ctx.overlay,
      picked ? `${picked.ref.segment}:${picked.ref.laneIndex}` : null,
      () => {
        const lane = picked ? laneEndShape(this.editor.geometry, picked.ref, PICKED_LANE_LENGTH) : null;
        return lane ? coloredRibbonGeometry([{ points: lane.points, color: 0xffffff, width: lane.width }]) : null;
      },
    );
  }
}

function hoverKey(h: Hover | null): string {
  if (!h) return '';
  if (h.kind === 'in') return `in${h.dot.ref.segment}:${h.dot.ref.laneIndex}`;
  if (h.kind === 'out') return `out${h.dot.ref.segment}:${h.dot.ref.laneIndex}`;
  return `link${h.link.from.segment}:${h.link.from.laneIndex}>${h.link.to.segment}:${h.link.to.laneIndex}`;
}
