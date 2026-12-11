import { SOLID_APPROACH_LENGTH } from "../core/geometry/constants";
import { groupAt } from "../core/network/autoCombine";
import { isCombinedSectionId } from "../core/network/combinedSection";
import { isOneWay } from "../core/network/crossSections";
import { sectionEditProblem } from "../core/network/customSection";
import { type PartLabel, partLabels } from "../core/network/mainSideRange";
import { makeMainSideProblem, restorePlainProblem } from "../core/network/mainSideEdit";
import { toPlanBase } from "../core/network/planBase";
import { partBansOf, partNoLaneChangeOf, partSpeedsOf } from "../core/network/segmentSpeed";
import { splitPointRefusal } from "../core/network/splitPoints";
import type { CrossSection, RoadClass, SegmentId } from "../core/network/types";
import type { NetworkView } from "../core/network/view";
import type { RoadEditorState } from "./roadEditorState";
import type { SelectionLevel } from "./roadSelection";

/** 点选编辑选中的内容：右侧编辑面板据此显示。 */
export interface EditPanelInfo {
  readonly level: SelectionLevel;
  /** 选中项的个数（Shift 多选时大于 1）和覆盖的路段数。 */
  readonly itemCount: number;
  readonly segmentCount: number;
  /** 选中的路段共同的限速（km/h）；不一致时为 null。 */
  readonly speedKmh: number | null;
  /** 只选了一项时这条路的路名；多选或没有路名（匝道等）为 null。 */
  readonly roadName: string | null;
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
  /** 不能从圆盘"改横断面"的原因：多选、主辅路、环道、快速路/高速/匝道；能改为 null。 */
  readonly sectionEditReason: string | null;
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

/** 把选中内容和它们共同的交通属性推给编辑面板；每帧调用，内容没变时不重复推送。 */
export class EditPanelPublisher {
  /** 上次推给编辑面板的内容（JSON），没变时不重复推送。 */
  private publishedKey = "null";
  private infoInputKey = "";
  /** 能不能"合成一条"要找平行路，按路网版本和选中内容缓存。 */
  private joinCache = { key: "", value: false };

  constructor(
    private readonly s: RoadEditorState,
    private readonly sink: (info: EditPanelInfo | null) => void,
  ) {}

  /** 选中内容和它们共同的交通属性（限速、限行、禁止变道、是否单向），推给编辑面板；选了一幅时是这一幅的。 */
  publish(): void {
    // 每帧调用：选中和路网都没变时不重新搜整条路的范围
    const inputKey = `${this.s.editor.revision}|${JSON.stringify(this.s.sel)}|${this.s.part}|${this.s.hintPart}|${this.s.clickAt?.x},${this.s.clickAt?.y}`;
    if (inputKey === this.infoInputKey) return;
    this.infoInputKey = inputKey;
    const net = this.s.editor.network;
    const ids = this.s.selectedIds();
    let info: EditPanelInfo | null = null;
    if (this.s.sel && ids.length > 0) {
      const segs = ids.map((id) => net.getSegment(id)!);
      const sections = segs.map((seg) => net.getCrossSection(seg.crossSectionId)!);
      const ref = this.s.partRef(ids);
      const pieces = this.s.partPieces(ids);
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
      const seedOf = this.s.sel.seeds.length === 1 ? this.s.sel.seeds[0]! : null;
      const seedCs = net.getCrossSection(net.getSegment(this.s.sel.seeds[0]!)!.crossSectionId)!;
      info = {
        level: this.s.sel.level,
        itemCount: this.s.sel.seeds.length,
        segmentCount: pieces ? pieces.length : ids.length,
        speedKmh: speeds.size === 1 ? [...speeds][0]! : null,
        roadName: seedOf !== null ? (net.getSegment(seedOf)?.name ?? null) : null,
        roadClass: roadClassOf(sections),
        oneWay: pieces === null && sections.some((c) => isOneWay(c)),
        otherSpeedKmh: new Set(segs.map((x) => x.otherSpeedLimitKmh ?? null)).size === 1 ? (segs[0]!.otherSpeedLimitKmh ?? null) : undefined,
        bannedAll: values.reduce((m, x) => m & x.ban, ~0),
        bannedAny: values.reduce((m, x) => m | x.ban, 0),
        noLaneChange: values.every((x) => x.noChange) ? "all" : values.some((x) => x.noChange) ? "mixed" : "none",
        solidLength: new Set(segs.map((x) => x.approachSolidLength ?? SOLID_APPROACH_LENGTH)).size === 1 ? (segs[0]!.approachSolidLength ?? SOLID_APPROACH_LENGTH) : null,
        anchor: this.s.sel.seeds.length === 1 && this.s.clickAt ? { x: this.s.clickAt.x, y: this.s.clickAt.y } : null,
        parts: ref === null ? null : partLabels(net, ref),
        part: ref === null ? null : this.s.part,
        hintPart: ref === null ? null : this.s.hintPart,
        splitReason: splitReasonOf(net, ids),
        sectionEditReason: this.s.sel.seeds.length > 1 ? '一次只改一条路的横断面' : ref !== null ? '主辅路不能直接改横断面，先「分开」' : sectionEditProblem(seedCs),
        canSplit: ref !== null,
        canJoin: this.canJoin(ids),
        canMakeMainSide: seedOf !== null && makeMainSideProblem(net, seedOf) === null,
        canRestorePlain: seedOf !== null && restorePlainProblem(net, seedOf) === null,
      };
    }
    const key = JSON.stringify(info);
    if (key === this.publishedKey) return;
    this.publishedKey = key;
    this.sink(info);
  }

  /** 选中的普通路段里有一段能找到平行路组（autoCombine.ts 的 groupAt）。 */
  private canJoin(ids: readonly SegmentId[]): boolean {
    const key = `${this.s.editor.revision}|${ids.join(",")}`;
    if (this.joinCache.key !== key) {
      const base = toPlanBase(this.s.editor.network);
      const value = ids.some((id) => {
        if (isCombinedSectionId(base.getSegment(id)!.crossSectionId)) return false;
        const c = base.getCurve(id)!;
        return groupAt(base, id, c.points[Math.floor(c.points.length / 2)]!) !== null;
      });
      this.joinCache = { key, value };
    }
    return this.joinCache.value;
  }
}
