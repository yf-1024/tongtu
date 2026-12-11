import type { Group } from 'three';
import type { GeometryCache } from '../core/geometry/GeometryCache';
import { JunctionControlOverlay } from '../render/signals/JunctionControlOverlay';

/** 交通管理面板打开时按管制方式给地图上的路口着色（配色和信号模式同一张表，见 junction-signs.md）。 */
export class JunctionColoring {
  private readonly overlay: JunctionControlOverlay;
  private shown = false;
  /** 已经按哪个路网版本重建过；路网变了才重建。 */
  private revision = -1;

  constructor(parent: Group) {
    this.overlay = new JunctionControlOverlay(parent);
  }

  /** 每帧调用：visible 为开关和面板状态共同决定；revision 是路网版本。 */
  frame(visible: boolean, revision: number, geometry: GeometryCache, autoSignals: boolean): void {
    if (!visible) {
      if (this.shown) {
        this.overlay.clear();
        this.shown = false;
        this.revision = -1;
      }
      return;
    }
    this.shown = true;
    if (revision !== this.revision) {
      this.revision = revision;
      this.overlay.update(geometry, autoSignals);
    }
  }

  dispose(): void {
    this.overlay.dispose();
  }
}
