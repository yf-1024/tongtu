import { Group, MeshBasicMaterial } from "three";
import { type XrayDemand, type XrayDemandSource } from "./xrayDemand";
import type { Changeset } from "../core/commands/Changeset";
import type { Vec2 } from "../core/math/types";
import { bezierPoint } from "../core/math/bezier";
import { distance } from "../core/math/vec";
import { projectOntoRay } from "./drawConstraints";
import {
  isOneWay,
  planChangeCrossSection,
  planReverseRoad,
  sectionGroup,
  type SectionEditResult,
} from "../core/network/changeSection";
import { PANEL_CROSS_SECTIONS } from "../core/network/crossSections";
import { buildProfile } from "../core/network/longitudinalProfile";
import { planMoveNode } from "../core/network/moveNode";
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
import type { NodeId, SegmentId } from "../core/network/types";
import {
  junctionOverlayGeometry,
  segmentOverlayGeometry,
} from "../render/roads/overlayGeometry";
import { ChainHandles, HANDLE_PICK_RADIUS, type Handle } from "./ChainHandles";
import { segmentRevealPoints } from "./revealPoints";
import type { EditorContext, LabelLine, ProfileUi } from "./EditorContext";
import type { WheelDevice } from "./wheelInput";
import { cancelKeys, resetNotice } from "./hints";
import { PreviewMeshes } from "./PreviewMeshes";
import type { Tool, ToolContext, ToolPointerEvent } from "./Tool";

// 调整工具（道路类别下）：选中一条路链，显示弯点、节点手柄；拖弯点重画整条路链，拖节点改形状，
// 匝道的分合流点拖动时沿主线滑动。规则见 docs/modules/road-planning.md"路链重画"。

/** 最多几个弯点：再多相切圆弧链很难求解，也难拖。 */
const MAX_VIAS = 4;
/** 拖动距离小于它（米）算单击，不改路。 */
const MIN_DRAG = 0.5;
const SLOW_PLAN_MS = 16;
const SLOW_PLAN_INTERVAL_MS = 100;
/** PageUp / PageDown 一次改的离地高度（米）。 */
const HEIGHT_STEP = 1;

const idleHint = (d: WheelDevice): string =>
  `点击道路选中 · ${cancelKeys(d)} 退出`;
const selectedHint = (d: WheelDevice): string =>
  `点道路卡片换横断面 · 拖动圆点重画，拖空心圆新增弯点，拖菱形（切线交点）改半径 · Delete 删弯点 · R 半径 · 拖动中 Tab 换线形 · PageUp/PageDown 节点高度 · ${cancelKeys(d)} 取消选中`;

/** 调整工具选中的道路：子面板据此高亮它的横断面、只让可换的卡片能点。 */
export interface AdjustPanelInfo {
  readonly crossSectionId: string;
  /** 可以换成的横断面 id（同一分组，不含自己）。 */
  readonly options: readonly string[];
  /** 单向路：显示"反转方向"。 */
  readonly oneWay: boolean;
}

type Selection =
  { kind: "via"; index: number } | { kind: "node"; id: NodeId } | null;

type Drag =
  | { kind: "via"; index: number; origin: Vec2 | null; vias: Vec2[] }
  | { kind: "node"; id: NodeId; position: Vec2 }
  | { kind: "vertex"; position: Vec2 };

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
  | { ok: false; errors: string[] };

export class AdjustTool implements Tool, XrayDemandSource {
  readonly id = "adjust";
  private ctx: ToolContext | null = null;
  private readonly handles = new ChainHandles();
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

  private seed: SegmentId | null = null;
  private vias: Vec2[] = [];
  private radius: number | undefined;
  private candidate = 0;
  private selection: Selection = null;
  private drag: Drag | null = null;
  private entry: string | null = null;
  private pointer = { x: 0, y: 0 };
  private dirty = true;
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

  /** 上次推给子面板的选中道路（JSON），没变时不重复推送。 */
  private publishedKey = "null";

  constructor(
    private readonly editor: EditorContext,
    private readonly publish: (info: AdjustPanelInfo | null) => void,
  ) {}

  /** 选中道路的横断面、可换的横断面、是否单向，推给子面板。 */
  private publishInfo(): void {
    const seg =
      this.ctx && this.seed !== null
        ? this.editor.network.getSegment(this.seed)
        : undefined;
    let info: AdjustPanelInfo | null = null;
    if (seg) {
      const cs = this.editor.network.getCrossSection(seg.crossSectionId)!;
      const group = sectionGroup(cs);
      const options =
        group === null
          ? []
          : PANEL_CROSS_SECTIONS.filter(
              (c) => c.id !== cs.id && sectionGroup(c) === group,
            ).map((c) => c.id);
      info = { crossSectionId: cs.id, options, oneWay: isOneWay(cs) };
    }
    const key = JSON.stringify(info);
    if (key === this.publishedKey) return;
    this.publishedKey = key;
    this.publish(info);
  }

  /** 把选中的路链换成横断面 id（升级、降级、改单行）。 */
  changeCrossSection(id: string): void {
    if (this.seed === null || this.drag) return;
    if (this.editor.network.getSegment(this.seed)?.crossSectionId === id)
      return;
    const r = planChangeCrossSection(this.editor.network, {
      segmentId: this.seed,
      crossSectionId: id,
    });
    // 横断面变了，路链可能接长或变短，旧弯点对不上
    if (r.ok) {
      this.vias = [];
      this.selection = null;
    }
    this.commitEdit(r, "改横断面");
  }

  /** 反转选中的单向路。 */
  reverse(): void {
    if (this.seed === null || this.drag) return;
    const r = planReverseRoad(this.editor.network, { segmentId: this.seed });
    // 路链方向跟着反过来，弯点顺序也反过来
    if (r.ok) this.vias = [...this.vias].reverse();
    this.commitEdit(r, "反转方向");
  }

  private commitEdit(r: SectionEditResult, label: string): void {
    if (!r.ok) {
      this.editor.notify(r.errors.join("；"), "error");
      return;
    }
    this.editor.execute(label, r.changeset);
    this.ownRevision = this.editor.revision;
    const notes = [...r.warnings, resetNotice(r)].filter(
      (x): x is string => x !== null,
    );
    if (notes.length > 0) this.editor.notify(notes.join("；"), "warn");
    this.dirty = true;
  }

  /** 选中这条路所在的路链（RoadTool 修完一条路后也调用它）。 */
  select(segmentId: SegmentId | null): void {
    this.seed = segmentId;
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
    this.dirty = true;
  }

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    ctx.overlay.add(this.group);
    this.lastRevision = -1;
    this.profileKey = "";
    this.dirty = true;
    this.updateHint();
  }

  deactivate(): void {
    this.handles.clear();
    this.preview.clear();
    this.group.removeFromParent();
    this.editor.hideLabel();
    this.drag = null;
    this.entry = null;
    this.ctx = null;
    this.profilePreview = null;
    this.revealedSeed = null;
    this.editor.showProfile(null);
    this.publishInfo();
  }

  private updateHint(): void {
    if (this.seed === null) this.editor.setHint(idleHint);
    else if (this.radius === undefined) this.editor.setHint(selectedHint);
    else {
      const r = this.radius;
      this.editor.setHint(
        (d) => `半径已锁定 ${r} m（R 后直接 Enter 取消）· ${selectedHint(d)}`,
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
  ): (Handle & { via?: number; add?: number; node?: NodeId; vertex?: boolean })[] {
    const first = chain.nodes[0]!;
    const last = chain.nodes[chain.nodes.length - 1]!;
    const list: (Handle & { via?: number; add?: number; node?: NodeId; vertex?: boolean })[] = [];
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
    if (vias.length < MAX_VIAS && !this.drag) {
      const points = [
        this.nodePosition(first),
        ...vias,
        this.nodePosition(last),
      ];
      if (vias.length === 0) {
        // 还没有弯点时，新增手柄放在路链中段的曲线上（弧线的中点不在两端连线上）
        const pieces = chainBeziers(this.editor.network, chain);
        const p = bezierPoint(
          pieces[pieces.length >> 1]!,
          pieces.length % 2 === 1 ? 0.5 : 0,
        );
        list.push({
          kind: "add",
          position: { x: p.x, y: p.y },
          elevation: mid,
          active: false,
          add: 0,
        });
        return list;
      }
      for (let i = 0; i + 1 < points.length; i++) {
        const a = points[i]!;
        const b = points[i + 1]!;
        list.push({
          kind: "add",
          position: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
          elevation: mid,
          active: false,
          add: i,
        });
      }
    }
    return list;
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
  ): (Handle & { via?: number; add?: number; node?: NodeId; vertex?: boolean }) | null {
    let best: (Handle & { via?: number; add?: number; node?: NodeId; vertex?: boolean }) | null =
      null;
    let bestScore = Infinity;
    for (const h of this.handleList(chain)) {
      const p = this.ctx?.pickGround(e.screenX, e.screenY, h.elevation);
      if (!p) continue;
      const d = distance(p, h.position);
      if (d > HANDLE_PICK_RADIUS) continue;
      // 同样近时弯点优先于节点，节点优先于"新增"
      const score = d + (h.kind === "via" || h.kind === "vertex" ? 0 : h.kind === "node" ? 0.5 : 1);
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
    if (pick?.kind === "segment") this.select(pick.id);
    else this.select(null);
    this.updateHint();
  }

  private startDrag(
    h: Handle & { via?: number; add?: number; node?: NodeId },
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
    } else if (h.kind === "add") {
      const vias = [...this.vias];
      vias.splice(h.add!, 0, h.position);
      this.selection = { kind: "via", index: h.add! };
      this.drag = { kind: "via", index: h.add!, origin: h.position, vias };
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

  onPointerMove(e: ToolPointerEvent): void {
    this.pointer = { x: e.screenX, y: e.screenY };
    const d = this.drag;
    if (!d || !this.ctx) return;
    const elevation =
      d.kind === "node" ? this.nodeElevation(d.id) : this.handleElevation();
    const p = this.ctx.pickGround(e.screenX, e.screenY, elevation);
    if (!p) return;
    if (d.kind === "via") d.vias[d.index] = p;
    else if (d.kind === "vertex") d.position = this.constrainVertex(p);
    else d.position = p;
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
    const origin =
      d.kind === "via"
        ? (d.origin ?? this.vias[d.index]!)
        : d.kind === "vertex"
          ? this.vertexOrigin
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
      this.editor.notify(o.errors.join("；"), "error");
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
    if (o.segmentIds && o.segmentIds.length > 0) this.seed = o.segmentIds[0]!;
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
        : { ok: false, errors: r.errors };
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
        : { ok: false, errors: r.errors };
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
        : { ok: false, errors: r.errors };
    }
    const m = planMoveNode(net, { nodeId: d.id, position: d.position });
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
      : { ok: false, errors: m.errors };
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
        : { ok: false, errors: m.errors },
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
    if (this.seed === null) return false;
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
    if (e.code === "KeyR") {
      this.entry = "";
      this.showEntry();
      return true;
    }
    if (e.code === "Delete" || e.code === "Backspace") {
      if (this.selection?.kind !== "via") return false;
      const vias = this.vias.filter(
        (_, i) => i !== (this.selection as { index: number }).index,
      );
      this.redrawNow(vias, "删除弯点");
      return true;
    }
    if (
      (e.code === "PageUp" || e.code === "PageDown") &&
      this.selection?.kind === "node"
    ) {
      const id = this.selection.id;
      const delta = e.code === "PageUp" ? HEIGHT_STEP : -HEIGHT_STEP;
      const m = planMoveNode(this.editor.network, {
        nodeId: id,
        elevation: this.nodeElevation(id) + delta,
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
          : { ok: false, errors: m.errors },
      );
      return true;
    }
    return false;
  }

  /** 用给定弯点重画并提交。 */
  private redrawNow(vias: Vec2[], label: string): void {
    if (this.seed === null) return;
    const r = planRedrawAny(this.editor.network, {
      segmentId: this.seed,
      vias,
      ...(this.radius !== undefined ? { radius: this.radius } : {}),
    });
    if (!r.ok) {
      this.editor.notify(r.errors.join("；"), "error");
      return;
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

  /** 有拖动先取消拖动，再取消半径键入，再取消选中，最后退出。 */
  onCancel(): void {
    if (this.drag) {
      this.drag = null;
      this.outcome = null;
      this.preview.clear();
      this.editor.hideLabel();
      this.dirty = true;
    } else if (this.entry !== null) {
      this.entry = null;
      this.editor.hideLabel();
    } else if (this.seed !== null) {
      this.select(null);
      this.updateHint();
    } else {
      this.editor.exitTool();
    }
  }

  update(): void {
    if (!this.ctx) return;
    const revised = this.editor.revision !== this.lastRevision;
    if (revised) {
      this.lastRevision = this.editor.revision;
      if (this.editor.revision !== this.ownRevision) {
        // 撤销、重做或别处改了路：弯点和半径对不上了
        this.profilePreview = null;
        this.vias = [];
        this.radius = undefined;
        this.selection = null;
        this.drag = null;
        this.preview.clear();
      }
      if (this.seed !== null && !this.editor.network.getSegment(this.seed))
        this.select(null);
      this.updateHint();
      this.dirty = true;
    }
    this.publishInfo();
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
    this.handles.set(this.group, this.handleList(chain));
  }

  private refreshPreview(): void {
    const t0 = performance.now();
    this.lastPlanAt = t0;
    this.outcome = this.plan();
    this.lastPlanMs = performance.now() - t0;
    const o = this.outcome;
    const lines: LabelLine[] = [];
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
      for (const m of o.errors) lines.push({ text: m, tone: "error" });
    }
    if (lines.length > 0)
      this.editor.showLabel(this.pointer.x, this.pointer.y, lines);
    else this.editor.hideLabel();
  }
}
