import {
  BufferGeometry,
  CircleGeometry,
  Float32BufferAttribute,
  Group,
  Line,
  LineBasicMaterial,
  LineDashedMaterial,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  type Object3D,
  PlaneGeometry,
  RingGeometry,
  Vector3,
} from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import type { Vec2 } from '../core/math/types';
import { CROSSING_MODE_NAMES, type CrossingMark } from '../core/network/crossingRoad';
import { MIN_CLEARANCE, STANDARD_CLEARANCE } from '../core/network/rules';
import { roadEndAlignPoints } from '../core/snapping/snap';
import type { GuideLine, PlacedPoint, RoadCrossing, SnapResult, SnapRole } from '../core/snapping/types';
import { THREE_UP, layFlat, toThreeXY } from '../render/coords';
import type { EditorContext, WorldLabel } from './EditorContext';
import { GuideLineMaterial, type ScreenXY, curvedGuideWindow, guideWindow, isRayGuide } from './guideLine';
import { clearanceText } from './format';
import { BlockerRing } from './BlockerRing';
import { PreviewMeshes } from './PreviewMeshes';
import type { ToolContext } from './Tool';

export const TONE_COLORS = { ok: 0x3ccf6e, warn: 0xf0a830, error: 0xe04848, info: 0x5aa0f0 } as const;
/** 吸到单条引导线时的吸附点标记（琥珀色圆点，与路段的白色圆点区分）。 */
const GUIDE_MARKER_COLOR = 0xf0a830;
/** 引导虚线：浅暖白，屏幕宽度（CSS 像素）。 */
const GUIDE_COLOR = 0xfff3d6;
const GUIDE_WIDTH_PX = 2;
/** 虚线外的一圈柔边暗晕：很淡，只在浅色背景（路面标线、琥珀色警告虚影）上给虚线勾出边。 */
const GUIDE_HALO_COLOR = 0x0b0f14;
const GUIDE_HALO_WIDTH_PX = 9;
const GUIDE_HALO_OPACITY = 0.35;
/** 虚线的实、空长度（屏幕像素）。 */
const GUIDE_DASH_PX = 9;
const GUIDE_GAP_PX = 6;
/** 标记和引导线比路面略高，免得陷进路面里。 */
const OVERLAY_LIFT = 0.3;
/** 离地高度超过此值（米）才画高度提示线。 */
const HEIGHT_LINE_MIN = 0.5;

type MarkerName = 'ring' | 'dot' | 'cross' | 'diamond' | 'guideDot';

interface GuideLineObject {
  /** 暗晕和虚线，一起摆放。 */
  readonly group: Group;
  readonly dash: GuideLineMaterial;
  readonly halo: GuideLineMaterial;
  /** 暗晕、虚线两条线：直线引导线共用单位线段几何，弯曲的偏移线换成 curved。 */
  readonly lines: readonly [Line2, Line2];
  curved: LineGeometry;
  /** curved 的点数。 */
  curvedPoints: number;
}

const UNIT_X = new Vector3(1, 0, 0);
const PROJECT_TMP = new Vector3();

/** 修路笔在场景里的临时图形：吸附标记、引导线、高度提示线、切线预览、路面虚影、阻挡圈，以及它们的浮动文字。 */
export class RoadToolOverlay {
  private ctx: ToolContext | null = null;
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
  /** 预览里有隧道（地下视图自动打开用）。 */
  previewUnderground = false;
  readonly blockerRing = new BlockerRing();
  private readonly markerMaterial = new MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true });
  /** 吸附标记：节点为圆环，路段为圆点，格点为小十字，引导线交点为菱形，单条引导线和角度锁定为琥珀色圆点。 */
  private readonly markers: Readonly<Record<MarkerName, Object3D>>;
  private readonly heightLine: Line;
  /** 所有引导线共用的几何：从原点到 (1, 0, 0) 的单位线段，每条线靠物体的位置、旋转和缩放摆到位。 */
  private readonly guideGeometry = new LineGeometry();
  private readonly guideLines: GuideLineObject[] = [];
  /** 宽度不同的路端的三个吸附点（中心、左右红线），光标吸在其中一个上时都显示出来。 */
  private readonly alignDots: Mesh[];
  /** 自由子模式的切线预览：起点 → 控制点 → 终点的细虚线，和控制点处的菱形。 */
  private readonly tangentLine: Line;
  private readonly controlMarker: Mesh;
  private guideLabels: WorldLabel[] = [];
  private crossingLabels: WorldLabel[] = [];
  private rampLabels: WorldLabel[] = [];
  private crossingMarks: readonly CrossingMark[] = [];
  private crossingActive = -1;

  constructor(private readonly editor: EditorContext) {
    const flat = layFlat;
    const ring = new Mesh(flat(new RingGeometry(0.7, 1, 24)), this.markerMaterial);
    const dot = new Mesh(flat(new CircleGeometry(0.45, 16)), this.markerMaterial);
    // 4 段的圆就是菱形
    const diamond = new Mesh(flat(new CircleGeometry(0.9, 4)), this.markerMaterial);
    const cross = new Group();
    cross.add(
      new Mesh(flat(new PlaneGeometry(1.4, 0.18)), this.markerMaterial),
      new Mesh(flat(new PlaneGeometry(0.18, 1.4)), this.markerMaterial),
    );
    const guideMarkerMaterial = new MeshBasicMaterial({ color: GUIDE_MARKER_COLOR, depthTest: false, transparent: true });
    const guideDot = new Mesh(flat(new CircleGeometry(0.4, 16)), guideMarkerMaterial);
    this.markers = { ring, dot, cross, diamond, guideDot };
    const alignDotGeometry = flat(new CircleGeometry(0.3, 12));
    this.alignDots = [0, 1, 2].map(() => {
      const m = new Mesh(alignDotGeometry, this.markerMaterial);
      m.renderOrder = 10;
      m.visible = false;
      return m;
    });
    for (const m of Object.values(this.markers)) {
      m.renderOrder = 10;
      m.traverse((o) => (o.renderOrder = 10));
    }
    const lineGeom = new BufferGeometry();
    lineGeom.setAttribute('position', new Float32BufferAttribute([0, 0, 0, THREE_UP.x, THREE_UP.y, THREE_UP.z], 3));
    this.heightLine = new Line(lineGeom, new LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7 }));
    this.guideGeometry.setPositions([0, 0, 0, 1, 0, 0]);
    this.tangentLine = new Line(new BufferGeometry(), new LineDashedMaterial({ color: GUIDE_COLOR, depthTest: false, transparent: true }));
    this.tangentLine.renderOrder = 9;
    this.tangentLine.visible = false;
    this.controlMarker = new Mesh(flat(new CircleGeometry(0.7, 4)), guideMarkerMaterial);
    this.controlMarker.renderOrder = 10;
    this.controlMarker.visible = false;
  }

  attach(ctx: ToolContext): void {
    this.ctx = ctx;
    ctx.overlay.add(this.heightLine, this.tangentLine, this.controlMarker, ...Object.values(this.markers), ...this.alignDots);
  }

  detach(): void {
    this.heightLine.removeFromParent();
    this.tangentLine.removeFromParent();
    this.controlMarker.removeFromParent();
    for (const m of Object.values(this.markers)) m.removeFromParent();
    for (const m of this.alignDots) m.removeFromParent();
    this.crossingLabels = [];
    this.rampLabels = [];
    this.blockerRing.hide();
    this.setGuides([], 0, null);
    this.preview.clear();
    this.ctx = null;
  }

  /** 吸附标记、引导线和高度提示线（从地面竖到吸附点）；h 为 null 时全部隐藏。 */
  showHover(h: SnapResult | null, role: SnapRole, crossSectionId: string): void {
    this.showMarker(h, role, crossSectionId);
    this.setGuides(h?.guides ?? [], h ? h.elevation : 0, h?.position ?? null);
    if (h) {
      const groundZ = this.editor.network.ground.heightAt(h.position.x, h.position.y);
      const above = h.elevation - groundZ;
      this.heightLine.visible = above > HEIGHT_LINE_MIN;
      if (this.heightLine.visible) {
        toThreeXY(h.position, groundZ, this.heightLine.position);
        this.heightLine.scale.setScalar(above);
      }
    } else {
      this.heightLine.visible = false;
    }
  }

  hideMarkers(): void {
    this.showMarker(null, 'start', '');
  }

  /** 隐藏吸附标记、引导线、高度提示线和切线预览（匝道笔接管时）。 */
  hideHover(role: SnapRole, crossSectionId: string): void {
    this.showHover(null, role, crossSectionId);
    this.showTangentLines(null, null, role, null, 0);
  }

  /** 标记、引导线和道路的大小随相机距离缩放，屏幕上大致不变。 */
  private screenScale(): number {
    return Math.min(12, Math.max(1, this.editor.camera.distance * 0.012));
  }

  private showMarker(h: SnapResult | null, role: SnapRole, crossSectionId: string): void {
    const which = h ? markerFor(h) : null;
    const k = this.screenScale() * 1.6;
    for (const [name, m] of Object.entries(this.markers)) {
      m.visible = name === which;
      if (m.visible && h) {
        toThreeXY(h.position, h.elevation + OVERLAY_LIFT, m.position);
        m.scale.setScalar(k);
      }
    }
    // 吸在路端的某个对齐点上：同一路端的三个点都画出来，玩家看得出还能吸到哪里
    const points =
      h?.align && h.target.kind === 'node' && role !== 'control'
        ? roadEndAlignPoints(this.editor.network, h.target.nodeId, crossSectionId, role === 'start' ? 'start' : 'end')
        : [];
    this.alignDots.forEach((m, i) => {
      const p = points[i];
      m.visible = !!p && !!h;
      if (!p || !h) return;
      toThreeXY(p.position, h.elevation + OVERLAY_LIFT, m.position);
      m.scale.setScalar(k);
    });
  }

  /** 自由子模式的切线：起点 → 控制点（放控制点时是光标）→ 终点两条细虚线，控制点处画菱形。 */
  showTangentLines(s: PlacedPoint | null, h: SnapResult | null, role: SnapRole, control: Vec2 | null, controlElevation: number): void {
    const pts = s && h && (role === 'control' || control) ? (control ? [s, { position: control, elevation: controlElevation }, h] : [s, h]) : [];
    this.tangentLine.visible = pts.length > 0;
    const k = this.screenScale();
    if (this.tangentLine.visible) {
      this.tangentLine.geometry.dispose();
      this.tangentLine.geometry = new BufferGeometry().setFromPoints(pts.map((q) => toThreeXY(q.position, q.elevation + OVERLAY_LIFT)));
      this.tangentLine.computeLineDistances();
      const m = this.tangentLine.material as LineDashedMaterial;
      m.dashSize = 1.2 * k;
      m.gapSize = 0.8 * k;
    }
    this.controlMarker.visible = !!control && !!h;
    if (control && h) {
      toThreeXY(control, controlElevation + OVERLAY_LIFT, this.controlMarker.position);
      this.controlMarker.scale.setScalar(k * 1.6);
    }
  }

  /**
   * 引导线：浅色细虚线加柔边暗晕，只画吸附点附近一段、两端渐隐（guideLine.ts），画在当前绘制高程上；
   * 说明文字交给 app 显示在画面上。WebGL 的普通线只有 1 像素宽，所以用按屏幕像素定宽的 Line2。
   */
  setGuides(guides: readonly GuideLine[], elevation: number, snapPoint: Vec2 | null): void {
    while (this.guideLines.length < guides.length) this.guideLines.push(this.createGuideLine());
    const z = elevation + OVERLAY_LIFT;
    const project = guides.length > 0 ? this.screenProjector(z) : null;
    const labels: WorldLabel[] = [];
    this.guideLines.forEach((line, i) => {
      const g = guides[i];
      if (g?.path && snapPoint && project && this.ctx) {
        // 弯曲的偏移线：几何就是这一段折线（米），不靠缩放单位线段
        const cw = curvedGuideWindow(g.path, snapPoint, project);
        if (cw) {
          // 渲染器按第一次绘制时的实例数缓存几何的最大实例数，点数变化后换一个新几何
          if (cw.points.length !== line.curvedPoints) {
            line.curved.dispose();
            line.curved = new LineGeometry();
            line.curvedPoints = cw.points.length;
          }
          line.curved.setPositions(cw.points.flatMap((q) => toThreeXY(q, z).toArray()));
          for (const l of line.lines) l.geometry = line.curved;
          line.lines[1].computeLineDistances();
          line.group.position.set(0, 0, 0);
          line.group.quaternion.identity();
          line.group.scale.set(1, 1, 1);
          this.styleGuide(line, cw.length, cw.fadeStart, cw.fadeEnd, cw.metersPerPixel, cw.phase, 1);
          if (!line.group.parent) this.ctx.overlay.add(line.group);
          labels.push({ position: cw.labelAt, elevation, text: g.label, line: cw.labelLine });
          return;
        }
      }
      const w = g && !g.path && snapPoint && project && this.ctx ? guideWindow(g, isRayGuide(g.kind), snapPoint, project) : null;
      if (!g || !w || !this.ctx) {
        line.group.removeFromParent();
        return;
      }
      for (const l of line.lines) l.geometry = this.guideGeometry;
      const a = toThreeXY(w.from, z);
      const d = toThreeXY(w.to, z).sub(a);
      const len = d.length();
      line.group.position.copy(a);
      line.group.quaternion.setFromUnitVectors(UNIT_X, len > 1e-9 ? d.divideScalar(len) : UNIT_X);
      line.group.scale.set(Math.max(len, 1e-6), 1, 1);
      // 几何上的沿线距离是 0–1，乘以长度换回米
      this.styleGuide(line, len, w.fadeStart, w.fadeEnd, w.metersPerPixel, w.phase, len);
      if (!line.group.parent) this.ctx.overlay.add(line.group);
      // 光标旁是浮动标签：说明文字放在画出的一段上离吸附点一段距离处；仍被盖住时由 app 在这一段上挪开
      labels.push({ position: w.labelAt, elevation, text: g.label, line: w.labelLine });
    });
    this.guideLabels = labels;
    this.flushWorldLabels();
  }

  private flushWorldLabels(): void {
    this.editor.showWorldLabels([...this.guideLabels, ...this.crossingLabels, ...this.rampLabels]);
  }

  /** 预览里每个与已有道路的交点、每个水段的小标签：写交叉方式（平交、下穿、上跨）或过水方式（桥、隧道），鼠标指向的那个带按键 3。 */
  setCrossingLabels(marks: readonly CrossingMark[], active = -1): void {
    this.crossingMarks = marks;
    this.crossingActive = active;
    this.crossingLabels = marks.map((m, i) => {
      const name = m.water ? (m.water === 'bridge' ? '桥' : '隧道') : CROSSING_MODE_NAMES[m.mode];
      return {
        position: m.position,
        elevation: Math.max(m.newElevation, m.otherElevation),
        text: i === active ? `${name}  3` : name,
        ...(i === active ? { active: true } : {}),
      };
    });
    this.flushWorldLabels();
  }

  /** 鼠标指向的交点标签（高亮并显示按键 3）；-1 为没有。 */
  setCrossingActive(active: number): void {
    if (active === this.crossingActive) return;
    this.setCrossingLabels(this.crossingMarks, active);
  }

  /** 匝道笔与已有道路的交叉点：标出净空，低于最小净空时写"不足"。 */
  setRampCrossings(crossings: readonly RoadCrossing[]): void {
    this.rampLabels = crossings.map((c) => ({
      position: c.position,
      elevation: Math.max(c.newElevation, c.otherElevation),
      text: `${clearanceText(c.clearance, MIN_CLEARANCE, STANDARD_CLEARANCE)}${c.clearance < MIN_CLEARANCE ? '（不足）' : c.clearance < STANDARD_CLEARANCE ? '（低于规范）' : ''}`,
    }));
    this.flushWorldLabels();
  }

  /** 画面上 core 点 → 画布像素（左上角原点，CSS 像素）；相机背后或视锥外为 null。交点标签的鼠标命中用。 */
  screenPoint(position: Vec2, elevation: number): { x: number; y: number } | null {
    const camera = this.editor.camera.camera;
    const halfH = Math.tan(MathUtils.degToRad(camera.fov) / 2) / this.editor.camera.metersPerPixel(1);
    const halfW = halfH * camera.aspect;
    const v = toThreeXY(position, elevation, PROJECT_TMP).project(camera);
    if (v.z > 1 || v.z < -1) return null;
    return { x: halfW + v.x * halfW, y: halfH - v.y * halfH };
  }

  /** 同一高程上的 core 点 → 屏幕像素（原点在画面中心，y 向上），在相机背后时为 null。 */
  private screenProjector(z: number): (q: Vec2) => ScreenXY | null {
    const cam = this.editor.camera;
    const camera = cam.camera;
    // 画面高度的一半（像素）= tan(fov/2) / 视线 1 m 处每像素的米数
    const halfH = Math.tan(MathUtils.degToRad(camera.fov) / 2) / cam.metersPerPixel(1);
    const halfW = halfH * camera.aspect;
    return (q) => {
      const v = toThreeXY(q, z, PROJECT_TMP).project(camera);
      if (v.z > 1 || v.z < -1) return null;
      return { x: v.x * halfW, y: v.y * halfH };
    };
  }

  /** 虚线长短按吸附点处的像素换算，相位跟着整条线走；dashScale 把几何上的沿线距离换成米。 */
  private styleGuide(line: GuideLineObject, len: number, fadeStart: number, fadeEnd: number, metersPerPixel: number, phase: number, dashScale: number): void {
    for (const m of [line.dash, line.halo]) {
      m.dashScale = dashScale;
      m.setRun(len, fadeStart, fadeEnd);
    }
    const period = (GUIDE_DASH_PX + GUIDE_GAP_PX) * metersPerPixel;
    line.dash.dashSize = GUIDE_DASH_PX * metersPerPixel;
    line.dash.gapSize = GUIDE_GAP_PX * metersPerPixel;
    line.dash.dashOffset = period > 0 ? phase - Math.floor(phase / period) * period : 0;
    line.halo.dashSize = len + 1;
    line.halo.gapSize = 0;
  }

  private createGuideLine(): GuideLineObject {
    const halo = new GuideLineMaterial({
      color: GUIDE_HALO_COLOR,
      linewidth: GUIDE_HALO_WIDTH_PX,
      opacity: GUIDE_HALO_OPACITY,
      soft: true,
    });
    const dash = new GuideLineMaterial({ color: GUIDE_COLOR, linewidth: GUIDE_WIDTH_PX, opacity: 1, soft: false });
    const haloLine = new Line2(this.guideGeometry, halo);
    const line = new Line2(this.guideGeometry, dash);
    haloLine.renderOrder = 8;
    line.renderOrder = 9;
    line.computeLineDistances();
    const group = new Group();
    group.add(haloLine, line);
    return { group, dash, halo, lines: [haloLine, line], curved: new LineGeometry(), curvedPoints: 0 };
  }

  get hasCrossingLabels(): boolean {
    return this.crossingLabels.length > 0;
  }

  setTone(tone: keyof typeof TONE_COLORS): void {
    this.previewMaterial.color.setHex(TONE_COLORS[tone]);
  }

  /** underground：预览里有隧道。隧道在草地下面，虚影不做深度测试，否则被草地挡住看不见。 */
  setPreview(geoms: readonly BufferGeometry[], underground = false): void {
    this.previewUnderground = underground;
    this.previewMaterial.depthTest = !underground;
    this.preview.set(this.ctx?.overlay ?? null, geoms);
  }
}

function markerFor(h: SnapResult): MarkerName | null {
  switch (h.kind) {
    case 'node':
    case 'junction-align':
      return 'ring';
    case 'segment':
    case 'along-segment':
      return 'dot';
    case 'grid':
      return 'cross';
    case 'guide-intersection':
      return 'diamond';
    case 'extension':
    case 'perpendicular':
    case 'parallel':
    case 'angle':
      return 'guideDot';
    case 'free':
      return null;
  }
}
