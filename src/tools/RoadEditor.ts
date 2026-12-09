import { Group, MeshBasicMaterial } from "three";
import { type XrayDemand, type XrayDemandSource } from "./xrayDemand";
import type { Changeset } from "../core/commands/Changeset";
import type { Vec2 } from "../core/math/types";
import { sampleBezier } from "../core/geometry/frames";
import { cumulativeLengths, pointAtLength, projectOnPolyline } from "../core/math/polyline";
import { distance } from "../core/math/vec";
import { projectOntoRay } from "./drawConstraints";
import { isOneWay } from "../core/network/crossSections";
import { MIN_SEGMENT_LENGTH } from "../core/network/rules";
import { planTrafficBatch } from "../core/network/editSelection";
import type { SegmentTrafficPatch } from "../core/network/laneOperations";
import { SOLID_APPROACH_LENGTH } from "../core/geometry/constants";
import { planRemoveRoads } from "../core/network/operations";
import { planSectionBatch, type SectionBatchOp } from "../core/network/sectionBatch";
import { segmentOverlayGeometry as segmentGeo, stripsOverlayGeometry } from "../render/roads/overlayGeometry";
import { buildProfile } from "../core/network/longitudinalProfile";
import { planMergeSpeedStep, isSpeedStepNode } from "../core/network/mergeSpeedStep";
import { planRemoveSplitPoint, splitPointRefusal } from "../core/network/splitPoints";
import { partAt, planChangePartSection, planJoinRange, planSetPartTraffic, planSplitRange } from "../core/network/partEdit";
import { makeMainSideProblem, planMakeMainSide, planRestorePlain, restorePlainProblem } from "../core/network/mainSideEdit";
import { type PartLabel, type PartPiece, partLabels, partRange, wholeRoad } from "../core/network/mainSideRange";
import { groupAt } from "../core/network/autoCombine";
import { combinedPartAt, partStrips } from "../core/geometry/partPick";
import { isCombinedSectionId } from "../core/network/combinedSection";
import { partBansOf, partNoLaneChangeOf, partSpeedsOf } from "../core/network/segmentSpeed";
import { planMoveNode, slideTarget } from "../core/network/moveNode";
import { planDragCombinePoint } from "../core/network/combineDrag";
import { planDragRampLane, rampLaneEnd } from "../core/network/rampLane";
import { rampJunction } from "../core/network/rampRules";
import { toPlanBase } from "../core/network/planBase";
import { chainRedrawBlocker, chainVertex, type ChainVertex } from "../core/network/redrawChain";
import { type NetworkView, OverlayView } from "../core/network/view";
import {
  type RoadChain,
  chainBeziers,
  findRoadChain,
} from "../core/network/roadChain";
import {
  type RampChainInfo,
  planRedrawAny,
  rampChainOf,
} from "../core/network/rampRedraw";
import { rampPreviewGeometry } from "../core/network/rampSite";
import type { CrossSection, NodeId, RoadClass, SegmentId } from "../core/network/types";
import {
  junctionOverlayGeometry,
  segmentOverlayGeometry,
} from "../render/roads/overlayGeometry";
import { OverlayHighlight } from "./OverlayHighlight";
import { DirectionOverlay, directionPath } from "./DirectionOverlay";
import { ChainHandles, HANDLE_PICK_RADIUS, HEIGHT_HANDLE_BOTTOM, HEIGHT_HANDLE_PICK_RADIUS, HEIGHT_HANDLE_TOP, heightHandleScale, type Handle } from "./ChainHandles";
import { segmentRevealPoints } from "./revealPoints";
import type { EditorContext, LabelLine, ProfileUi } from "./EditorContext";
import type { WheelDevice } from "./wheelInput";
import { cancelKeys, resetNotice } from "./hints";
import { BlockerRing } from "./BlockerRing";
import type { PlanBlocker } from "../core/network/planBlocker";
import { PreviewMeshes } from "./PreviewMeshes";
import type { ToolContext, ToolPointerEvent } from "./Tool";
import { type SelectionLevel, clickSelection, type EditSelection, selectedSegments, selectionAfterCancel } from "./roadSelection";

// 点选编辑（不拿工具时，由 EditTool 托管）：选中整条路（路链）或其中一段，Shift 多选；选中一条时显示弯点、节点手柄，
// 拖弯点重画整条路链，拖节点改形状，匝道的分合流点拖动时沿主线滑动。规则见 docs/modules/road-planning.md"路链重画"。
// 横断面、限速、方向的批量修改由右侧编辑面板调用（changeSection、changeSpeed、reverse）。

/** 最多几个弯点：再多相切圆弧链很难求解，也难拖。 */
const MAX_VIAS = 4;
/** 拖动距离小于它（米）算单击，不改路。 */
const MIN_DRAG = 0.5;
const SLOW_PLAN_MS = 16;
const SLOW_PLAN_INTERVAL_MS = 100;
/** PageUp / PageDown 一次改的离地高度（米）。 */
const HEIGHT_STEP = 1;
/** 高度把手离节点的水平距离（米），在节点手柄的拾取范围外。 */
const HEIGHT_HANDLE_SIDE = 8;

// 状态栏一行放不下时末尾被截断（800 px 宽约 50 个汉字）：只写当前状态最常用的操作，完整按键在菜单"快捷键说明"。
const idleHint = (d: WheelDevice): string =>
  `点道路选中整条路，再点缩到一段 · Shift 点多选 · ${cancelKeys(d)} 取消选中`;
const selectedHint = (d: WheelDevice): string =>
  `拖方块重画 · 点圆盘改限速、限行 · V 加弯点 · Delete 删除 · ${cancelKeys(d)} 退回一级`;
const multiHint = (d: WheelDevice): string =>
  `已多选：点圆盘一起改限速、限行 · Shift 点增减 · Delete 删除 · ${cancelKeys(d)} 取消`;
const dragHint = (d: WheelDevice): string => `松开确认 · Tab 换线形 · ${cancelKeys(d)} 放弃这次拖动`;

/** 点选编辑选中的内容：右侧编辑面板据此显示。 */
export interface EditPanelInfo {
  readonly level: SelectionLevel;
  /** 选中项的个数（Shift 多选时大于 1）和覆盖的路段数。 */
  readonly itemCount: number;
  readonly segmentCount: number;
  /** 选中的路段共同的限速（km/h）；不一致时为 null。 */
  readonly speedKmh: number | null;
  /** 选中的路段共同的道路等级；不一致时为 null。 */
  readonly roadClass: RoadClass | null;
  /** 选中的路段里有单向路：能反转方向。 */
  readonly oneWay: boolean;
  /** 选中的路段共同的"除小客车外"限速；没有设定为 null，各段不一致时为 undefined。 */
  readonly otherSpeedKmh: number | null | undefined;
  /** 选中的路段各自的限行车型掩码按位与（所有段都禁的车型）和按位或（有一段禁的车型）。 */
  readonly bannedAll: number;
  readonly bannedAny: number;
  /** 整段禁止变道：全部禁、全部不禁、不一致。 */
  readonly noLaneChange: "all" | "none" | "mixed";
  /** 进口道实线长度（米）；各段不一致时为 null。 */
  readonly solidLength: number | null;
  /** 最近一次点选的位置（相对画布，CSS 像素）：快捷按钮显示在它旁边；只选了一项并有点击位置时才有。 */
  readonly anchor: { readonly x: number; readonly y: number } | null;
  /** 只选了一项且其中有组合路段（主辅路）时，圆盘中心幅选择的各幅（按地图上的位置排）；其余为 null。 */
  readonly parts: readonly PartLabel[] | null;
  /** 选中的幅（PartLabel.part）；null 是"整条"。选了一幅时限速、限行、变道的值和修改都只对这一幅。 */
  readonly part: number | null;
  /** 点击处那一幅：幅选择里预先高亮。 */
  readonly hintPart: number | null;
  /** 选中的路段都放不下分段点（环形路段）时的原因，圆盘"在此分段"灰掉并写出；能放为 null。 */
  readonly splitReason: string | null;
  /** 选中的路里有组合路段：能"分开"。 */
  readonly canSplit: boolean;
  /** 选中的路里有能合成组合路段的平行路：能"合成一条"。 */
  readonly canJoin: boolean;
  /** 选中的这条普通路能"换成主辅路"（整条路换横断面）。 */
  readonly canMakeMainSide: boolean;
  /** 选中的这条路是用"换成主辅路"换出来的：能"还原原来的路型"。 */
  readonly canRestorePlain: boolean;
}

/** 选中的路段全放不下分段点时取第一条的原因。 */
function splitReasonOf(view: NetworkView, ids: readonly SegmentId[]): string | null {
  const reasons = ids.map((id) => splitPointRefusal(view, id));
  return reasons.every((x) => x !== null) ? (reasons[0] ?? null) : null;
}

function roadClassOf(sections: readonly CrossSection[]): RoadClass | null {
  const classes = new Set(sections.map((c) => c.roadClass));
  return classes.size === 1 ? [...classes][0]! : null;
}

type Selection =
  { kind: "via"; index: number } | { kind: "node"; id: NodeId } | null;

type Drag =
  | { kind: "via"; index: number; origin: Vec2 | null; vias: Vec2[] }
  | { kind: "node"; id: NodeId; position: Vec2 }
  /** 拖变速车道的自由端：id 是分合流点，point 是指针在地面上的位置，position 是自由端按规划结果落在主线上的位置。 */
  | { kind: "lane"; id: NodeId; point: Vec2; position: Vec2; elevation: number; origin: Vec2 }
  | { kind: "vertex"; position: Vec2 }
  /** 拖高度把手：按下时的屏幕 y、节点原高程、每像素多少米，elevation 是取整到 HEIGHT_STEP 后的新高程。 */
  | { kind: "height"; id: NodeId; y0: number; base: number; metersPerPx: number; elevation: number };

/** 一次规划的结果：给预览和提交用。 */
type Outcome =
  | {
      ok: true;
      changeset: Changeset;
      warnings: string[];
      segmentIds: readonly SegmentId[] | null;
      radius: number | null;
      candidateCount: number;
      label: string;
    }
  | { ok: false; errors: string[]; blocker?: PlanBlocker };

export class RoadEditor implements XrayDemandSource {
  private ctx: ToolContext | null = null;
  private readonly handles = new ChainHandles();
  /** 悬停的东西：把手（按种类和位置标记）或路段、路口的半透明高亮。 */
  private hoverHandleKey: string | null = null;
  private readonly hoverMark = new OverlayHighlight(0x3d8bf0, 0.3);
  private hoverCursor: "grab" | "pointer" | null = null;
  private readonly okMaterial = new MeshBasicMaterial({
    color: 0x3ccf6e,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -8,
  });
  private readonly preview = new PreviewMeshes(this.okMaterial);
  private readonly group = new Group();
  private readonly blockerRing = new BlockerRing();

  private vias: Vec2[] = [];
  private radius: number | undefined;
  private candidate = 0;
  private selection: Selection = null;
  private drag: Drag | null = null;
  private entry: string | null = null;
  private pointer = { x: 0, y: 0 };
  private dirty = true;
  /** 上次画高度把手用的宽度放大系数。 */
  private heightScaleDrawn = 1;
  private lastRevision = -1;
  /** 自己提交后的 revision：不是它的变化（撤销、别的工具）会让弯点失效。 */
  private ownRevision = -1;
  private startPosition: Vec2 | null = null;
  private endPosition: Vec2 | null = null;
  private outcome: Outcome | null = null;
  /** 最近一次预览规划的耗时（毫秒），量性能用。 */
  lastPlanMs = 0;
  private lastPlanAt = 0;

  /** 纵断面图上正在拖的变坡点：预览期间不用路网的纵断面覆盖图。 */
  private profilePreview: NodeId | null = null;
  /** 上次推给纵断面图的内容的键，没变时不重复计算。 */
  private profileKey = "";
  /** 已请求过镜头避让的选中路段。 */
  private revealedSeed: SegmentId | null = null;

  /** 上次推给编辑面板的内容（JSON），没变时不重复推送。 */
  private publishedKey = "null";
  private infoInputKey = "";
  /** 选中状态：null = 没选；seeds 只有一项时才显示手柄、纵断面图。 */
  private sel: EditSelection | null = null;
  /** 最近一次点选的位置和点中的路段：快捷按钮的锚点，加掉头开口、人行横道的位置。 */
  private clickAt: { seg: SegmentId; ground: Vec2 | null; x: number; y: number } | null = null;
  private readonly selectMaterial = new MeshBasicMaterial({
    color: 0x3d8bf0,
    transparent: true,
    opacity: 0.4,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -8,
  });
  private readonly selectMeshes = new PreviewMeshes(this.selectMaterial);
  /** 选中路段的方向指示（start → end）；与蓝色高亮同一份缓存键，取消选中、切出编辑模式时清掉。 */
  private readonly direction = new DirectionOverlay();
  private selectKey = "";
  /** 幅选择选中的幅（参考组合路段 partRef 上的幅序）；null 是"整条"。 */
  private part: number | null = null;
  /** 点击处那一幅（参考组合路段上的幅序）。 */
  private hintPart: number | null = null;
  /** 状态栏当前显示的是不是拖动提示；拖动开始和结束的路径很多，每帧对比后切换。 */
  private hintDragging = false;
  /** 能不能"合成一条"要找平行路，按路网版本和选中内容缓存。 */
  private joinCache = { key: "", value: false };

  constructor(
    private readonly editor: EditorContext,
    private readonly publish: (info: EditPanelInfo | null) => void,
  ) {}

  /** 只选了一项（整条路或一段）时的那个路段 id；没选或多选时为 null。手柄、纵断面图、拖动都以它所在的路链为准。 */
  private get seed(): SegmentId | null {
    return this.sel && this.sel.seeds.length === 1 ? this.sel.seeds[0]! : null;
  }

  /** 整条路：路链，穿过合幅点接上主辅路的其余部分（mainSideRange.ts）。 */
  private chainOf = (id: SegmentId): readonly SegmentId[] => wholeRoad(this.editor.network, id);

  /** 幅选择所依据的组合路段：只选了一项时，点中的组合路段，否则选中范围里的第一段组合路段；没有为 null。 */
  private partRef(ids: readonly SegmentId[] = this.selectedIds()): SegmentId | null {
    if (!this.sel || this.sel.seeds.length !== 1) return null;
    const net = this.editor.network;
    const combo = ids.filter((id) => isCombinedSectionId(net.getSegment(id)!.crossSectionId));
    if (this.clickAt && combo.includes(this.clickAt.seg)) return this.clickAt.seg;
    return combo[0] ?? null;
  }

  /** 选了一幅时这一幅在选中范围里的各段；"整条"时为 null。 */
  private partPieces(ids: readonly SegmentId[] = this.selectedIds()): PartPiece[] | null {
    const ref = this.part === null ? null : this.partRef(ids);
    if (ref === null) return null;
    return partRange(this.editor.network, ref, this.part!).filter((p) => ids.includes(p.segmentId));
  }

  /** 选中的路段，沿各自路链方向排列。 */
  private selectedIds(): SegmentId[] {
    return this.sel ? selectedSegments(this.sel, this.chainOf) : [];
  }

  /** 选中内容和它们共同的交通属性（限速、限行、禁止变道、是否单向），推给编辑面板；选了一幅时是这一幅的。 */
  private publishInfo(): void {
    // 每帧调用：选中和路网都没变时不重新搜整条路的范围
    const inputKey = `${this.editor.revision}|${JSON.stringify(this.sel)}|${this.part}|${this.hintPart}|${this.clickAt?.x},${this.clickAt?.y}`;
    if (inputKey === this.infoInputKey) return;
    this.infoInputKey = inputKey;
    const net = this.editor.network;
    const ids = this.selectedIds();
    let info: EditPanelInfo | null = null;
    if (this.sel && ids.length > 0) {
      const segs = ids.map((id) => net.getSegment(id)!);
      const sections = segs.map((s) => net.getCrossSection(s.crossSectionId)!);
      const ref = this.partRef(ids);
      const pieces = this.partPieces(ids);
      // 每一幅（组合路段的各幅、普通路段本身）的限速、限行、禁止变道
      const values = (pieces ?? ids.map((id) => ({ segmentId: id, part: -1 }))).flatMap(({ segmentId, part }) => {
        const seg = net.getSegment(segmentId)!;
        const speeds = partSpeedsOf(net, seg);
        if (!speeds) return [{ speed: seg.speedLimitKmh ?? net.getCrossSection(seg.crossSectionId)!.speedLimitKmh, ban: seg.bannedVehicleTypes ?? 0, noChange: seg.noLaneChange === true }];
        const bans = partBansOf(seg)!;
        const flags = partNoLaneChangeOf(seg)!;
        const all = speeds.map((speed, i) => ({ speed, ban: bans[i]!, noChange: flags[i]! }));
        return part === null || part < 0 ? all : [all[part]!];
      });
      const speeds = new Set(values.map((x) => x.speed));
      // 主辅路动作按种子的整条路链判断（第一次点选中的整条路，不要求选中一段）
      const seedOf = this.sel.seeds.length === 1 ? this.sel.seeds[0]! : null;
      info = {
        level: this.sel.level,
        itemCount: this.sel.seeds.length,
        segmentCount: pieces ? pieces.length : ids.length,
        speedKmh: speeds.size === 1 ? [...speeds][0]! : null,
        roadClass: roadClassOf(sections),
        oneWay: pieces === null && sections.some((c) => isOneWay(c)),
        otherSpeedKmh: new Set(segs.map((x) => x.otherSpeedLimitKmh ?? null)).size === 1 ? (segs[0]!.otherSpeedLimitKmh ?? null) : undefined,
        bannedAll: values.reduce((m, x) => m & x.ban, ~0),
        bannedAny: values.reduce((m, x) => m | x.ban, 0),
        noLaneChange: values.every((x) => x.noChange) ? "all" : values.some((x) => x.noChange) ? "mixed" : "none",
        solidLength: new Set(segs.map((x) => x.approachSolidLength ?? SOLID_APPROACH_LENGTH)).size === 1 ? (segs[0]!.approachSolidLength ?? SOLID_APPROACH_LENGTH) : null,
        anchor: this.sel.seeds.length === 1 && this.clickAt ? { x: this.clickAt.x, y: this.clickAt.y } : null,
        parts: ref === null ? null : partLabels(net, ref),
        part: ref === null ? null : this.part,
        hintPart: ref === null ? null : this.hintPart,
        splitReason: splitReasonOf(net, ids),
        canSplit: ref !== null,
        canJoin: this.canJoin(ids),
        canMakeMainSide: seedOf !== null && makeMainSideProblem(net, seedOf) === null,
        canRestorePlain: seedOf !== null && restorePlainProblem(net, seedOf) === null,
      };
    }
    const key = JSON.stringify(info);
    if (key === this.publishedKey) return;
    this.publishedKey = key;
    this.publish(info);
  }

  /** 选中的普通路段里有一段能找到平行路组（autoCombine.ts 的 groupAt）。 */
  private canJoin(ids: readonly SegmentId[]): boolean {
    const key = `${this.editor.revision}|${ids.join(",")}`;
    if (this.joinCache.key !== key) {
      const base = toPlanBase(this.editor.network);
      const value = ids.some((id) => {
        if (isCombinedSectionId(base.getSegment(id)!.crossSectionId)) return false;
        const c = base.getCurve(id)!;
        return groupAt(base, id, c.points[Math.floor(c.points.length / 2)]!) !== null;
      });
      this.joinCache = { key, value };
    }
    return this.joinCache.value;
  }

  /** 幅选择：选一幅（参考组合路段上的幅序），null 是"整条"。 */
  selectPart(part: number | null): void {
    this.part = part;
    this.selectKey = "";
  }

  /** 把选中范围里的组合路段拆成各自独立的路（圆盘"分开"）。 */
  split(): void {
    this.applyRangeEdit(planSplitRange(this.editor.network, this.selectedIds()), "分开主辅路");
  }

  /** 把选中范围里的平行路合成一条组合路段（圆盘"合成一条"）。 */
  join(): void {
    this.applyRangeEdit(planJoinRange(this.editor.network, this.selectedIds()), "合成一条路");
  }

  /** 把选中的这一条路整条换成两侧主辅路（圆盘"换成主辅路"）：主路车道位置不动，两端路口一起重建。 */
  makeMainSideRoad(): void {
    this.applyMainSideEdit("make");
  }

  /** 把用"换成主辅路"换出来的整条路换回原来的路型（圆盘"还原原来的路型"）。 */
  restorePlainRoad(): void {
    this.applyMainSideEdit("restore");
  }

  private applyMainSideEdit(kind: "make" | "restore"): void {
    if (this.drag) return;
    const seed = this.sel && this.sel.seeds.length === 1 ? this.sel.seeds[0]! : null;
    if (seed === null) {
      this.editor.notify("先只选中一条路", "info");
      return;
    }
    const r = kind === "make" ? planMakeMainSide(this.editor.network, seed) : planRestorePlain(this.editor.network, seed);
    if (!r.ok) {
      this.editor.notify(r.errors.join("；"), "error");
      return;
    }
    this.editor.execute(kind === "make" ? "换成主辅路" : "还原原来的路型", r.changeset);
    this.ownRevision = this.editor.revision;
    // 整条路重新按新的横断面算，选中的幅、弯点、半径都对不上了
    this.keepSelectionAfterEdit(r.segmentIds);
    this.resetEditState();
    this.dirty = true;
    const notes = [...r.warnings, resetNotice(r)].filter((x): x is string => x !== null);
    if (notes.length > 0) this.editor.notify(notes.join("；"), "info");
  }

  private applyRangeEdit(r: ReturnType<typeof planSplitRange>, label: string): void {
    if (this.drag) return;
    if (!r.ok) {
      this.editor.notify(r.errors.join("；"), "error");
      return;
    }
    this.editor.execute(label, r.changeset);
    this.ownRevision = this.editor.revision;
    this.keepSelectionAfterEdit(r.segmentIds);
    this.sel = this.sel ? { level: "road", seeds: this.sel.seeds } : null;
    // 路链变了，旧的弯点、半径对不上
    this.resetEditState();
  }

  /** 把选中的路段换成横断面 id（升级、降级、改单行）；不能改的跳过并说明，合在一起不合法时整批不改。 */
  changeCrossSection(id: string): void {
    this.applyBatch({ kind: "section", crossSectionId: id }, "改横断面");
  }

  /** 反转选中的单向路；不是单向路的跳过。 */
  reverse(): void {
    this.applyBatch({ kind: "reverse" }, "反转方向");
  }

  private applyBatch(op: SectionBatchOp, label: string): void {
    const ids = this.selectedIds();
    if (ids.length === 0 || this.drag) return;
    const b = planSectionBatch(this.editor.network, ids, op);
    const skipped = skipText(b);
    const r = b.result;
    if (!r) {
      this.editor.notify(skipped ?? (op.kind === "reverse" ? "已经是这个方向" : "已经是这种道路"), skipped ? "error" : "info");
      return;
    }
    if (!r.ok) {
      this.editor.notify(r.errors.join("；"), "error");
      return;
    }
    // 横断面变了，路链可能接长或变短，旧弯点对不上；反转时弯点顺序也反过来
    this.vias = op.kind === "reverse" ? [...this.vias].reverse() : [];
    this.selection = null;
    this.editor.execute(label, r.changeset);
    this.ownRevision = this.editor.revision;
    // 路段换了 id 或路链变了：整条路仍以原来的种子为准，种子不在了就取第一个改动的路段
    this.keepSelectionAfterEdit(r.segmentIds);
    const notes = [skipped, ...r.warnings, resetNotice(r)].filter((x): x is string => x !== null);
    if (notes.length > 0) this.editor.notify(notes.join("；"), skipped ? "warn" : "info");
    this.dirty = true;
  }

  /** 点在组合路段上时点中的是哪一幅（幅序）；不是组合路段或没点在路面上为 null。 */
  private replacePart(segmentId: SegmentId, ground: Vec2 | null): number | null {
    if (!ground) return null;
    // 按点击处实际路面的元素判断是哪一幅（渐变段里元素会横移）；点没落在路面条带上时退回按静态幅偏移判断
    const sg = this.editor.geometry.getSegment(segmentId);
    const net = this.editor.network;
    return (sg ? combinedPartAt(net, sg, segmentId, ground) : null) ?? partAt(net, segmentId, ground);
  }

  /** 替换工具点在 segmentId 的 ground 处会被替换的范围：组合路段只是点中的那一幅，其余是整条路。悬停高亮用它，与 replaceSection 一致。 */
  replaceArea(segmentId: SegmentId, ground: Vec2 | null): { segmentId: SegmentId; part: number | null }[] {
    const part = this.replacePart(segmentId, ground);
    if (part !== null) return [{ segmentId, part }];
    return this.chainOf(segmentId).map((id) => ({ segmentId: id, part: null }));
  }

  /** 点地图上的路 segmentId 时把它所在的整条路换成横断面 id（建造菜单的"替换"工具）；规则同 changeCrossSection。 */
  replaceSection(segmentId: SegmentId, id: string, ground: Vec2 | null = null): void {
    if (this.drag) return;
    if (isCombinedSectionId(id)) {
      this.editor.notify("主辅路卡片不能用来替换：选中整条路后点圆盘的「换成主辅路」", "info");
      return;
    }
    const part = this.replacePart(segmentId, ground);
    if (part !== null) {
      // 组合路段：只换点击处的那一幅
      const r = planChangePartSection(this.editor.network, { segmentId, part, crossSectionId: id });
      if (!r.ok) {
        this.editor.notify(r.errors.join("；"), "error");
        return;
      }
      this.editor.execute("替换这一幅的路型", r.changeset);
      this.ownRevision = this.editor.revision;
      if (r.warnings.length > 0) this.editor.notify(r.warnings.join("；"), "warn");
      this.dirty = true;
      return;
    }
    this.sel = { level: "road", seeds: [segmentId] };
    this.clickAt = null;
    this.resetEditState();
    this.changeCrossSection(id);
    // 替换工具不在编辑模式，替换完不留选中，否则回到浏览后路仍显示为选中
    this.select(null);
  }

  /** 选中的限速（km/h）改成 kmh，一条撤销记录；任何一段不合法整批不改。 */
  changeSpeed(kmh: number): void {
    this.changeTraffic({ speedLimitKmh: kmh }, "改限速", "已经是这个限速");
  }

  /**
   * 把 patch 里的交通属性（限速、限行、禁止变道、实线长度）设到选中的路段，一条撤销记录；任何一段不合法整批不改。
   * 选了一幅时只改这一幅的限速、限行、禁止变道。
   */
  changeTraffic(patch: SegmentTrafficPatch, label: string, sameNote = "没有变化"): void {
    const ids = this.selectedIds();
    if (ids.length === 0 || this.drag) return;
    const pieces = this.partPieces(ids);
    if (pieces) {
      const r = planSetPartTraffic(this.editor.network, pieces, {
        ...(patch.speedLimitKmh != null ? { speedLimitKmh: patch.speedLimitKmh } : {}),
        ...(patch.bannedVehicleTypes !== undefined ? { bannedVehicleTypes: patch.bannedVehicleTypes ?? 0 } : {}),
        ...(patch.noLaneChange !== undefined ? { noLaneChange: patch.noLaneChange === true } : {}),
      });
      if (!r.ok) {
        this.editor.notify(r.errors[0] === "没有变化" ? sameNote : r.errors.join("；"), r.errors[0] === "没有变化" ? "info" : "error");
        return;
      }
      this.editor.execute(label, r.changeset);
      this.ownRevision = this.editor.revision;
      this.dirty = true;
      return;
    }
    const r = planTrafficBatch(this.editor.network, ids, patch);
    if (!r.ok) {
      this.editor.notify(r.errors.join("；"), "error");
      return;
    }
    if (r.changed === 0) {
      this.editor.notify(sameNote, "info");
      return;
    }
    this.editor.execute(label, r.changeset);
    this.ownRevision = this.editor.revision;
    this.dirty = true;
  }

  /** 删除选中的路段（一条撤销记录）。 */
  deleteSelected(): void {
    const ids = this.selectedIds();
    if (ids.length === 0 || this.drag) return;
    const r = planRemoveRoads(this.editor.network, ids);
    if (!r.ok) {
      this.editor.notify(r.errors.join("；"), "error");
      return;
    }
    this.editor.execute("删除道路", r.changeset);
    this.select(null);
    const reset = resetNotice(r);
    if (reset) this.editor.notify(reset, "info");
  }

  /** 别的编辑器改了路网（放、删、挪掉头开口或路段人行横道会拆合路段）：选中的路段不在了，换成变更集里新加的路段（整条路级别）。 */
  followChangeset(changeset: Changeset): void {
    // 这次修改已在这里跟上，update 不必再当作外部修改重建选择
    this.ownRevision = this.editor.revision;
    const before = this.sel?.seeds.join(",");
    this.keepSelectionAfterEdit(changeset.segments.added.map((seg) => seg.id));
    if (this.sel?.seeds.join(",") !== before) {
      this.clickAt = null;
      this.resetEditState();
    }
  }

  /** 修改后路段 id 可能变了：种子还在就保留，不在了用 candidates 里还在的第一个（整条路级别）。 */
  private keepSelectionAfterEdit(candidates: readonly SegmentId[]): void {
    const net = this.editor.network;
    if (!this.sel) return;
    const alive = this.sel.seeds.filter((s) => net.getSegment(s));
    if (alive.length === this.sel.seeds.length) return;
    const fallback = candidates.find((id) => net.getSegment(id));
    this.sel = alive.length > 0 ? { level: this.sel.level, seeds: alive } : fallback !== undefined ? { level: "road", seeds: [fallback] } : null;
  }

  /** 设置选中（RoadTool 修完一条路后传新路）：选中整条路，null 取消选中。 */
  select(segmentId: SegmentId | null, level: SelectionLevel = "road"): void {
    this.sel = segmentId === null ? null : { level, seeds: [segmentId] };
    this.clickAt = null;
    this.resetEditState();
  }

  /** 选中的路变了：弯点、半径、拖动、预览都作废。 */
  private resetEditState(): void {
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

  /** 每帧由 EditTool 调用；不在编辑工具下（如修路时）由 App 调用，保持右侧面板与路网同步。 */
  syncPanel(): void {
    if (this.sel && !this.sel.seeds.every((s) => this.editor.network.getSegment(s))) {
      this.sel = null;
      this.resetEditState();
    }
    this.publishInfo();
  }

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    ctx.overlay.add(this.group);
    this.lastRevision = -1;
    this.profileKey = "";
    this.selectKey = "";
    this.dirty = true;
    this.updateHint();
  }

  deactivate(): void {
    this.handles.clear();
    this.hoverMark.clear();
    this.hoverHandleKey = null;
    this.hoverCursor = null;
    this.preview.clear();
    this.selectMeshes.clear();
    this.direction.clear();
    this.group.removeFromParent();
    this.blockerRing.hide();
    this.editor.hideLabel();
    this.drag = null;
    this.entry = null;
    this.ctx = null;
    this.profilePreview = null;
    this.revealedSeed = null;
    this.editor.showProfile(null);
  }

  private updateHint(): void {
    this.hintDragging = this.drag !== null;
    if (this.drag !== null) this.editor.setHint(dragHint);
    else if (this.sel === null) this.editor.setHint(idleHint);
    else if (this.seed === null) this.editor.setHint(multiHint);
    else if (this.radius === undefined) this.editor.setHint(selectedHint);
    else {
      const r = this.radius;
      this.editor.setHint(
        (d) => `半径已锁定 ${r} m（R 后 Enter 取消）· 拖方块重画 · ${cancelKeys(d)} 退回`,
      );
    }
  }

  /** 地下视图自动打开：选中了路链时给出路链的路段，是否有隧道部分由 App 查几何。 */
  xrayDemand(): XrayDemand | null {
    const chain = this.chain();
    return chain ? { circle: false, segments: chain.segments } : null;
  }

  private chain(): RoadChain | null {
    if (this.seed === null) return null;
    // 与 planRedrawAny 取同一条路链：匝道不要求横断面相同，普通路要求
    const info = this.rampInfo();
    return info ? info.chain : findRoadChain(this.editor.network, this.seed);
  }

  private rampInfo(): RampChainInfo | null {
    if (this.seed === null) return null;
    const info = rampChainOf(this.editor.network, this.seed);
    return info && !("error" in info) ? info : null;
  }

  private nodeElevation(id: NodeId): number {
    return this.editor.network.getNode(id)!.elevation;
  }

  private nodePosition(id: NodeId): Vec2 {
    return this.editor.network.getNode(id)!.position;
  }

  /** 当前显示的弯点：拖动中用拖动里的。 */
  private currentVias(): Vec2[] {
    return this.drag?.kind === "via" ? this.drag.vias : this.vias;
  }

  private handleList(
    chain: RoadChain,
  ): (Handle & { via?: number; node?: NodeId; vertex?: boolean })[] {
    const first = chain.nodes[0]!;
    const last = chain.nodes[chain.nodes.length - 1]!;
    const list: (Handle & { via?: number; node?: NodeId; vertex?: boolean })[] = [];
    const dragNode = this.drag?.kind === "node" ? this.drag : null;
    for (const id of [first, last]) {
      const active =
        dragNode?.id === id ||
        (this.selection?.kind === "node" && this.selection.id === id);
      list.push({
        kind: "node",
        position:
          dragNode?.id === id ? dragNode.position : this.nodePosition(id),
        elevation: this.nodeElevation(id),
        active,
        node: id,
      });
    }
    // 选中的是路链中间的节点（在纵断面图上点的变坡点）：也画出它的手柄
    if (
      this.selection?.kind === "node" &&
      !list.some((h) => h.node === (this.selection as { id: NodeId }).id) &&
      chain.nodes.includes(this.selection.id)
    ) {
      const id = this.selection.id;
      list.push({
        kind: "node",
        position: this.nodePosition(id),
        elevation: this.nodeElevation(id),
        active: true,
        node: id,
      });
    }
    // 逐级限速切出的点：看得见，可拖、可删
    for (const id of chain.nodes.slice(1, -1)) {
      if (list.some((h) => h.node === id) || !isSpeedStepNode(this.editor.network, id)) continue;
      const active = dragNode?.id === id || (this.selection?.kind === "node" && this.selection.id === id);
      list.push({
        kind: "node",
        position: dragNode?.id === id ? dragNode.position : this.nodePosition(id),
        elevation: this.nodeElevation(id),
        active,
        node: id,
      });
    }
    for (const id of [first, last]) {
      const lane = this.drag?.kind === "lane" && this.drag.id === id ? this.drag : null;
      const end = rampLaneEnd(this.editor.network, id);
      if (!end || (this.drag && !lane)) continue;
      list.push({
        kind: "lane",
        position: lane ? lane.position : end.position,
        elevation: end.elevation,
        active: !!lane,
        node: id,
      });
    }
    const height = this.heightHandle(chain);
    if (height) list.push(height);
    const vias = this.currentVias();
    const mid = (this.nodeElevation(first) + this.nodeElevation(last)) / 2;
    const cv = !this.drag || this.drag.kind === "vertex" ? this.vertexInfo(chain) : null;
    if (cv) {
      const drag = this.drag?.kind === "vertex" ? this.drag : null;
      list.push({ kind: "vertex", position: drag ? drag.position : cv.vertex, elevation: mid, active: !!drag, vertex: true });
    }
    vias.forEach((p, i) => {
      const active =
        (this.drag?.kind === "via" && this.drag.index === i) ||
        (this.selection?.kind === "via" && this.selection.index === i);
      list.push({ kind: "via", position: p, elevation: mid, active, via: i });
    });
    return list;
  }

  /**
   * 选中一条路后按 V：在光标处加一个弯点，加完选中它，可以直接拖。位置吸附到路链中心线；
   * 光标取不到地面点（视线贴着地平线）时加在路链中间。
   */
  private addVia(): boolean {
    const chain = this.chain();
    if (!chain || this.drag || this.entry !== null) return false;
    if (this.vias.length >= MAX_VIAS) {
      this.editor.notify(`最多 ${MAX_VIAS} 个弯点`, "info");
      return true;
    }
    const { points, cum } = this.chainPolyline(chain);
    const ground = this.ctx?.pickGround(this.pointer.x, this.pointer.y, this.handleElevation());
    const at = ground
      ? projectOnPolyline(points, cum, ground).point
      : pointAtLength(points, cum, cum[cum.length - 1]! / 2).point;
    const ends = [this.nodePosition(chain.nodes[0]!), this.nodePosition(chain.nodes[chain.nodes.length - 1]!)];
    if (ends.some((p) => distance(p, at) < MIN_SEGMENT_LENGTH)) {
      this.editor.notify(`弯点要离路的两端至少 ${MIN_SEGMENT_LENGTH} m`, "info");
      return true;
    }
    if (this.vias.some((p) => distance(p, at) < MIN_DRAG)) {
      this.editor.notify("这里已经有弯点了", "info");
      return true;
    }
    const s = projectOnPolyline(points, cum, at).s;
    const vias = [...this.vias];
    vias.splice(this.vias.filter((p) => projectOnPolyline(points, cum, p).s < s).length, 0, at);
    if (!this.redrawNow(vias, "新增弯点")) return true;
    this.editor.notify("已加弯点，可拖动", "info");
    // 重画可能把路链方向反过来，弯点顺序跟着反了：按对象找回它的下标
    const index = this.vias.indexOf(at);
    if (index >= 0) this.selection = { kind: "via", index };
    return true;
  }

  /** 路链中心线的折线（点列和累计弧长）：加弯点时把点吸附到中心线上、按弧长判断插在哪两个弯点之间。 */
  private chainPolyline(chain: RoadChain): { points: Vec2[]; cum: number[] } {
    const points = chainBeziers(this.editor.network, chain).flatMap((bz) =>
      sampleBezier(bz, 5, Math.PI / 8),
    );
    return { points, cum: cumulativeLengths(points) };
  }

  /** 选中节点（或正拖它的高度）时，节点旁竖立的高度把手：放在路链在这个节点处的左侧 HEIGHT_HANDLE_SIDE 米，不与节点手柄重叠。 */
  private heightHandle(chain: RoadChain): (Handle & { node: NodeId }) | null {
    const d = this.drag;
    if (d && d.kind !== "height") return null;
    const id = d?.kind === "height" ? d.id : this.selection?.kind === "node" ? this.selection.id : null;
    if (id === null) return null;
    const k = chain.nodes.indexOf(id);
    if (k < 0) return null;
    const p = this.nodePosition(id);
    const toward = this.nodePosition(chain.nodes[k + 1] ?? chain.nodes[k - 1]!);
    const len = distance(p, toward) || 1;
    // 朝向相邻节点的方向转 90°（左侧）
    const side = { x: -(toward.y - p.y) / len, y: (toward.x - p.x) / len };
    return {
      kind: "height",
      position: { x: p.x + side.x * HEIGHT_HANDLE_SIDE, y: p.y + side.y * HEIGHT_HANDLE_SIDE },
      elevation: d?.kind === "height" ? d.elevation : this.nodeElevation(id),
      active: d?.kind === "height",
      node: id,
    };
  }

  /** 交点手柄的信息：路链没有弯点、不是匝道、没被拦下、形状是直线—单圆弧—直线，且至少一端没锁切向（两端都锁时交点固定）。 */
  private vertexInfo(chain: RoadChain): ChainVertex | null {
    if (this.vias.length > 0 || this.rampInfo()) return null;
    const net = this.editor.network;
    if (chainRedrawBlocker(net, chain)) return null;
    if (chain.nodes[0] === chain.nodes[chain.nodes.length - 1]) return null;
    const cv = chainVertex(net, chain);
    return cv && !(cv.lockStart && cv.lockEnd) ? cv : null;
  }

  /** 拖动开始时的交点位置（松手时判断有没有动）。 */
  private vertexOrigin: Vec2 = { x: 0, y: 0 };

  /** 锁了切向的一端，交点只能在那端的切线射线上：起点端沿出发方向，终点端沿到达方向的反向。 */
  private constrainVertex(p: Vec2): Vec2 {
    const chain = this.chain();
    const cv = chain ? this.vertexInfo(chain) : null;
    if (!chain || !cv) return p;
    if (cv.lockStart) return projectOntoRay(this.nodePosition(chain.nodes[0]!), cv.startDirection, p, MIN_DRAG);
    if (cv.lockEnd) {
      const back = { x: -cv.endDirection.x, y: -cv.endDirection.y };
      return projectOntoRay(this.nodePosition(chain.nodes[chain.nodes.length - 1]!), back, p, MIN_DRAG);
    }
    return p;
  }

  private pickHandle(
    e: ToolPointerEvent,
    chain: RoadChain,
  ): (Handle & { via?: number; node?: NodeId; vertex?: boolean }) | null {
    let best: (Handle & { via?: number; node?: NodeId; vertex?: boolean }) | null =
      null;
    let bestScore = Infinity;
    for (const h of this.handleList(chain)) {
      const tall = h.kind === "height";
      // 高度把手竖着立，在它中间高度的水平面上量
      const p = this.ctx?.pickGround(e.screenX, e.screenY, h.elevation + (tall ? (HEIGHT_HANDLE_BOTTOM + HEIGHT_HANDLE_TOP) / 2 : 0));
      if (!p) continue;
      const d = distance(p, h.position);
      if (d > (tall ? HEIGHT_HANDLE_PICK_RADIUS * this.heightScale(h.elevation) : HANDLE_PICK_RADIUS)) continue;
      // 同样近时弯点、交点、高度把手优先于节点、变速车道自由端
      const score = d + (h.kind === "node" || h.kind === "lane" ? 0.5 : 0);
      if (score < bestScore) {
        best = h;
        bestScore = score;
      }
    }
    return best;
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0 || !this.ctx) return;
    this.pointer = { x: e.screenX, y: e.screenY };
    const chain = this.chain();
    if (chain) {
      const h = this.pickHandle(e, chain);
      if (h) {
        this.startDrag(h);
        return;
      }
    }
    const pick = this.editor.pickRoad(e.screenX, e.screenY);
    if (pick?.kind === "segment") {
      this.sel = clickSelection(this.sel, pick.id, e.shiftKey, this.chainOf);
      this.clickAt = { seg: pick.id, ground: e.ground, x: e.screenX, y: e.screenY };
      this.resetEditState();
      this.hintPart = this.partAtClick();
    } else if (!e.shiftKey) this.select(null);
    this.updateHint();
  }

  /** 光标下的东西：把手高亮并返回 'grab'；路段、路口高亮并返回 'pointer'；其余返回 null。拖动中不变。 */
  hover(e: ToolPointerEvent): "grab" | "pointer" | null {
    if (this.drag) return "grab";
    const chain = this.chain();
    const h = chain ? this.pickHandle(e, chain) : null;
    const key = h ? handleKey(h) : null;
    if (key !== this.hoverHandleKey) {
      this.hoverHandleKey = key;
      this.dirty = true;
    }
    if (h) {
      this.hoverMark.clear();
      this.hoverCursor = "grab";
      return "grab";
    }
    const pick = this.editor.pickRoad(e.screenX, e.screenY);
    const rev = this.editor.revision;
    this.hoverMark.set(
      this.group,
      pick ? `${pick.kind}${pick.id}|${rev}` : null,
      () => {
        const g = this.editor.geometry;
        const ground = this.editor.network.ground;
        if (pick?.kind === "segment") {
          const sg = g.getSegment(pick.id);
          return sg ? segmentGeo(sg, ground) : null;
        }
        const jg = pick ? g.getJunction(pick.id) : null;
        return jg ? junctionOverlayGeometry(jg, ground) : null;
      },
    );
    this.hoverCursor = pick ? "pointer" : null;
    return this.hoverCursor;
  }

  /** 最近一次 hover 的光标类型。 */
  cursor(): "grab" | "pointer" | null {
    return this.hoverCursor;
  }

  /** 点在选中路的手柄上。 */
  hitsHandle(e: ToolPointerEvent): boolean {
    const chain = this.chain();
    return chain !== null && this.pickHandle(e, chain) !== null;
  }

  /** 指针被取消（切出窗口等）：放弃正在拖的手柄。 */
  onPointerCancel(): void {
    if (!this.drag) return;
    this.drag = null;
    this.outcome = null;
    this.preview.clear();
    this.blockerRing.hide();
    this.editor.hideLabel();
    this.dirty = true;
  }

  private startDrag(
    h: Handle & { via?: number; node?: NodeId },
  ): void {
    this.entry = null;
    if (h.kind === "vertex") {
      this.vertexOrigin = h.position;
      this.selection = null;
      this.drag = { kind: "vertex", position: h.position };
    } else if (h.kind === "via") {
      this.selection = { kind: "via", index: h.via! };
      this.drag = {
        kind: "via",
        index: h.via!,
        origin: null,
        vias: [...this.vias],
      };
    } else if (h.kind === "height") {
      const base = this.nodeElevation(h.node!);
      this.drag = { kind: "height", id: h.node!, y0: this.pointer.y, base, metersPerPx: this.metersPerPx(base), elevation: base };
    } else if (h.kind === "lane") {
      this.selection = null;
      this.drag = { kind: "lane", id: h.node!, point: h.position, position: h.position, elevation: h.elevation, origin: h.position };
    } else {
      this.selection = { kind: "node", id: h.node! };
      this.drag = {
        kind: "node",
        id: h.node!,
        position: this.nodePosition(h.node!),
      };
    }
    this.candidate = 0;
    this.outcome = null;
    this.dirty = true;
  }

  /** 光标所在处的屏幕比例（米/像素）：在高程 elevation 的水平面上，横向 40 像素对应的地面距离。 */
  private metersPerPx(elevation: number): number {
    const a = this.ctx?.pickGround(this.pointer.x, this.pointer.y, elevation);
    const b = this.ctx?.pickGround(this.pointer.x + 40, this.pointer.y, elevation);
    // 视线贴着地平线时取不到地面点，按 0.1 米/像素
    return a && b ? distance(a, b) / 40 : 0.1;
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.pointer = { x: e.screenX, y: e.screenY };
    const d = this.drag;
    if (!d || !this.ctx) return;
    if (d.kind === "height") {
      // 屏幕上往上拖升高
      const steps = Math.round(((d.y0 - e.screenY) * d.metersPerPx) / HEIGHT_STEP);
      const elevation = d.base + steps * HEIGHT_STEP;
      if (elevation !== d.elevation) {
        d.elevation = elevation;
        this.dirty = true;
      }
      return;
    }
    const elevation =
      d.kind === "node" ? this.nodeElevation(d.id) : d.kind === "lane" ? d.elevation : this.handleElevation();
    const p = this.ctx.pickGround(e.screenX, e.screenY, elevation);
    if (!p) return;
    if (d.kind === "via") d.vias[d.index] = p;
    else if (d.kind === "lane") d.point = p;
    else if (d.kind === "vertex") d.position = this.constrainVertex(p);
    else d.position = slideTarget(toPlanBase(this.editor.network), d.id, p);
    this.dirty = true;
  }

  private handleElevation(): number {
    const chain = this.chain();
    if (!chain) return 0;
    return (
      (this.nodeElevation(chain.nodes[0]!) +
        this.nodeElevation(chain.nodes[chain.nodes.length - 1]!)) /
      2
    );
  }

  onPointerUp(e: ToolPointerEvent): void {
    if (e.button !== 0 || !this.drag) return;
    const d = this.drag;
    // 预览可能被节流跳过，按松手时的位置重新规划（plan 读 this.drag，要在清掉之前算）
    const o = this.plan();
    this.drag = null;
    this.editor.hideLabel();
    this.outcome = null;
    this.preview.clear();
    this.blockerRing.hide();
    if (d.kind === "height") {
      this.dirty = true;
      if (o) this.commitNow(o);
      return;
    }
    const origin =
      d.kind === "via"
        ? (d.origin ?? this.vias[d.index]!)
        : d.kind === "vertex"
          ? this.vertexOrigin
          : d.kind === "lane"
            ? d.origin
            : this.nodePosition(d.id);
    const target = d.kind === "via" ? d.vias[d.index]! : d.position;
    if (distance(origin, target) <= MIN_DRAG) {
      this.dirty = true;
      return;
    }
    if (!o) {
      this.dirty = true;
      return;
    }
    if (!o.ok) {
      this.editor.notify(o.blocker?.text ?? o.errors.join("；"), "error");
      this.blockerRing.hide();
      this.dirty = true;
      return;
    }
    if (d.kind === "via") this.vias = d.vias;
    this.commit(o);
  }

  private commit(o: Extract<Outcome, { ok: true }>): void {
    const old = this.chain();
    this.startPosition = old ? this.nodePosition(old.nodes[0]!) : null;
    this.endPosition = old
      ? this.nodePosition(old.nodes[old.nodes.length - 1]!)
      : null;
    this.editor.execute(o.label, o.changeset);
    this.ownRevision = this.editor.revision;
    if (o.warnings.length > 0)
      this.editor.notify(o.warnings.join("；"), "warn");
    if (o.segmentIds && o.segmentIds.length > 0) this.sel = { level: "road", seeds: [o.segmentIds[0]!] };
    this.afterChange();
  }

  /** 提交后路链换了路段：新路链的方向取新种子的 start → end，与原方向相反时把弯点反过来，让它们仍按路链方向排列。 */
  private afterChange(): void {
    this.candidate = 0;
    const chain = this.chain();
    if (
      chain &&
      this.startPosition &&
      this.endPosition &&
      this.vias.length > 1 &&
      distance(this.nodePosition(chain.nodes[0]!), this.endPosition) <
        distance(this.nodePosition(chain.nodes[0]!), this.startPosition)
    )
      this.vias = [...this.vias].reverse();
    this.dirty = true;
    this.lastRevision = this.editor.revision;
  }

  private plan(): Outcome | null {
    if (this.seed === null) return null;
    const net = this.editor.network;
    const d = this.drag;
    const base = {
      segmentId: this.seed,
      ...(this.radius !== undefined ? { radius: this.radius } : {}),
      candidate: this.candidate,
    };
    if (!d) return null;
    if (d.kind === "height") {
      if (d.elevation === d.base) return null;
      const m = planMoveNode(net, { nodeId: d.id, elevation: d.elevation });
      return m.ok
        ? { ok: true, changeset: m.changeset, warnings: m.warnings, segmentIds: null, radius: null, candidateCount: 1, label: "改节点高度" }
        : { ok: false, errors: m.errors, ...(m.blocker ? { blocker: m.blocker } : {}) };
    }
    if (d.kind === "vertex") {
      const r = planRedrawAny(net, { ...base, vias: [], vertex: d.position });
      return r.ok
        ? {
            ok: true,
            changeset: r.changeset,
            warnings: r.warnings,
            segmentIds: r.segmentIds,
            radius: r.radius,
            candidateCount: 1,
            label: "拖动切线交点",
          }
        : { ok: false, errors: r.errors, ...(r.blocker ? { blocker: r.blocker } : {}) };
    }
    if (d.kind === "via") {
      const r = planRedrawAny(net, { ...base, vias: d.vias });
      return r.ok
        ? {
            ok: true,
            changeset: r.changeset,
            warnings: r.warnings,
            segmentIds: r.segmentIds,
            radius: r.radius,
            candidateCount: r.candidateCount,
            label: "重画道路",
          }
        : { ok: false, errors: r.errors, ...(r.blocker ? { blocker: r.blocker } : {}) };
    }
    if (d.kind === "lane") {
      const r = planDragRampLane(net, d.id, d.point);
      if (r.end) d.position = r.end;
      if (!r.ok) return { ok: false, errors: r.errors };
      // 改完后选中仍落在分合流点同一侧的主线上
      const old = rampJunction(net, d.id);
      const chain = this.chain();
      const upstream = !old || !chain || chain.segments.includes(old.upstream);
      const after = rampJunction(new OverlayView(toPlanBase(net), r.changeset), d.id);
      return {
        ok: true,
        changeset: r.changeset,
        warnings: r.warnings,
        segmentIds: after ? [upstream ? after.upstream : after.downstream] : null,
        radius: null,
        candidateCount: 1,
        label: r.patch.through === undefined ? "改变速车道长度" : r.patch.through ? "变速车道贯通" : "变速车道断开",
      };
    }
    const info = this.rampInfo();
    const gore = info?.ends.some((g) => g?.node === d.id) ?? false;
    if (gore) {
      const r = planRedrawAny(net, {
        ...base,
        vias: this.vias,
        sites: { [d.id]: d.position },
      });
      return r.ok
        ? {
            ok: true,
            changeset: r.changeset,
            warnings: r.warnings,
            segmentIds: r.segmentIds,
            radius: r.radius,
            candidateCount: r.candidateCount,
            label: "滑动分合流点",
          }
        : { ok: false, errors: r.errors, ...(r.blocker ? { blocker: r.blocker } : {}) };
    }
    const m = planDragCombinePoint(net, d.id, d.position) ?? planMoveNode(net, { nodeId: d.id, position: d.position });
    return m.ok
      ? {
          ok: true,
          changeset: m.changeset,
          warnings: m.warnings,
          segmentIds: null,
          radius: null,
          candidateCount: 1,
          label: "移动节点",
        }
      : { ok: false, errors: m.errors, ...(m.blocker ? { blocker: m.blocker } : {}) };
  }

  /** 纵断面图的内容：view 是读取路段的视图（拖动预览时是"路网 + 变更集"）。 */
  private profileUi(
    view: NetworkView,
    chain: RoadChain,
    extra: { error: string | null; warnings: readonly string[] },
  ): ProfileUi {
    const net = this.editor.network;
    const data = buildProfile(view, chain, (box) => net.querySegments(box));
    return {
      data,
      editable: true,
      selectedNode: this.selection?.kind === "node" ? this.selection.id : null,
      ...extra,
    };
  }

  private publishProfile(): void {
    if (this.profilePreview !== null) return;
    const chain = this.ctx ? this.chain() : null;
    const key = chain
      ? `${this.editor.revision}|${this.seed}|${this.selection?.kind === "node" ? this.selection.id : ""}`
      : "none";
    if (key === this.profileKey) return;
    this.profileKey = key;
    // 纵断面图出现在底部会盖住选中的路：换了选中的路时请镜头避让
    if (chain && this.seed !== this.revealedSeed) {
      // 几何还没算出来时点是空的：不记为已请求，下次再试
      const points = segmentRevealPoints(this.editor.geometry.getSegment(this.seed!), null);
      if (points.length > 0) {
        this.revealedSeed = this.seed;
        this.editor.reveal(points);
      }
    }
    this.editor.showProfile(
      chain
        ? this.profileUi(this.editor.network, chain, {
            error: null,
            warnings: [],
          })
        : null,
    );
  }

  /** 纵断面图上点了变坡点：与点三维里的节点手柄是同一个选中。 */
  selectProfileNode(id: NodeId): void {
    const chain = this.chain();
    if (!chain || this.drag || !chain.nodes.includes(id)) return;
    this.selection = { kind: "node", id };
    this.dirty = true;
  }

  /** 拖变坡点中：用与 PageUp / PageDown 相同的规划函数算，三维和图都显示结果；不通过时图上显示原因，三维不变。 */
  previewProfileNode(id: NodeId, elevation: number): void {
    const chain = this.chain();
    if (!chain || this.drag || !this.ctx || !chain.nodes.includes(id)) return;
    this.selectProfileNode(id);
    this.profilePreview = id;
    const net = this.editor.network;
    const m = planMoveNode(net, { nodeId: id, elevation });
    if (!m.ok) {
      this.preview.clear();
      this.editor.showProfile(
        this.profileUi(net, chain, {
          error: m.errors.join("；"),
          warnings: [],
        }),
      );
      return;
    }
    const geo = rampPreviewGeometry(net, m.changeset);
    this.preview.set(this.group, [
      ...geo.segments.map((g) => segmentOverlayGeometry(g, net.ground)),
      ...geo.junctions.map((j) => junctionOverlayGeometry(j, net.ground)),
    ]);
    this.editor.showProfile(
      this.profileUi(new OverlayView(toPlanBase(net), m.changeset), chain, {
        error: null,
        warnings: m.warnings,
      }),
    );
  }

  /** 松手：提交；没有拖动或规划不通过时恢复。 */
  commitProfileNode(id: NodeId, elevation: number): void {
    this.cancelProfileDrag();
    if (Math.abs(elevation - this.nodeElevation(id)) < 0.05) return;
    const m = planMoveNode(this.editor.network, { nodeId: id, elevation });
    this.commitNow(
      m.ok
        ? {
            ok: true,
            changeset: m.changeset,
            warnings: m.warnings,
            segmentIds: null,
            radius: null,
            candidateCount: 1,
            label: "改节点高度",
          }
        : { ok: false, errors: m.errors, ...(m.blocker ? { blocker: m.blocker } : {}) },
    );
  }

  /** 结束图上的拖动预览，纵断面图回到路网当前的内容。 */
  cancelProfileDrag(): void {
    this.profilePreview = null;
    this.preview.clear();
    this.profileKey = "";
  }

  /** 命令式提交：删弯点、键入半径、改高度，不经过拖动。 */
  private commitNow(o: Outcome): void {
    if (!o.ok) {
      this.editor.notify(o.errors.join("；"), "error");
      return;
    }
    this.commit(o);
  }

  onKeyDown(e: KeyboardEvent): boolean {
    if (this.sel === null) return false;
    if (this.seed === null) {
      // 多选时只有 Delete 有意义
      if (e.code !== "Delete") return false;
      this.deleteSelected();
      return true;
    }
    if (this.entry !== null) return this.entryKey(e);
    if (this.drag?.kind === "via" || this.drag?.kind === "node" || this.drag?.kind === "vertex") {
      if (e.code === "Tab") {
        const count = this.outcome?.ok ? this.outcome.candidateCount : 1;
        this.candidate = (this.candidate + 1) % Math.max(1, count);
        this.dirty = true;
        return true;
      }
      return false;
    }
    // Ctrl+V 之类的不算：别抢了浏览器和系统的快捷键
    if (e.code === "KeyV" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.repeat) return true;
      return this.addVia();
    }
    if (e.code === "KeyR") {
      this.entry = "";
      this.showEntry();
      return true;
    }
    if ((e.code === "Delete" || e.code === "Backspace") && this.selection?.kind === "node" && isSpeedStepNode(this.editor.network, this.selection.id)) {
      const m = planMergeSpeedStep(this.editor.network, this.selection.id);
      this.selection = null;
      this.commitNow(
        m.ok
          ? { ok: true, changeset: m.changeset, warnings: m.warnings, segmentIds: [m.segmentId], radius: null, candidateCount: 1, label: "删除限速点" }
          : { ok: false, errors: m.errors },
      );
      return true;
    }
    if ((e.code === "Delete" || e.code === "Backspace") && this.selection?.kind === "node" && this.editor.network.getNode(this.selection.id)?.splitPoint) {
      const r = planRemoveSplitPoint(this.editor.network, this.selection.id);
      this.selection = null;
      this.commitNow(
        r.ok
          ? { ok: true, changeset: r.changeset, warnings: r.warnings, segmentIds: r.changeset.segments.added.map((x) => x.id), radius: null, candidateCount: 1, label: "删除分段点" }
          : { ok: false, errors: r.errors },
      );
      return true;
    }
    if (e.code === "Delete" || e.code === "Backspace") {
      if (this.selection?.kind !== "via") {
        // 没选弯点时 Delete 删除选中的路
        if (e.code !== "Delete") return false;
        this.deleteSelected();
        return true;
      }
      const vias = this.vias.filter(
        (_, i) => i !== (this.selection as { index: number }).index,
      );
      this.redrawNow(vias, "删除弯点");
      return true;
    }
    if ((e.code === "PageUp" || e.code === "PageDown") && this.nudgeNodeHeight(e.code === "PageUp" ? 1 : -1)) return true;
    return false;
  }

  /** 选中节点时把它的离地高度改 steps 米（HEIGHT_STEP 的整数倍）；没有选中节点返回 false。键盘 PageUp / PageDown 和 Alt + 滚轮共用。 */
  nudgeNodeHeight(steps: number): boolean {
    if (this.selection?.kind !== "node") return false;
    const id = this.selection.id;
    const m = planMoveNode(this.editor.network, {
      nodeId: id,
      elevation: this.nodeElevation(id) + steps * HEIGHT_STEP,
    });
    this.commitNow(
      m.ok
        ? {
            ok: true,
            changeset: m.changeset,
            warnings: m.warnings,
            segmentIds: null,
            radius: null,
            candidateCount: 1,
            label: "改节点高度",
          }
        : { ok: false, errors: m.errors, ...(m.blocker ? { blocker: m.blocker } : {}) },
    );
    return true;
  }

  /** 用给定弯点重画并提交，成功返回 true。 */
  private redrawNow(vias: Vec2[], label: string): boolean {
    if (this.seed === null) return false;
    const r = planRedrawAny(this.editor.network, {
      segmentId: this.seed,
      vias,
      ...(this.radius !== undefined ? { radius: this.radius } : {}),
    });
    if (!r.ok) {
      this.editor.notify(r.errors.join("；"), "error");
      return false;
    }
    this.vias = vias;
    this.selection = null;
    this.commit({
      ok: true,
      changeset: r.changeset,
      warnings: r.warnings,
      segmentIds: r.segmentIds,
      radius: r.radius,
      candidateCount: r.candidateCount,
      label,
    });
    return true;
  }

  private entryKey(e: KeyboardEvent): boolean {
    if (e.code === "Escape") {
      this.entry = null;
      this.editor.hideLabel();
      return true;
    }
    if (e.code === "Enter" || e.code === "NumpadEnter") {
      const text = this.entry ?? "";
      this.entry = null;
      this.editor.hideLabel();
      if (text === "") {
        this.radius = undefined;
        this.updateHint();
        return true;
      }
      const value = Number(text);
      if (!Number.isFinite(value) || value <= 0) {
        this.editor.notify("半径要大于 0", "error");
        return true;
      }
      this.radius = value;
      this.updateHint();
      this.redrawNow(this.vias, "重画道路（锁定半径）");
      return true;
    }
    if (e.code === "Backspace") {
      this.entry = (this.entry ?? "").slice(0, -1);
    } else if (
      /^[0-9]$/.test(e.key) ||
      (e.key === "." && !(this.entry ?? "").includes("."))
    ) {
      this.entry = (this.entry ?? "") + e.key;
    } else {
      return true;
    }
    this.showEntry();
    return true;
  }

  private showEntry(): void {
    const text = this.entry ?? "";
    this.editor.showLabel(this.pointer.x, this.pointer.y, [
      {
        text: `半径 ${text === "" ? "（空为取消锁定）" : text} m · Enter 确认`,
      },
    ]);
  }

  get hasNodeSelected(): boolean {
    return this.selection?.kind === "node";
  }

  get hasSelection(): boolean {
    return this.sel !== null;
  }

  /** 逐级退回：拖动 → 半径键入 → 单段回整条路 → 取消选中。没有可退的返回 false。 */
  cancel(): boolean {
    if (this.drag) {
      this.drag = null;
      this.outcome = null;
      this.preview.clear();
      this.blockerRing.hide();
      this.editor.hideLabel();
      this.dirty = true;
      return true;
    }
    if (this.entry !== null) {
      this.entry = null;
      this.editor.hideLabel();
      return true;
    }
    if (this.sel) {
      const next = selectionAfterCancel(this.sel);
      this.sel = next;
      if (!next) this.clickAt = null;
      this.resetEditState();
      this.updateHint();
      return true;
    }
    return false;
  }

  update(): void {
    if (!this.ctx) return;
    const revised = this.editor.revision !== this.lastRevision;
    if (revised) {
      this.lastRevision = this.editor.revision;
      if (this.editor.revision !== this.ownRevision) {
        // 撤销、重做或别处改了路：弯点、半径和选中的幅对不上了
        this.part = null;
        this.hintPart = null;
        this.profilePreview = null;
        this.vias = [];
        this.radius = undefined;
        this.selection = null;
        this.drag = null;
        this.preview.clear();
      }
      this.updateHint();
      this.dirty = true;
    }
    if ((this.drag !== null) !== this.hintDragging) this.updateHint();
    // 镜头缩放后高度把手的屏幕大小变了：画出来的放大系数与现在差 10% 以上就重画
    if (!this.dirty && !this.drag && this.selection?.kind === "node") {
      if (Math.abs(this.heightScale(this.nodeElevation(this.selection.id)) / this.heightScaleDrawn - 1) > 0.1) this.dirty = true;
    }
    this.syncPanel();
    this.refreshSelectMeshes();
    this.publishProfile();
    if (!this.dirty) return;
    // 规划慢（示例城市上 5% 的重画超过 28 ms）时拖动预览降到约 10 次/秒，不拖累帧率
    const now = performance.now();
    if (
      this.drag &&
      this.lastPlanMs > SLOW_PLAN_MS &&
      now - this.lastPlanAt < SLOW_PLAN_INTERVAL_MS
    )
      return;
    this.dirty = false;
    const chain = this.chain();
    if (!chain) {
      this.handles.clear();
      this.preview.clear();
      return;
    }
    if (this.drag) this.refreshPreview();
    const list = this.handleList(chain);
    const tall = list.find((h) => h.kind === "height");
    this.heightScaleDrawn = tall ? this.heightScale(tall.elevation) : 1;
    this.handles.set(
      this.group,
      list.map((h) => (handleKey(h) === this.hoverHandleKey ? { ...h, active: true } : h)),
      this.heightScaleDrawn,
    );
  }

  /** 高度把手当前的宽度放大系数（按光标处的屏幕比例，保证箭头在屏幕上不小于 24 像素）。 */
  private heightScale(elevation: number): number {
    return heightHandleScale(this.metersPerPx(elevation + (HEIGHT_HANDLE_BOTTOM + HEIGHT_HANDLE_TOP) / 2));
  }

  /** 选中的路段画成蓝色高亮，选了一幅时只画这一幅；选中内容或路网变了才重画。方向指示跟着选中画在整条路段上，不按幅。 */
  private refreshSelectMeshes(): void {
    const key = `${this.editor.revision}|${JSON.stringify(this.sel)}|${this.part}`;
    if (key === this.selectKey) return;
    this.selectKey = key;
    const ids = this.selectedIds();
    const net = this.editor.network;
    const pieces = this.partPieces(ids) ?? ids.map((id) => ({ segmentId: id, part: null }));
    this.selectMeshes.set(
      this.group,
      pieces.flatMap(({ segmentId, part }) => {
        const g = this.editor.geometry.getSegment(segmentId);
        if (!g) return [];
        return [part === null ? segmentGeo(g, net.ground) : stripsOverlayGeometry(g, partStrips(net, g, segmentId, part), net.ground)];
      }),
    );
    this.direction.set(this.group, `${this.editor.revision}|${JSON.stringify(this.sel)}`, ids.flatMap((id) => {
      const g = this.editor.geometry.getSegment(id);
      return g ? [directionPath(g)] : [];
    }));
  }

  /** 点击处那一幅（参考组合路段上的幅序）：点在组合路段上按路面条带判断，点在合幅点外的路上按它属于哪一幅。 */
  private partAtClick(): number | null {
    const ref = this.partRef();
    const at = this.clickAt;
    if (ref === null || !at) return null;
    const net = this.editor.network;
    if (at.seg === ref) {
      if (!at.ground) return null;
      const sg = this.editor.geometry.getSegment(ref);
      return (sg ? combinedPartAt(net, sg, ref, at.ground) : null) ?? partAt(net, ref, at.ground);
    }
    const labels = partLabels(net, ref);
    return labels.find((l) => partRange(net, ref, l.part).some((p) => p.segmentId === at.seg))?.part ?? null;
  }

  private refreshPreview(): void {
    const t0 = performance.now();
    this.lastPlanAt = t0;
    this.outcome = this.plan();
    this.lastPlanMs = performance.now() - t0;
    const o = this.outcome;
    const lines: LabelLine[] = [];
    const d = this.drag;
    if (d?.kind === "height") {
      const delta = d.elevation - d.base;
      lines.push({ text: `节点高程 ${d.elevation.toFixed(1)} m（${delta > 0 ? "+" : ""}${delta} m）`, tone: "info" });
    }
    if (!o) {
      this.preview.clear();
    } else if (o.ok) {
      const net = this.editor.network;
      const geo = rampPreviewGeometry(net, o.changeset);
      this.preview.set(this.group, [
        ...geo.segments.map((g) => segmentOverlayGeometry(g, net.ground)),
        ...geo.junctions.map((j) => junctionOverlayGeometry(j, net.ground)),
      ]);
      if (o.radius !== null)
        lines.push({
          text: Number.isFinite(o.radius)
            ? `最小半径 ${Math.round(o.radius)} m`
            : "直线",
          tone: "ok",
        });
      if (o.candidateCount > 1)
        lines.push({
          text: `Tab 换线形（${this.candidate + 1}/${o.candidateCount}）`,
          tone: "info",
        });
      for (const w of o.warnings) lines.push({ text: w, tone: "warn" });
    } else {
      this.preview.clear();
      // 有冲突对象时写差值和方向，并在地图上圈出对象；没有就写规划的原因
      if (o.blocker) lines.push({ text: o.blocker.text, tone: "error" });
      else for (const m of o.errors) lines.push({ text: m, tone: "error" });
    }
    this.blockerRing.show(this.group, o && !o.ok ? o.blocker : null, this.editor.network.ground);
    if (lines.length > 0)
      this.editor.showLabel(this.pointer.x, this.pointer.y, lines);
    else this.editor.hideLabel();
  }
}

/** 跳过原因 → 段数，按第一次出现的顺序。 */
function skipText(b: { readonly skipped: readonly { readonly reason: string }[] }): string | null {
  const counts = new Map<string, number>();
  for (const x of b.skipped) counts.set(x.reason, (counts.get(x.reason) ?? 0) + 1);
  if (counts.size === 0) return null;
  // 只有一种原因时不再重复段数
  const parts = counts.size === 1 ? [[...counts.keys()][0]!] : [...counts].map(([reason, n]) => `${n} 段${reason}`);
  return `跳过 ${b.skipped.length} 段：${parts.join("；")}`;
}

function handleKey(h: Handle & { via?: number; node?: number }): string {
  return `${h.kind}|${h.via ?? ""}|${h.node ?? ""}`;
}
