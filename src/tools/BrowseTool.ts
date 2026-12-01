import { isIntersection } from '../core/geometry/types';
import type { EditorContext } from './EditorContext';
import type { RoadEditor } from './RoadEditor';
import type { Tool, ToolContext, ToolPointerEvent } from './Tool';
import type { TrafficTool } from './TrafficTool';
import type { XrayDemand, XrayDemandSource } from './xrayDemand';

/**
 * 不拿工具时的状态：点车查看它的路线，点路就是编辑它（点选编辑，由 RoadEditor 处理）。
 * 点路口（至少三条路相交）选中它，右侧面板直接编辑它的交通功能；点路段上的掉头开口、人行横道也是这样（junction 是嵌入的交通工具，只管这些选中对象的编辑）。
 * 车、路、路口同一时刻只选一个；点到车先选车。
 */
export class BrowseTool implements Tool, XrayDemandSource {
  readonly id = 'browse';

  constructor(
    private readonly editor: EditorContext,
    private readonly roads: RoadEditor,
    private readonly junction: TrafficTool,
  ) {}

  activate(ctx: ToolContext): void {
    this.roads.activate(ctx);
    this.junction.activate(ctx);
  }

  deactivate(): void {
    this.junction.deactivate();
    this.roads.deactivate();
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0) return;
    // 手柄在车上方时优先拖手柄
    if (!this.roads.hitsHandle(e)) {
      if (!e.shiftKey && this.editor.vehicles.pickVehicleAt(e.screenX, e.screenY)) {
        this.roads.select(null);
        this.junction.clearJunction();
        return;
      }
      if (this.junction.clickLaneDot(e)) return;
      // 点路段是编辑，不再显示路段用车
      const pick = e.shiftKey ? null : this.editor.pickRoad(e.screenX, e.screenY);
      if (pick?.kind === 'junction') {
        this.roads.select(null);
        this.editor.vehicles.clear();
        const j = this.editor.geometry.getJunction(pick.id);
        const node = this.editor.network.getNode(pick.id);
        if (j && isIntersection(j)) {
          this.junction.pickJunction(e);
          this.editor.vehicles.pickAt(e.screenX, e.screenY);
        } else if (node?.uturnOpening !== undefined) {
          this.junction.pickSmallNode('uturn', e);
        } else if (node?.midCrossing !== undefined) {
          this.junction.pickSmallNode('crossing', e);
        } else {
          // 分流点、合流点等不是路口，仍看统计
          this.junction.clearJunction();
          this.editor.vehicles.pickAt(e.screenX, e.screenY);
        }
        return;
      }
      this.junction.clearJunction();
      this.editor.vehicles.clear();
    }
    this.roads.onPointerDown(e);
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.junction.hoverJunction(e);
    this.roads.onPointerMove(e);
  }

  onPointerUp(e: ToolPointerEvent): void {
    this.junction.releasePointer();
    this.roads.onPointerUp(e);
  }

  onPointerCancel(): void {
    this.junction.releasePointer();
    this.roads.onPointerCancel();
  }

  onKeyDown(e: KeyboardEvent): boolean {
    return this.roads.onKeyDown(e);
  }

  update(): void {
    this.roads.update();
    this.junction.update();
  }

  xrayDemand(): XrayDemand | null {
    return this.roads.xrayDemand();
  }

  /** 逐级退回：选中的路口（先车道再路口）、路的编辑（拖动、半径、一段回整条路、取消选中），再取消选中的车。 */
  onCancel(): boolean {
    if (this.junction.cancelJunction()) {
      this.editor.vehicles.clear();
      return true;
    }
    if (this.roads.cancel()) return true;
    const had = this.editor.vehicles.hasSelection;
    this.editor.vehicles.clear();
    return had;
  }
}
