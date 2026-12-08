import { type BufferAttribute, Color, type Group, Mesh } from 'three';
import type { Vec3 } from '../core/math/types';
import { coloredRibbonGeometry, overlayMaterial } from './LaneLinkOverlay';

// 分析图层（拥堵、流量，docs/modules/render.md）：每条车道一条平放在路面上的带子，宽度由调用方按着色单位给出。
// 换图或切换着色单位时整体重建几何；数据刷新只改顶点颜色，不重建。

/** 刚建好、数据还没回来时的颜色。 */
const PENDING_COLOR = 0x9a9a9a;

export class TrafficLayerOverlay {
  private mesh: Mesh | null = null;
  /** 第 i 条带子的顶点是 vertexStart[i] … vertexStart[i+1]-1。 */
  private vertexStart = new Uint32Array(1);
  private readonly material = overlayMaterial(0xffffff, 0.9, true);
  private readonly color = new Color();

  constructor(private readonly parent: Group) {}

  /** 按车道的折线和宽度建带子，先画成灰色；每条折线至少两个点。高程不低于 groundHeight：隧道里的车道也画在地面上。 */
  show(curves: readonly { readonly points: readonly Vec3[]; readonly width: number }[], groundHeight: (x: number, y: number) => number): void {
    this.clear();
    const geometry = coloredRibbonGeometry(
      curves.map((c) => ({
        points: c.points.map((p) => ({ x: p.x, y: p.y, z: Math.max(p.z, groundHeight(p.x, p.y)) })),
        color: PENDING_COLOR,
        width: c.width,
      })),
    );
    // coloredRibbonGeometry 每个点出两个顶点
    this.vertexStart = new Uint32Array(curves.length + 1);
    curves.forEach((c, i) => (this.vertexStart[i + 1] = this.vertexStart[i]! + c.points.length * 2));
    const mesh = new Mesh(geometry, this.material);
    mesh.renderOrder = 7;
    this.parent.add(mesh);
    this.mesh = mesh;
  }

  /** 每条带子的颜色（十六进制 sRGB），长度等于 show 时的折线数。 */
  setColors(colors: Uint32Array): void {
    if (!this.mesh) return;
    const attr = this.mesh.geometry.getAttribute('color') as BufferAttribute;
    const arr = attr.array as Float32Array;
    for (let i = 0; i < colors.length; i++) {
      // Color 会把十六进制的 sRGB 值换成顶点颜色要求的线性值
      this.color.setHex(colors[i]!);
      for (let v = this.vertexStart[i]!; v < this.vertexStart[i + 1]!; v++) {
        arr[v * 3] = this.color.r;
        arr[v * 3 + 1] = this.color.g;
        arr[v * 3 + 2] = this.color.b;
      }
    }
    attr.needsUpdate = true;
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
