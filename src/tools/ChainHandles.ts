import { CircleGeometry, ConeGeometry, CylinderGeometry, type Group, Mesh, MeshBasicMaterial, RingGeometry } from 'three';
import type { Vec2 } from '../core/math/types';
import { layFlat, toThree } from '../render/coords';

// 路链的手柄，都能拖，按"能拖的是方形"画：节点（白色方框）、弯点（实心方块）、
// 交点（菱形，圆弧两端切线的交点）、变速车道自由端（粉色方框）、选中节点的高度把手（节点旁竖立的上下双箭头）。
// 只负责画，拾取在 RoadEditor 里按地面距离判断。

export type HandleKind = 'node' | 'via' | 'vertex' | 'lane' | 'height';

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
export const HEIGHT_HANDLE_TOP = 12;
export const HEIGHT_HANDLE_PICK_RADIUS = 4;
/** 高度把手箭头的最小屏幕宽度（像素）：太小抓不到，抓空还会取消选中。箭头的世界宽度（米）是下面这个值乘以米/像素。 */
export const HEIGHT_HANDLE_MIN_PX = 24;
/** 箭头底面直径（米）：放大系数 1 时。 */
export const HEIGHT_HANDLE_ARROW_WIDTH = 3.2;

/** 高度把手的宽度放大系数：屏幕上箭头至少 HEIGHT_HANDLE_MIN_PX 像素宽，近处看不小于 1。 */
export function heightHandleScale(metersPerPx: number): number {
  // 上限：光标在视线接近地平线处量到很大的米/像素时，箭头不至于大到遮住整条路
  return Math.min(6, Math.max(1, (HEIGHT_HANDLE_MIN_PX * metersPerPx) / HEIGHT_HANDLE_ARROW_WIDTH));
}

const COLORS = { node: 0xffffff, via: 0xf0a830, vertex: 0x7ad7c8, lane: 0xff7ab8, height: 0xffffff, active: 0x3ccf6e } as const;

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
  set(parent: Group, handles: readonly Handle[], heightScale = 1): void {
    this.clear();
    for (const h of handles) {
      if (h.kind === 'height') {
        this.addHeight(parent, h, heightScale);
        continue;
      }
      // 四段的圆（环）起角 45° 是正方形，起角 90° 是菱形；radius 是半对角线
      const radius = 3.6;
      const geometry = layFlat(
        h.kind === 'via'
          ? new CircleGeometry(radius * 0.85, 4, Math.PI / 4)
          : h.kind === 'vertex'
            ? new RingGeometry(radius * 0.45, radius * 1.05, 4, 1, Math.PI / 2)
            : new RingGeometry(radius * 0.55, radius, 4, 1, Math.PI / 4),
      );
      const mesh = new Mesh(geometry, this.material(h.active ? 'active' : h.kind));
      mesh.position.copy(toThree({ x: h.position.x, y: h.position.y, z: h.elevation + 0.3 }));
      mesh.renderOrder = 12;
      parent.add(mesh);
      this.meshes.push(mesh);
    }
  }

  /** 竖杆加上下两个箭头，三维里竖直立着（Three.js 的 y 轴向上，几何体默认就是竖的）。 */
  private addHeight(parent: Group, h: Handle, scale: number): void {
    const material = this.material(h.active ? 'active' : 'height');
    const length = HEIGHT_HANDLE_TOP - HEIGHT_HANDLE_BOTTOM;
    const tip = 2.6;
    const parts: [Mesh['geometry'], number, boolean][] = [
      [new CylinderGeometry(0.6 * scale, 0.6 * scale, length - 2 * tip, 8), HEIGHT_HANDLE_BOTTOM + length / 2, false],
      [new ConeGeometry((HEIGHT_HANDLE_ARROW_WIDTH / 2) * scale, tip, 12), HEIGHT_HANDLE_TOP - tip / 2, false],
      [new ConeGeometry((HEIGHT_HANDLE_ARROW_WIDTH / 2) * scale, tip, 12), HEIGHT_HANDLE_BOTTOM + tip / 2, true],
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
