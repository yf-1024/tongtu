import { type Group, Mesh } from 'three';
import type { Vec3 } from '../core/math/types';
import { coloredRibbonGeometry, overlayMaterial } from './LaneLinkOverlay';

// 调试叠加层：一组带颜色的曲线平放在路面上方（URL 参数 ?overlay=…，app 决定画什么）。

export interface DebugCurve {
  readonly points: readonly Vec3[];
  /** 十六进制 sRGB 颜色。 */
  readonly color: number;
}

const WIDTH = 0.3;

export class DebugCurveOverlay {
  private mesh: Mesh | null = null;
  private readonly material = overlayMaterial(0xffffff, 0.9, true);

  constructor(private readonly parent: Group) {}

  show(curves: readonly DebugCurve[]): void {
    this.clear();
    const mesh = new Mesh(coloredRibbonGeometry(curves.map((c) => ({ ...c, width: WIDTH }))), this.material);
    mesh.renderOrder = 7;
    this.parent.add(mesh);
    this.mesh = mesh;
  }

  dispose(): void {
    this.clear();
    this.material.dispose();
  }

  private clear(): void {
    if (!this.mesh) return;
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh = null;
  }
}
