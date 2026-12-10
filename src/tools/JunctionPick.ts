import { type JunctionGeometry, type JunctionKind, isIntersection } from '../core/geometry/types';
import type { NodeId } from '../core/network/types';
import { junctionOverlayGeometry } from '../render/roads/overlayGeometry';
import type { EditorContext } from './EditorContext';
import { OverlayHighlight } from './OverlayHighlight';
import { junctionRevealPoints } from './revealPoints';
import type { ToolContext, ToolPointerEvent } from './Tool';

// 点选路口：选中、悬停高亮、选中的路口被撤销删掉后清空。车道连接和路口标记两个子编辑器共用。

/** 点到的节点不是路口时的提示。分合流点、分幅点是车流直通的节点，没有冲突车流，单独说明。 */
export function notJunctionText(kind: JunctionKind | undefined, what: string): string {
  if (kind === 'diverge' || kind === 'merge') return `分合流点不是路口，不能${what}`;
  if (kind === 'dual-split') return `分幅点不是路口，不能${what}`;
  if (kind === 'ramp-fork') return `匝道分岔节点不是路口，不能${what}`;
  if (kind === 'transition') return `变宽点不是路口，不能${what}`;
  return `这里不是路口（至少 3 条路相交才能${what}）`;
}

/** 悬停和选中的高亮：颜色、不透明度。 */
export interface PickStyle {
  readonly hover: readonly [color: number, opacity: number];
  readonly select: readonly [color: number, opacity: number];
}

const DEFAULT_STYLE: PickStyle = { hover: [0x9cc6ff, 0.3], select: [0x3d8bf0, 0.18] };

export class JunctionPick {
  /** 选中的路口。 */
  nodeId: NodeId | null = null;
  private ctx: ToolContext | null = null;
  private readonly hoverMark: OverlayHighlight;
  private readonly selectMark: OverlayHighlight;
  private pointer: { x: number; y: number } | null = null;
  private hoverDirty = false;
  private lastRevision = -1;

  /**
   * action：点到不是路口的节点时提示用，如"编辑车道连接"。
   * onSelect：选中的路口变了（含取消选中、路口被删）。
   * style：高亮样式；accept：除"是路口"外对路口的附加要求（不满足的路口不能选，点到时提示不是路口）。
   */
  constructor(
    private readonly editor: EditorContext,
    private readonly action: string,
    private readonly onSelect: () => void,
    style: PickStyle = DEFAULT_STYLE,
    private readonly accept: (j: JunctionGeometry) => boolean = () => true,
  ) {
    this.hoverMark = new OverlayHighlight(...style.hover);
    this.selectMark = new OverlayHighlight(...style.select);
  }

  start(ctx: ToolContext): void {
    this.ctx = ctx;
    this.lastRevision = -1;
  }

  stop(): void {
    this.hoverMark.clear();
    this.selectMark.clear();
    this.nodeId = null;
    this.pointer = null;
    this.ctx = null;
  }

  move(e: ToolPointerEvent): void {
    this.pointer = { x: e.screenX, y: e.screenY };
    this.hoverDirty = true;
  }

  /** 光标最近一次的屏幕位置。 */
  get at(): { x: number; y: number } | null {
    return this.pointer;
  }

  /** 点在路口上就选中它并移镜头；点到不是路口的节点给出提示。 */
  press(e: ToolPointerEvent): void {
    const pick = this.editor.pickRoad(e.screenX, e.screenY);
    if (pick?.kind !== 'junction') return;
    if (this.isJunction(pick.id)) {
      if (pick.id !== this.nodeId) {
        this.select(pick.id);
        this.editor.reveal(junctionRevealPoints(this.editor.geometry.getJunction(pick.id)));
      }
    } else {
      this.editor.notify(notJunctionText(this.editor.geometry.getJunction(pick.id)?.kind, this.action), 'info');
    }
  }

  select(id: NodeId | null): void {
    this.nodeId = id;
    this.hoverDirty = true;
    this.paintSelected();
    this.onSelect();
  }

  /** 每帧调用。路网变了返回 true（选中的路口已不是路口时先清掉）。 */
  update(): boolean {
    if (!this.ctx) return false;
    const revised = this.editor.revision !== this.lastRevision;
    if (revised) {
      this.lastRevision = this.editor.revision;
      if (this.nodeId !== null && !this.isJunction(this.nodeId)) this.nodeId = null;
    }
    return revised;
  }

  /** 在 update 之后调用：按光标位置画悬停的路口；skip 为 true 时不画（光标在别的东西上）。 */
  paintHover(revised: boolean, skip: boolean): void {
    if (!this.ctx || !(this.hoverDirty || revised)) return;
    this.hoverDirty = false;
    const p = this.pointer;
    const pick = p && !skip ? this.editor.pickRoad(p.x, p.y) : null;
    const id = pick?.kind === 'junction' && pick.id !== this.nodeId && this.isJunction(pick.id) ? pick.id : null;
    this.hoverMark.set(this.ctx.overlay, id === null ? null : String(id), () => this.junctionMesh(id!), revised);
  }

  /** 重画选中路口的高亮。 */
  paintSelected(): void {
    if (!this.ctx) return;
    const id = this.nodeId;
    this.selectMark.set(this.ctx.overlay, id === null ? null : String(id), () => this.junctionMesh(id!), true);
  }

  isJunction(id: NodeId): boolean {
    const j = this.editor.geometry.getJunction(id);
    return !!j && isIntersection(j) && this.accept(j);
  }

  private junctionMesh(id: NodeId) {
    const j = this.editor.geometry.getJunction(id);
    return j ? junctionOverlayGeometry(j, this.editor.network.ground) : null;
  }
}
