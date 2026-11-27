import type { Group } from 'three';
import type { GeometryCache } from '../core/geometry/GeometryCache';
import { fixedTimeState } from '../core/geometry/signalState';
import type { NodeId } from '../core/network/types';
import type { SnapshotView } from '../sim/snapshot';
import { type SignalStateSource, cyclePosition, displayedControl } from '../render/signals/displayControl';
import { PedestrianLights } from '../render/signals/PedestrianLights';
import { SignalLights } from '../render/signals/SignalLights';

// 信号灯的显示接线（docs/modules/render.md"语义"）：路口的信号灯画面，以及给渲染和界面的"取信号路口当前状态"。

export class SignalDisplay {
  /**
   * 取信号状态：读最近一份快照里这个路口的相位和阶段（感应控制的状态只有模拟知道）。
   * 刚修改过、新的车道图还没换进模拟时快照里可能还没有这个路口，按定时控制在主线程算。
   */
  readonly stateOf: SignalStateSource;
  readonly lights: SignalLights;
  /** 人行横道信号灯。 */
  readonly pedestrianLights: PedestrianLights;
  /** 上次给灯上色时的模拟时间；NaN 表示要重新上色（刚重建过）。 */
  private coloredAt = NaN;
  /** 节点 id → 在 indexed 这份快照里的序号；每份新快照重建一次。 */
  private readonly index = new Map<NodeId, number>();
  private indexed: SnapshotView | null = null;

  constructor(
    layer: Group,
    private readonly world: () => GeometryCache,
    /** 最近一份快照；还没有快照时为 null。 */
    private readonly snapshot: () => SnapshotView | null,
    /** 自动装的灯是否生效（?signals=off 时为假）。 */
    readonly autoSignals: boolean,
    /** 是否考虑行人（?pedestrians=off 时为假）：为假时不画行人灯。 */
    private readonly pedestrians: boolean,
  ) {
    this.lights = new SignalLights(layer);
    this.pedestrianLights = new PedestrianLights(layer);
    this.stateOf = (nodeId) => {
      const s = this.snapshot();
      const j = this.world().getJunction(nodeId);
      if (s === null || !j) return null;
      const c = displayedControl(j, this.autoSignals);
      if (c?.kind !== 'signal') return null;
      const i = this.indexOf(s, nodeId);
      if (i === undefined) return fixedTimeState(c.plan, s.time);
      return { phase: s.signalPhase(i), stage: s.signalStage(i), elapsed: s.signalElapsed(i) };
    };
  }

  private indexOf(s: SnapshotView, nodeId: NodeId): number | undefined {
    if (s !== this.indexed) {
      this.index.clear();
      for (let i = 0; i < s.signalCount; i++) this.index.set(s.signalNode(i), i);
      this.indexed = s;
    }
    return this.index.get(nodeId);
  }

  /** 路网变了（修改、撤销重做、换地图）：重建全部信号灯。 */
  rebuild(): void {
    this.lights.update(this.world(), this.autoSignals);
    this.pedestrianLights.update(this.world(), this.autoSignals, this.pedestrians);
    this.coloredAt = NaN;
  }

  /** 每帧调用：灯头大小随镜头距离，灯色随信号状态。 */
  frame(cameraDistance: number): void {
    this.lights.setCameraDistance(cameraDistance);
    // 灯色只随模拟时间变：快照之间的帧、暂停时不用逐个路口查状态（大地图上有一千多个信号路口）
    const t = this.snapshot()?.time ?? null;
    if (t === this.coloredAt) return;
    this.coloredAt = t ?? NaN;
    this.lights.refresh(this.stateOf);
    this.pedestrianLights.refresh(this.stateOf, t ?? 0);
  }

  /** 时间条的竖线：选中的信号路口现在走到周期的第几秒；不是信号路口或还没有模拟时为 null。 */
  cursorOf(nodeId: NodeId | null): number | null {
    if (nodeId === null) return null;
    const state = this.stateOf(nodeId);
    const c = this.world().getJunction(nodeId)?.control;
    return state && c?.kind === 'signal' ? cyclePosition(c.plan, state) : null;
  }

  dispose(): void {
    this.lights.dispose();
    this.pedestrianLights.dispose();
  }
}
