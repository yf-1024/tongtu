import { approachShortName } from '../core/geometry/directions';
import { UTURN_ZONE_LENGTH_MAX, UTURN_ZONE_LENGTH_MIN, UTURN_ZONE_NEAR, uturnZoneFar } from '../core/geometry/constants';
import { junctionCrossings } from '../core/geometry/crossings';
import { computeJunctionLayout } from '../core/geometry/junctionLayout';
import type { Vec2 } from '../core/math/types';
import { type UturnChoice, crosswalkEditOf, planSetCrosswalk, planSetUturn, uturnChoiceOf, uturnLengthOf } from '../core/network/junctionDetail';
import type { ControlEditResult } from '../core/network/controlOperations';
import type { NodeId, SegmentId } from '../core/network/types';
import { MarkOverlay, type MarkShape } from '../render/MarkOverlay';
import type { EditorContext } from './EditorContext';
import { junctionLaneDots } from './laneLinkEdit';
import { JunctionPick } from './JunctionPick';
import { disambiguate, signalEditInfo } from './signalEditInfo';
import type { SignalEditAction } from './signalEditTypes';
import type { ToolContext, ToolPointerEvent } from './Tool';
import type { JunctionMarkInfo } from './trafficEditTypes';
import { uturnFallbackArms } from './uturnFallback';

// 路口的地图标记（docs/modules/junction-detail.md"界面"）：选中路口后，按分组只显示一类标记——人行横道（点开关）、
// 掉头（点路口中心允许或禁止掉头、拖掉头段末端改长度）、待转区和待行区（点开关）。一个标记只有一种操作：
// 能点的是圆（开着实心、关着虚线空心），能拖的是方块。每次修改是一条撤销记录。

export type MarkKind = 'crosswalk' | 'uturn' | 'zone';

const ON = 0x2ecc71;
const OFF = 0x8a97a6;
const BLOCKED = 0xd9534f;
const HOVER = 0xffd23f;
/** 标记圆的半径、拖动方块的半边长和点击判定半径（米）。 */
const R = 1.2;
const HALF = 1.0;
const PICK = 2.2;
/** 单车道进口道上待转区、待行区两个圆点沿行驶方向各错开的距离（米）。 */
const SINGLE_LANE_STAGGER = 1.4;
/** 退回路口里掉头的标记放在掉头车所在的最左进口车道上、离停止线的距离（米）。 */
const FALLBACK_MARK_LEAD = 12;

/** 车道路径终点沿路径往回 distance 米的点；车道比 distance 短时取起点。 */
function backAlongLane(points: readonly Vec2[], distance: number): Vec2 {
  let left = distance;
  for (let i = points.length - 1; i > 0; i--) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    if (d >= left) {
      const t = d > 0 ? (d - left) / d : 0;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    left -= d;
  }
  return { x: points[0]!.x, y: points[0]!.y };
}
/** 只能点的标记：按下后光标移开超过这么多像素，松手不算点击。 */
const CLICK_SLOP_PX = 6;

/** 一个能点、能拖的标记。 */
interface Mark {
  readonly id: string;
  readonly center: Vec2;
  /** 'drag'：沿 axis 拖；'click'：只能点。 */
  readonly kind: 'drag' | 'click';
  readonly state: 'on' | 'off' | 'blocked';
  readonly hint: string;
  /** 拖动方向（单位向量），kind 为 drag 时有；方块的边与它平行。 */
  readonly axis?: Vec2;
  /** 这个标记自带的底色块（人行横道带、掉头段）。 */
  readonly under?: readonly MarkShape[];
  /** 点击或拖动对应的对象：臂、进口道。 */
  readonly segment?: SegmentId;
}

interface Drag {
  readonly mark: Mark;
  /** 按下时光标在 axis 上的位置。 */
  readonly start: number;
  /** 按下时的屏幕位置：只能点的标记按下后移开超过 CLICK_SLOP_PX 就不算点击。 */
  readonly screen: { readonly x: number; readonly y: number };
  moved: boolean;
  /** 现在的掉头段长度。 */
  value: number;
}

const stateColor = { on: ON, off: OFF, blocked: BLOCKED } as const;

export class JunctionMarkEditor {
  private ctx: ToolContext | null = null;
  private overlay: MarkOverlay | null = null;
  private readonly pick: JunctionPick;
  private kind: MarkKind = 'crosswalk';
  private marks: Mark[] = [];
  private hover: Mark | null = null;
  private drag: Drag | null = null;

  constructor(
    private readonly editor: EditorContext,
    private readonly changed: () => void,
    /** 改信号配时（待转区开关）：交给信号编辑器处理。 */
    private readonly applySignal: (id: NodeId, action: SignalEditAction) => void,
  ) {
    this.pick = new JunctionPick(editor, '设掉头方式和人行横道', () => {
      this.hover = null;
      this.drag = null;
      this.refresh();
      this.changed();
    });
  }

  private get nodeId(): NodeId | null {
    return this.pick.nodeId;
  }

  enter(ctx: ToolContext): void {
    this.ctx = ctx;
    this.overlay = new MarkOverlay(ctx.overlay);
    this.pick.start(ctx);
  }

  leave(): void {
    this.overlay?.dispose();
    this.overlay = null;
    this.pick.stop();
    this.marks = [];
    this.hover = null;
    this.drag = null;
    this.ctx = null;
  }

  setKind(kind: MarkKind): void {
    this.kind = kind;
    this.hover = null;
    this.drag = null;
    this.refresh();
    this.changed();
  }

  hint(): string {
    if (this.hover) return this.hover.hint;
    if (this.nodeId === null) return '点路口选中';
    return { crosswalk: '点人行横道标记加上或去掉', uturn: '点路口中心允许或禁止掉头，拖掉头段末端的方块改长度', zone: '点标记打开或关闭待转区、待行区' }[this.kind];
  }

  /** 光标在标记上：能拖的是 'grab'，只能点的是 'pointer'。 */
  cursor(): 'pointer' | 'grab' | null {
    if (this.drag) return this.drag.mark.kind === 'drag' ? 'grab' : 'pointer';
    return this.hover ? (this.hover.kind === 'drag' ? 'grab' : 'pointer') : null;
  }

  get selected(): NodeId | null {
    return this.nodeId;
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.pick.move(e);
    const d = this.drag;
    if (d && !d.mark.axis && Math.hypot(e.screenX - d.screen.x, e.screenY - d.screen.y) > CLICK_SLOP_PX) d.moved = true;
    if (d && d.mark.axis) {
      const along = this.alongAxis(e, d.mark);
      if (along === null) return;
      const delta = along - d.start;
      if (Math.abs(delta) > 0.4) d.moved = true;
      if (d.moved) {
        d.value = this.dragValue(delta);
        this.refresh();
      }
    }
  }

  hasMarkAt(e: { screenX: number; screenY: number }): boolean {
    return this.nodeId !== null && this.markAt(e) !== null;
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0 || !this.ctx) return;
    if (this.nodeId !== null) {
      const mark = this.markAt(e);
      if (mark) {
        const along = mark.axis ? (this.alongAxis(e, mark) ?? 0) : 0;
        this.drag = { mark, start: along, screen: { x: e.screenX, y: e.screenY }, moved: false, value: this.dragValue(0) };
        return;
      }
    }
    this.pick.press(e);
  }

  onPointerUp(): void {
    const d = this.drag;
    this.drag = null;
    if (!d || this.nodeId === null) return;
    // 只能点的标记被拖开后松手：什么都不做
    if (d.moved) {
      if (d.mark.axis) this.commitDrag(d);
    } else this.click(d.mark);
    this.refresh();
    this.changed();
  }

  onPointerCancel(): void {
    if (this.drag) {
      this.drag = null;
      this.refresh();
    }
  }

  cancel(): boolean {
    if (this.drag) {
      this.drag = null;
      this.refresh();
      return true;
    }
    if (this.nodeId === null) return false;
    this.pick.select(null);
    return true;
  }

  update(): void {
    const revised = this.pick.update();
    if (revised) {
      this.refresh();
      this.changed();
    }
    const p = this.pick.at;
    const over = p && this.nodeId !== null && !this.drag ? this.markAt({ screenX: p.x, screenY: p.y }) : null;
    if (over?.id !== this.hover?.id) {
      this.hover = over;
      this.refresh();
      this.changed();
    }
    this.pick.paintHover(revised, over !== null);
  }

  info(): JunctionMarkInfo | null {
    if (this.nodeId === null) return null;
    const node = this.editor.network.getNode(this.nodeId);
    if (!node) return null;
    const choice = uturnChoiceOf(node);
    const j = this.editor.geometry.getJunction(this.nodeId);
    return {
      nodeId: this.nodeId,
      kind: this.kind,
      uturn: choice,
      zoneLength: uturnLengthOf(node),
      zoneArms: j ? j.arms.filter((a) => a.uturnZone).length : 0,
      fallbackArms: j ? uturnFallbackArms(j, choice).map((a) => a.name) : [],
    };
  }

  /** 掉头方式：面板上的三个按钮。 */
  setUturn(choice: UturnChoice, length?: number): void {
    if (this.nodeId === null) return;
    const label = choice === 'zone' ? (length === undefined ? '改为路段掉头段' : '修改掉头段长度') : choice === 'inside' ? '改为路口内掉头' : '禁止掉头';
    this.apply(label, planSetUturn(this.editor.network, this.nodeId, choice, length));
  }

  select(id: NodeId | null): void {
    this.pick.select(id);
  }

  // ---------- 内部 ----------

  private apply(label: string, r: ControlEditResult): void {
    if (!r.ok) {
      this.editor.notify(r.errors.join('；'), 'error');
      return;
    }
    this.editor.execute(label, r.changeset);
    if (r.warnings.length > 0) this.editor.notify(r.warnings.join('；'), 'warn');
  }

  private click(mark: Mark): void {
    const id = this.nodeId!;
    // 点不开的标记（待转区、待行区放不下，掉头段放不下退回路口里掉头）：说明原因
    if (mark.state === 'blocked') {
      this.editor.notify(mark.hint, 'warn');
      return;
    }
    if (this.kind === 'crosswalk' && mark.segment !== undefined) {
      const node = this.editor.network.getNode(id)!;
      const removed = crosswalkEditOf(node, mark.segment)?.removed === true;
      this.apply(removed ? '恢复人行横道' : '删除人行横道', planSetCrosswalk(this.editor.network, id, mark.segment, removed ? null : { removed: true }));
    } else if (this.kind === 'uturn' && mark.id === 'uturn-mode') {
      // 只开关：允许（掉头段或路口内）↔ 禁止；路口内掉头在面板上选
      this.setUturn(mark.state === 'off' ? 'zone' : 'none');
    } else if (this.kind === 'zone' && mark.segment !== undefined) {
      const straight = mark.id.startsWith('straight');
      this.applySignal(id, { kind: straight ? 'straightWaitingZone' : 'waitingZone', approach: mark.segment, on: mark.state !== 'on' });
    }
  }

  private commitDrag(d: Drag): void {
    // 只有掉头段端点能拖
    const length = Math.round(d.value);
    const node = this.editor.network.getNode(this.nodeId!)!;
    if (uturnChoiceOf(node) === 'zone' && length === uturnLengthOf(node)) return;
    this.setUturn('zone', length);
  }

  /** 拖动 delta 米（沿 axis）后的掉头段长度。 */
  private dragValue(delta: number): number {
    const node = this.editor.network.getNode(this.nodeId!)!;
    return Math.min(UTURN_ZONE_LENGTH_MAX, Math.max(UTURN_ZONE_LENGTH_MIN, uturnLengthOf(node) + delta));
  }

  /** 光标在标记的拖动轴上的位置（米，轴原点取标记中心）。 */
  private alongAxis(e: { screenX: number; screenY: number }, mark: Mark): number | null {
    const j = this.nodeId === null ? undefined : this.editor.geometry.getJunction(this.nodeId);
    const g = j && this.ctx?.pickGround(e.screenX, e.screenY, j.position.z);
    if (!g || !mark.axis) return null;
    return (g.x - mark.center.x) * mark.axis.x + (g.y - mark.center.y) * mark.axis.y;
  }

  private markAt(e: { screenX: number; screenY: number }): Mark | null {
    const j = this.nodeId === null ? undefined : this.editor.geometry.getJunction(this.nodeId);
    const g = j && this.ctx?.pickGround(e.screenX, e.screenY, j.position.z);
    if (!g) return null;
    let best: Mark | null = null;
    let bestD = PICK;
    for (const m of this.marks) {
      const d = Math.hypot(m.center.x - g.x, m.center.y - g.y);
      if (d <= bestD) {
        best = m;
        bestD = d;
      }
    }
    return best;
  }

  /** 按路网现状重算标记并重画。 */
  private refresh(): void {
    if (!this.ctx || !this.overlay) return;
    const id = this.nodeId;
    this.pick.paintSelected();
    const j = id === null ? undefined : this.editor.geometry.getJunction(id);
    if (!j || id === null) {
      this.marks = [];
      this.overlay.clear();
      return;
    }
    this.marks = this.kind === 'crosswalk' ? this.crosswalkMarks(id) : this.kind === 'uturn' ? this.uturnMarks(id) : this.zoneMarks(id);
    const shapes: MarkShape[] = [];
    for (const m of this.marks) shapes.push(...(m.under ?? []));
    for (const m of this.marks) {
      const hovered = this.hover?.id === m.id || this.drag?.mark.id === m.id;
      const center = this.drag?.moved && this.drag.mark.id === m.id && m.axis ? this.dragCenter(m, this.drag) : m.center;
      const color = stateColor[m.state];
      if (m.axis) {
        // 能拖的：方块
        const dir = m.axis;
        shapes.push({ type: 'square', center, dir, half: HALF + 0.25, color: hovered ? HOVER : 0x1b2733, opacity: hovered ? 1 : 0.85 });
        shapes.push({ type: 'square', center, dir, half: HALF, color, opacity: 1 });
        continue;
      }
      // 能点的：开着实心圆，关着（含点不开的）虚线空心圆；悬停时画出点了之后的效果："+" 打开、"×" 关闭
      const on = m.state === 'on';
      if (hovered) shapes.push({ type: 'ring', center, radius: R + 0.5, color: HOVER, opacity: 1 });
      if (on) {
        shapes.push({ type: 'disc', center, radius: R + 0.25, color: 0x1b2733, opacity: 0.85 });
        shapes.push({ type: 'disc', center, radius: R, color, opacity: 1 });
      } else {
        shapes.push({ type: 'disc', center, radius: R, color: 0x1b2733, opacity: 0.45 });
        shapes.push({ type: 'dashedRing', center, radius: R, color, opacity: 1 });
      }
      if (hovered && m.state !== 'blocked') shapes.push({ type: on ? 'cross' : 'plus', center, size: R * 1.2, color: on ? 0x1b2733 : 0xffffff, opacity: 1 });
    }
    this.overlay.show(shapes, j.position.z);
  }

  private dragCenter(m: Mark, d: Drag): Vec2 {
    const delta = d.value - uturnLengthOf(this.editor.network.getNode(this.nodeId!)!);
    return { x: m.center.x + m.axis!.x * delta, y: m.center.y + m.axis!.y * delta };
  }

  private crosswalkMarks(id: NodeId): Mark[] {
    const net = this.editor.network;
    const node = net.getNode(id);
    const layout = computeJunctionLayout(net, id);
    const j = this.editor.geometry.getJunction(id);
    if (!node || !layout || !j) return [];
    const bands = junctionCrossings(layout).bands;
    const names = disambiguate(j.arms.map((a) => approachShortName(a.angle)));
    const marks: Mark[] = [];
    j.arms.forEach((arm, i) => {
      const band = bands.find((b) => b.segmentId === arm.segmentId && b.end === arm.end);
      const edit = crosswalkEditOf(node, arm.segmentId);
      const name = names[i]!;
      if (band) {
        const depth = (band.near + band.far) / 2;
        const center = { x: band.origin.x + band.inward.x * depth, y: band.origin.y + band.inward.y * depth };
        marks.push({
          id: `cw${arm.segmentId}:${arm.end}`,
          center,
          kind: 'click',
          state: 'on',
          segment: arm.segmentId,
          hint: `${name}人行横道 · 点击去掉`,
          under: [{ type: 'polygon', points: band.outline, color: ON, opacity: 0.35 }],
        });
      } else if (edit?.removed) {
        const c = { x: arm.portCenter.x - arm.direction.x * 3, y: arm.portCenter.y - arm.direction.y * 3 };
        marks.push({ id: `cw${arm.segmentId}:${arm.end}`, center: c, kind: 'click', state: 'off', segment: arm.segmentId, hint: `${name}人行横道已去掉 · 点击恢复` });
      }
    });
    return marks;
  }

  private uturnMarks(id: NodeId): Mark[] {
    const j = this.editor.geometry.getJunction(id);
    const node = this.editor.network.getNode(id);
    if (!j || !node) return [];
    const choice = uturnChoiceOf(node);
    const length = uturnLengthOf(node);
    const names = ({ zone: '路段掉头段', inside: '路口内掉头', none: '禁止掉头' } as const)[choice];
    const marks: Mark[] = [
      {
        id: 'uturn-mode',
        center: { x: j.position.x, y: j.position.y },
        kind: 'click',
        state: choice === 'none' ? 'off' : 'on',
        hint: `掉头方式：${names} · 点击${choice === 'none' ? '允许掉头（路段掉头段）' : '禁止掉头'}`,
      },
    ];
    if (choice !== 'zone') return marks;
    const fallbacks = new Map(uturnFallbackArms(j, choice).map((a) => [a.segmentId, a.name]));
    for (const arm of j.arms) {
      const at = (d: number): Vec2 => ({ x: arm.portCenter.x + arm.direction.x * d, y: arm.portCenter.y + arm.direction.y * d });
      if (!arm.uturnZone) {
        // 路段放不下掉头段：这条臂在路口里掉头，标出是退回的，不能和"路口内掉头"方式一样
        const name = fallbacks.get(arm.segmentId);
        if (name === undefined) continue;
        // 掉头车在这条臂的最左进口车道上：标记放在那里、停止线上游，路段中线可能是分隔带
        const uturn = j.connections.find((c) => c.turn === 'uturn' && !c.uturnZone && c.from.segment === arm.segmentId)!;
        const lane = this.editor.geometry.getSegment(arm.segmentId)?.lanes.find((l) => l.laneIndex === uturn.from.laneIndex)?.path.points;
        const center = lane && lane.length >= 2 ? backAlongLane(lane, FALLBACK_MARK_LEAD) : at(UTURN_ZONE_NEAR + 4);
        marks.push({
          id: `fallback${arm.segmentId}:${arm.end}`,
          center,
          kind: 'click',
          state: 'blocked',
          segment: arm.segmentId,
          hint: `${name}：路段太短，放不下掉头段，在路口里掉头`,
        });
        continue;
      }
      marks.push({
        id: `zone${arm.segmentId}:${arm.end}`,
        center: at(uturnZoneFar(length)),
        kind: 'drag',
        axis: arm.direction,
        state: 'on',
        segment: arm.segmentId,
        hint: `掉头段长 ${length} m（${UTURN_ZONE_LENGTH_MIN}–${UTURN_ZONE_LENGTH_MAX} m）· 拖动末端改长度，所有进口一起改`,
        under: [{ type: 'bar', from: at(UTURN_ZONE_NEAR), to: at(uturnZoneFar(length)), width: 3, color: 0xb36bff, opacity: 0.4 }],
      });
    }
    return marks;
  }

  private zoneMarks(id: NodeId): Mark[] {
    const net = this.editor.network;
    const j = this.editor.geometry.getJunction(id);
    if (!j) return [];
    const info = signalEditInfo(net, j, this.editor.autoSignals, this.editor.geometry.getCrosswalks(id));
    const dots = junctionLaneDots(net, this.editor.geometry, id);
    const marks: Mark[] = [];
    for (const a of info?.approaches ?? []) {
      const lanes = dots.inbound.filter((d) => d.ref.segment === a.segmentId);
      if (lanes.length === 0) continue;
      const dir = lanes[0]!.dir;
      const left = { x: -dir.y, y: dir.x };
      // 面向行驶方向，最左的车道在前
      const sorted = [...lanes].sort((p, q) => (q.point.x - p.point.x) * left.x + (q.point.y - p.point.y) * left.y);
      const place = (lane: (typeof sorted)[number], side: number, along = 0): Vec2 => {
        const d = 3.5 + along;
        return { x: lane.point.x + dir.x * d + left.x * side, y: lane.point.y + dir.y * d + left.y * side };
      };
      const noPlan = info?.plan === null ? '这个路口没有信号灯，没有待转区、待行区' : null;
      const single = sorted.length === 1;
      const state = (on: boolean, problem: string | null): Mark['state'] => (on ? 'on' : problem || noPlan ? 'blocked' : 'off');
      // 单车道时两个圆点斜着错开（左转的靠左、靠前），圆心相距约 3.4 m，比两个圆的直径大一截
      const leftCenter = single ? place(sorted[0]!, 1, SINGLE_LANE_STAGGER) : place(sorted[0]!, 0);
      const straightLane = sorted[sorted.length > 2 ? 1 : sorted.length - 1]!;
      const straightCenter = single ? place(straightLane, -1, -SINGLE_LANE_STAGGER) : place(straightLane, 0);
      marks.push({
        id: `wait${a.segmentId}`,
        center: leftCenter,
        kind: 'click',
        state: state(a.waitingZone, a.waitingProblem),
        segment: a.segmentId,
        hint: `${a.name}左转待转区：${a.waitingZone ? (a.waitingNote ?? '已打开 · 点击关闭') : (a.waitingProblem ?? noPlan ?? '点击打开')}`,
      });
      marks.push({
        id: `straight${a.segmentId}`,
        center: straightCenter,
        kind: 'click',
        state: state(a.straightZone, a.straightProblem),
        segment: a.segmentId,
        hint: `${a.name}直行待行区：${a.straightZone ? (a.straightNote ?? '已打开 · 点击关闭') : (a.straightProblem ?? noPlan ?? '点击打开')}`,
      });
    }
    return marks;
  }
}
