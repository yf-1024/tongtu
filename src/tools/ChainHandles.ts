import { CircleGeometry, ConeGeometry, CylinderGeometry, type Group, Mesh, MeshBasicMaterial, RingGeometry } from 'three';
import type { Vec2 } from '../core/math/types';
import { layFlat, toThree } from '../render/coords';

// 路链的手柄：节点（圆环）、弯点（实心圆点）、可新增弯点的位置（小空心圆）、交点（菱形，圆弧两端切线的交点）、变速车道自由端（粉色方环）、
// 选中节点的高度把手（节点旁竖立的上下双箭头）。只负责画，拾取在 RoadEditor 里按地面距离判断。

export type HandleKind = 'node' | 'via' | 'add' | 'vertex' | 'lane' | 'height';

export interface Handle {
  readonly kind: HandleKind;
  readonly position: Vec2;
  /** 绝对高程（米），手柄画在这个高度上方一点。 */
  readonly elevation: number;
  /** 正被拖动或选中。 */
  readonly active: boolean;
}

/** 手柄的拾取半径（米）：地面距离小于它算点中。 */
export const HANDLE_PICK_RADIUS = 6;

/** 高度把手：竖立在 elevation 之上 HEIGHT_HANDLE_BOTTOM～HEIGHT_HANDLE_TOP 米处；拾取时在中间高度的水平面上量距离。 */
export const HEIGHT_HANDLE_BOTTOM = 1;
export const HEIGHT_HANDLE_TOP = 8;
export const HEIGHT_HANDLE_PICK_RADIUS = 3;

const COLORS = { node: 0xffffff, via: 0xf0a830, add: 0x9ad0ff, vertex: 0x7ad7c8, lane: 0xff7ab8, height: 0xffffff, active: 0x3ccf6e } as const;

export class ChainHandles {
  private readonly meshes: Mesh[] = [];
  private readonly materials = new Map<string, MeshBasicMaterial>();

  private material(key: keyof typeof COLORS): MeshBasicMaterial {
    let m = this.materials.get(key);
    if (!m) {
      m = new MeshBasicMaterial({ color: COLORS[key], depthTest: false, transparent: true });
      this.materials.set(key, m);
    }
    return m;
  }

  /** 整组替换。 */
  set(parent: Group, handles: readonly Handle[]): void {
    this.clear();
    for (const h of handles) {
      if (h.kind === 'height') {
        this.addHeight(parent, h);
        continue;
      }
      const radius = h.kind === 'add' ? 2.2 : 3.2;
      const geometry = layFlat(
        h.kind === 'via'
          ? new CircleGeometry(radius, 20)
          : h.kind === 'vertex'
            ? new RingGeometry(radius * 0.5, radius * 1.2, 4, 1, Math.PI / 2)
            : h.kind === 'lane'
              ? new RingGeometry(radius * 0.5, radius * 1.2, 4, 1, Math.PI / 4)
              : new RingGeometry(radius * 0.6, radius, 24),
      );
      const mesh = new Mesh(geometry, this.material(h.active ? 'active' : h.kind));
      mesh.position.copy(toThree({ x: h.position.x, y: h.position.y, z: h.elevation + 0.3 }));
      mesh.renderOrder = 12;
      parent.add(mesh);
      this.meshes.push(mesh);
    }
  }

  /** 竖杆加上下两个箭头，三维里竖直立着（Three.js 的 y 轴向上，几何体默认就是竖的）。 */
  private addHeight(parent: Group, h: Handle): void {
    const material = this.material(h.active ? 'active' : 'height');
    const length = HEIGHT_HANDLE_TOP - HEIGHT_HANDLE_BOTTOM;
    const tip = 1.8;
    const parts: [Mesh['geometry'], number, boolean][] = [
      [new CylinderGeometry(0.35, 0.35, length - 2 * tip, 8), HEIGHT_HANDLE_BOTTOM + length / 2, false],
      [new ConeGeometry(1.1, tip, 12), HEIGHT_HANDLE_TOP - tip / 2, false],
      [new ConeGeometry(1.1, tip, 12), HEIGHT_HANDLE_BOTTOM + tip / 2, true],
    ];
    for (const [geometry, z, down] of parts) {
      const mesh = new Mesh(geometry, material);
      mesh.position.copy(toThree({ x: h.position.x, y: h.position.y, z: h.elevation + z }));
      if (down) mesh.rotation.x = Math.PI;
      mesh.renderOrder = 12;
      parent.add(mesh);
      this.meshes.push(mesh);
    }
  }

  clear(): void {
    for (const m of this.meshes) {
      m.removeFromParent();
      m.geometry.dispose();
    }
    this.meshes.length = 0;
  }
}
