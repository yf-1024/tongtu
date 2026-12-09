import type { EditorContext, StatusReading } from './EditorContext';
import type { RampPen } from './RampPen';
import type { RoadToolOverlay } from './RoadToolOverlay';
import type { SnapRole } from '../core/snapping/types';

/** 匝道笔认领指针期间，修路笔已显示的匝道提示、高差标注和状态栏读数（只在变化时才重写）。 */
export class RampStateView {
  private shown = false;
  private hintKey = '';
  private crossings: unknown = null;
  reading: StatusReading | null = null;

  /** 显示匝道笔的状态；第一次显示时隐藏普通路的悬停标记、引导线和预览，并返回 true（调用方清掉自己的悬停和规划）。 */
  show(ramp: RampPen, editor: EditorContext, overlay: RoadToolOverlay, role: SnapRole, crossSectionId: string): boolean {
    const first = !this.shown;
    if (first) {
      this.shown = true;
      overlay.hideHover(role, crossSectionId);
      overlay.setPreview([]);
      editor.showProfile(null);
      this.hintKey = '';
    }
    const key = ramp.hintKey;
    if (key !== this.hintKey) {
      this.hintKey = key;
      const h = ramp.hint();
      if (h) editor.setHint(h);
    }
    if (ramp.crossings !== this.crossings) {
      this.crossings = ramp.crossings;
      overlay.setCrossingLabels(ramp.crossings);
    }
    const reading = ramp.statusReading;
    if (reading?.text !== this.reading?.text) {
      this.reading = reading;
      editor.setStatusReading(reading);
    }
    return first;
  }

  /** 匝道笔不再认领：清掉状态栏读数和高差标注；之前显示过时返回 true。 */
  hide(editor: EditorContext, overlay: RoadToolOverlay): boolean {
    if (!this.shown) return false;
    this.shown = false;
    this.crossings = null;
    this.reading = null;
    editor.setStatusReading(null);
    overlay.setCrossingLabels([]);
    return true;
  }
}
