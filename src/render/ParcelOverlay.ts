import { BufferAttribute, BufferGeometry, type Group, Mesh, type MeshBasicMaterial, Vector3 } from 'three';
import type { Block } from '../core/blocks/types';
import type { Ground } from '../core/ground';
import { triangulate } from '../core/math/polygon';
import type { Vec2 } from '../core/math/types';
import type { LandUse, Parcel } from '../core/parcels/types';
import { toThreeComponents } from './coords';
import { overlayMaterial } from './LaneLinkOverlay';

// 区划工具的地图图层：按用地性质着色的地块、街坊红线、地块边界、选中和指向的地块、正在画的切分线、地块的门。贴着地面画（每个顶点各取地面高度）。

const LIFT = 0.25;
/** 长边按这个间距加点，起伏地形上不钻进地面（米）。 */
const STEP = 8;

const RED_LINE = 0xe5484d;
const CUT_LINE = 0xffffff;
const DRAFT_LINE = 0xffb224;
const SELECTED = 0x3b82f6;
const HOVER_FILL = 0xffffff;
/** 清除规划的画笔经过的地块。 */
const ERASE_FILL = 0x1f2937;

/** 用地性质的颜色，按国内规划图惯例：居住黄、商业红、商务粉紫、工业褐、绿地绿，商住混合橙，公共服务（设施）蓝。面板的色块也用它。 */
export const LAND_USE_COLORS: Readonly<Record<LandUse, number>> = {
  residential: 0xf5d90a,
  commercial: 0xff3d3d,
  office: 0xc76bd9,
  industrial: 0x8b5a2b,
  green: 0x3cb371,
  mixed: 0xff9a3c,
  public: 0x3b82f6,
};

export interface ParcelView {
  readonly blocks: readonly Block[];
  readonly cuts: readonly (readonly [Vec2, Vec2])[];
  /** 有标记点的地块，按用地性质填色。 */
  readonly planned: readonly { readonly parcel: Parcel; readonly use: LandUse }[];
  readonly selected: Parcel | null;
  readonly hovered: Parcel | null;
  /** 拿着画笔时画笔经过（或指着）的地块，用画笔的颜色预览；use 为 null 是清除。 */
  readonly brush: { readonly use: LandUse | null; readonly parcels: readonly Parcel[] } | null;
  /** 一个屏幕像素对应的地面距离（米）：线宽按像素定，远看近看一样粗。 */
  readonly pixel: number;
}

export interface DoorMark {
  readonly point: Vec2;
  readonly kind: 'vehicle' | 'pedestrian';
  /** 满足离路口的距离要求。 */
  readonly ok: boolean;
  readonly active: boolean;
}

const DOOR_VEHICLE = 0xffffff;
const DOOR_PEDESTRIAN = 0x3cb371;
const DOOR_WARN = 0xff8c00;

function doorColor(d: DoorMark): number {
  if (!d.ok) return DOOR_WARN;
  return d.kind === 'vehicle' ? DOOR_VEHICLE : DOOR_PEDESTRIAN;
}

/** 一组贴地的三角形，按颜色分网格。 */
class GroundShapes {
  private readonly pos: number[] = [];
  private readonly v = new Vector3();

  constructor(
    private readonly ground: Ground,
    private readonly lift: number,
  ) {}

  private push(p: Vec2): void {
    toThreeComponents(p.x, p.y, this.ground.heightAt(p.x, p.y) + this.lift, this.v);
    this.pos.push(this.v.x, this.v.y, this.v.z);
  }

  /** 折线（closed 时首尾相连），宽 width。 */
  line(points: readonly Vec2[], width: number, closed: boolean): void {
    const n = points.length;
    for (let i = 0; i < (closed ? n : n - 1); i++) this.bar(points[i]!, points[(i + 1) % n]!, width);
  }

  bar(a: Vec2, b: Vec2, width: number): void {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-9) return;
    const nx = (-(b.y - a.y) / len) * (width / 2);
    const ny = ((b.x - a.x) / len) * (width / 2);
    const k = Math.max(1, Math.ceil(len / STEP));
    for (let i = 0; i < k; i++) {
      const p = { x: a.x + ((b.x - a.x) * i) / k, y: a.y + ((b.y - a.y) * i) / k };
      const q = { x: a.x + ((b.x - a.x) * (i + 1)) / k, y: a.y + ((b.y - a.y) * (i + 1)) / k };
      const p1 = { x: p.x + nx, y: p.y + ny };
      const p2 = { x: p.x - nx, y: p.y - ny };
      const q1 = { x: q.x + nx, y: q.y + ny };
      const q2 = { x: q.x - nx, y: q.y - ny };
      this.tri(p1, p2, q2);
      this.tri(p1, q2, q1);
    }
  }

  /** 多边形填色（耳切三角化；不扣洞）。 */
  fill(polygon: readonly Vec2[]): void {
    for (const t of triangulate(polygon)) this.tri(t[0]!, t[1]!, t[2]!);
  }

  disc(c: Vec2, r: number): void {
    const n = 16;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2;
      const a1 = ((i + 1) / n) * Math.PI * 2;
      this.tri(c, { x: c.x + Math.cos(a0) * r, y: c.y + Math.sin(a0) * r }, { x: c.x + Math.cos(a1) * r, y: c.y + Math.sin(a1) * r });
    }
  }

  private tri(a: Vec2, b: Vec2, c: Vec2): void {
    this.push(a);
    this.push(b);
    this.push(c);
  }

  build(): BufferGeometry | null {
    if (this.pos.length === 0) return null;
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.computeBoundingSphere();
    return g;
  }
}

export class ParcelOverlay {
  private readonly meshes: Mesh[] = [];
  private readonly materials = new Map<string, MeshBasicMaterial>();

  constructor(private readonly parent: Group) {}

  show(view: ParcelView, ground: Ground): void {
    this.clear();
    const byUse = new Map<LandUse, GroundShapes>();
    const brushed = new Set(view.brush?.parcels);
    for (const { parcel, use } of view.planned) {
      if (brushed.has(parcel)) continue;
      let g = byUse.get(use);
      if (!g) byUse.set(use, (g = new GroundShapes(ground, LIFT)));
      g.fill(parcel.polygon);
    }
    for (const [use, g] of byUse) this.add(g, LAND_USE_COLORS[use], 0.65, 1);
    if (view.brush) {
      const g = new GroundShapes(ground, LIFT);
      for (const p of view.brush.parcels) g.fill(p.polygon);
      this.add(g, view.brush.use ? LAND_USE_COLORS[view.brush.use] : ERASE_FILL, 0.8, 1);
    }
    const hov = new GroundShapes(ground, LIFT + 0.01);
    if (view.hovered && view.hovered !== view.selected && !view.brush) hov.fill(view.hovered.polygon);
    this.add(hov, HOVER_FILL, 0.18, 2);
    // 选中的地块描蓝边，不盖住性质的颜色
    const sel = new GroundShapes(ground, LIFT + 0.03);
    if (view.selected) for (const ring of [view.selected.polygon, ...view.selected.holes]) sel.line(ring, 5 * view.pixel, true);
    this.add(sel, SELECTED, 0.95, 4);
    const cuts = new GroundShapes(ground, LIFT + 0.02);
    for (const [a, b] of view.cuts) cuts.bar(a, b, 2.5 * view.pixel);
    this.add(cuts, CUT_LINE, 0.9, 3);
    const red = new GroundShapes(ground, LIFT + 0.02);
    for (const b of view.blocks) for (const ring of [b.polygon, ...b.holes]) red.line(ring, 2.5 * view.pixel, true);
    this.add(red, RED_LINE, 0.9, 3);
  }

  /** 正在画的切分线：已放的点、到光标的一段，和吸附点。ok 为假时画成红色。 */
  showDraft(points: readonly Vec2[], snap: Vec2 | null, ok: boolean, ground: Ground, pixel: number): void {
    const g = new GroundShapes(ground, LIFT + 0.03);
    if (points.length >= 2) g.line(points, 3 * pixel, false);
    for (const p of points) g.disc(p, 4 * pixel);
    if (snap) g.disc(snap, 6 * pixel);
    this.add(g, ok ? DRAFT_LINE : RED_LINE, 0.95, 4);
  }

  /** 区划工具里地块的门：车行门白点、人行门绿点，离路口不够远的车行门橙点；active 的（指着或正在拖的）画大一圈。 */
  showDoors(doors: readonly DoorMark[], ground: Ground, pixel: number): void {
    for (const color of [DOOR_VEHICLE, DOOR_PEDESTRIAN, DOOR_WARN]) {
      const g = new GroundShapes(ground, LIFT + 0.04);
      for (const d of doors) if (doorColor(d) === color) g.disc(d.point, (d.active ? 9 : 6) * pixel);
      this.add(g, color, 0.95, 5);
    }
  }

  clear(): void {
    for (const m of this.meshes) {
      m.removeFromParent();
      m.geometry.dispose();
    }
    this.meshes.length = 0;
  }

  dispose(): void {
    this.clear();
    for (const m of this.materials.values()) m.dispose();
    this.materials.clear();
  }

  private add(shapes: GroundShapes, color: number, opacity: number, order: number): void {
    const g = shapes.build();
    if (!g) return;
    const key = `${color}:${opacity}`;
    let m = this.materials.get(key);
    if (!m) {
      m = overlayMaterial(color, opacity);
      this.materials.set(key, m);
    }
    const mesh = new Mesh(g, m);
    mesh.renderOrder = 5 + order;
    this.parent.add(mesh);
    this.meshes.push(mesh);
  }
}
