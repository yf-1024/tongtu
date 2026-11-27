import { BufferGeometry, Line, LineBasicMaterial, MeshBasicMaterial, Vector3 } from 'three';
import type { Vec2 } from '../core/math/types';
import {
  type Crossing,
  type InterchangeForm,
  type InterchangeTier,
  INTERCHANGE_FORM_NAMES,
  INTERCHANGE_TIER_NAMES,
  TIERED_FORMS,
  type TemplatePlan,
  findCrossing,
} from '../core/network/interchangeTemplate';
import type { Interchange } from '../core/network/interchangeFootprint';
import type { JunctionGeometry, SegmentGeometry } from '../core/geometry/types';
import { networkBase } from '../core/network/planBase';
import { junctionOverlayGeometry, segmentOverlayGeometry } from '../render/roads/overlayGeometry';
import { toThreeXY } from '../render/coords';
import type { EditorContext, HintText, LabelLine } from './EditorContext';
import { interchangeReading } from './format';
import { cancelKeys } from './hints';
import { InterchangeClient, type PlanPort } from './InterchangeClient';
import { PreviewMeshes } from './PreviewMeshes';
import type { Tool, ToolContext, ToolPointerEvent } from './Tool';

// 立交模板工具（M5-P192）：光标移到两条路的立体交叉处时吸附到交点，规划在 Worker 里逐步生成整座立交的预览，
// 生成完后显示占地和警告，左键一次放下（一条撤销记录）。设计见 .agents/notes/implemented/feature/2026-11-19-立交模板.md。

/** 子面板显示的工具状态。 */
export interface InterchangePanelInfo {
  readonly form: InterchangeForm;
  readonly tier: InterchangeTier;
}

function createWorkerPort(notify: (message: string) => void): PlanPort {
  const worker = new Worker(new URL('./interchangeWorker.ts', import.meta.url), { type: 'module' });
  worker.onerror = (e) => notify(`立交规划出错：${e.message}`);
  return worker as unknown as PlanPort;
}

const HINT: HintText = (d) => `把光标移到两条路的跨线处预览立交 · 左键放下 · ${cancelKeys(d)} 退出`;

/** 预览颜色：生成中、成功、有警告、失败（与修路笔一致）。 */
const TONE_COLORS = { busy: 0x5aa0f0, ok: 0x3ccf6e, warn: 0xf0a830, error: 0xe04848 } as const;
/** 占地轮廓线离地高度（米）和沿边采样间距（米，起伏地面上贴地）。 */
const OUTLINE_LIFT = 0.4;
const OUTLINE_STEP = 10;

export class InterchangeTool implements Tool {
  readonly id = 'interchange';
  private form: InterchangeForm = 'diamond';
  private tier: InterchangeTier = 'standard';
  private ctx: ToolContext | null = null;
  private pointer: { x: number; y: number; ground: Vec2 | null } | null = null;
  private dirty = false;
  private lastRevision = -1;
  private crossing: Crossing | string | null = null;
  /** 规划在 Worker 里跑；交点、形式、规格档或路网变了就重来。 */
  private client: InterchangeClient | null = null;
  /** 有规划在进行或已完成（runKey 非空）。 */
  private runKey = '';
  private result: TemplatePlan | null = null;
  private planChanged = false;
  private readonly previewMaterial = new MeshBasicMaterial({
    color: TONE_COLORS.busy,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -8,
  });
  private readonly blockedMaterial = new MeshBasicMaterial({
    color: TONE_COLORS.error,
    transparent: true,
    opacity: 0.6,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -10,
  });
  private readonly preview = new PreviewMeshes(this.previewMaterial);
  private readonly blocked = new PreviewMeshes(this.blockedMaterial, 6);
  private readonly outlineMaterial = new LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthTest: false });
  private outline: Line | null = null;

  constructor(
    private readonly editor: EditorContext,
    private readonly onChange: (info: InterchangePanelInfo) => void,
    private readonly createPort?: () => PlanPort,
  ) {}

  setForm(form: InterchangeForm): void {
    this.form = form;
    this.publish();
    this.dirty = true;
  }

  setTier(tier: InterchangeTier): void {
    this.tier = tier;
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
    this.reset();
    this.client?.dispose();
    this.client = null;
    this.editor.hideLabel();
    this.editor.setStatusReading(null);
    this.pointer = null;
    this.ctx = null;
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.pointer = { x: e.screenX, y: e.screenY, ground: e.ground };
    this.dirty = true;
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0 || !this.runKey) return;
    const r = this.result;
    if (!r) {
      this.editor.notify('立交还在生成', 'info');
      return;
    }
    if (!r.ok) {
      this.editor.notify(r.errors.join('；'), 'error');
      return;
    }
    this.editor.execute(`修立交（${INTERCHANGE_FORM_NAMES[this.form]}）`, r.changeset);
    this.reset();
    this.dirty = true;
  }

  onCancel(): void {
    this.editor.exitTool();
  }

  update(): void {
    if (!this.ctx) return;
    if (this.editor.revision !== this.lastRevision) {
      this.lastRevision = this.editor.revision;
      this.reset();
      this.dirty = true;
    }
    if (this.dirty) {
      this.dirty = false;
      this.refreshCrossing();
    }
    if (this.planChanged) {
      this.planChanged = false;
      const p = this.client?.progress ?? null;
      const error = this.client?.error;
      if (error) {
        // Worker 报错（代码缺陷）：进入失败状态，标签和左键都显示错误
        const message = `立交规划出错：${error}`;
        this.editor.notify(message, 'error');
        this.result = { ok: false, errors: [message], warnings: [], blocked: [], footprint: null };
      } else if (p) {
        this.result = p.result;
        this.showPlan();
      }
    }
    this.showLabel();
  }

  private publish(): void {
    this.onChange({ form: this.form, tier: this.tier });
  }

  /** 光标处的交点；交点、形式、规格档变了就重新规划。 */
  private refreshCrossing(): void {
    const ground = this.pointer?.ground ?? null;
    const c = ground ? findCrossing(networkBase(this.editor.network), ground) : null;
    this.crossing = c;
    const tier = TIERED_FORMS.has(this.form) ? this.tier : 'standard';
    const key = c && typeof c !== 'string' ? `${c.center.x.toFixed(2)},${c.center.y.toFixed(2)}|${this.form}|${tier}` : '';
    if (key === this.runKey) return;
    this.reset();
    this.crossing = c;
    this.runKey = key;
    if (c && typeof c !== 'string') {
      this.client ??= this.newClient();
      this.client.start(this.editor.network, this.editor.revision, c, this.form, tier);
    }
  }

  private newClient(): InterchangeClient {
    const client = new InterchangeClient(this.createPort?.() ?? createWorkerPort((m) => this.editor.notify(m, 'error')));
    client.onUpdate = () => {
      this.planChanged = true;
    };
    return client;
  }

  private reset(): void {
    this.client?.cancel();
    this.planChanged = false;
    this.runKey = '';
    this.result = null;
    this.crossing = null;
    this.preview.clear();
    this.blocked.clear();
    this.setOutline(null);
    this.editor.setStatusReading(null);
  }

  /** 画已规划的部分（生成中）或结果：成功时整座，失败时画到失败那一步为止，挡路的道路标红，占地画轮廓。 */
  private showPlan(): void {
    const p = this.client!.progress!;
    const r = this.result;
    const tone = !r ? 'busy' : !r.ok ? 'error' : r.warnings.length > 0 ? 'warn' : 'ok';
    this.previewMaterial.color.setHex(TONE_COLORS[tone]);
    const overlay = this.ctx?.overlay ?? null;
    const ground = this.editor.network.ground;
    // 几何对象没变的路段、路口沿用上一步的网格
    this.preview.sync<SegmentGeometry | JunctionGeometry>(overlay, [...p.segments, ...p.junctions], (x) =>
      'nodeId' in x ? junctionOverlayGeometry(x, ground) : segmentOverlayGeometry(x, ground),
    );
    const blocked = r && !r.ok ? r.blocked : [];
    this.blocked.set(
      overlay,
      blocked.flatMap((sid) => {
        const g = this.editor.geometry.getSegment(sid);
        return g ? [segmentOverlayGeometry(g, ground)] : [];
      }),
    );
    const footprint = r?.footprint ?? null;
    this.setOutline(footprint);
    this.editor.setStatusReading(footprint ? interchangeReading(footprint) : null);
  }

  private setOutline(ic: Interchange | null): void {
    if (this.outline) {
      this.outline.removeFromParent();
      this.outline.geometry.dispose();
      this.outline = null;
    }
    if (!ic || ic.outline.length < 3 || !this.ctx) return;
    const ground = this.editor.network.ground;
    const pts: Vector3[] = [];
    const ring = [...ic.outline, ic.outline[0]!];
    for (let i = 0; i + 1 < ring.length; i++) {
      const a = ring[i]!;
      const b = ring[i + 1]!;
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / OUTLINE_STEP));
      for (let k = 0; k < n; k++) {
        const q = { x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n };
        pts.push(toThreeXY(q, ground.heightAt(q.x, q.y) + OUTLINE_LIFT));
      }
    }
    pts.push(pts[0]!.clone());
    this.outline = new Line(new BufferGeometry().setFromPoints(pts), this.outlineMaterial);
    this.outline.renderOrder = 8;
    this.ctx.overlay.add(this.outline);
  }

  private showLabel(): void {
    const p = this.pointer;
    const c = this.crossing;
    if (!p || c === null) {
      this.editor.hideLabel();
      return;
    }
    const tiered = TIERED_FORMS.has(this.form);
    const lines: LabelLine[] = [{ text: `${INTERCHANGE_FORM_NAMES[this.form]}${tiered ? ` · ${INTERCHANGE_TIER_NAMES[this.tier]}` : ''}` }];
    if (typeof c === 'string') {
      lines.push({ text: c, tone: 'error' });
    } else if (!this.result) {
      const p = this.client?.progress;
      lines.push({ text: p ? `生成中 ${p.done}/${p.total}` : '生成中', tone: 'info' });
    } else {
      const r = this.result;
      if (r.ok) lines.push({ text: '点击放下', tone: 'ok' });
      else for (const e of r.errors) lines.push({ text: e, tone: 'error' });
      if (!r.ok && r.blocked.length > 0) lines.push({ text: '挡路的道路已标红，拆掉后再放', tone: 'error' });
      // 紧凑档每条匝道都报"低于一般值"，合成一行，免得标签占去半屏
      const low = r.warnings.filter((w) => w.includes('低于一般值'));
      for (const w of r.warnings) if (low.length <= 1 || !low.includes(w)) lines.push({ text: w, tone: 'warn' });
      if (low.length > 1) lines.push({ text: `${low.length} 处低于一般值，如：${low[0]}`, tone: 'warn' });
    }
    this.editor.showLabel(p.x, p.y, lines);
  }
}
