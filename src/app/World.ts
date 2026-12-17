import type { Changeset } from '../core/commands/Changeset';
import { BlockCache } from '../core/blocks/BlockCache';
import { UndoStack } from '../core/commands/UndoStack';
import type { Unsubscribe } from '../core/events';
import { GeometryCache } from '../core/geometry/GeometryCache';
import { ParcelCache } from '../core/parcels/ParcelCache';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import { useUiStore } from '../ui/store';
import { markLoad } from './loadMarks';

const DEGRADED_HINT = '部分路口形状异常，建议调整附近道路';

export interface WorldHooks {
  /** 换上新路网、建好几何缓存后，订阅变更事件前调用。 */
  replaced(network: RoadNetwork, geometry: GeometryCache): void;
  /** 路网有修改。 */
  changed(): void;
  /** 只有切分线、标记点有修改（路网没变）。 */
  parcelsChanged(): void;
  /** 有路口形状不理想时提示玩家。 */
  warn(text: string): void;
}

/** 当前的世界：路网（权威数据）、几何缓存、街坊缓存、地块缓存、撤销栈。 */
export class World {
  network!: RoadNetwork;
  geometry!: GeometryCache;
  blocks!: BlockCache;
  parcels!: ParcelCache;
  undoStack!: UndoStack;
  /** 换地图和每次路网修改时加 1；工具和标志按它判断要不要重算。 */
  revision = 0;
  private disposers: Unsubscribe[] = [];

  constructor(private readonly hooks: WorldHooks) {}

  /** 换上一个新路网：几何缓存、街坊缓存、地块缓存、撤销栈全部重建。 */
  replace(network: RoadNetwork): void {
    this.dispose();
    this.network = network;
    this.geometry = new GeometryCache(network);
    markLoad('几何');
    this.blocks = new BlockCache(network, this.geometry);
    this.parcels = new ParcelCache(network, this.blocks);
    const parcels = this.parcels;
    this.undoStack = new UndoStack(network, (cs) => parcels.execute(cs));
    this.revision++;
    this.hooks.replaced(network, this.geometry);
    this.disposers = [
      network.events.on('change', () => {
        this.revision++;
        this.hooks.changed();
      }),
      network.events.on('parcels', () => {
        this.revision++;
        this.hooks.parcelsChanged();
      }),
      this.geometry.events.on('change', (e) => {
        if (e.nodes.updated.some((id) => this.geometry.getJunction(id)?.degraded)) this.hooks.warn(DEGRADED_HINT);
      }),
      this.undoStack.events.on('change', (s) => useUiStore.setState({ history: s })),
    ];
    useUiStore.setState({ history: this.undoStack.state() });
  }

  /** 新路网的道路网格建好后调用：已有不理想的路口时提示一次。 */
  warnDegraded(): void {
    if (this.geometry.nodeIds().some((id) => this.geometry.getJunction(id)?.degraded)) this.hooks.warn(DEGRADED_HINT);
  }

  execute(label: string, changeset: Changeset): void {
    this.undoStack.execute(label, changeset);
  }

  undo(): boolean {
    return this.undoStack.undo();
  }

  redo(): boolean {
    return this.undoStack.redo();
  }

  dispose(): void {
    for (const d of this.disposers) d();
    this.disposers = [];
    this.parcels?.dispose();
    this.blocks?.dispose();
    this.geometry?.dispose();
  }
}
