import { BufferAttribute, BufferGeometry, Color, DoubleSide, type Group, Mesh, MeshBasicMaterial, ShapeUtils, Vector2, Vector3 } from 'three';
import type { GeometryCache } from '../../core/geometry/GeometryCache';
import { type EffectiveControl, isIntersection } from '../../core/geometry/types';
import { toThreeComponents } from '../coords';
import { displayedControl } from './displayControl';

// 信号模式下按控制方式给路口着色（docs/modules/junction-signs.md"信号模式的路口着色"）：全部路口的车行道多边形合并成一个网格，顶点颜色区分。

export type ControlCategory = 'signal' | 'signs' | 'none';

/** 每种控制方式的颜色：玩家设过的深、自动的浅。界面的图例用同一张表。 */
export const CONTROL_COLORS: Readonly<Record<ControlCategory, { readonly set: number; readonly auto: number }>> = {
  signal: { set: 0xe8622a, auto: 0xf5b07a },
  signs: { set: 0x2f7fe0, auto: 0x8fbcf2 },
  none: { set: 0x5d6670, auto: 0xc9cfd6 },
};

export function controlCategory(c: EffectiveControl): ControlCategory {
  if (c.kind === 'signal') return 'signal';
  return c.signs.length > 0 ? 'signs' : 'none';
}

/** 比标线（2 cm）略高，盖住路口里的标线。 */
const LIFT = 0.04;
const OPACITY = 0.5;

export class JunctionControlOverlay {
  private readonly material = new MeshBasicMaterial({
    vertexColors: true,
    side: DoubleSide,
    transparent: true,
    opacity: OPACITY,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -6,
  });
  private mesh: Mesh | null = null;

  constructor(private readonly parent: Group) {}

  /** 整体重建；路网每变一次调一次。 */
  update(geometry: GeometryCache, autoSignals: boolean): void {
    this.clear();
    const pos: number[] = [];
    const col: number[] = [];
    const color = new Color();
    const out = new Vector3();
    for (const id of geometry.nodeIds()) {
      const j = geometry.getJunction(id);
      if (!j || j.polygon.length < 3 || !isIntersection(j)) continue;
      const c = displayedControl(j, autoSignals);
      if (!c) continue;
      const shade = CONTROL_COLORS[controlCategory(c)];
      color.setHex(c.auto ? shade.auto : shade.set);
      const contour = j.polygon.map((p) => new Vector2(p.x, p.y));
      for (const tri of ShapeUtils.triangulateShape(contour, [])) {
        for (const k of tri) {
          const p = j.polygon[k]!;
          toThreeComponents(p.x, p.y, p.z + LIFT, out);
          pos.push(out.x, out.y, out.z);
          col.push(color.r, color.g, color.b);
        }
      }
    }
    if (pos.length === 0) return;
    const geom = new BufferGeometry();
    geom.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    geom.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
    geom.computeBoundingSphere();
    this.mesh = new Mesh(geom, this.material);
    this.mesh.renderOrder = 4;
    this.parent.add(this.mesh);
  }

  clear(): void {
    if (!this.mesh) return;
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh = null;
  }

  dispose(): void {
    this.clear();
    this.material.dispose();
  }
}
