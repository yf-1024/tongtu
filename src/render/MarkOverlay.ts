import { type BufferGeometry, type Group, Mesh, MeshBasicMaterial } from 'three';
import type { Vec2 } from '../core/math/types';
import { FlatShapes } from './FlatShapes';
import { overlayMaterial } from './LaneLinkOverlay';

// 路口地图上的标记（人行横道、掉头、待转区的开关和把手，docs/modules/traffic-edit.md"路口地图标记"）：一组平放的色块，放在工具覆盖层里。

/** 一个色块：圆、圆环、虚线圆环、方块、"+"、"×"、多边形（凸）或带宽度的线段。 */
export type MarkShape =
  | { readonly type: 'disc'; readonly center: Vec2; readonly radius: number; readonly color: number; readonly opacity: number }
  | { readonly type: 'ring'; readonly center: Vec2; readonly radius: number; readonly color: number; readonly opacity: number }
  | { readonly type: 'dashedRing'; readonly center: Vec2; readonly radius: number; readonly color: number; readonly opacity: number }
  | { readonly type: 'square'; readonly center: Vec2; readonly dir: Vec2; readonly half: number; readonly color: number; readonly opacity: number }
  | { readonly type: 'plus'; readonly center: Vec2; readonly size: number; readonly color: number; readonly opacity: number }
  | { readonly type: 'cross'; readonly center: Vec2; readonly size: number; readonly color: number; readonly opacity: number }
  | { readonly type: 'polygon'; readonly points: readonly Vec2[]; readonly color: number; readonly opacity: number }
  | { readonly type: 'bar'; readonly from: Vec2; readonly to: Vec2; readonly width: number; readonly color: number; readonly opacity: number };

const LIFT = 0.3;

export class MarkOverlay {
  private readonly meshes: Mesh[] = [];
  private readonly materials = new Map<string, MeshBasicMaterial>();

  constructor(private readonly parent: Group) {}

  /** z 是路口的路面高程。按出现的先后叠放：后面的盖住前面的。 */
  show(shapes: readonly MarkShape[], z: number): void {
    this.clear();
    // 相邻的同色形状合成一个网格，保持叠放顺序
    let order = 10;
    let run: { key: string; color: number; opacity: number; flat: FlatShapes } | null = null;
    const flush = () => {
      if (!run) return;
      this.add(run.flat.build(), this.material(run.color, run.opacity), order++);
      run = null;
    };
    for (const s of shapes) {
      const key = `${s.color}:${s.opacity}`;
      if (!run || run.key !== key) {
        flush();
        run = { key, color: s.color, opacity: s.opacity, flat: new FlatShapes(z + LIFT + order * 0.002) };
      }
      const f = run.flat;
      if (s.type === 'disc') f.disc(s.center, s.radius);
      else if (s.type === 'ring') f.ring(s.center, s.radius, s.radius + 0.35);
      else if (s.type === 'dashedRing') f.dashedRing(s.center, s.radius - 0.3, s.radius);
      else if (s.type === 'square') f.square(s.center, s.dir, s.half);
      else if (s.type === 'plus') f.plus(s.center, s.size, s.size * 0.22);
      else if (s.type === 'cross') f.cross(s.center, s.size, s.size * 0.22);
      else if (s.type === 'polygon') f.polygon(s.points);
      else f.bar(s.from, s.to, s.width);
    }
    flush();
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

  private material(color: number, opacity: number): MeshBasicMaterial {
    const key = `${color}:${opacity}`;
    let m = this.materials.get(key);
    if (!m) {
      m = overlayMaterial(color, opacity);
      this.materials.set(key, m);
    }
    return m;
  }

  private add(geom: BufferGeometry, material: MeshBasicMaterial, order: number): void {
    const mesh = new Mesh(geom, material);
    mesh.renderOrder = order;
    this.parent.add(mesh);
    this.meshes.push(mesh);
  }
}
