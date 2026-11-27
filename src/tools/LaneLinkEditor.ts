import { type LaneConnection, isIntersection } from '../core/geometry/types';
import { planResetLaneLinks, planSetLaneLinks, planSetTurnBan } from '../core/network/laneOperations';
import type { LaneRef, NodeId, SegmentId } from '../core/network/types';
import { LaneLinkOverlay } from '../render/LaneLinkOverlay';
import { junctionOverlayGeometry } from '../render/roads/overlayGeometry';
import type { EditorContext } from './EditorContext';
import { resetNotice } from './hints';
import { junctionRevealPoints } from './revealPoints';
import { approachShortName } from '../core/geometry/directions';
import { junctionLaneDots, motorConnections, nearestDot, toggleLaneLink } from './laneLinkEdit';
import { OverlayHighlight } from './OverlayHighlight';
import { disambiguate } from './signalEditInfo';
import { notJunctionText } from './SignalEditor';
import type { ToolContext, ToolPointerEvent } from './Tool';
import type { ApproachInfo, JunctionEditInfo } from './trafficEditTypes';

// 交通工具的"车道连接"模式（docs/modules/traffic-edit.md"车道功能页"）：选路口 → 选驶入车道 → 点驶出车道增删连接。

/** 点圆点的容差（米）：相邻车道的端点相距约一个车道宽（3–3.75 m），取一半。 */
const DOT_PICK_RADIUS = 1.7;

const sameLane = (a: LaneRef, b: LaneRef) => a.segment === b.segment && a.laneIndex === b.laneIndex;

export class LaneLinkEditor {
  private ctx: ToolContext | null = null;
  private overlay: LaneLinkOverlay | null = null;
  private readonly hoverMark = new OverlayHighlight(0x9cc6ff, 0.3);
  private readonly selectMark = new OverlayHighlight(0x3d8bf0, 0.18);
  private nodeId: NodeId | null = null;
  private lane: LaneRef | null = null;
  private pointer: { x: number; y: number } | null = null;
  private hoverDirty = false;
  private lastRevision = -1;

  /** changed：选中状态或路口数据变了，交通工具据此更新提示和子面板。 */
  constructor(
    private readonly editor: EditorContext,
    private readonly changed: () => void,
  ) {}

  enter(ctx: ToolContext): void {
    this.ctx = ctx;
    this.overlay = new LaneLinkOverlay(ctx.overlay);
    this.lastRevision = -1;
  }

  leave(): void {
    this.overlay?.dispose();
    this.overlay = null;
    this.hoverMark.clear();
    this.selectMark.clear();
    this.nodeId = null;
    this.lane = null;
    this.pointer = null;
    this.ctx = null;
  }

  hint(): string {
    if (this.lane) return '点绿点增删这条车道的连接，点别的蓝点换车道';
    if (this.nodeId !== null) return '点蓝点选中一条驶入车道';
    return '点路口查看和编辑车道功能';
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.pointer = { x: e.screenX, y: e.screenY };
    this.hoverDirty = true;
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0 || !this.ctx) return;
    if (this.nodeId !== null && this.clickDot(e)) return;
    const pick = this.editor.pickRoad(e.screenX, e.screenY);
    if (pick?.kind === 'junction' && this.isJunction(pick.id)) {
      if (pick.id !== this.nodeId) {
        this.select(pick.id);
        this.editor.reveal(junctionRevealPoints(this.editor.geometry.getJunction(pick.id)));
      } else if (this.lane) this.setLane(null);
      return;
    }
    if (pick?.kind === 'junction') {
      this.editor.notify(notJunctionText(this.editor.geometry.getJunction(pick.id)?.kind, '编辑车道连接'), 'info');
      return;
    }
    if (this.lane) this.setLane(null);
  }

  /** 右键 / Esc：先取消选中的车道，再取消选中的路口；都没有时返回 false。 */
  cancel(): boolean {
    if (this.lane) {
      this.setLane(null);
      return true;
    }
    if (this.nodeId !== null) {
      this.select(null);
      return true;
    }
    return false;
  }

  update(): void {
    if (!this.ctx) return;
    const revised = this.editor.revision !== this.lastRevision;
    if (revised) {
      this.lastRevision = this.editor.revision;
      // 撤销、重做、修路之后选中的路口或车道可能已经不在了
      if (this.nodeId !== null && !this.isJunction(this.nodeId)) {
        this.nodeId = null;
        this.lane = null;
      }
      if (this.lane && !this.inboundLanes().some((r) => sameLane(r, this.lane!))) this.lane = null;
      this.redraw();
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

  info(): JunctionEditInfo | null {
    if (this.nodeId === null) return null;
    const j = this.editor.geometry.getJunction(this.nodeId);
    const node = this.editor.network.getNode(this.nodeId);
    if (!j || !node) return null;
    const conns = motorConnections(this.editor.network, j);
    const has = (seg: SegmentId, turn: LaneConnection['turn']) => conns.some((c) => c.from.segment === seg && c.turn === turn);
    const approaches: ApproachInfo[] = j.approachBans.map((b) => {
      const arm = j.arms.find((a) => a.segmentId === b.segmentId)!;
      return {
        segmentId: b.segmentId,
        name: approachShortName(arm.angle),
        noLeft: b.noLeft,
        noUturn: b.noUturn,
        // 当前没有这个转向又不算"禁止"，说明默认规则里就没有
        canLeft: b.noLeft || has(b.segmentId, 'left'),
        canUturn: b.noUturn || has(b.segmentId, 'uturn'),
      };
    });
    // 两个进口道朝向相近、名字相同时补上序号区分
    const names = disambiguate(approaches.map((a) => a.name));
    const named = approaches.map((a, i) => ({ ...a, name: names[i]! }));
    return { nodeId: this.nodeId, approaches: named, edited: node.laneLinks !== undefined };
  }

  setTurnBan(segmentId: SegmentId, turn: 'left' | 'uturn', banned: boolean): void {
    if (this.nodeId === null) return;
    const r = planSetTurnBan(this.editor.network, this.nodeId, segmentId, turn, banned);
    if (!r.ok) {
      this.editor.notify(r.errors.join('；'), 'error');
      return;
    }
    this.editor.execute(`${banned ? '禁止' : '恢复'}${turn === 'left' ? '左转' : '掉头'}`, r.changeset);
    this.notifyReset(r);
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

  /** 点到圆点就处理并返回 true。 */
  private clickDot(e: ToolPointerEvent): boolean {
    const j = this.editor.geometry.getJunction(this.nodeId!);
    if (!j || !this.ctx) return false;
    const ground = this.ctx.pickGround(e.screenX, e.screenY, j.position.z);
    if (!ground) return false;
    const dots = junctionLaneDots(this.editor.network, this.editor.geometry, this.nodeId!);
    const din = nearestDot(dots.inbound, ground, DOT_PICK_RADIUS);
    const dout = this.lane ? nearestDot(dots.outbound, ground, DOT_PICK_RADIUS) : null;
    // 两种圆点都在容差内时取近的那个
    const dist = (p: { x: number; y: number } | undefined) => (p ? Math.hypot(p.x - ground.x, p.y - ground.y) : Infinity);
    if (din && dist(din.point) <= dist(dout?.point)) {
      this.setLane(this.lane && sameLane(this.lane, din.ref) ? null : din.ref);
      return true;
    }
    if (dout && this.lane) {
      // 只增删主连接：点额外落点的出口车道是把它加成完整的连接
      const links = motorConnections(this.editor.network, j)
        .filter((c) => !c.alternate)
        .map((c) => ({ from: c.from, to: c.to }));
      const t = toggleLaneLink(links, this.lane, dout.ref);
      if (!t.ok) {
        this.editor.notify(t.error, 'warn');
        return true;
      }
      const r = planSetLaneLinks(this.editor.network, this.nodeId!, t.links);
      if (!r.ok) this.editor.notify(r.errors.join('；'), 'error');
      else {
        this.editor.execute(t.added ? '增加车道连接' : '删除车道连接', r.changeset);
        this.notifyReset(r);
      }
      return true;
    }
    return false;
  }

  private select(id: NodeId | null): void {
    this.nodeId = id;
    this.lane = null;
    this.hoverDirty = true;
    this.redraw();
    this.changed();
  }

  private setLane(lane: LaneRef | null): void {
    this.lane = lane;
    this.redraw();
    this.changed();
  }

  private isJunction(id: NodeId): boolean {
    const j = this.editor.geometry.getJunction(id);
    return !!j && isIntersection(j);
  }

  private inboundLanes(): LaneRef[] {
    if (this.nodeId === null) return [];
    return junctionLaneDots(this.editor.network, this.editor.geometry, this.nodeId).inbound.map((d) => d.ref);
  }

  private junctionMesh(id: NodeId) {
    const j = this.editor.geometry.getJunction(id);
    return j ? junctionOverlayGeometry(j, this.editor.network.ground) : null;
  }

  private redraw(): void {
    if (!this.ctx || !this.overlay) return;
    const id = this.nodeId;
    this.selectMark.set(this.ctx.overlay, id === null ? null : String(id), () => this.junctionMesh(id!), true);
    const j = id === null ? undefined : this.editor.geometry.getJunction(id);
    if (!j) {
      this.overlay.clear();
      return;
    }
    const lane = this.lane;
    const conns = motorConnections(this.editor.network, j);
    const dots = junctionLaneDots(this.editor.network, this.editor.geometry, j.nodeId);
    const linkedTo = lane ? conns.filter((c) => sameLane(c.from, lane)).map((c) => c.to) : [];
    this.overlay.show({
      curves: conns.map((c) => ({ points: c.path.points, turn: c.turn, faded: !!lane && !sameLane(c.from, lane) })),
      inbound: dots.inbound.map((d) => ({ point: d.point, marked: !!lane && sameLane(d.ref, lane) })),
      outbound: dots.outbound.map((d) => ({ point: d.point, marked: linkedTo.some((r) => sameLane(r, d.ref)) })),
      laneSelected: !!lane,
    });
  }
}
