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

// 车道转向的画面（docs/modules/traffic-edit.md"车道转向"）：选中路口每条驶入车道停止线前的转向箭头，和悬停车道的连接曲线，放在工具覆盖层里。

/** 转向的颜色：直行白、左转橙、右转青、掉头紫。 */
export const TURN_COLORS: Readonly<Record<TurnType, number>> = {
  straight: 0xffffff,
  left: 0xff9f1c,
  right: 0x2ad4e0,
  uturn: 0xb36bff,
};

const CURVE_WIDTH_ACTIVE = 0.55;
/** 抬高到人行道（0.15 m）以上，免得转角处被人行道挡住。 */
const LIFT = 0.25;

export interface LaneLinkCurve {
  readonly points: readonly Vec3[];
  readonly turn: TurnType;
}

/** 一条驶入车道的转向箭头：停止线处的端点、行驶方向、现在放行的转向。 */
export interface LaneArrow {
  readonly point: Vec3;
  readonly dir: Vec2;
  readonly turns: readonly TurnType[];
  /** 光标在这条车道的箭头上。 */
  readonly hover: boolean;
}

export interface LaneLinkScene {
  /** 悬停车道的连接曲线。 */
  readonly curves: readonly LaneLinkCurve[];
  readonly arrows: readonly LaneArrow[];
}

/** 箭头中心离停止线的距离（米）和箭头底板的长宽。 */
export const ARROW_BACK = 6;
export const ARROW_PLATE = { length: 7.5, width: 3 };

/** 箭头中心（点击判定用）。 */
export function arrowCenter(a: Pick<LaneArrow, 'point' | 'dir'>): Vec2 {
  return { x: a.point.x - a.dir.x * ARROW_BACK, y: a.point.y - a.dir.y * ARROW_BACK };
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
    plate: overlayMaterial(0x1b2733, 0.6),
    plateHover: overlayMaterial(0x3d8bf0, 0.75),
    arrow: overlayMaterial(0xffffff, 1),
    arrowHover: overlayMaterial(0xffd23f, 1),
  };

  constructor(private readonly parent: Group) {}

  show(s: LaneLinkScene): void {
    this.clear();
    if (s.curves.length > 0) {
      const geom = ribbonGeometry(s.curves, CURVE_WIDTH_ACTIVE);
      this.geometries.push(geom);
      this.add(geom, this.materials.curve, 7);
    }
    for (const hover of [false, true]) {
      const arrows = s.arrows.filter((a) => a.hover === hover);
      if (arrows.length === 0) continue;
      const z = Math.max(...arrows.map((a) => a.point.z)) + LIFT;
      const plate = new FlatShapes(z + 0.01);
      const glyph = new FlatShapes(z + 0.03);
      for (const a of arrows) {
        const c = arrowCenter(a);
        const f = a.dir;
        const l = { x: -f.y, y: f.x };
        const at = (x: number, y: number): Vec2 => ({ x: c.x + l.x * x + f.x * y, y: c.y + l.y * x + f.y * y });
        const h = ARROW_PLATE.length / 2;
        const w = ARROW_PLATE.width / 2;
        plate.polygon([at(-w, -h), at(w, -h), at(w, h), at(-w, h)]);
        for (const t of a.turns) addGlyph(glyph, t, at);
      }
      const gp = plate.build();
      const gg = glyph.build();
      this.geometries.push(gp, gg);
      this.add(gp, hover ? this.materials.plateHover : this.materials.plate, 8);
      this.add(gg, hover ? this.materials.arrowHover : this.materials.arrow, 9);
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
    const mesh = new Mesh(geom, material);
    mesh.renderOrder = order;
    this.parent.add(mesh);
    this.meshes.push(mesh);
  }
}

const STEM = 0.5;
const HEAD_LEN = 1.2;
const HEAD_WIDTH = 1.8;

/** 一个转向的箭头图形；at 把箭头坐标系（x 向左、y 向前，原点在中心）换成游戏坐标。 */
function addGlyph(g: FlatShapes, turn: TurnType, at: (x: number, y: number) => Vec2): void {
  const dirOf = (a: Vec2, b: Vec2): Vec2 => {
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  };
  const arrow = (from: Vec2, to: Vec2): void => {
    g.bar(from, to, STEM);
    g.head({ x: to.x, y: to.y }, dirOf(from, to), HEAD_LEN, HEAD_WIDTH);
  };
  if (turn === 'straight') arrow(at(0, -2.8), at(0, 2.8));
  else if (turn === 'left' || turn === 'right') {
    const s = turn === 'left' ? 1 : -1;
    g.bar(at(0, -2.8), at(0, 0.4), STEM);
    arrow(at(0, 0.4), at(s * 1.9, 2.3));
  } else {
    // 掉头：向前、向左横过去、再折回
    g.bar(at(0, -2.8), at(0, 2.2), STEM);
    g.bar(at(0.25, 2.2), at(1.7, 2.2), STEM);
    arrow(at(1.45, 2.2), at(1.45, -0.6));
  }
}

/** 每条曲线挤出成平放的带子（顶点颜色按转向），合成一个几何。 */
export function ribbonGeometry(curves: readonly Pick<LaneLinkCurve, 'points' | 'turn'>[], width: number): BufferGeometry {
  return coloredRibbonGeometry(
    curves.map((c) => ({ points: c.points, color: TURN_COLORS[c.turn] })),
    width,
  );
}

/** 每条曲线挤出成平放的带子，顶点颜色取曲线自己的颜色（十六进制 sRGB），合成一个几何。 */
export function coloredRibbonGeometry(curves: readonly { readonly points: readonly Vec3[]; readonly color: number }[], width: number): BufferGeometry {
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
      const h = width / 2;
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
