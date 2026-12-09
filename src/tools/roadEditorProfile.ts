import { planMoveNode } from "../core/network/moveNode";
import { buildProfile } from "../core/network/longitudinalProfile";
import { toPlanBase } from "../core/network/planBase";
import { rampPreviewGeometry } from "../core/network/rampSite";
import type { RoadChain } from "../core/network/roadChain";
import type { NodeId } from "../core/network/types";
import { type NetworkView, OverlayView } from "../core/network/view";
import { junctionOverlayGeometry, segmentOverlayGeometry } from "../render/roads/overlayGeometry";
import type { EditorContext, ProfileUi } from "./EditorContext";
import { segmentRevealPoints } from "./revealPoints";
import type { RoadEditorState } from "./roadEditorState";
import type { RoadEditorHost } from "./roadEditorTypes";

/** 纵断面图：选中一条路时推给界面，并处理图上变坡点的选中、拖动预览和提交。 */
export class RoadEditorProfile {
  private readonly editor: EditorContext;
  /** 上次推给纵断面图的内容的键，没变时不重复计算。 */
  private key = "";

  constructor(
    private readonly s: RoadEditorState,
    private readonly host: RoadEditorHost,
  ) {
    this.editor = s.editor;
  }

  /** 重新激活或路网换了之后，下一次 publish 一定重算。 */
  reset(): void {
    this.key = "";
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
      selectedNode: this.s.selection?.kind === "node" ? this.s.selection.id : null,
      ...extra,
    };
  }

  publish(): void {
    if (this.s.profilePreview !== null) return;
    const chain = this.host.ctx ? this.s.chain() : null;
    const key = chain
      ? `${this.editor.revision}|${this.s.seed}|${this.s.selection?.kind === "node" ? this.s.selection.id : ""}`
      : "none";
    if (key === this.key) return;
    this.key = key;
    // 纵断面图出现在底部会盖住选中的路：换了选中的路时请镜头避让
    if (chain && this.s.seed !== this.s.revealedSeed) {
      // 几何还没算出来时点是空的：不记为已请求，下次再试
      const points = segmentRevealPoints(this.editor.geometry.getSegment(this.s.seed!), null);
      if (points.length > 0) {
        this.s.revealedSeed = this.s.seed;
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
    const chain = this.s.chain();
    if (!chain || this.s.drag || !chain.nodes.includes(id)) return;
    this.s.selection = { kind: "node", id };
    this.s.dirty = true;
  }

  /** 拖变坡点中：用与 PageUp / PageDown 相同的规划函数算，三维和图都显示结果；不通过时图上显示原因，三维不变。 */
  previewProfileNode(id: NodeId, elevation: number): void {
    const chain = this.s.chain();
    if (!chain || this.s.drag || !this.host.ctx || !chain.nodes.includes(id)) return;
    this.selectProfileNode(id);
    this.s.profilePreview = id;
    const net = this.editor.network;
    const m = planMoveNode(net, { nodeId: id, elevation });
    if (!m.ok) {
      this.host.preview.clear();
      this.editor.showProfile(
        this.profileUi(net, chain, {
          error: m.errors.join("；"),
          warnings: [],
        }),
      );
      return;
    }
    const geo = rampPreviewGeometry(net, m.changeset);
    this.host.preview.set(this.host.group, [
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
    if (Math.abs(elevation - this.s.nodeElevation(id)) < 0.05) return;
    const m = planMoveNode(this.editor.network, { nodeId: id, elevation });
    this.host.commitNow(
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
    this.s.profilePreview = null;
    this.host.preview.clear();
    this.key = "";
  }
}
