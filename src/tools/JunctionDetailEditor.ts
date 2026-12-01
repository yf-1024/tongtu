import { approachShortName } from '../core/geometry/directions';
import { CROSSWALK_SHIFT_MAX, UTURN_ZONE_LENGTH_MAX, UTURN_ZONE_LENGTH_MIN } from '../core/geometry/constants';
import { crosswalksAt } from '../core/geometry/crosswalkFlow';
import { computeJunctionLayout } from '../core/geometry/junctionLayout';
import { isIntersection } from '../core/geometry/types';
import {
  type CrosswalkChange,
  type UturnChoice,
  crosswalkEditOf,
  planSetCrosswalk,
  planSetUturn,
  uturnChoiceOf,
  uturnLengthOf,
} from '../core/network/junctionDetail';
import type { ControlEditResult } from '../core/network/controlOperations';
import type { NodeId, SegmentId } from '../core/network/types';
import type { EditorContext } from './EditorContext';
import { OverlayHighlight } from './OverlayHighlight';
import { junctionRevealPoints } from './revealPoints';
import { disambiguate } from './signalEditInfo';
import { notJunctionText } from './SignalEditor';
import type { ToolContext, ToolPointerEvent } from './Tool';
import type { JunctionDetailInfo } from './trafficEditTypes';
import { junctionOverlayGeometry } from '../render/roads/overlayGeometry';

// 交通工具的"路口细项"模式（docs/modules/traffic-edit.md"路口细项页"）：选路口 → 在子面板里改掉头方式、掉头段长度，删除或挪动人行横道。
// 每次修改是一条撤销记录。

export class JunctionDetailEditor {
  private ctx: ToolContext | null = null;
  private readonly hoverMark = new OverlayHighlight(0x9cc6ff, 0.3);
  private readonly selectMark = new OverlayHighlight(0x3d8bf0, 0.18);
  private nodeId: NodeId | null = null;
  private pointer: { x: number; y: number } | null = null;
  private hoverDirty = false;
  private lastRevision = -1;

  constructor(
    private readonly editor: EditorContext,
    private readonly changed: () => void,
  ) {}

  enter(ctx: ToolContext): void {
    this.ctx = ctx;
    this.lastRevision = -1;
  }

  leave(): void {
    this.hoverMark.clear();
    this.selectMark.clear();
    this.nodeId = null;
    this.pointer = null;
    this.ctx = null;
  }

  hint(): string {
    return this.nodeId === null ? '点路口，设掉头方式、删除或挪动人行横道' : '在面板里改掉头方式和人行横道，点别的路口换一个';
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.pointer = { x: e.screenX, y: e.screenY };
    this.hoverDirty = true;
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0 || !this.ctx) return;
    const pick = this.editor.pickRoad(e.screenX, e.screenY);
    if (pick?.kind !== 'junction') return;
    if (this.isJunction(pick.id)) {
      if (pick.id !== this.nodeId) {
        this.select(pick.id);
        this.editor.reveal(junctionRevealPoints(this.editor.geometry.getJunction(pick.id)));
      }
      return;
    }
    this.editor.notify(notJunctionText(this.editor.geometry.getJunction(pick.id)?.kind, '设掉头方式和人行横道'), 'info');
  }

  cancel(): boolean {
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

  info(): JunctionDetailInfo | null {
    if (this.nodeId === null) return null;
    const net = this.editor.network;
    const node = net.getNode(this.nodeId);
    const layout = computeJunctionLayout(net, this.nodeId);
    if (!node || !layout) return null;
    const names = disambiguate(layout.arms.map((a) => approachShortName(a.angle)));
    const nameOf = new Map(layout.arms.map((a, i) => [a.segmentId, names[i]!]));
    const drawn = new Set(crosswalksAt(net, this.nodeId).map((c) => c.segmentId));
    const segments = [...new Set(layout.arms.map((a) => a.segmentId))];
    return {
      nodeId: this.nodeId,
      uturn: uturnChoiceOf(node),
      zoneLength: uturnLengthOf(node),
      zoneMin: UTURN_ZONE_LENGTH_MIN,
      zoneMax: UTURN_ZONE_LENGTH_MAX,
      noZoneArms: layout.arms.flatMap((a, i) => (layout.zoneRoom[i] ? [] : [nameOf.get(a.segmentId)!])),
      crosswalks: segments.flatMap((id) => {
        const edit = crosswalkEditOf(node, id);
        // 没画人行横道又不是玩家删的（没有人行道、放不下）：没有可改的
        if (!drawn.has(id) && !edit?.removed) return [];
        return [{ segmentId: id, name: nameOf.get(id)!, removed: edit?.removed === true, shift: edit?.shift ?? 0, shiftMax: CROSSWALK_SHIFT_MAX }];
      }),
    };
  }

  setUturn(choice: UturnChoice, length?: number): void {
    if (this.nodeId === null) return;
    const label = choice === 'zone' ? (length === undefined ? '改为路段掉头段' : '修改掉头段长度') : choice === 'inside' ? '改为路口内掉头' : '禁止掉头';
    this.apply(label, planSetUturn(this.editor.network, this.nodeId, choice, length));
  }

  setCrosswalk(segmentId: SegmentId, change: CrosswalkChange): void {
    if (this.nodeId === null) return;
    const label = change === null ? '恢复人行横道' : 'removed' in change ? '删除人行横道' : '挪动人行横道';
    this.apply(label, planSetCrosswalk(this.editor.network, this.nodeId, segmentId, change));
  }

  private apply(label: string, r: ControlEditResult): void {
    if (!r.ok) {
      this.editor.notify(r.errors.join('；'), 'error');
      return;
    }
    this.editor.execute(label, r.changeset);
    if (r.warnings.length > 0) this.editor.notify(r.warnings.join('；'), 'warn');
  }

  /** 选中的路口。 */
  get selected(): NodeId | null {
    return this.nodeId;
  }

  select(id: NodeId | null): void {
    this.nodeId = id;
    this.hoverDirty = true;
    this.redraw();
    this.changed();
  }

  private isJunction(id: NodeId): boolean {
    const j = this.editor.geometry.getJunction(id);
    return !!j && isIntersection(j);
  }

  private junctionMesh(id: NodeId) {
    const j = this.editor.geometry.getJunction(id);
    return j ? junctionOverlayGeometry(j, this.editor.network.ground) : null;
  }

  private redraw(): void {
    if (!this.ctx) return;
    const id = this.nodeId;
    this.selectMark.set(this.ctx.overlay, id === null ? null : String(id), () => this.junctionMesh(id!), true);
  }
}
