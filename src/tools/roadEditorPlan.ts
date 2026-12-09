import { planDragCombinePoint } from "../core/network/combineDrag";
import { planMoveNode } from "../core/network/moveNode";
import { planDragRampLane } from "../core/network/rampLane";
import { planRedrawAny } from "../core/network/rampRedraw";
import { rampJunction } from "../core/network/rampRules";
import { toPlanBase } from "../core/network/planBase";
import { OverlayView } from "../core/network/view";
import type { Outcome } from "./roadEditorTypes";
import type { RoadEditorState } from "./roadEditorState";

/** 按当前拖动的手柄规划一次修改；没有拖动或没有变化时为 null。 */
export function planDrag(s: RoadEditorState): Outcome | null {
  if (s.seed === null) return null;
  const net = s.editor.network;
  const d = s.drag;
  const base = {
    segmentId: s.seed,
    ...(s.radius !== undefined ? { radius: s.radius } : {}),
    candidate: s.candidate,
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
    const chain = s.chain();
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
  const info = s.rampInfo();
  const gore = info?.ends.some((g) => g?.node === d.id) ?? false;
  if (gore) {
    const r = planRedrawAny(net, {
      ...base,
      vias: s.vias,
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
