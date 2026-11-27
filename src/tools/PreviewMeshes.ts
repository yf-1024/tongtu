import { type BufferGeometry, type Group, Mesh, type Material } from 'three';

/** 一组共用材质的预览网格（双幅路的两幅、匝道连同改动的主线和三角区）：每次整组替换。 */
export class PreviewMeshes {
  private readonly meshes: Mesh[] = [];
  /** sync 时每个网格对应的对象，与 meshes 一一对应；set 放进来的网格没有。 */
  private keys: (object | null)[] = [];

  constructor(
    private readonly material: Material,
    private readonly renderOrder = 5,
  ) {}

  get count(): number {
    return this.meshes.length;
  }

  /** 换成这些几何（取得所有权，负责 dispose）；parent 为 null 时只释放。 */
  set(parent: Group | null, geoms: readonly BufferGeometry[]): void {
    this.clear();
    if (!parent) {
      for (const g of geoms) g.dispose();
      return;
    }
    for (const g of geoms) this.add(parent, g, null);
  }

  /** 按对象更新：上次已有同一对象的网格原样保留，新对象用 build 建网格，不再出现的释放。逐步生成的预览每步只多几块时用。 */
  sync<K extends object>(parent: Group | null, items: readonly K[], build: (item: K) => BufferGeometry): void {
    if (!parent) {
      this.clear();
      return;
    }
    const old = new Map<object, Mesh>();
    this.meshes.forEach((m, i) => {
      const k = this.keys[i];
      if (k) old.set(k, m);
      else {
        m.removeFromParent();
        m.geometry.dispose();
      }
    });
    this.meshes.length = 0;
    this.keys = [];
    for (const item of items) {
      const m = old.get(item);
      if (m) {
        old.delete(item);
        this.meshes.push(m);
        this.keys.push(item);
      } else this.add(parent, build(item), item);
    }
    for (const m of old.values()) {
      m.removeFromParent();
      m.geometry.dispose();
    }
  }

  private add(parent: Group, g: BufferGeometry, key: object | null): void {
    const m = new Mesh(g, this.material);
    m.renderOrder = this.renderOrder;
    parent.add(m);
    this.meshes.push(m);
    this.keys.push(key);
  }

  clear(): void {
    for (const m of this.meshes) {
      m.removeFromParent();
      m.geometry.dispose();
    }
    this.meshes.length = 0;
    this.keys = [];
  }
}
