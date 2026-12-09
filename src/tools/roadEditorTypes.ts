import type { Changeset } from "../core/commands/Changeset";
import type { Vec2 } from "../core/math/types";
import type { PlanBlocker } from "../core/network/planBlocker";
import type { NodeId, SegmentId } from "../core/network/types";
import type { Group } from "three";
import type { Handle } from "./ChainHandles";
import type { PreviewMeshes } from "./PreviewMeshes";
import type { ToolContext } from "./Tool";

/** 拖动距离小于它（米）算单击，不改路。 */
export const MIN_DRAG = 0.5;
/** PageUp / PageDown 一次改的离地高度（米）。 */
export const HEIGHT_STEP = 1;
/** 高度把手离节点的水平距离（米），在节点手柄的拾取范围外。 */
export const HEIGHT_HANDLE_SIDE = 8;

export type Selection =
  { kind: "via"; index: number } | { kind: "node"; id: NodeId } | null;

export type Drag =
  | { kind: "via"; index: number; origin: Vec2 | null; vias: Vec2[] }
  | { kind: "node"; id: NodeId; position: Vec2 }
  /** 拖变速车道的自由端：id 是分合流点，point 是指针在地面上的位置，position 是自由端按规划结果落在主线上的位置。 */
  | { kind: "lane"; id: NodeId; point: Vec2; position: Vec2; elevation: number; origin: Vec2 }
  | { kind: "vertex"; position: Vec2 }
  /** 拖高度把手：按下时的屏幕 y、节点原高程、每像素多少米，elevation 是取整到 HEIGHT_STEP 后的新高程。 */
  | { kind: "height"; id: NodeId; y0: number; base: number; metersPerPx: number; elevation: number };

/** 一次规划的结果：给预览和提交用。 */
export type Outcome =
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

/** 把手加上它对应的弯点下标或节点 id。 */
export type ChainHandle = Handle & { via?: number; node?: NodeId; vertex?: boolean };

export function handleKey(h: Handle & { via?: number; node?: number }): string {
  return `${h.kind}|${h.via ?? ""}|${h.node ?? ""}`;
}

/** RoadEditor 交给键盘、纵断面等拆出的模块使用的那部分内部状态和操作。 */
export interface RoadEditorHost {
  readonly ctx: ToolContext | null;
  readonly pointer: { readonly x: number; readonly y: number };
  readonly preview: PreviewMeshes;
  readonly group: Group;
  commit(o: Extract<Outcome, { ok: true }>): void;
  commitNow(o: Outcome): void;
  updateHint(): void;
  handleElevation(): number;
}
