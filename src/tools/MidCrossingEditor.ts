import { MID_CROSSING_SPACING_MAX } from '../core/geometry/constants';
import type { LaneEditResult } from '../core/network/laneOperations';
import { planAddMidCrossing, planRemoveMidCrossing, planSetMidCrossingControl } from '../core/network/midCrossings';
import type { MidCrossingControl, NodeId, SegmentId } from '../core/network/types';
import type { ReadonlyRoadNode } from '../core/network/view';
import type { LabelLine } from './EditorContext';
import { SegmentNodeEditor, type SegmentNodeText } from './SegmentNodeEditor';
import type { MidCrossingInfo } from './trafficEditTypes';

// 交通工具的"路段横道"模式（docs/modules/traffic-edit.md"路段人行横道页"）：点路段放人行横道（默认斑马线），点已有横道选中，在子面板里改控制方式或删除。

export class MidCrossingEditor extends SegmentNodeEditor {
  protected readonly text: SegmentNodeText = {
    hintSelected: '在面板里改控制方式或删除横道；按住横道可沿路拖动',
    hintIdle: '点路段放人行横道，点已有横道选中',
    notInJunction: '路口里不能放路段人行横道，请点击路段',
    addAction: '放路段人行横道',
    removeAction: '删除路段人行横道',
    moveAction: '移动路段人行横道',
    hoverOk: '点击放人行横道',
    hoverExisting: '点击删除，按住拖动挪位置',
  };

  protected isMine(node: ReadonlyRoadNode): boolean {
    return node.midCrossing !== undefined;
  }

  protected planAdd(segmentId: SegmentId, s: number): LaneEditResult {
    return planAddMidCrossing(this.editor.network, segmentId, s, 'zebra');
  }

  protected planRemove(nodeId: NodeId): LaneEditResult {
    return planRemoveMidCrossing(this.editor.network, nodeId);
  }

  info(): MidCrossingInfo | null {
    const node = this.selectedNode();
    if (!node?.midCrossing) return null;
    return { nodeId: node.id, control: node.midCrossing.control };
  }

  setControl(control: MidCrossingControl): void {
    if (this.nodeId === null) return;
    const label = control === 'button' ? '改为行人按钮信号' : '改为斑马线';
    this.apply(label, planSetMidCrossingControl(this.editor.network, this.nodeId, control));
  }

  /** 单个路段比 MID_CROSSING_SPACING_MAX 长：中间没有过街设施，提示加横道（CJJ 37-2012 第 9.2.4 条，间距 250–300 m）。 */
  protected extraLabel(segmentId: SegmentId): LabelLine[] {
    const length = this.editor.network.getCurve(segmentId)?.length ?? 0;
    if (length <= MID_CROSSING_SPACING_MAX) return [];
    return [{ text: `这段路长 ${Math.ceil(length)} m，超过 ${MID_CROSSING_SPACING_MAX} m 没有过街设施`, tone: 'info' }];
  }
}
