import type { Vec2 } from "../core/math/types";
import { combinedPartAt } from "../core/geometry/partPick";
import { isCombinedSectionId } from "../core/network/combinedSection";
import { planTrafficBatch } from "../core/network/editSelection";
import type { SegmentTrafficPatch } from "../core/network/laneOperations";
import { planMakeMainSide, planRestorePlain } from "../core/network/mainSideEdit";
import { partAt, planChangePartSection, planJoinRange, planSetPartTraffic, planSplitRange } from "../core/network/partEdit";
import { planRemoveRoads } from "../core/network/operations";
import { planRenameRoad } from "../core/network/roadNames";
import { planSectionApply, planSectionBatch, pathsUsingSection, type SectionBatchOp } from "../core/network/sectionBatch";
import type { SegmentId } from "../core/network/types";
import { resetNotice } from "./hints";
import type { RoadEditorState } from "./roadEditorState";

/** 把横断面套用到已建道路的范围：整条路、只选中的一段、所有用了同一横断面（选中那条路现在的）的路。 */
export type SectionApplyKind = "road" | "segment" | "sameSection";

/** 确认框用的规划结果：只有数字和文字，不含变更集。 */
export interface SectionApplyInfo {
  /** 选中那条路现在用的横断面，确认框里"改动前"的示意条和"所有用了「X」的路"都用它。 */
  readonly sourceId: string;
  readonly changed: number;
  readonly unchanged: number;
  readonly skipped: number;
  readonly skippedText: string | null;
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  /** 车道连接被恢复默认的路口数。 */
  readonly laneLinksReset: number;
  /** 配时被重新整理的路口数。 */
  readonly controlReset: number;
}

/** 选中路段的批量修改：横断面、限速和限行、方向、分开与合并、主辅路互换、删除；每次修改是一条撤销记录。 */
export class RoadEditActions {
  constructor(private readonly s: RoadEditorState) {}

  /** 给选中的这条路改名（圆盘"改名"）：相连的同名路段一起改，可撤销。 */
  rename(name: string): void {
    const seed = this.s.sel && this.s.sel.seeds.length === 1 ? this.s.sel.seeds[0]! : null;
    if (seed === null || this.s.drag) return;
    const r = planRenameRoad(this.s.editor.network, seed, name);
    if (!r.ok) {
      this.s.editor.notify(r.errors.join("；"), "error");
      return;
    }
    this.s.editor.execute("改路名", r.changeset);
    this.s.ownRevision = this.s.editor.revision;
    this.s.dirty = true;
  }

  /** 把选中范围里的组合路段拆成各自独立的路（圆盘"分开"）。 */
  split(): void {
    this.applyRangeEdit(planSplitRange(this.s.editor.network, this.s.selectedIds()), "分开主辅路");
  }

  /** 把选中范围里的平行路合成一条组合路段（圆盘"合成一条"）。 */
  join(): void {
    this.applyRangeEdit(planJoinRange(this.s.editor.network, this.s.selectedIds()), "合成一条路");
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
    if (this.s.drag) return;
    const seed = this.s.sel && this.s.sel.seeds.length === 1 ? this.s.sel.seeds[0]! : null;
    if (seed === null) {
      this.s.editor.notify("先只选中一条路", "info");
      return;
    }
    const r = kind === "make" ? planMakeMainSide(this.s.editor.network, seed) : planRestorePlain(this.s.editor.network, seed);
    if (!r.ok) {
      this.s.editor.notify(r.errors.join("；"), "error");
      return;
    }
    this.s.editor.execute(kind === "make" ? "换成主辅路" : "还原原来的路型", r.changeset);
    this.s.ownRevision = this.s.editor.revision;
    // 整条路重新按新的横断面算，选中的幅、弯点、半径都对不上了
    this.s.keepSelectionAfterEdit(r.segmentIds);
    this.s.resetEditState();
    this.s.dirty = true;
    const notes = [...r.warnings, resetNotice(r)].filter((x): x is string => x !== null);
    if (notes.length > 0) this.s.editor.notify(notes.join("；"), "info");
  }

  private applyRangeEdit(r: ReturnType<typeof planSplitRange>, label: string): void {
    if (this.s.drag) return;
    if (!r.ok) {
      this.s.editor.notify(r.errors.join("；"), "error");
      return;
    }
    this.s.editor.execute(label, r.changeset);
    this.s.ownRevision = this.s.editor.revision;
    this.s.keepSelectionAfterEdit(r.segmentIds);
    this.s.sel = this.s.sel ? { level: "road", seeds: this.s.sel.seeds } : null;
    // 路链变了，旧的弯点、半径对不上
    this.s.resetEditState();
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
    const ids = this.s.selectedIds();
    if (ids.length === 0 || this.s.drag) return;
    const b = planSectionBatch(this.s.editor.network, ids, op);
    const skipped = skipText(b);
    const r = b.result;
    if (!r) {
      this.s.editor.notify(skipped ?? (op.kind === "reverse" ? "已经是这个方向" : "已经是这种道路"), skipped ? "error" : "info");
      return;
    }
    if (!r.ok) {
      this.s.editor.notify(r.errors.join("；"), "error");
      return;
    }
    // 横断面变了，路链可能接长或变短，旧弯点对不上；反转时弯点顺序也反过来
    this.s.vias = op.kind === "reverse" ? [...this.s.vias].reverse() : [];
    this.s.selection = null;
    this.s.editor.execute(label, r.changeset);
    this.s.ownRevision = this.s.editor.revision;
    // 路段换了 id 或路链变了：整条路仍以原来的种子为准，种子不在了就取第一个改动的路段
    this.s.keepSelectionAfterEdit(r.segmentIds);
    const notes = [skipped, ...r.warnings, resetNotice(r)].filter((x): x is string => x !== null);
    if (notes.length > 0) this.s.editor.notify(notes.join("；"), skipped ? "warn" : "info");
    this.s.dirty = true;
  }

  /** 预览把 targetId 套用到选中路的 kind 范围：改几段、跳过、拒绝项。没有选中或范围不适用时为 null。 */
  planApplySection(targetId: string, kind: SectionApplyKind): SectionApplyInfo | null {
    const sourceId = this.sourceSectionId();
    const paths = this.applyPaths(kind);
    if (sourceId === null || paths === null) return null;
    const p = planSectionApply(this.s.editor.network, targetId, paths);
    const r = p.result;
    return {
      sourceId,
      changed: p.changed.length,
      unchanged: p.unchanged.length,
      skipped: p.skipped.length,
      skippedText: skipText(p),
      ok: r === null || r.ok,
      errors: r !== null && !r.ok ? r.errors : [],
      warnings: r?.warnings ?? [],
      laneLinksReset: r?.ok ? r.laneLinksReset.length : 0,
      controlReset: r?.ok ? r.controlReset.length : 0,
    };
  }

  /** 把 targetId 套用到选中路的 kind 范围，一次变更集、一步撤销；返回是否改了路网。警告和失败原因照常提示。 */
  applySection(targetId: string, kind: SectionApplyKind): boolean {
    const paths = this.applyPaths(kind);
    if (paths === null) return false;
    const p = planSectionApply(this.s.editor.network, targetId, paths);
    const r = p.result;
    if (r === null) {
      const skipped = skipText(p);
      this.s.editor.notify(skipped ?? "已经是这种横断面", skipped ? "warn" : "info");
      return false;
    }
    if (!r.ok) {
      this.s.editor.notify(r.errors.join("；"), "error");
      return false;
    }
    // 横断面变了，路链可能接长或变短，旧弯点对不上
    this.s.vias = [];
    this.s.selection = null;
    this.s.editor.execute("改横断面", r.changeset);
    this.s.ownRevision = this.s.editor.revision;
    this.s.keepSelectionAfterEdit(r.segmentIds);
    this.s.resetEditState();
    this.s.dirty = true;
    const notes = [...r.warnings, resetNotice(r)].filter((x): x is string => x !== null);
    if (notes.length > 0) this.s.editor.notify(notes.join("；"), "info");
    return true;
  }

  /** kind 范围覆盖的路径（每条按道路方向排列）；没有选中或范围不适用时为 null。 */
  private applyPaths(kind: SectionApplyKind): SegmentId[][] | null {
    if (!this.s.sel || this.s.drag) return null;
    if (kind === "segment") {
      // 点一次选整条路，再点缩到一段；"只这一段"只在这一级出现
      return this.s.sel.level === "segment" ? this.s.sel.seeds.map((id) => [id]) : null;
    }
    if (kind === "road") {
      const paths: SegmentId[][] = [];
      const seen = new Set<SegmentId>();
      for (const seed of this.s.sel.seeds) {
        const chain = [...this.s.chainOf(seed)];
        if (chain.every((id) => seen.has(id))) continue;
        for (const id of chain) seen.add(id);
        paths.push(chain);
      }
      return paths.length > 0 ? paths : null;
    }
    const source = this.sourceSectionId();
    return source === null ? null : pathsUsingSection(this.s.editor.network, source);
  }

  /** 选中路现在用的横断面；多选时取第一项。 */
  private sourceSectionId(): string | null {
    const seed = this.s.seed ?? this.s.sel?.seeds[0];
    if (seed === undefined) return null;
    return this.s.editor.network.getSegment(seed)?.crossSectionId ?? null;
  }

  /** 点在组合路段上时点中的是哪一幅（幅序）；不是组合路段或没点在路面上为 null。 */
  private replacePart(segmentId: SegmentId, ground: Vec2 | null): number | null {
    if (!ground) return null;
    // 按点击处实际路面的元素判断是哪一幅（渐变段里元素会横移）；点没落在路面条带上时退回按静态幅偏移判断
    const sg = this.s.editor.geometry.getSegment(segmentId);
    const net = this.s.editor.network;
    return (sg ? combinedPartAt(net, sg, segmentId, ground) : null) ?? partAt(net, segmentId, ground);
  }

  /** 替换工具点在 segmentId 的 ground 处会被替换的范围：组合路段只是点中的那一幅，其余是整条路。悬停高亮用它，与 replaceSection 一致。 */
  replaceArea(segmentId: SegmentId, ground: Vec2 | null): { segmentId: SegmentId; part: number | null }[] {
    const part = this.replacePart(segmentId, ground);
    if (part !== null) return [{ segmentId, part }];
    return this.s.chainOf(segmentId).map((id) => ({ segmentId: id, part: null }));
  }

  /** 点地图上的路 segmentId 时把它所在的整条路换成横断面 id（建造菜单的"替换"工具）；规则同 changeCrossSection。 */
  replaceSection(segmentId: SegmentId, id: string, ground: Vec2 | null = null): void {
    if (this.s.drag) return;
    if (isCombinedSectionId(id)) {
      this.s.editor.notify("主辅路卡片不能用来替换：选中整条路后点圆盘的「换成主辅路」", "info");
      return;
    }
    const part = this.replacePart(segmentId, ground);
    if (part !== null) {
      // 组合路段：只换点击处的那一幅
      const r = planChangePartSection(this.s.editor.network, { segmentId, part, crossSectionId: id });
      if (!r.ok) {
        this.s.editor.notify(r.errors.join("；"), "error");
        return;
      }
      this.s.editor.execute("替换这一幅的路型", r.changeset);
      this.s.ownRevision = this.s.editor.revision;
      if (r.warnings.length > 0) this.s.editor.notify(r.warnings.join("；"), "warn");
      this.s.dirty = true;
      return;
    }
    this.s.sel = { level: "road", seeds: [segmentId] };
    this.s.clickAt = null;
    this.s.resetEditState();
    this.changeCrossSection(id);
    // 替换工具不在编辑模式，替换完不留选中，否则回到浏览后路仍显示为选中
    this.s.sel = null;
    this.s.clickAt = null;
    this.s.resetEditState();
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
    const ids = this.s.selectedIds();
    if (ids.length === 0 || this.s.drag) return;
    const pieces = this.s.partPieces(ids);
    if (pieces) {
      const r = planSetPartTraffic(this.s.editor.network, pieces, {
        ...(patch.speedLimitKmh != null ? { speedLimitKmh: patch.speedLimitKmh } : {}),
        ...(patch.bannedVehicleTypes !== undefined ? { bannedVehicleTypes: patch.bannedVehicleTypes ?? 0 } : {}),
        ...(patch.noLaneChange !== undefined ? { noLaneChange: patch.noLaneChange === true } : {}),
      });
      if (!r.ok) {
        this.s.editor.notify(r.errors[0] === "没有变化" ? sameNote : r.errors.join("；"), r.errors[0] === "没有变化" ? "info" : "error");
        return;
      }
      this.s.editor.execute(label, r.changeset);
      this.s.ownRevision = this.s.editor.revision;
      this.s.dirty = true;
      return;
    }
    const r = planTrafficBatch(this.s.editor.network, ids, patch);
    if (!r.ok) {
      this.s.editor.notify(r.errors.join("；"), "error");
      return;
    }
    if (r.changed === 0) {
      this.s.editor.notify(sameNote, "info");
      return;
    }
    this.s.editor.execute(label, r.changeset);
    this.s.ownRevision = this.s.editor.revision;
    this.s.dirty = true;
  }

  /** 删除选中的路段（一条撤销记录）。 */
  deleteSelected(): void {
    const ids = this.s.selectedIds();
    if (ids.length === 0 || this.s.drag) return;
    const r = planRemoveRoads(this.s.editor.network, ids);
    if (!r.ok) {
      this.s.editor.notify(r.errors.join("；"), "error");
      return;
    }
    this.s.editor.execute("删除道路", r.changeset);
    this.s.sel = null;
    this.s.clickAt = null;
    this.s.resetEditState();
    const reset = resetNotice(r);
    if (reset) this.s.editor.notify(reset, "info");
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
