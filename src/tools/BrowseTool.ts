import type { EditorContext } from './EditorContext';
import type { RoadEditor } from './RoadEditor';
import type { Tool, ToolContext, ToolPointerEvent } from './Tool';
import type { XrayDemand, XrayDemandSource } from './xrayDemand';

/**
 * 不拿工具时的状态：点车查看它的路线，点路就是编辑它（点选编辑，由 RoadEditor 处理）。
 * 车和路同一时刻只选一个；点到车先选车。
 */
export class BrowseTool implements Tool, XrayDemandSource {
  readonly id = 'browse';

  constructor(
    private readonly editor: EditorContext,
    private readonly roads: RoadEditor,
  ) {}

  activate(ctx: ToolContext): void {
    this.roads.activate(ctx);
  }

  deactivate(): void {
    this.roads.deactivate();
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0) return;
    // 手柄在车上方时优先拖手柄
    if (!this.roads.hitsHandle(e)) {
      if (!e.shiftKey && this.editor.vehicles.pickVehicleAt(e.screenX, e.screenY)) {
        this.roads.select(null);
        return;
      }
      // 点路口仍看路口统计；点路段是编辑，不再显示路段用车
      if (!e.shiftKey && this.editor.pickRoad(e.screenX, e.screenY)?.kind === 'junction') {
        this.roads.select(null);
        this.editor.vehicles.pickAt(e.screenX, e.screenY);
        return;
      }
      this.editor.vehicles.clear();
    }
    this.roads.onPointerDown(e);
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.roads.onPointerMove(e);
  }

  onPointerUp(e: ToolPointerEvent): void {
    this.roads.onPointerUp(e);
  }

  onPointerCancel(): void {
    this.roads.onPointerCancel();
  }

  onKeyDown(e: KeyboardEvent): boolean {
    return this.roads.onKeyDown(e);
  }

  update(): void {
    this.roads.update();
  }

  xrayDemand(): XrayDemand | null {
    return this.roads.xrayDemand();
  }

  /** 逐级退回：路的编辑（拖动、半径、一段回整条路、取消选中），再取消选中的车。 */
  onCancel(): boolean {
    if (this.roads.cancel()) return true;
    const had = this.editor.vehicles.hasSelection;
    this.editor.vehicles.clear();
    return had;
  }
}
