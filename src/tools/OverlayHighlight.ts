import { type BufferGeometry, type Group, Mesh, MeshBasicMaterial } from 'three';

/** 覆盖层里的一块半透明高亮（悬停、选中的路段或路口）。同一时刻最多一块，换对象时释放旧几何。 */
export class OverlayHighlight {
  private mesh: Mesh | null = null;
  private key: string | null = null;
  private readonly material: MeshBasicMaterial;

  constructor(color: number, opacity: number) {
    this.material = new MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -8,
    });
  }

  /** key 相同且 force 为假时不重建；make 返回 null 表示不显示。 */
  set(parent: Group | null, key: string | null, make: () => BufferGeometry | null, force = false): void {
    if (key === this.key && !force) return;
    this.clear();
    if (key === null || !parent) return;
    const geom = make();
    if (!geom) return;
    this.mesh = new Mesh(geom, this.material);
    this.mesh.renderOrder = 5;
    parent.add(this.mesh);
    this.key = key;
  }

  clear(): void {
    if (this.mesh) {
      this.mesh.removeFromParent();
      this.mesh.geometry.dispose();
      this.mesh = null;
    }
    this.key = null;
  }

  dispose(): void {
    this.clear();
    this.material.dispose();
  }
}
