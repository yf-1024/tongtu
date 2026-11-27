import type { EditorContext } from './EditorContext';
import type { Tool, ToolPointerEvent } from './Tool';

/** 默认工具：不修改路网，只用来看地图；左键点车查看它的路线。 */
export class BrowseTool implements Tool {
  readonly id = 'browse';

  constructor(private readonly editor: EditorContext) {}

  activate(): void {}
  deactivate(): void {}

  onPointerDown(e: ToolPointerEvent): void {
    this.editor.vehicles.pickAt(e.screenX, e.screenY);
  }

  /** 有选中的车时先取消选中。 */
  onCancel(): void {
    this.editor.vehicles.clear();
  }
}
