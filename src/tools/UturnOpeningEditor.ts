import { compassName } from '../core/geometry/directions';
import type { LaneEditResult } from '../core/network/laneOperations';
import type { NodeId, SegmentId } from '../core/network/types';
import type { ReadonlyRoadNode } from '../core/network/view';
import { planAddUturnOpening, planRemoveUturnOpening, planSetUturnOpening } from '../core/network/uturnOpenings';
import { SegmentNodeEditor, type SegmentNodeText } from './SegmentNodeEditor';
import type { UturnOpeningInfo } from './trafficEditTypes';

// 交通工具的"掉头开口"模式（docs/modules/traffic-edit.md"路段掉头页"）：点路段放开口，点已有开口选中，在子面板里改方向或删除。

export class UturnOpeningEditor extends SegmentNodeEditor {
  protected readonly text: SegmentNodeText = {
    hintSelected: '在面板里设定能掉头的方向或删除开口；按住开口可沿路拖动',
    hintIdle: '点路段放掉头开口，点已有开口选中',
    notInJunction: '路口里不能放掉头开口，请点击路段',
    addAction: '放掉头开口',
    removeAction: '删除掉头开口',
    moveAction: '移动掉头开口',
    hoverOk: '点击放掉头开口',
    hoverExisting: '点击删除，按住拖动挪位置',
  };

  protected isMine(node: ReadonlyRoadNode): boolean {
    return node.uturnOpening !== undefined;
  }

  protected planAdd(segmentId: SegmentId, s: number): LaneEditResult {
    return planAddUturnOpening(this.editor.network, segmentId, s);
  }

  protected planRemove(nodeId: NodeId): LaneEditResult {
    return planRemoveUturnOpening(this.editor.network, nodeId);
  }

  info(): UturnOpeningInfo | null {
    const node = this.selectedNode();
    const j = node ? this.editor.geometry.getJunction(node.id) : undefined;
    if (!node?.uturnOpening || !j) return null;
    const from = node.uturnOpening.from;
    const directions = j.arms.map((arm) => {
      // 车辆从这条臂驶来，臂离开节点的方向就是车辆来的方向
      const come = compassName(arm.angle);
      const go = compassName(arm.angle + Math.PI);
      const on = from.includes(arm.segmentId);
      return { segmentId: arm.segmentId, name: `${come}往${go}方向`, on, canToggle: !on || from.length > 1 };
    });
    return { nodeId: node.id, directions };
  }

  setDirection(segmentId: SegmentId, on: boolean): void {
    const node = this.selectedNode();
    if (!node?.uturnOpening) return;
    const from = node.uturnOpening.from.filter((s) => s !== segmentId);
    if (on) from.push(segmentId);
    this.apply(on ? '允许掉头' : '取消允许掉头', planSetUturnOpening(this.editor.network, node.id, from));
  }
}
