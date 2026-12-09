import type { BufferGeometry } from 'three';
import type { Changeset } from '../core/commands/Changeset';
import { bezierTangent } from '../core/math/bezier';
import { distance } from '../core/math/vec';
import { totalWidth } from '../core/network/crossSections';
import type { LaneEditResult } from '../core/network/laneOperations';
import { planAddSplitPoint, planRemoveSplitPoint } from '../core/network/splitPoints';
import type { NodeId, SegmentId } from '../core/network/types';
import { type NetworkView, OverlayView, type ReadonlyRoadNode } from '../core/network/view';
import type { RoadPick } from '../render/roads/RoadRenderer';
import { SegmentNodeEditor, type SegmentNodeText, crossBand } from './SegmentNodeEditor';

// 编辑模式路段圆盘的"在此分段"（docs/modules/tools.md"分段点"）：放置状态下点路段放分段点，点已有的删除，按住拖动沿路挪位置。
// 分段点是普通的 2 条臂节点，没有路口几何，地图上画成横跨路面的一块。

/** 分段点标记沿路的长度（米）。 */
const MARK_LENGTH = 3;
/** 光标离分段点不到这么远（米，地面距离）算点中它。 */
const PICK_RADIUS = 6;

export class SplitPointEditor extends SegmentNodeEditor {
  protected readonly text: SegmentNodeText = {
    hintSelected: '按住分段点可沿路拖动',
    hintIdle: '点路段放分段点',
    notInJunction: '路口里不能放分段点，请点击路段',
    addAction: '放分段点',
    removeAction: '删除分段点',
    moveAction: '移动分段点',
    hoverOk: '点击放分段点',
    hoverExisting: '点击删除，按住拖动挪位置',
  };

  protected isMine(node: ReadonlyRoadNode): boolean {
    return node.splitPoint === true;
  }

  protected planAdd(segmentId: SegmentId, s: number): LaneEditResult {
    return planAddSplitPoint(this.editor.network, segmentId, s);
  }

  protected planRemove(nodeId: NodeId): LaneEditResult {
    return planRemoveSplitPoint(this.editor.network, nodeId);
  }

  /** 分段点没有路口几何，不能靠拾取到路口：光标在地面上离某个分段点不到 PICK_RADIUS。 */
  protected override mineAt(_pick: RoadPick | null, ground: { x: number; y: number } | null): NodeId | null {
    if (!ground) return null;
    const net = this.editor.network;
    let best: NodeId | null = null;
    let bestDistance = PICK_RADIUS;
    for (const id of net.nodeIds()) {
      const node = net.getNode(id)!;
      if (!node.splitPoint) continue;
      const d = distance(node.position, ground);
      if (d < bestDistance) {
        best = id;
        bestDistance = d;
      }
    }
    return best;
  }

  protected override previewGeometry(nodeId: NodeId | null, changeset: Changeset): BufferGeometry | null {
    return nodeId === null ? null : nodeBand(new OverlayView(this.editor.network, changeset), nodeId);
  }

  protected override junctionMesh(id: NodeId): BufferGeometry | null {
    return nodeBand(this.editor.network, id);
  }
}

/** 节点处横跨路面的一块：沿第一条臂在节点处的切向，宽度取这条臂的路面总宽。 */
function nodeBand(view: NetworkView, nodeId: NodeId): BufferGeometry | null {
  const node = view.getNode(nodeId);
  const seg = node && view.getSegment(node.segments[0]!);
  const curve = seg && view.getCurve(seg.id);
  const cs = seg && view.getCrossSection(seg.crossSectionId);
  if (!node || !seg || !curve || !cs) return null;
  const tangent = bezierTangent(curve.bezier, seg.start === nodeId ? 0 : 1);
  return crossBand(node.position, tangent, node.elevation + 0.3, totalWidth(cs) / 2, MARK_LENGTH);
}
