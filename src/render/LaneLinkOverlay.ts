import {
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Color,
  DoubleSide,
  type Group,
  Mesh,
  MeshBasicMaterial,
  RingGeometry,
  Vector3,
} from 'three';
import type { TurnType } from '../core/geometry/types';
import type { Vec3 } from '../core/math/types';
import { layFlat, toThreeComponents } from './coords';

// 车道连接器的画面（docs/modules/traffic-edit.md"车道功能页"）：选中路口的连接曲线和车道端点圆点，放在工具覆盖层里。

/** 转向的颜色：直行白、左转橙、右转青、掉头紫。 */
export const TURN_COLORS: Readonly<Record<TurnType, number>> = {
  straight: 0xffffff,
  left: 0xff9f1c,
  right: 0x2ad4e0,
  uturn: 0xb36bff,
};

const CURVE_WIDTH = 0.35;
const CURVE_WIDTH_ACTIVE = 0.55;
/** 抬高到人行道（0.15 m）以上，免得转角处被人行道挡住。 */
const LIFT = 0.25;
const DOT_RADIUS = 0.9;
const IN_COLOR = 0x3d8bf0;
const OUT_COLOR = 0x2ecc71;

export interface LaneLinkCurve {
  readonly points: readonly Vec3[];
  readonly turn: TurnType;
  /** 选中了别的驶入车道时，这条连接淡显。 */
  readonly faded: boolean;
}

export interface LaneLinkDot {
  readonly point: Vec3;
  /** 驶入车道：选中；驶出车道：与选中的驶入车道相连。 */
  readonly marked: boolean;
}

export interface LaneLinkScene {
  readonly curves: readonly LaneLinkCurve[];
  readonly inbound: readonly LaneLinkDot[];
  readonly outbound: readonly LaneLinkDot[];
  /** 选中了驶入车道时，没被标记的圆点淡显。 */
  readonly laneSelected: boolean;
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
  private readonly curveGeometries: BufferGeometry[] = [];
  private readonly dotGeometry = layFlat(new CircleGeometry(DOT_RADIUS, 24));
  private readonly ringGeometry = layFlat(new RingGeometry(DOT_RADIUS * 1.15, DOT_RADIUS * 1.55, 24));
  private readonly materials = {
    curve: overlayMaterial(0xffffff, 0.95, true),
    curveFaded: overlayMaterial(0xffffff, 0.18, true),
    in: overlayMaterial(IN_COLOR, 1),
    inFaded: overlayMaterial(IN_COLOR, 0.45),
    out: overlayMaterial(OUT_COLOR, 1),
    outFaded: overlayMaterial(OUT_COLOR, 0.45),
    ring: overlayMaterial(0xffffff, 1),
  };

  constructor(private readonly parent: Group) {}

  show(s: LaneLinkScene): void {
    this.clear();
    const normal = s.curves.filter((c) => !c.faded);
    const faded = s.curves.filter((c) => c.faded);
    this.addCurves(faded, CURVE_WIDTH, this.materials.curveFaded, 6);
    this.addCurves(normal, s.laneSelected ? CURVE_WIDTH_ACTIVE : CURVE_WIDTH, this.materials.curve, 7);
    for (const d of s.inbound) {
      const dim = s.laneSelected && !d.marked;
      this.addDot(d.point, dim ? this.materials.inFaded : this.materials.in, d.marked && s.laneSelected);
    }
    for (const d of s.outbound) {
      const dim = s.laneSelected && !d.marked;
      this.addDot(d.point, dim ? this.materials.outFaded : this.materials.out, false);
    }
  }

  clear(): void {
    for (const m of this.meshes) m.removeFromParent();
    this.meshes.length = 0;
    for (const g of this.curveGeometries) g.dispose();
    this.curveGeometries.length = 0;
  }

  dispose(): void {
    this.clear();
    this.dotGeometry.dispose();
    this.ringGeometry.dispose();
    for (const m of Object.values(this.materials)) m.dispose();
  }

  private addDot(p: Vec3, material: MeshBasicMaterial, ring: boolean): void {
    const dot = new Mesh(this.dotGeometry, material);
    toThreeComponents(p.x, p.y, p.z + LIFT + 0.02, dot.position);
    dot.renderOrder = 8;
    this.add(dot);
    if (ring) {
      const r = new Mesh(this.ringGeometry, this.materials.ring);
      r.position.copy(dot.position);
      r.renderOrder = 8;
      this.add(r);
    }
  }

  private addCurves(curves: readonly LaneLinkCurve[], width: number, material: MeshBasicMaterial, order: number): void {
    if (curves.length === 0) return;
    const geom = ribbonGeometry(curves, width);
    this.curveGeometries.push(geom);
    const mesh = new Mesh(geom, material);
    mesh.renderOrder = order;
    this.add(mesh);
  }

  private add(m: Mesh): void {
    this.parent.add(m);
    this.meshes.push(m);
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
