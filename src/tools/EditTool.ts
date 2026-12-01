import { isIntersection } from '../core/geometry/types';
import type { EditorContext } from './EditorContext';
import type { RoadEditor } from './RoadEditor';
import type { Tool, ToolContext, ToolPointerEvent } from './Tool';
import type { TrafficTool } from './TrafficTool';
import type { XrayDemand, XrayDemandSource } from './xrayDemand';

/**
 * 道路编辑模式（底栏"编辑"按钮、快捷键 E）：点路就是编辑它（点选编辑，由 RoadEditor 处理）。
 * 点路口（至少三条路相交）选中它，右侧面板直接编辑它的交通功能；点路段上的掉头开口、人行横道也是这样（junction 是嵌入的交通工具，只管这些选中对象的编辑）。
 * 路、路口同一时刻只选一个。节点、弯点等把手只在这个模式里显示；光标移到能点、能拖的东西上会高亮，能拖的显示拖动光标。
 */
export class EditTool implements Tool, XrayDemandSource {
  readonly id = 'edit';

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
    this.junction.clearJunction();
    this.roads.select(null);
    this.junction.deactivate();
    this.roads.deactivate();
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0) return;
    if (!this.roads.hitsHandle(e)) {
      if (this.junction.clickLaneDot(e)) return;
      // 点路段是编辑，不再显示路段用车
      const pick = e.shiftKey ? null : this.editor.pickRoad(e.screenX, e.screenY);
      if (pick?.kind === 'junction') {
        this.roads.select(null);
        const j = this.editor.geometry.getJunction(pick.id);
        const node = this.editor.network.getNode(pick.id);
        if (j && isIntersection(j)) {
          this.junction.pickJunction(e);
        } else if (node?.uturnOpening !== undefined) {
          this.junction.pickSmallNode('uturn', e);
        } else if (node?.midCrossing !== undefined) {
          this.junction.pickSmallNode('crossing', e);
        } else {
          // 分流点、合流点等不是路口，没有可编辑的内容
          this.junction.clearJunction();
        }
        return;
      }
      this.junction.clearJunction();
    }
    this.roads.onPointerDown(e);
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.roads.hover(e);
    this.junction.hoverJunction(e);
    this.roads.onPointerMove(e);
  }

  onPointerUp(e: ToolPointerEvent): void {
    this.junction.releasePointer();
    this.roads.onPointerUp(e);
  }

  onPointerCancel(): void {
    this.junction.cancelPointer();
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

  cursor(): 'pointer' | 'grab' | null {
    return this.roads.cursor();
  }

  /** 逐级退回：选中的路口（先车道再路口）、路的编辑（拖动、半径、一段回整条路、取消选中），都没有了就退出编辑模式。 */
  onCancel(): boolean {
    if (this.junction.cancelJunction()) return true;
    if (this.roads.cancel()) return true;
    this.editor.exitTool();
    return true;
  }
}
