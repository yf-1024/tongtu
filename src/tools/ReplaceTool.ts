import type { Vec2 } from '../core/math/types';
import type { SegmentId } from '../core/network/types';
import { segmentOverlayGeometry } from '../render/roads/overlayGeometry';
import type { EditorContext, HintText } from './EditorContext';
import { cancelKeys } from './hints';
import { OverlayHighlight } from './OverlayHighlight';
import type { Tool, ToolContext, ToolPointerEvent } from './Tool';

const HINT: HintText = (d) => `点击已有的路，换成建造菜单里选中的路型 · ${cancelKeys(d)} 退出`;

/**
 * 替换道路：在建造菜单选好路型，点地图上已有的路，把那条路（两个路口之间）换成这个路型。
 * 点在组合路段上时换的是点击处那一幅（幅序由点击位置决定）。换的规则由 replace 回调决定（RoadEditor.replaceSection，与点选编辑里原来的"换横断面"相同）。
 */
export class ReplaceTool implements Tool {
  readonly id = 'replace';
  private ctx: ToolContext | null = null;
  private readonly hoverMark = new OverlayHighlight(0x3d8bf0, 0.3);
  private pointer: { x: number; y: number } | null = null;
  private hoverDirty = false;
  private lastRevision = -1;

  constructor(
    private readonly editor: EditorContext,
    private readonly replace: (segmentId: SegmentId, ground: Vec2 | null) => void,
  ) {}

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    this.lastRevision = -1;
    this.editor.setHint(HINT);
  }

  deactivate(): void {
    this.hoverMark.clear();
    this.pointer = null;
    this.ctx = null;
  }

  onPointerMove({ screenX, screenY }: ToolPointerEvent): void {
    this.pointer = { x: screenX, y: screenY };
    this.hoverDirty = true;
  }

  onPointerDown({ button, screenX, screenY, ground }: ToolPointerEvent): void {
    if (button !== 0) return;
    const pick = this.editor.pickRoad(screenX, screenY);
    if (pick?.kind === 'segment') this.replace(pick.id, ground);
    else if (pick?.kind === 'junction') this.editor.notify('请点击路段', 'info');
  }

  onCancel(): boolean {
    this.editor.exitTool();
    return true;
  }

  update(): void {
    if (!this.ctx) return;
    const revised = this.editor.revision !== this.lastRevision;
    this.lastRevision = this.editor.revision;
    if (!this.hoverDirty && !revised) return;
    this.hoverDirty = false;
    const p = this.pointer;
    const pick = p ? this.editor.pickRoad(p.x, p.y) : null;
    const id = pick?.kind === 'segment' ? pick.id : null;
    this.hoverMark.set(
      this.ctx.overlay,
      id === null ? null : String(id),
      () => {
        const g = this.editor.geometry.getSegment(id!);
        return g ? segmentOverlayGeometry(g, this.editor.network.ground) : null;
      },
      revised,
    );
  }
}
