import { Group, MeshBasicMaterial } from "three";
import { type XrayDemand, type XrayDemandSource } from "./xrayDemand";
import type { Changeset } from "../core/commands/Changeset";
import type { Vec2 } from "../core/math/types";
import { distance } from "../core/math/vec";
import { projectOntoRay } from "./drawConstraints";
import type { SegmentTrafficPatch } from "../core/network/laneOperations";
import { segmentOverlayGeometry as segmentGeo, stripsOverlayGeometry } from "../render/roads/overlayGeometry";
import { partAt } from "../core/network/partEdit";
import { partLabels, partRange } from "../core/network/mainSideRange";
import { combinedPartAt, partStrips } from "../core/geometry/partPick";
import { slideTarget } from "../core/network/moveNode";
import { toPlanBase } from "../core/network/planBase";
import type { RoadChain } from "../core/network/roadChain";
import { rampPreviewGeometry } from "../core/network/rampSite";
import type { NodeId, SegmentId } from "../core/network/types";
import {
  junctionOverlayGeometry,
  segmentOverlayGeometry,
} from "../render/roads/overlayGeometry";
import { OverlayHighlight } from "./OverlayHighlight";
import { DirectionOverlay, directionPath } from "./DirectionOverlay";
import { ChainHandles, HANDLE_PICK_RADIUS, HEIGHT_HANDLE_BOTTOM, HEIGHT_HANDLE_PICK_RADIUS, HEIGHT_HANDLE_TOP, heightHandleScale, type Handle } from "./ChainHandles";
import type { EditorContext, LabelLine } from "./EditorContext";
import type { WheelDevice } from "./wheelInput";
import { cancelKeys } from "./hints";
import { BlockerRing } from "./BlockerRing";
import { PreviewMeshes } from "./PreviewMeshes";
import type { ToolContext, ToolPointerEvent } from "./Tool";
import { type SelectionLevel, clickSelection, selectionAfterCancel } from "./roadSelection";
import { EditPanelPublisher, type EditPanelInfo } from "./editPanelInfo";
import { RoadEditActions, type SectionApplyInfo, type SectionApplyKind } from "./roadEditActions";
import { RoadEditorKeys } from "./roadEditorKeys";
import { RoadEditorProfile } from "./roadEditorProfile";
import { handleList, vertexInfo } from "./roadEditorHandles";
import { planDrag } from "./roadEditorPlan";
import { RoadEditorState } from "./roadEditorState";
import { HEIGHT_STEP, MIN_DRAG, type Outcome, type RoadEditorHost, handleKey } from "./roadEditorTypes";

// 点选编辑（不拿工具时，由 EditTool 托管）：选中整条路（路链）或其中一段，Shift 多选；选中一条时显示弯点、节点手柄，
// 拖弯点重画整条路链，拖节点改形状，匝道的分合流点拖动时沿主线滑动。规则见 docs/modules/road-planning.md"路链重画"。
// 横断面、限速、方向的批量修改由右侧编辑面板调用（changeSection、changeSpeed、reverse）。

const SLOW_PLAN_MS = 16;
const SLOW_PLAN_INTERVAL_MS = 100;

// 状态栏一行放不下时末尾被截断（800 px 宽约 50 个汉字）：只写当前状态最常用的操作，完整按键在菜单"快捷键说明"。
const idleHint = (d: WheelDevice): string =>
  `点道路选中整条路，再点缩到一段 · Shift 点多选 · ${cancelKeys(d)} 取消选中`;
const selectedHint = (d: WheelDevice): string =>
  `拖方块重画 · 点圆盘改限速、限行 · V 加弯点 · Delete 删除 · ${cancelKeys(d)} 退回一级`;
const multiHint = (d: WheelDevice): string =>
  `已多选：点圆盘一起改限速、限行 · Shift 点增减 · Delete 删除 · ${cancelKeys(d)} 取消`;
const dragHint = (d: WheelDevice): string => `松开确认 · Tab 换线形 · ${cancelKeys(d)} 放弃这次拖动`;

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

  private pointer = { x: 0, y: 0 };
  /** 上次画高度把手用的宽度放大系数。 */
  private heightScaleDrawn = 1;
  private lastRevision = -1;
  /** 最近一次预览规划的耗时（毫秒），量性能用。 */
  lastPlanMs = 0;
  private lastPlanAt = 0;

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
  /** 状态栏当前显示的是不是拖动提示；拖动开始和结束的路径很多，每帧对比后切换。 */
  private hintDragging = false;

  private readonly s: RoadEditorState;
  private readonly panel: EditPanelPublisher;
  private readonly actions: RoadEditActions;
  private readonly keys: RoadEditorKeys;
  private readonly profile: RoadEditorProfile;

  constructor(
    private readonly editor: EditorContext,
    publish: (info: EditPanelInfo | null) => void,
  ) {
    this.s = new RoadEditorState(editor);
    this.panel = new EditPanelPublisher(this.s, publish);
    this.actions = new RoadEditActions(this.s);
    const self = this;
    const host: RoadEditorHost = {
      get ctx() {
        return self.ctx;
      },
      get pointer() {
        return self.pointer;
      },
      preview: this.preview,
      group: this.group,
      commit: (o) => this.commit(o),
      commitNow: (o) => this.commitNow(o),
      updateHint: () => this.updateHint(),
      handleElevation: () => this.handleElevation(),
    };
    this.keys = new RoadEditorKeys(this.s, this.actions, host);
    this.profile = new RoadEditorProfile(this.s, host);
  }

  onKeyDown(e: KeyboardEvent): boolean {
    return this.keys.onKeyDown(e);
  }

  /** 选中节点时把它的离地高度改 steps 米（HEIGHT_STEP 的整数倍）；没有选中节点返回 false。键盘 PageUp / PageDown 和 Alt + 滚轮共用。 */
  nudgeNodeHeight(steps: number): boolean {
    return this.keys.nudgeNodeHeight(steps);
  }

  /** 纵断面图上点了变坡点：与点三维里的节点手柄是同一个选中。 */
  selectProfileNode(id: NodeId): void {
    this.profile.selectProfileNode(id);
  }

  /** 拖变坡点中：三维和图都显示规划结果。 */
  previewProfileNode(id: NodeId, elevation: number): void {
    this.profile.previewProfileNode(id, elevation);
  }

  /** 松手：提交；没有拖动或规划不通过时恢复。 */
  commitProfileNode(id: NodeId, elevation: number): void {
    this.profile.commitProfileNode(id, elevation);
  }

  /** 结束图上的拖动预览，纵断面图回到路网当前的内容。 */
  cancelProfileDrag(): void {
    this.profile.cancelProfileDrag();
  }

  split(): void {
    this.actions.split();
  }

  rename(name: string): void {
    this.actions.rename(name);
  }

  join(): void {
    this.actions.join();
  }

  makeMainSideRoad(): void {
    this.actions.makeMainSideRoad();
  }

  restorePlainRoad(): void {
    this.actions.restorePlainRoad();
  }

  /** 只选中一项时那一段的 id；没选或多选为 null。 */
  get selectedSeed(): SegmentId | null {
    return this.s.seed;
  }

  /** 把横断面套用到选中路的某个范围；返回是否改了路网。 */
  applySection(targetId: string, kind: SectionApplyKind): boolean {
    return this.actions.applySection(targetId, kind);
  }

  /** 预览把横断面套用到选中路的某个范围（确认框用）：改几段、跳过、拒绝项。 */
  planApplySection(targetId: string, kind: SectionApplyKind): SectionApplyInfo | null {
    return this.actions.planApplySection(targetId, kind);
  }

  changeCrossSection(id: string): void {
    this.actions.changeCrossSection(id);
  }

  reverse(): void {
    this.actions.reverse();
  }

  replaceArea(segmentId: SegmentId, ground: Vec2 | null): { segmentId: SegmentId; part: number | null }[] {
    return this.actions.replaceArea(segmentId, ground);
  }

  replaceSection(segmentId: SegmentId, id: string, ground: Vec2 | null = null): void {
    this.actions.replaceSection(segmentId, id, ground);
  }

  changeSpeed(kmh: number): void {
    this.actions.changeSpeed(kmh);
  }

  changeTraffic(patch: SegmentTrafficPatch, label: string, sameNote = "没有变化"): void {
    this.actions.changeTraffic(patch, label, sameNote);
  }

  deleteSelected(): void {
    this.actions.deleteSelected();
  }

  /** 幅选择：选一幅（参考组合路段上的幅序），null 是"整条"。 */
  selectPart(part: number | null): void {
    this.s.part = part;
    this.s.selectKey = "";
  }

  /** 别的编辑器改了路网（放、删、挪掉头开口或路段人行横道会拆合路段）：选中的路段不在了，换成变更集里新加的路段（整条路级别）。 */
  followChangeset(changeset: Changeset): void {
    // 这次修改已在这里跟上，update 不必再当作外部修改重建选择
    this.s.ownRevision = this.editor.revision;
    const before = this.s.sel?.seeds.join(",");
    this.s.keepSelectionAfterEdit(changeset.segments.added.map((seg) => seg.id));
    if (this.s.sel?.seeds.join(",") !== before) {
      this.s.clickAt = null;
      this.s.resetEditState();
    }
  }

  /** 设置选中（RoadTool 修完一条路后传新路）：选中整条路，null 取消选中。 */
  select(segmentId: SegmentId | null, level: SelectionLevel = "road"): void {
    this.s.sel = segmentId === null ? null : { level, seeds: [segmentId] };
    this.s.clickAt = null;
    this.s.resetEditState();
  }

  /** 每帧由 EditTool 调用；不在编辑工具下（如修路时）由 App 调用，保持右侧面板与路网同步。 */
  syncPanel(): void {
    if (this.s.sel && !this.s.sel.seeds.every((s) => this.editor.network.getSegment(s))) {
      this.s.sel = null;
      this.s.resetEditState();
    }
    this.panel.publish();
  }

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    ctx.overlay.add(this.group);
    this.lastRevision = -1;
    this.profile.reset();
    this.s.selectKey = "";
    this.s.dirty = true;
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
    this.s.drag = null;
    this.s.entry = null;
    this.ctx = null;
    this.s.profilePreview = null;
    this.s.revealedSeed = null;
    this.editor.showProfile(null);
  }

  /** 选中路口时操作提示由交通工具的当前页写，点选编辑暂停改写。 */
  private hintPaused = false;

  /** 编辑工具选中路口期间暂停写操作提示；关掉时按当前选中重新写一次。 */
  pauseHint(paused: boolean): void {
    if (this.hintPaused === paused) return;
    this.hintPaused = paused;
    if (!paused) this.updateHint();
  }

  private updateHint(): void {
    this.hintDragging = this.s.drag !== null;
    if (this.hintPaused) return;
    if (this.s.drag !== null) this.editor.setHint(dragHint);
    else if (this.s.sel === null) this.editor.setHint(idleHint);
    else if (this.s.seed === null) this.editor.setHint(multiHint);
    else if (this.s.radius === undefined) this.editor.setHint(selectedHint);
    else {
      const r = this.s.radius;
      this.editor.setHint(
        (d) => `半径已锁定 ${r} m（R 后 Enter 取消）· 拖方块重画 · ${cancelKeys(d)} 退回`,
      );
    }
  }

  /** 地下视图自动打开：选中了路链时给出路链的路段，是否有隧道部分由 App 查几何。 */
  xrayDemand(): XrayDemand | null {
    const chain = this.s.chain();
    return chain ? { circle: false, segments: chain.segments } : null;
  }



  /** 拖动开始时的交点位置（松手时判断有没有动）。 */
  private vertexOrigin: Vec2 = { x: 0, y: 0 };

  /** 锁了切向的一端，交点只能在那端的切线射线上：起点端沿出发方向，终点端沿到达方向的反向。 */
  private constrainVertex(p: Vec2): Vec2 {
    const chain = this.s.chain();
    const cv = chain ? vertexInfo(this.s, chain) : null;
    if (!chain || !cv) return p;
    if (cv.lockStart) return projectOntoRay(this.s.nodePosition(chain.nodes[0]!), cv.startDirection, p, MIN_DRAG);
    if (cv.lockEnd) {
      const back = { x: -cv.endDirection.x, y: -cv.endDirection.y };
      return projectOntoRay(this.s.nodePosition(chain.nodes[chain.nodes.length - 1]!), back, p, MIN_DRAG);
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
    for (const h of handleList(this.s, chain)) {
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
    const chain = this.s.chain();
    if (chain) {
      const h = this.pickHandle(e, chain);
      if (h) {
        this.startDrag(h);
        return;
      }
    }
    const pick = this.editor.pickRoad(e.screenX, e.screenY);
    if (pick?.kind === "segment") {
      this.s.sel = clickSelection(this.s.sel, pick.id, e.shiftKey, this.s.chainOf);
      this.s.clickAt = { seg: pick.id, ground: e.ground, x: e.screenX, y: e.screenY };
      this.s.resetEditState();
      this.s.hintPart = this.partAtClick();
    } else if (!e.shiftKey) this.select(null);
    this.updateHint();
  }

  /** 光标下的东西：把手高亮并返回 'grab'；路段、路口高亮并返回 'pointer'；其余返回 null。拖动中不变。 */
  hover(e: ToolPointerEvent): "grab" | "pointer" | null {
    if (this.s.drag) return "grab";
    const chain = this.s.chain();
    const h = chain ? this.pickHandle(e, chain) : null;
    const key = h ? handleKey(h) : null;
    if (key !== this.hoverHandleKey) {
      this.hoverHandleKey = key;
      this.s.dirty = true;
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
    const chain = this.s.chain();
    return chain !== null && this.pickHandle(e, chain) !== null;
  }

  /** 指针被取消（切出窗口等）：放弃正在拖的手柄。 */
  onPointerCancel(): void {
    if (!this.s.drag) return;
    this.s.drag = null;
    this.s.outcome = null;
    this.preview.clear();
    this.blockerRing.hide();
    this.editor.hideLabel();
    this.s.dirty = true;
  }

  private startDrag(
    h: Handle & { via?: number; node?: NodeId },
  ): void {
    this.s.entry = null;
    if (h.kind === "vertex") {
      this.vertexOrigin = h.position;
      this.s.selection = null;
      this.s.drag = { kind: "vertex", position: h.position };
    } else if (h.kind === "via") {
      this.s.selection = { kind: "via", index: h.via! };
      this.s.drag = {
        kind: "via",
        index: h.via!,
        origin: null,
        vias: [...this.s.vias],
      };
    } else if (h.kind === "height") {
      const base = this.s.nodeElevation(h.node!);
      this.s.drag = { kind: "height", id: h.node!, y0: this.pointer.y, base, metersPerPx: this.metersPerPx(base), elevation: base };
    } else if (h.kind === "lane") {
      this.s.selection = null;
      this.s.drag = { kind: "lane", id: h.node!, point: h.position, position: h.position, elevation: h.elevation, origin: h.position };
    } else {
      this.s.selection = { kind: "node", id: h.node! };
      this.s.drag = {
        kind: "node",
        id: h.node!,
        position: this.s.nodePosition(h.node!),
      };
    }
    this.s.candidate = 0;
    this.s.outcome = null;
    this.s.dirty = true;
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
    const d = this.s.drag;
    if (!d || !this.ctx) return;
    if (d.kind === "height") {
      // 屏幕上往上拖升高
      const steps = Math.round(((d.y0 - e.screenY) * d.metersPerPx) / HEIGHT_STEP);
      const elevation = d.base + steps * HEIGHT_STEP;
      if (elevation !== d.elevation) {
        d.elevation = elevation;
        this.s.dirty = true;
      }
      return;
    }
    const elevation =
      d.kind === "node" ? this.s.nodeElevation(d.id) : d.kind === "lane" ? d.elevation : this.handleElevation();
    const p = this.ctx.pickGround(e.screenX, e.screenY, elevation);
    if (!p) return;
    if (d.kind === "via") d.vias[d.index] = p;
    else if (d.kind === "lane") d.point = p;
    else if (d.kind === "vertex") d.position = this.constrainVertex(p);
    else d.position = slideTarget(toPlanBase(this.editor.network), d.id, p);
    this.s.dirty = true;
  }

  private handleElevation(): number {
    const chain = this.s.chain();
    if (!chain) return 0;
    return (
      (this.s.nodeElevation(chain.nodes[0]!) +
        this.s.nodeElevation(chain.nodes[chain.nodes.length - 1]!)) /
      2
    );
  }

  onPointerUp(e: ToolPointerEvent): void {
    if (e.button !== 0 || !this.s.drag) return;
    const d = this.s.drag;
    // 预览可能被节流跳过，按松手时的位置重新规划（plan 读 this.s.drag，要在清掉之前算）
    const o = planDrag(this.s);
    this.s.drag = null;
    this.editor.hideLabel();
    this.s.outcome = null;
    this.preview.clear();
    this.blockerRing.hide();
    if (d.kind === "height") {
      this.s.dirty = true;
      if (o) this.commitNow(o);
      return;
    }
    const origin =
      d.kind === "via"
        ? (d.origin ?? this.s.vias[d.index]!)
        : d.kind === "vertex"
          ? this.vertexOrigin
          : d.kind === "lane"
            ? d.origin
            : this.s.nodePosition(d.id);
    const target = d.kind === "via" ? d.vias[d.index]! : d.position;
    if (distance(origin, target) <= MIN_DRAG) {
      this.s.dirty = true;
      return;
    }
    if (!o) {
      this.s.dirty = true;
      return;
    }
    if (!o.ok) {
      this.editor.notify(o.blocker?.text ?? o.errors.join("；"), "error", o.blocker?.detail);
      this.blockerRing.hide();
      this.s.dirty = true;
      return;
    }
    if (d.kind === "via") this.s.vias = d.vias;
    this.commit(o);
  }

  private commit(o: Extract<Outcome, { ok: true }>): void {
    const old = this.s.chain();
    this.s.startPosition = old ? this.s.nodePosition(old.nodes[0]!) : null;
    this.s.endPosition = old
      ? this.s.nodePosition(old.nodes[old.nodes.length - 1]!)
      : null;
    this.editor.execute(o.label, o.changeset);
    this.s.ownRevision = this.editor.revision;
    if (o.warnings.length > 0)
      this.editor.notify(o.warnings.join("；"), "warn");
    if (o.segmentIds && o.segmentIds.length > 0) this.s.sel = { level: "road", seeds: [o.segmentIds[0]!] };
    this.afterChange();
  }

  /** 提交后路链换了路段：新路链的方向取新种子的 start → end，与原方向相反时把弯点反过来，让它们仍按路链方向排列。 */
  private afterChange(): void {
    this.s.candidate = 0;
    const chain = this.s.chain();
    if (
      chain &&
      this.s.startPosition &&
      this.s.endPosition &&
      this.s.vias.length > 1 &&
      distance(this.s.nodePosition(chain.nodes[0]!), this.s.endPosition) <
        distance(this.s.nodePosition(chain.nodes[0]!), this.s.startPosition)
    )
      this.s.vias = [...this.s.vias].reverse();
    this.s.dirty = true;
    this.lastRevision = this.editor.revision;
  }







  /** 命令式提交：删弯点、键入半径、改高度，不经过拖动。 */
  private commitNow(o: Outcome): void {
    if (!o.ok) {
      this.editor.notify(o.errors.join("；"), "error");
      return;
    }
    this.commit(o);
  }






  get hasNodeSelected(): boolean {
    return this.s.selection?.kind === "node";
  }

  get hasSelection(): boolean {
    return this.s.sel !== null;
  }

  /** 逐级退回：拖动 → 半径键入 → 单段回整条路 → 取消选中。没有可退的返回 false。 */
  cancel(): boolean {
    if (this.s.drag) {
      this.s.drag = null;
      this.s.outcome = null;
      this.preview.clear();
      this.blockerRing.hide();
      this.editor.hideLabel();
      this.s.dirty = true;
      return true;
    }
    if (this.s.entry !== null) {
      this.s.entry = null;
      this.editor.hideLabel();
      return true;
    }
    if (this.s.sel) {
      const next = selectionAfterCancel(this.s.sel);
      this.s.sel = next;
      if (!next) this.s.clickAt = null;
      this.s.resetEditState();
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
      if (this.editor.revision !== this.s.ownRevision) {
        // 撤销、重做或别处改了路：弯点、半径和选中的幅对不上了
        this.s.part = null;
        this.s.hintPart = null;
        this.s.profilePreview = null;
        this.s.vias = [];
        this.s.radius = undefined;
        this.s.selection = null;
        this.s.drag = null;
        this.preview.clear();
      }
      this.updateHint();
      this.s.dirty = true;
    }
    if ((this.s.drag !== null) !== this.hintDragging) this.updateHint();
    // 镜头缩放后高度把手的屏幕大小变了：画出来的放大系数与现在差 10% 以上就重画
    if (!this.s.dirty && !this.s.drag && this.s.selection?.kind === "node") {
      if (Math.abs(this.heightScale(this.s.nodeElevation(this.s.selection.id)) / this.heightScaleDrawn - 1) > 0.1) this.s.dirty = true;
    }
    this.syncPanel();
    this.refreshSelectMeshes();
    this.profile.publish();
    if (!this.s.dirty) return;
    // 规划慢（示例城市上 5% 的重画超过 28 ms）时拖动预览降到约 10 次/秒，不拖累帧率
    const now = performance.now();
    if (
      this.s.drag &&
      this.lastPlanMs > SLOW_PLAN_MS &&
      now - this.lastPlanAt < SLOW_PLAN_INTERVAL_MS
    )
      return;
    this.s.dirty = false;
    const chain = this.s.chain();
    if (!chain) {
      this.handles.clear();
      this.preview.clear();
      return;
    }
    if (this.s.drag) this.refreshPreview();
    const list = handleList(this.s, chain);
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
    const key = `${this.editor.revision}|${JSON.stringify(this.s.sel)}|${this.s.part}`;
    if (key === this.s.selectKey) return;
    this.s.selectKey = key;
    const ids = this.s.selectedIds();
    const net = this.editor.network;
    const pieces = this.s.partPieces(ids) ?? ids.map((id) => ({ segmentId: id, part: null }));
    this.selectMeshes.set(
      this.group,
      pieces.flatMap(({ segmentId, part }) => {
        const g = this.editor.geometry.getSegment(segmentId);
        if (!g) return [];
        return [part === null ? segmentGeo(g, net.ground) : stripsOverlayGeometry(g, partStrips(net, g, segmentId, part), net.ground)];
      }),
    );
    this.direction.set(this.group, `${this.editor.revision}|${JSON.stringify(this.s.sel)}`, ids.flatMap((id) => {
      const g = this.editor.geometry.getSegment(id);
      return g ? [directionPath(g)] : [];
    }));
  }

  /** 点击处那一幅（参考组合路段上的幅序）：点在组合路段上按路面条带判断，点在合幅点外的路上按它属于哪一幅。 */
  private partAtClick(): number | null {
    const ref = this.s.partRef();
    const at = this.s.clickAt;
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
    this.s.outcome = planDrag(this.s);
    this.lastPlanMs = performance.now() - t0;
    const o = this.s.outcome;
    const lines: LabelLine[] = [];
    const d = this.s.drag;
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
          text: `Tab 换线形（${this.s.candidate + 1}/${o.candidateCount}）`,
          tone: "info",
        });
      for (const w of o.warnings) lines.push({ text: w, tone: "warn" });
    } else {
      this.preview.clear();
      // 有冲突对象时写差值和方向，并在地图上圈出对象；没有就写规划的原因
      if (o.blocker) lines.push({ text: o.blocker.text, tone: "error", ...(o.blocker.detail ? { detail: o.blocker.detail } : {}) });
      else for (const m of o.errors) lines.push({ text: m, tone: "error" });
    }
    this.blockerRing.show(this.group, o && !o.ok ? o.blocker : null, this.editor.network.ground);
    if (lines.length > 0)
      this.editor.showLabel(this.pointer.x, this.pointer.y, lines);
    else this.editor.hideLabel();
  }
}

