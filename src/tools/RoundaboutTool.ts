import { BufferGeometry, Line, LineBasicMaterial, MeshBasicMaterial, Vector3 } from 'three';
import type { Vec2 } from '../core/math/types';
import { distance } from '../core/math/vec';
import { type RingLanes, type RoundaboutPlanResult, ROUNDABOUT_MIN_ISLAND_RADIUS, planAddRoundabout, ringLayout } from '../core/network/roundabout';
import { rampPreviewGeometry } from '../core/network/rampSite';
import { toThreeXY } from '../render/coords';
import { junctionOverlayGeometry, segmentOverlayGeometry } from '../render/roads/overlayGeometry';
import type { EditorContext, HintText } from './EditorContext';
import { cancelKeys, resetNotice } from './hints';
import { PreviewMeshes } from './PreviewMeshes';
import { roundaboutLabelLines } from './roundaboutLabel';
import type { Tool, ToolContext, ToolPointerEvent } from './Tool';

// 环岛工具：点圆心、移动鼠标（或按住拖动）定中心岛半径、再点一下（或松开拖动）放下。
// 规划由 planAddRoundabout 完成：臂的截断、延伸、环道、让行标志都在里面；本工具只管取点、预览和提示。

/** 子面板显示的工具状态。 */
export interface RoundaboutPanelInfo {
  /** 中心岛半径（米），整米。 */
  readonly radius: number;
  readonly lanes: RingLanes;
}

/** 默认中心岛半径：GB 50647 建议的 15～20 m 的上限，环道设计速度也取到 20 km/h 档。 */
export const ROUNDABOUT_DEFAULT_RADIUS = 20;
/** 半径选项的上下限（米）。 */
export const ROUNDABOUT_RADIUS_LIMITS = { min: ROUNDABOUT_MIN_ISLAND_RADIUS, max: 80 } as const;
/** 按下后移动超过此屏幕距离（像素），松开时就算"拖动"确认，不需要再点一次。 */
const DRAG_PIXELS = 8;
const TONE_COLORS = { ok: 0x3ccf6e, warn: 0xf0a830, error: 0xe04848 } as const;
const OUTLINE_LIFT = 0.4;
const OUTLINE_SEGMENTS = 96;

const HINT: HintText = (d) => `点击确定圆心，再移动鼠标定半径，再点击放下（或按住拖动、松开放下）· [ ] 调半径 · ${cancelKeys(d)} 退出`;

export class RoundaboutTool implements Tool {
  readonly id = 'roundabout';
  private radius = ROUNDABOUT_DEFAULT_RADIUS;
  private lanes: RingLanes = 2;
  private ctx: ToolContext | null = null;
  private pointer: { x: number; y: number; ground: Vec2 | null } | null = null;
  private center: Vec2 | null = null;
  /** 按下圆心时的屏幕位置，用来分辨"拖动"和"点击"。 */
  private downAt: { x: number; y: number } | null = null;
  private dragged = false;
  private dirty = false;
  private lastRevision = -1;
  private plan: RoundaboutPlanResult | null = null;
  private planCenter: Vec2 | null = null;
  private readonly previewMaterial = new MeshBasicMaterial({
    color: TONE_COLORS.ok,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -8,
  });
  private readonly preview = new PreviewMeshes(this.previewMaterial);
  private readonly outlineMaterial = new LineBasicMaterial({ color: TONE_COLORS.ok, depthTest: false });
  private outlines: Line[] = [];

  constructor(
    private readonly editor: EditorContext,
    private readonly onChange: (info: RoundaboutPanelInfo) => void,
  ) {}

  getInfo(): RoundaboutPanelInfo {
    return { radius: this.radius, lanes: this.lanes };
  }

  setRadius(radius: number): void {
    this.radius = Math.min(ROUNDABOUT_RADIUS_LIMITS.max, Math.max(ROUNDABOUT_RADIUS_LIMITS.min, Math.round(radius)));
    this.publish();
    this.dirty = true;
  }

  setLanes(lanes: RingLanes): void {
    this.lanes = lanes;
    this.publish();
    this.dirty = true;
  }

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    this.lastRevision = -1;
    this.editor.setHint(HINT);
    this.publish();
  }

  deactivate(): void {
    this.clearPreview();
    this.editor.hideLabel();
    this.center = null;
    this.downAt = null;
    this.pointer = null;
    this.ctx = null;
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.pointer = { x: e.screenX, y: e.screenY, ground: e.ground };
    if (this.downAt && Math.hypot(e.screenX - this.downAt.x, e.screenY - this.downAt.y) > DRAG_PIXELS) this.dragged = true;
    this.dirty = true;
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0 || !e.ground) return;
    this.pointer = { x: e.screenX, y: e.screenY, ground: e.ground };
    if (!this.center) {
      this.center = e.ground;
      this.downAt = { x: e.screenX, y: e.screenY };
      this.dragged = false;
      this.dirty = true;
      return;
    }
    this.confirm();
  }

  onPointerUp(): void {
    // 按住拖出半径、松开就放下；只是点了一下圆心则保留，等第二次点击
    if (this.downAt && this.dragged) this.confirm();
    this.downAt = null;
  }

  onPointerCancel(): void {
    this.downAt = null;
  }

  onKeyDown(e: KeyboardEvent): boolean {
    if (e.key === '[' || e.key === ']') {
      this.setRadius(this.radius + (e.key === ']' ? 1 : -1) * (e.shiftKey ? 5 : 1));
      return true;
    }
    return false;
  }

  /** 已点圆心时取消圆心；还没点圆心时退出工具。 */
  onCancel(): boolean {
    if (this.center) {
      this.center = null;
      this.downAt = null;
      this.restoreRadius();
      this.dirty = true;
      return true;
    }
    this.editor.exitTool();
    return false;
  }

  update(): void {
    if (!this.ctx) return;
    if (this.editor.revision !== this.lastRevision) {
      this.lastRevision = this.editor.revision;
      this.dirty = true;
    }
    if (!this.dirty) return;
    this.dirty = false;
    this.refresh();
  }

  private publish(): void {
    this.onChange(this.getInfo());
  }

  /** 当前要规划的圆心：已点圆心用它，否则用光标处。 */
  private target(): Vec2 | null {
    return this.center ?? this.pointer?.ground ?? null;
  }

  private effectiveRadius(): number {
    const ground = this.pointer?.ground;
    if (this.center && ground) this.radius = Math.round(distance(this.center, ground));
    return this.radius;
  }

  private refresh(): void {
    const c = this.target();
    if (!c || !this.ctx) {
      this.clearPreview();
      this.editor.hideLabel();
      return;
    }
    const before = this.radius;
    const radius = this.effectiveRadius();
    if (radius !== before) this.publish();
    const plan = planAddRoundabout(this.editor.network, { center: c, islandRadius: radius, lanes: this.lanes });
    this.plan = plan;
    this.planCenter = c;
    const tone = !plan.ok ? 'error' : plan.warnings.length > 0 ? 'warn' : 'ok';
    this.previewMaterial.color.setHex(TONE_COLORS[tone]);
    this.outlineMaterial.color.setHex(TONE_COLORS[tone]);
    const ground = this.editor.network.ground;
    const overlay = this.ctx.overlay;
    if (plan.ok) {
      const g = rampPreviewGeometry(this.editor.network, plan.changeset);
      this.preview.set(overlay, [...g.segments.map((s) => segmentOverlayGeometry(s, ground)), ...g.junctions.map((j) => junctionOverlayGeometry(j, ground))]);
    } else this.preview.clear();
    this.setOutlines(c, radius);
    const p = this.pointer;
    if (p) this.editor.showLabel(p.x, p.y, roundaboutLabelLines(plan, radius, this.lanes, this.center !== null));
  }

  private confirm(): void {
    const plan = this.plan;
    if (!plan || !this.planCenter) return;
    if (!plan.ok) {
      this.editor.notify(plan.errors.join('；'), 'error');
      return;
    }
    this.editor.execute('修环岛', plan.changeset);
    const notice = resetNotice(plan);
    if (notice) this.editor.notify(notice, 'info');
    this.center = null;
    this.downAt = null;
    this.plan = null;
    this.restoreRadius();
    this.dirty = true;
  }

  /** 拖出的半径太小时放下或取消后，恢复到最小值，免得下一次悬停就报错。 */
  private restoreRadius(): void {
    if (this.radius < ROUNDABOUT_RADIUS_LIMITS.min) {
      this.radius = ROUNDABOUT_RADIUS_LIMITS.min;
      this.publish();
    }
  }

  private clearPreview(): void {
    this.preview.clear();
    this.setOutlines(null, 0);
  }

  /** 中心岛边线和环道外缘各画一圈（规划失败时没有路网预览，靠它看到范围）。 */
  private setOutlines(center: Vec2 | null, radius: number): void {
    for (const l of this.outlines) {
      l.removeFromParent();
      l.geometry.dispose();
    }
    this.outlines = [];
    if (!center || !this.ctx || radius <= 0) return;
    const ground = this.editor.network.ground;
    const layout = ringLayout(radius, this.lanes);
    for (const r of [radius, layout.outerRadius]) {
      const pts: Vector3[] = [];
      for (let i = 0; i <= OUTLINE_SEGMENTS; i++) {
        const a = (i / OUTLINE_SEGMENTS) * 2 * Math.PI;
        const q = { x: center.x + r * Math.cos(a), y: center.y + r * Math.sin(a) };
        pts.push(toThreeXY(q, ground.heightAt(q.x, q.y) + OUTLINE_LIFT));
      }
      const line = new Line(new BufferGeometry().setFromPoints(pts), this.outlineMaterial);
      line.renderOrder = 8;
      this.ctx.overlay.add(line);
      this.outlines.push(line);
    }
  }
}
