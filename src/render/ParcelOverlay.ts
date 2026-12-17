import { BufferAttribute, BufferGeometry, type Group, Mesh, type MeshBasicMaterial, Vector3 } from 'three';
import type { Block } from '../core/blocks/types';
import type { Ground } from '../core/ground';
import { triangulate } from '../core/math/polygon';
import type { Vec2 } from '../core/math/types';
import type { Parcel } from '../core/parcels/types';
import { toThreeComponents } from './coords';
import { overlayMaterial } from './LaneLinkOverlay';

// 区划工具的地图图层：街坊红线、地块边界、选中和指向的地块、正在画的切分线。贴着地面画（每个顶点各取地面高度）。

const LIFT = 0.25;
/** 长边按这个间距加点，起伏地形上不钻进地面（米）。 */
const STEP = 8;

const RED_LINE = 0xe5484d;
const CUT_LINE = 0xffffff;
const DRAFT_LINE = 0xffb224;
const SELECTED_FILL = 0x3b82f6;
const PLANNED_FILL = 0xf5d90a;
const HOVER_FILL = 0xffffff;

export interface ParcelView {
  readonly blocks: readonly Block[];
  readonly cuts: readonly (readonly [Vec2, Vec2])[];
  /** 有标记点的地块，淡淡填色。 */
  readonly planned: readonly Parcel[];
  readonly selected: Parcel | null;
  readonly hovered: Parcel | null;
  /** 一个屏幕像素对应的地面距离（米）：线宽按像素定，远看近看一样粗。 */
  readonly pixel: number;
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
    const fills = new GroundShapes(ground, LIFT);
    for (const p of view.planned) fills.fill(p.polygon);
    this.add(fills, PLANNED_FILL, 0.3, 1);
    const sel = new GroundShapes(ground, LIFT + 0.01);
    if (view.selected) sel.fill(view.selected.polygon);
    this.add(sel, SELECTED_FILL, 0.35, 2);
    const hov = new GroundShapes(ground, LIFT + 0.01);
    if (view.hovered && view.hovered !== view.selected) hov.fill(view.hovered.polygon);
    this.add(hov, HOVER_FILL, 0.18, 2);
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
