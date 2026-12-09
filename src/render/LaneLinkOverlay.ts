import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  type Group,
  Mesh,
  MeshBasicMaterial,
  Vector3,
} from 'three';
import type { TurnType } from '../core/geometry/types';
import type { Vec2, Vec3 } from '../core/math/types';
import { toThreeComponents } from './coords';
import { FlatShapes } from './FlatShapes';

// 车道连接的画面（docs/modules/junction-detail.md"车道连接"）：选中路口的连线（按转向着色）、进口和出口车道的连接点，
// 放在工具覆盖层里。信号编辑器也用它画相位放行的流向。

/** 转向的颜色：直行白、左转橙、右转青、掉头紫。 */
export const TURN_COLORS: Readonly<Record<TurnType, number>> = {
  straight: 0xffffff,
  left: 0xff9f1c,
  right: 0x2ad4e0,
  uturn: 0xb36bff,
};

const CURVE_WIDTH = 0.55;
const CURVE_WIDTH_HOVER = 0.9;
/** 抬高到人行道（0.15 m）以上，免得转角处被人行道挡住。 */
const LIFT = 0.25;
/** 连接点方块的半边长（米）。 */
export const LINK_DOT_HALF = 0.8;
const HOVER = 0xffd23f;
const AVAILABLE = 0x3ccf6e;
const DEAD = 0xff3b30;

export interface LaneLinkCurve {
  readonly points: readonly Vec3[];
  readonly turn: TurnType;
  /** 'faded'：淡显（光标在别的车道上）；'hover'：光标在这条连线上（黄色加粗）。没有值时正常显示。 */
  readonly look?: 'faded' | 'hover';
}

/** 一个连接点：车道在停止线处（进口）或路口边上（出口）的端点。 */
export interface LaneLinkDot {
  readonly point: Vec3;
  readonly dir: Vec2;
  /**
   * 'hover'：光标在上面（黄色）；'picked'：选中的进口车道（黄色外圈）；
   * 'linked'：这条出口车道已经和选中的进口连着（实心）；'available'：选中进口后可接的出口（绿框）。
   * 'dead'：没有连线的车道（进口没有去向、出口没有车驶入），红色。
   * 不设是普通样式。
   */
  readonly look?: 'hover' | 'picked' | 'linked' | 'available' | 'dead';
}

export interface LaneLinkScene {
  readonly curves: readonly LaneLinkCurve[];
  /** 进口车道的连接点：能点，实心方块。 */
  readonly inbound?: readonly LaneLinkDot[];
  /** 出口车道的连接点：选中进口后点它连上，方框。 */
  readonly outbound?: readonly LaneLinkDot[];
  /** 光标所在连线上画的"×"（点了删除）。 */
  readonly cross?: Vec2 | null;
}

export function overlayMaterial(color: number, opacity: number, vertexColors = false): MeshBasicMaterial {
  return new MeshBasicMaterial({
    color,
    vertexColors,
    side: DoubleSide,
    transparent: true,
    opacity,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -16,
  });
}

export class LaneLinkOverlay {
  private readonly meshes: Mesh[] = [];
  private readonly geometries: BufferGeometry[] = [];
  private readonly materials = {
    curve: overlayMaterial(0xffffff, 0.95, true),
    faded: overlayMaterial(0xffffff, 0.25, true),
    dotIn: overlayMaterial(0x3d8bf0, 1),
    dotOut: overlayMaterial(0xffffff, 0.95),
    available: overlayMaterial(AVAILABLE, 1),
    dead: overlayMaterial(DEAD, 1),
    back: overlayMaterial(0x1b2733, 0.7),
    hover: overlayMaterial(HOVER, 1),
  };

  constructor(private readonly parent: Group) {}

  show(s: LaneLinkScene): void {
    this.clear();
    const looks: [LaneLinkCurve['look'], MeshBasicMaterial, number][] = [
      ['faded', this.materials.faded, CURVE_WIDTH],
      [undefined, this.materials.curve, CURVE_WIDTH],
    ];
    for (const [look, material, width] of looks) {
      const curves = s.curves.filter((c) => c.look === look);
      if (curves.length > 0) this.add(ribbonGeometry(curves, width), material, 7);
    }
    const hovered = s.curves.filter((c) => c.look === 'hover');
    if (hovered.length > 0) this.add(coloredRibbonGeometry(hovered.map((c) => ({ points: c.points, color: HOVER, width: CURVE_WIDTH_HOVER }))), this.materials.curve, 8);
    const dots = [...(s.inbound ?? []), ...(s.outbound ?? [])];
    if (dots.length === 0 && !s.cross) return;
    const z = Math.max(...dots.map((d) => d.point.z), ...s.curves.map((c) => c.points[0]?.z ?? -Infinity)) + LIFT;
    const back = new FlatShapes(z + 0.01);
    const dotIn = new FlatShapes(z + 0.02);
    const dotOut = new FlatShapes(z + 0.02);
    const available = new FlatShapes(z + 0.02);
    const hover = new FlatShapes(z + 0.03);
    const dead = new FlatShapes(z + 0.04);
    for (const d of s.inbound ?? []) {
      back.square(d.point, d.dir, LINK_DOT_HALF + 0.2);
      if (d.look === 'dead') {
        dead.square(d.point, d.dir, LINK_DOT_HALF);
        dead.squareFrame(d.point, d.dir, LINK_DOT_HALF + 0.5, 0.25);
      } else if (d.look === 'picked') {
        hover.squareFrame(d.point, d.dir, LINK_DOT_HALF + 0.25, 0.25);
        dotIn.square(d.point, d.dir, LINK_DOT_HALF);
      } else (d.look === 'hover' ? hover : dotIn).square(d.point, d.dir, LINK_DOT_HALF);
    }
    for (const d of s.outbound ?? []) {
      back.square(d.point, d.dir, LINK_DOT_HALF + 0.2);
      if (d.look === 'dead') dead.squareFrame(d.point, d.dir, LINK_DOT_HALF + 0.3, 0.45);
      else if (d.look === 'hover') hover.square(d.point, d.dir, LINK_DOT_HALF);
      else if (d.look === 'linked') dotOut.square(d.point, d.dir, LINK_DOT_HALF);
      else if (d.look === 'available') available.squareFrame(d.point, d.dir, LINK_DOT_HALF, 0.3);
      else dotOut.squareFrame(d.point, d.dir, LINK_DOT_HALF, 0.3);
    }
    if (s.cross) {
      back.disc(s.cross, 1.1);
      hover.cross(s.cross, 1.4, 0.3);
    }
    for (const [f, m, order] of [
      [back, this.materials.back, 9],
      [dotIn, this.materials.dotIn, 10],
      [dotOut, this.materials.dotOut, 10],
      [available, this.materials.available, 10],
      [hover, this.materials.hover, 11],
      [dead, this.materials.dead, 12],
    ] as const) {
      if (!f.empty) this.add(f.build(), m, order);
    }
  }

  clear(): void {
    for (const m of this.meshes) m.removeFromParent();
    this.meshes.length = 0;
    for (const g of this.geometries) g.dispose();
    this.geometries.length = 0;
  }

  dispose(): void {
    this.clear();
    for (const m of Object.values(this.materials)) m.dispose();
  }

  private add(geom: BufferGeometry, material: MeshBasicMaterial, order: number): void {
    this.geometries.push(geom);
    const mesh = new Mesh(geom, material);
    mesh.renderOrder = order;
    this.parent.add(mesh);
    this.meshes.push(mesh);
  }
}

/** 每条曲线挤出成平放的带子（顶点颜色按转向），合成一个几何。 */
export function ribbonGeometry(curves: readonly Pick<LaneLinkCurve, 'points' | 'turn'>[], width: number): BufferGeometry {
  return coloredRibbonGeometry(curves.map((c) => ({ points: c.points, color: TURN_COLORS[c.turn], width })));
}

/** 每条曲线按自己的宽度挤出成平放的带子（米），顶点颜色取曲线自己的颜色（十六进制 sRGB），合成一个几何。 */
export function coloredRibbonGeometry(
  curves: readonly { readonly points: readonly Vec3[]; readonly color: number; readonly width: number }[],
): BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const v = new Vector3();
  const color = new Color();
  for (const c of curves) {
    const pts = c.points;
    if (pts.length < 2) continue;
    // Color 会把十六进制的 sRGB 值换成顶点颜色要求的线性值
    color.setHex(c.color);
    const base = pos.length / 3;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)]!;
      const b = pts[Math.min(pts.length - 1, i + 1)]!;
      let tx = b.x - a.x;
      let ty = b.y - a.y;
      const len = Math.hypot(tx, ty) || 1;
      tx /= len;
      ty /= len;
      const p = pts[i]!;
      const h = c.width / 2;
      for (const side of [1, -1]) {
        toThreeComponents(p.x - ty * h * side, p.y + tx * h * side, p.z + LIFT, v);
        pos.push(v.x, v.y, v.z);
        col.push(color.r, color.g, color.b);
      }
      if (i > 0) {
        const k = base + i * 2;
        idx.push(k - 2, k - 1, k, k - 1, k + 1, k);
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}
