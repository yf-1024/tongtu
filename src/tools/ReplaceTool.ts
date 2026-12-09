import type { Vec2 } from '../core/math/types';
import type { SegmentId } from '../core/network/types';
import { segmentOverlayGeometry } from '../render/roads/overlayGeometry';
import type { EditorContext, HintText } from './EditorContext';
import { cancelKeys } from './hints';
import { MeshBasicMaterial } from 'three';
import { partStrips } from '../core/geometry/partPick';
import { stripsOverlayGeometry } from '../render/roads/overlayGeometry';
import { PreviewMeshes } from './PreviewMeshes';
import type { Tool, ToolContext, ToolPointerEvent } from './Tool';

const HINT: HintText = (d) => `点击已有的路，换成建造菜单里选中的路型 · ${cancelKeys(d)} 退出`;

/**
 * 替换道路：在建造菜单选好路型，点地图上已有的路，把那条路（两个路口之间）换成这个路型。
 * 点在组合路段上时换的是点击处那一幅（幅序由点击位置决定）；悬停时高亮的就是点击后被换的范围（整条路，或组合路段的那一幅）。换的规则由 replace 回调决定（RoadEditor.replaceSection，与点选编辑里原来的"换横断面"相同）。
 */
export class ReplaceTool implements Tool {
  readonly id = 'replace';
  private ctx: ToolContext | null = null;
  private readonly hoverMaterial = new MeshBasicMaterial({
    color: 0x3d8bf0,
    transparent: true,
    opacity: 0.3,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -8,
  });
  private readonly hoverMark = new PreviewMeshes(this.hoverMaterial);
  private hoverKey: string | null = null;
  private pointer: { x: number; y: number } | null = null;
  private hoverDirty = false;
  private lastRevision = -1;

  constructor(
    private readonly editor: EditorContext,
    private readonly replace: (segmentId: SegmentId, ground: Vec2 | null) => void,
    /** 点在 segmentId 的 ground 处会被替换的范围（RoadEditor.replaceArea）。 */
    private readonly area: (segmentId: SegmentId, ground: Vec2 | null) => { segmentId: SegmentId; part: number | null }[],
  ) {}

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    this.lastRevision = -1;
    this.editor.setHint(HINT);
  }

  deactivate(): void {
    this.hoverMark.clear();
    this.hoverKey = null;
    this.pointer = null;
    this.ctx = null;
  }

  onPointerMove({ screenX, screenY }: ToolPointerEvent): void {
    this.pointer = { x: screenX, y: screenY };
    this.hoverDirty = true;
  }

  onPointerDown({ button, screenX, screenY }: ToolPointerEvent): void {
    if (button !== 0) return;
    const pick = this.editor.pickRoad(screenX, screenY);
    if (pick?.kind === 'segment') {
      this.replace(pick.id, this.groundAt(pick.id, screenX, screenY));
    }
    else if (pick?.kind === 'junction') this.editor.notify('请点击路段', 'info');
  }

  /** 事件里的 ground 是射线与地面的交点；高架、下穿的路要在路段高程上取点才能判断点在哪一幅。 */
  private groundAt(id: SegmentId, screenX: number, screenY: number): Vec2 | null {
    const net = this.editor.network;
    const seg = net.getSegment(id)!;
    const z = (net.getNode(seg.start)!.elevation + net.getNode(seg.end)!.elevation) / 2;
    return this.ctx?.pickGround(screenX, screenY, z) ?? null;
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
    const id = p && pick?.kind === 'segment' ? pick.id : null;
    const area = id === null ? [] : this.area(id, this.groundAt(id, p!.x, p!.y));
    const key = area.length === 0 ? null : area.map((a) => `${a.segmentId}:${a.part ?? ''}`).join(',');
    if (key === this.hoverKey && !revised) return;
    this.hoverKey = key;
    const net = this.editor.network;
    this.hoverMark.set(
      key === null ? null : this.ctx.overlay,
      area.flatMap(({ segmentId, part }) => {
        const g = this.editor.geometry.getSegment(segmentId);
        if (!g) return [];
        return [part === null ? segmentOverlayGeometry(g, net.ground) : stripsOverlayGeometry(g, partStrips(net, g, segmentId, part), net.ground)];
      }),
    );
  }
}
