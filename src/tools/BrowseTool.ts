import type { EditorContext } from './EditorContext';
import type { Tool, ToolPointerEvent } from './Tool';

/**
 * 不拿工具时的状态：点车、行人查看路线，信息视图打开时点路口、路段还能看统计（左上面板）；
 * 信息视图关着时点路和路口没有反应。要改路、路口，用底栏"编辑"进入道路编辑模式（EditTool）。
 */
export class BrowseTool implements Tool {
  readonly id = 'browse';

  constructor(private readonly editor: EditorContext) {}

  activate(): void {}

  deactivate(): void {}

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0 || e.shiftKey) return;
    if (this.editor.infoViewOpen) this.editor.vehicles.pickAt(e.screenX, e.screenY);
    else this.editor.vehicles.pickVehicleAt(e.screenX, e.screenY);
  }

  onCancel(): boolean {
    const had = this.editor.vehicles.hasSelection;
    this.editor.vehicles.clear();
    return had;
  }
}
