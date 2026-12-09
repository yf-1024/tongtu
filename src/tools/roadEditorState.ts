import type { Vec2 } from "../core/math/types";
import { isCombinedSectionId } from "../core/network/combinedSection";
import { type PartPiece, partRange, wholeRoad } from "../core/network/mainSideRange";
import { type RampChainInfo, rampChainOf } from "../core/network/rampRedraw";
import { type RoadChain, findRoadChain } from "../core/network/roadChain";
import type { NodeId, SegmentId } from "../core/network/types";
import type { EditorContext } from "./EditorContext";
import { type EditSelection, selectedSegments } from "./roadSelection";
import type { Drag, Outcome, Selection } from "./roadEditorTypes";

/** RoadEditor 及其拆出的各模块共用的编辑状态：选中、弯点、拖动、规划结果，和只依赖这些状态的查询。 */
export class RoadEditorState {
  vias: Vec2[] = [];
  radius: number | undefined;
  candidate = 0;
  selection: Selection = null;
  drag: Drag | null = null;
  entry: string | null = null;
  outcome: Outcome | null = null;
  /** 选中状态：null = 没选；seeds 只有一项时才显示手柄、纵断面图。 */
  sel: EditSelection | null = null;
  /** 最近一次点选的位置和点中的路段：快捷按钮的锚点，加掉头开口、人行横道的位置。 */
  clickAt: { seg: SegmentId; ground: Vec2 | null; x: number; y: number } | null = null;
  /** 幅选择选中的幅（参考组合路段 partRef 上的幅序）；null 是"整条"。 */
  part: number | null = null;
  /** 点击处那一幅（参考组合路段上的幅序）。 */
  hintPart: number | null = null;
  dirty = true;
  /** 自己提交后的 revision：不是它的变化（撤销、别的工具）会让弯点失效。 */
  ownRevision = -1;
  startPosition: Vec2 | null = null;
  endPosition: Vec2 | null = null;
  /** 纵断面图上正在拖的变坡点：预览期间不用路网的纵断面覆盖图。 */
  profilePreview: NodeId | null = null;
  /** 已请求过镜头避让的选中路段。 */
  revealedSeed: SegmentId | null = null;
  selectKey = "";

  constructor(readonly editor: EditorContext) {}

  /** 只选了一项（整条路或一段）时的那个路段 id；没选或多选时为 null。手柄、纵断面图、拖动都以它所在的路链为准。 */
  get seed(): SegmentId | null {
    return this.sel && this.sel.seeds.length === 1 ? this.sel.seeds[0]! : null;
  }

  /** 整条路：路链，穿过合幅点接上主辅路的其余部分（mainSideRange.ts）。 */
  chainOf = (id: SegmentId): readonly SegmentId[] => wholeRoad(this.editor.network, id);

  /** 幅选择所依据的组合路段：只选了一项时，点中的组合路段，否则选中范围里的第一段组合路段；没有为 null。 */
  partRef(ids: readonly SegmentId[] = this.selectedIds()): SegmentId | null {
    if (!this.sel || this.sel.seeds.length !== 1) return null;
    const net = this.editor.network;
    const combo = ids.filter((id) => isCombinedSectionId(net.getSegment(id)!.crossSectionId));
    if (this.clickAt && combo.includes(this.clickAt.seg)) return this.clickAt.seg;
    return combo[0] ?? null;
  }

  /** 选了一幅时这一幅在选中范围里的各段；"整条"时为 null。 */
  partPieces(ids: readonly SegmentId[] = this.selectedIds()): PartPiece[] | null {
    const ref = this.part === null ? null : this.partRef(ids);
    if (ref === null) return null;
    return partRange(this.editor.network, ref, this.part!).filter((p) => ids.includes(p.segmentId));
  }

  /** 选中的路段，沿各自路链方向排列。 */
  selectedIds(): SegmentId[] {
    return this.sel ? selectedSegments(this.sel, this.chainOf) : [];
  }

  chain(): RoadChain | null {
    if (this.seed === null) return null;
    // 与 planRedrawAny 取同一条路链：匝道不要求横断面相同，普通路要求
    const info = this.rampInfo();
    return info ? info.chain : findRoadChain(this.editor.network, this.seed);
  }

  rampInfo(): RampChainInfo | null {
    if (this.seed === null) return null;
    const info = rampChainOf(this.editor.network, this.seed);
    return info && !("error" in info) ? info : null;
  }

  nodeElevation(id: NodeId): number {
    return this.editor.network.getNode(id)!.elevation;
  }

  nodePosition(id: NodeId): Vec2 {
    return this.editor.network.getNode(id)!.position;
  }

  /** 当前显示的弯点：拖动中用拖动里的。 */
  currentVias(): Vec2[] {
    return this.drag?.kind === "via" ? this.drag.vias : this.vias;
  }

  /** 修改后路段 id 可能变了：种子还在就保留，不在了用 candidates 里还在的第一个（整条路级别）。 */
  keepSelectionAfterEdit(candidates: readonly SegmentId[]): void {
    const net = this.editor.network;
    if (!this.sel) return;
    const alive = this.sel.seeds.filter((s) => net.getSegment(s));
    if (alive.length === this.sel.seeds.length) return;
    const fallback = candidates.find((id) => net.getSegment(id));
    this.sel = alive.length > 0 ? { level: this.sel.level, seeds: alive } : fallback !== undefined ? { level: "road", seeds: [fallback] } : null;
  }

  /** 选中的路变了：弯点、半径、拖动、预览都作废。 */
  resetEditState(): void {
    this.part = null;
    this.hintPart = null;
    this.revealedSeed = null;
    this.profilePreview = null;
    this.vias = [];
    this.radius = undefined;
    this.candidate = 0;
    this.selection = null;
    this.drag = null;
    this.entry = null;
    this.outcome = null;
    this.startPosition = null;
    this.selectKey = "";
    this.dirty = true;
  }
}
