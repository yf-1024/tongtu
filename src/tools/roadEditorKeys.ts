import { sampleBezier } from "../core/geometry/frames";
import { cumulativeLengths, pointAtLength, projectOnPolyline } from "../core/math/polyline";
import type { Vec2 } from "../core/math/types";
import { distance } from "../core/math/vec";
import { isSpeedStepNode, planMergeSpeedStep } from "../core/network/mergeSpeedStep";
import { planMoveNode } from "../core/network/moveNode";
import { planRedrawAny } from "../core/network/rampRedraw";
import { type RoadChain, chainBeziers } from "../core/network/roadChain";
import { MIN_SEGMENT_LENGTH } from "../core/network/rules";
import { planRemoveSplitPoint } from "../core/network/splitPoints";
import type { EditorContext } from "./EditorContext";
import type { RoadEditActions } from "./roadEditActions";
import type { RoadEditorState } from "./roadEditorState";
import { HEIGHT_STEP, MIN_DRAG, type RoadEditorHost } from "./roadEditorTypes";

/** 最多几个弯点：再多相切圆弧链很难求解，也难拖。 */
const MAX_VIAS = 4;

/** 点选编辑的键盘操作：V 加弯点、R 键入半径、Delete 删除、PageUp / PageDown 改节点高度。 */
export class RoadEditorKeys {
  private readonly editor: EditorContext;

  constructor(
    private readonly s: RoadEditorState,
    private readonly actions: RoadEditActions,
    private readonly host: RoadEditorHost,
  ) {
    this.editor = s.editor;
  }

  onKeyDown(e: KeyboardEvent): boolean {
    if (this.s.sel === null) return false;
    if (this.s.seed === null) {
      // 多选时只有 Delete 有意义
      if (e.code !== "Delete") return false;
      this.actions.deleteSelected();
      return true;
    }
    if (this.s.entry !== null) return this.entryKey(e);
    if (this.s.drag?.kind === "via" || this.s.drag?.kind === "node" || this.s.drag?.kind === "vertex") {
      if (e.code === "Tab") {
        const count = this.s.outcome?.ok ? this.s.outcome.candidateCount : 1;
        this.s.candidate = (this.s.candidate + 1) % Math.max(1, count);
        this.s.dirty = true;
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
      this.s.entry = "";
      this.showEntry();
      return true;
    }
    if ((e.code === "Delete" || e.code === "Backspace") && this.s.selection?.kind === "node" && isSpeedStepNode(this.editor.network, this.s.selection.id)) {
      const m = planMergeSpeedStep(this.editor.network, this.s.selection.id);
      this.s.selection = null;
      this.host.commitNow(
        m.ok
          ? { ok: true, changeset: m.changeset, warnings: m.warnings, segmentIds: [m.segmentId], radius: null, candidateCount: 1, label: "删除限速点" }
          : { ok: false, errors: m.errors },
      );
      return true;
    }
    if ((e.code === "Delete" || e.code === "Backspace") && this.s.selection?.kind === "node" && this.editor.network.getNode(this.s.selection.id)?.splitPoint) {
      const r = planRemoveSplitPoint(this.editor.network, this.s.selection.id);
      this.s.selection = null;
      this.host.commitNow(
        r.ok
          ? { ok: true, changeset: r.changeset, warnings: r.warnings, segmentIds: r.changeset.segments.added.map((x) => x.id), radius: null, candidateCount: 1, label: "删除分段点" }
          : { ok: false, errors: r.errors },
      );
      return true;
    }
    if (e.code === "Delete" || e.code === "Backspace") {
      if (this.s.selection?.kind !== "via") {
        // 没选弯点时 Delete 删除选中的路
        if (e.code !== "Delete") return false;
        this.actions.deleteSelected();
        return true;
      }
      const vias = this.s.vias.filter(
        (_, i) => i !== (this.s.selection as { index: number }).index,
      );
      this.redrawNow(vias, "删除弯点");
      return true;
    }
    if ((e.code === "PageUp" || e.code === "PageDown") && this.nudgeNodeHeight(e.code === "PageUp" ? 1 : -1)) return true;
    return false;
  }

  private entryKey(e: KeyboardEvent): boolean {
    if (e.code === "Escape") {
      this.s.entry = null;
      this.editor.hideLabel();
      return true;
    }
    if (e.code === "Enter" || e.code === "NumpadEnter") {
      const text = this.s.entry ?? "";
      this.s.entry = null;
      this.editor.hideLabel();
      if (text === "") {
        this.s.radius = undefined;
        this.host.updateHint();
        return true;
      }
      const value = Number(text);
      if (!Number.isFinite(value) || value <= 0) {
        this.editor.notify("半径要大于 0", "error");
        return true;
      }
      this.s.radius = value;
      this.host.updateHint();
      this.redrawNow(this.s.vias, "重画道路（锁定半径）");
      return true;
    }
    if (e.code === "Backspace") {
      this.s.entry = (this.s.entry ?? "").slice(0, -1);
    } else if (
      /^[0-9]$/.test(e.key) ||
      (e.key === "." && !(this.s.entry ?? "").includes("."))
    ) {
      this.s.entry = (this.s.entry ?? "") + e.key;
    } else {
      return true;
    }
    this.showEntry();
    return true;
  }

  private showEntry(): void {
    const text = this.s.entry ?? "";
    this.editor.showLabel(this.host.pointer.x, this.host.pointer.y, [
      {
        text: `半径 ${text === "" ? "（空为取消锁定）" : text} m · Enter 确认`,
      },
    ]);
  }

  /**
   * 选中一条路后按 V：在光标处加一个弯点，加完选中它，可以直接拖。位置吸附到路链中心线；
   * 光标取不到地面点（视线贴着地平线）时加在路链中间。
   */
  private addVia(): boolean {
    const chain = this.s.chain();
    if (!chain || this.s.drag || this.s.entry !== null) return false;
    if (this.s.vias.length >= MAX_VIAS) {
      this.editor.notify(`最多 ${MAX_VIAS} 个弯点`, "info");
      return true;
    }
    const { points, cum } = this.chainPolyline(chain);
    const ground = this.host.ctx?.pickGround(this.host.pointer.x, this.host.pointer.y, this.host.handleElevation());
    const at = ground
      ? projectOnPolyline(points, cum, ground).point
      : pointAtLength(points, cum, cum[cum.length - 1]! / 2).point;
    const ends = [this.s.nodePosition(chain.nodes[0]!), this.s.nodePosition(chain.nodes[chain.nodes.length - 1]!)];
    if (ends.some((p) => distance(p, at) < MIN_SEGMENT_LENGTH)) {
      this.editor.notify(`弯点要离路的两端至少 ${MIN_SEGMENT_LENGTH} m`, "info");
      return true;
    }
    if (this.s.vias.some((p) => distance(p, at) < MIN_DRAG)) {
      this.editor.notify("这里已经有弯点了", "info");
      return true;
    }
    const s = projectOnPolyline(points, cum, at).s;
    const vias = [...this.s.vias];
    vias.splice(this.s.vias.filter((p) => projectOnPolyline(points, cum, p).s < s).length, 0, at);
    if (!this.redrawNow(vias, "新增弯点")) return true;
    this.editor.notify("已加弯点，可拖动", "info");
    // 重画可能把路链方向反过来，弯点顺序跟着反了：按对象找回它的下标
    const index = this.s.vias.indexOf(at);
    if (index >= 0) this.s.selection = { kind: "via", index };
    return true;
  }

  /** 路链中心线的折线（点列和累计弧长）：加弯点时把点吸附到中心线上、按弧长判断插在哪两个弯点之间。 */
  private chainPolyline(chain: RoadChain): { points: Vec2[]; cum: number[] } {
    const points = chainBeziers(this.editor.network, chain).flatMap((bz) =>
      sampleBezier(bz, 5, Math.PI / 8),
    );
    return { points, cum: cumulativeLengths(points) };
  }

  /** 选中节点时把它的离地高度改 steps 米（HEIGHT_STEP 的整数倍）；没有选中节点返回 false。键盘 PageUp / PageDown 和 Alt + 滚轮共用。 */
  nudgeNodeHeight(steps: number): boolean {
    if (this.s.selection?.kind !== "node") return false;
    const id = this.s.selection.id;
    const m = planMoveNode(this.editor.network, {
      nodeId: id,
      elevation: this.s.nodeElevation(id) + steps * HEIGHT_STEP,
    });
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
    return true;
  }

  /** 用给定弯点重画并提交，成功返回 true。 */
  private redrawNow(vias: Vec2[], label: string): boolean {
    if (this.s.seed === null) return false;
    const r = planRedrawAny(this.editor.network, {
      segmentId: this.s.seed,
      vias,
      ...(this.s.radius !== undefined ? { radius: this.s.radius } : {}),
    });
    if (!r.ok) {
      this.editor.notify(r.errors.join("；"), "error");
      return false;
    }
    this.s.vias = vias;
    this.s.selection = null;
    this.host.commit({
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
}
