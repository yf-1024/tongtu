import { Group, MeshBasicMaterial } from 'three';
import { rampPreviewGeometry } from '../core/network/rampSite';
import { type SectionBatchOp, type SectionBatchPlan, planSectionBatch } from '../core/network/sectionBatch';
import { segmentPath } from '../core/network/segmentPath';
import type { SegmentId } from '../core/network/types';
import { junctionOverlayGeometry, segmentOverlayGeometry } from '../render/roads/overlayGeometry';
import type { EditorContext, HintText, LabelLine } from './EditorContext';
import { cancelKeys, resetNotice } from './hints';
import { PreviewMeshes } from './PreviewMeshes';
import type { Tool, ToolContext, ToolPointerEvent } from './Tool';

// 升级工具（道路类别下，docs/design/roads.md"编辑辅助"）：选目标横断面或"反转方向"，单击改一段，
// 按住从一段拖到另一段改起点到终点的整条路径（segmentPath），松开一次提交（一个变更集）。规划见 core/network/sectionBatch.ts。

/** 按下后指针离开按下点这么多像素才算拖动。 */
const DRAG_PX = 5;

const hint =
  (reverse: boolean): HintText =>
  (d) =>
    `${reverse ? '点单向路反转一段' : '点道路改成选中的横断面'}，按住拖到另一段可整条一起改 · ${cancelKeys(d)} 退出`;
const DRAG_HINT: HintText = (d) => `松开应用 · ${cancelKeys(d)} 放弃`;

/** 升级工具的状态：子面板据此显示"反转方向"开关。 */
export interface UpgradePanelInfo {
  readonly reverse: boolean;
}

const material = (color: number, opacity: number) =>
  new MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 });

export class UpgradeTool implements Tool {
  readonly id = 'upgrade';
  private ctx: ToolContext | null = null;
  private readonly group = new Group();
  /** 会改的段：画改后的形状。 */
  private readonly changedMeshes = new PreviewMeshes(material(0x3ccf6e, 0.55));
  /** 已经是目标的段。 */
  private readonly sameMeshes = new PreviewMeshes(material(0x9aa3ad, 0.45));
  /** 跳过的段。 */
  private readonly skippedMeshes = new PreviewMeshes(material(0xff3b30, 0.55));
  private reverseMode = false;
  private pointer: { x: number; y: number } | null = null;
  private downAt: { x: number; y: number } | null = null;
  /** 按住时的起点段、终点段；没按住时 dragging 为 false，路径取光标下的一段。 */
  private dragging = false;
  private startSeg: SegmentId | null = null;
  private endSeg: SegmentId | null = null;
  private path: SegmentId[] = [];
  private batch: SectionBatchPlan | null = null;
  /** 上次规划的输入（路径、操作、revision），没变时不重算。 */
  private planKey = '';
  private dirty = true;

  constructor(
    private readonly editor: EditorContext,
    /** 目标横断面：与修路笔共用。 */
    private readonly targetSection: () => string,
    private readonly publish: (info: UpgradePanelInfo) => void,
  ) {}

  /** 打开"反转方向"：拖动改为反转单向路；选卡片时关掉。 */
  setReverse(on: boolean): void {
    if (on === this.reverseMode) return;
    this.reverseMode = on;
    this.publish({ reverse: on });
    if (this.ctx) this.editor.setHint(hint(on));
    this.dirty = true;
  }

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    ctx.overlay.add(this.group);
    this.editor.setHint(hint(this.reverseMode));
    this.dirty = true;
  }

  deactivate(): void {
    this.endDrag();
    this.setPath([]);
    this.clearPreview();
    this.group.removeFromParent();
    this.editor.hideLabel();
    this.pointer = null;
    this.ctx = null;
  }

  private op(): SectionBatchOp {
    return this.reverseMode ? { kind: 'reverse' } : { kind: 'section', crossSectionId: this.targetSection() };
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0) return;
    this.pointer = { x: e.screenX, y: e.screenY };
    const pick = this.editor.pickRoad(e.screenX, e.screenY);
    if (pick?.kind !== 'segment') return;
    this.dragging = true;
    this.downAt = { x: e.screenX, y: e.screenY };
    this.startSeg = this.endSeg = pick.id;
    this.setPath([pick.id]);
    this.editor.setHint(DRAG_HINT);
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.pointer = { x: e.screenX, y: e.screenY };
    this.dirty = true;
    const pick = this.editor.pickRoad(e.screenX, e.screenY);
    if (!this.dragging) {
      this.setPath(pick?.kind === 'segment' ? [pick.id] : []);
      return;
    }
    // 手滑几个像素不算拖动
    if (this.downAt && Math.hypot(e.screenX - this.downAt.x, e.screenY - this.downAt.y) < DRAG_PX) return;
    this.downAt = null;
    // 指针在路口或空地上时终点不变
    if (pick?.kind !== 'segment' || pick.id === this.endSeg) return;
    this.endSeg = pick.id;
    const start = this.startSeg!;
    // 不连通时只选两端两段，与拆除工具一致
    this.setPath(segmentPath(this.editor.network, start, pick.id) ?? [start, pick.id]);
  }

  onPointerUp(e: ToolPointerEvent): void {
    if (e.button !== 0 || !this.dragging) return;
    this.replan();
    const b = this.batch;
    this.endDrag();
    this.setPath([]);
    if (b) this.apply(b);
  }

  onPointerCancel(): void {
    this.endDrag();
    this.setPath([]);
  }

  /** 拖动中放弃本次（什么都不改），否则退出工具。 */
  onCancel(): void {
    if (this.dragging) {
      this.endDrag();
      this.setPath([]);
    } else this.editor.exitTool();
  }

  private endDrag(): void {
    this.dragging = false;
    this.downAt = null;
    this.startSeg = this.endSeg = null;
    if (this.ctx) this.editor.setHint(hint(this.reverseMode));
  }

  private setPath(path: SegmentId[]): void {
    this.path = path;
    this.dirty = true;
  }

  private apply(b: SectionBatchPlan): void {
    const skipped = skipText(b);
    const r = b.result;
    if (!r) {
      if (skipped) this.editor.notify(skipped, 'error');
      else this.editor.notify(this.reverseMode ? '已经是这个方向' : '已经是这种道路', 'info');
      return;
    }
    if (!r.ok) {
      this.editor.notify(r.errors.join('；'), 'error');
      return;
    }
    this.editor.execute(this.reverseMode ? '反转方向' : '改横断面', r.changeset);
    const notes = [skipped, ...r.warnings, resetNotice(r)].filter((x): x is string => x !== null);
    if (notes.length > 0) this.editor.notify(notes.join('；'), skipped ? 'warn' : 'info');
  }

  /** 路径、操作或路网变了时重新规划。 */
  private replan(): void {
    const op = this.op();
    const key = `${this.path.join(',')}|${op.kind === 'section' ? op.crossSectionId : 'reverse'}|${this.editor.revision}`;
    if (key === this.planKey) return;
    this.planKey = key;
    const net = this.editor.network;
    this.batch = this.path.length > 0 && this.path.every((id) => net.getSegment(id)) ? planSectionBatch(net, this.path, op) : null;
  }

  update(): void {
    if (!this.ctx) return;
    const before = this.planKey;
    this.replan();
    if (!this.dirty && before === this.planKey) return;
    this.dirty = false;
    if (before !== this.planKey) this.refreshPreview();
    this.refreshLabel();
  }

  private clearPreview(): void {
    this.changedMeshes.clear();
    this.sameMeshes.clear();
    this.skippedMeshes.clear();
  }

  private refreshPreview(): void {
    const b = this.batch;
    if (!b) {
      this.clearPreview();
      return;
    }
    const net = this.editor.network;
    const current = (ids: readonly SegmentId[]) =>
      ids.map((id) => this.editor.geometry.getSegment(id)).flatMap((g) => (g ? [segmentOverlayGeometry(g, net.ground)] : []));
    if (b.result?.ok) {
      const geo = rampPreviewGeometry(net, b.result.changeset);
      this.changedMeshes.set(this.group, [...geo.segments.map((g) => segmentOverlayGeometry(g, net.ground)), ...geo.junctions.map((j) => junctionOverlayGeometry(j, net.ground))]);
    } else this.changedMeshes.set(this.group, []);
    this.sameMeshes.set(this.group, current(b.unchanged));
    // 整批不合法时会改的段也标红
    this.skippedMeshes.set(this.group, current([...b.skipped.map((s) => s.segmentId), ...(b.result && !b.result.ok ? b.changed : [])]));
  }

  private refreshLabel(): void {
    const b = this.batch;
    const p = this.pointer;
    if (!b || !p || (!this.dragging && b.changed.length > 0 && b.skipped.length === 0)) {
      // 悬停在能改的段上只看预览，不挂标签
      this.editor.hideLabel();
      return;
    }
    const lines: LabelLine[] = [];
    if (b.result && !b.result.ok) for (const m of b.result.errors) lines.push({ text: m, tone: 'error' });
    else if (b.changed.length > 0) lines.push({ text: `改 ${b.changed.length} 段`, tone: 'ok' });
    if (b.unchanged.length > 0) lines.push({ text: `${b.unchanged.length} 段已是目标`, tone: 'info' });
    for (const [reason, n] of skipCounts(b)) lines.push({ text: `跳过 ${n} 段：${reason}`, tone: 'warn' });
    if (b.result?.ok) for (const w of b.result.warnings) lines.push({ text: w, tone: 'warn' });
    this.editor.showLabel(p.x, p.y, lines);
  }
}

/** 跳过原因 → 段数，按第一次出现的顺序。 */
function skipCounts(b: SectionBatchPlan): Map<string, number> {
  const m = new Map<string, number>();
  for (const s of b.skipped) m.set(s.reason, (m.get(s.reason) ?? 0) + 1);
  return m;
}

function skipText(b: SectionBatchPlan): string | null {
  const counts = [...skipCounts(b)];
  if (counts.length === 0) return null;
  // 只有一种原因时不再重复段数
  const parts = counts.length === 1 ? [counts[0]![0]] : counts.map(([reason, n]) => `${n} 段${reason}`);
  return `跳过 ${b.skipped.length} 段：${parts.join('；')}`;
}
