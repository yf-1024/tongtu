import { BufferAttribute, BufferGeometry, CircleGeometry, Color, type Group, InstancedMesh, Matrix4, Mesh, type MeshBasicMaterial, Vector3 } from 'three';
import { WALK_CROSSWALK, type WalkGraph } from '../sim/graph/walkTypes';
import { overlayMaterial } from './LaneLinkOverlay';
import { layFlat, toThreeComponents } from './coords';

// 步行网络的调试叠加层（docs/modules/walk-network.md）：边按连通区域着色，最大的区域绿色，
// 其余区域换颜色，被快速路隔开、互相走不到的地方一眼可见；只连着一条边的顶点（走不通的尽头）画红点。
// 同一个类也画人行道服务水平（showLevels，docs/modules/walk-trips.md"通行能力"）：人行道、转角按一至四级着色，横道灰色。

/** 抬高到人行道（0.15 m）以上。 */
const LIFT = 0.3;
/** 整个城市一屏时也要看得出线，比人行道实际宽度画得宽。 */
const WIDTH = 2;
const CROSSWALK_WIDTH = 3;
const DOT_RADIUS = 3;
const MAIN_COLOR = 0x35d06b;
/** 其余连通区域依次用的颜色（不含绿色和红色）。 */
const OTHER_COLORS = [0xff9f1c, 0x3d8bf0, 0xd45cff, 0xffe14d, 0x2ad4e0, 0xff6fae, 0xb0b0b0];
const DEAD_END_COLOR = 0xff2a2a;
/** 服务水平的颜色：下标是 Walking.edgeLevels 的值，0 是横道。 */
const LEVEL_COLORS = [0x9a9a9a, 0x35d06b, 0xc8e04a, 0xff9f1c, 0xff2a2a];

export class WalkNetworkOverlay {
  private readonly meshes: Mesh[] = [];
  private readonly geometries: BufferGeometry[] = [];
  private readonly dotGeometry = layFlat(new CircleGeometry(DOT_RADIUS, 16));
  private readonly materials: Record<'edge' | 'dot', MeshBasicMaterial> = {
    edge: overlayMaterial(0xffffff, 0.9, true),
    dot: overlayMaterial(DEAD_END_COLOR, 1),
  };

  constructor(private readonly parent: Group) {}

  show(w: WalkGraph): void {
    this.clear();
    const region = regions(w);
    const ribbons = ribbonGeometry(w, (e) => regionColor(region[w.edgeFrom[e]!]!));
    this.geometries.push(ribbons);
    this.add(new Mesh(ribbons, this.materials.edge), 7);
    const ends: number[] = [];
    for (let v = 0; v < w.vertexCount; v++) if (w.vertexEdgeStart[v + 1]! - w.vertexEdgeStart[v]! === 1) ends.push(v);
    if (ends.length > 0) {
      const dots = new InstancedMesh(this.dotGeometry, this.materials.dot, ends.length);
      const m = new Matrix4();
      const p = new Vector3();
      ends.forEach((v, i) => {
        toThreeComponents(w.vertexPoints[v * 3]!, w.vertexPoints[v * 3 + 1]!, w.vertexPoints[v * 3 + 2]! + LIFT + 0.02, p);
        dots.setMatrixAt(i, m.makeTranslation(p.x, p.y, p.z));
      });
      dots.computeBoundingSphere();
      this.add(dots, 8);
    }
  }

  /** 按服务水平画：levels 是每条边的服务水平（Walking.edgeLevels），长度与 w 的边数相同。 */
  showLevels(w: WalkGraph, levels: Uint8Array): void {
    this.clear();
    const ribbons = ribbonGeometry(w, (e) => LEVEL_COLORS[levels[e]!]!);
    this.geometries.push(ribbons);
    this.add(new Mesh(ribbons, this.materials.edge), 7);
  }

  clear(): void {
    for (const m of this.meshes) {
      m.removeFromParent();
      if (m instanceof InstancedMesh) m.dispose();
    }
    this.meshes.length = 0;
    for (const g of this.geometries) g.dispose();
    this.geometries.length = 0;
  }

  dispose(): void {
    this.clear();
    this.dotGeometry.dispose();
    for (const m of Object.values(this.materials)) m.dispose();
  }

  private add(m: Mesh, order: number): void {
    m.renderOrder = order;
    this.parent.add(m);
    this.meshes.push(m);
  }
}

/** 每个顶点所在的连通区域，按区域大小（顶点数）从大到小编号，0 是最大的。 */
function regions(w: WalkGraph): Int32Array {
  const raw = new Int32Array(w.vertexCount).fill(-1);
  const sizes: number[] = [];
  for (let s = 0; s < w.vertexCount; s++) {
    if (raw[s] !== -1) continue;
    const id = sizes.length;
    let size = 0;
    const stack = [s];
    raw[s] = id;
    while (stack.length > 0) {
      const u = stack.pop()!;
      size++;
      for (let k = w.vertexEdgeStart[u]!; k < w.vertexEdgeStart[u + 1]!; k++) {
        const e = w.vertexEdges[k]!;
        const o = w.edgeFrom[e] === u ? w.edgeTo[e]! : w.edgeFrom[e]!;
        if (raw[o] === -1) {
          raw[o] = id;
          stack.push(o);
        }
      }
    }
    sizes.push(size);
  }
  const order = sizes.map((_, i) => i).sort((a, b) => sizes[b]! - sizes[a]! || a - b);
  const rank = new Int32Array(sizes.length);
  order.forEach((id, r) => (rank[id] = r));
  return raw.map((id) => rank[id]!);
}

function regionColor(r: number): number {
  return r === 0 ? MAIN_COLOR : OTHER_COLORS[(r - 1) % OTHER_COLORS.length]!;
}

/** 每条边挤出成平放的带子，顶点颜色取 colorOf（十六进制 sRGB），合成一个几何。 */
function ribbonGeometry(w: WalkGraph, colorOf: (e: number) => number): BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const v = new Vector3();
  const color = new Color();
  const at = (k: number, i: number) => w.points[k * 3 + i]!;
  for (let e = 0; e < w.edgeCount; e++) {
    const p0 = w.pointStart[e]!;
    const p1 = w.pointStart[e + 1]!;
    if (p1 - p0 < 2) continue;
    // Color 会把十六进制的 sRGB 值换成顶点颜色要求的线性值
    color.setHex(colorOf(e));
    const h = (w.edgeKind[e] === WALK_CROSSWALK ? CROSSWALK_WIDTH : WIDTH) / 2;
    const base = pos.length / 3;
    for (let k = p0; k < p1; k++) {
      const a = Math.max(p0, k - 1);
      const b = Math.min(p1 - 1, k + 1);
      let tx = at(b, 0) - at(a, 0);
      let ty = at(b, 1) - at(a, 1);
      const len = Math.hypot(tx, ty) || 1;
      tx /= len;
      ty /= len;
      for (const side of [1, -1]) {
        toThreeComponents(at(k, 0) - ty * h * side, at(k, 1) + tx * h * side, at(k, 2) + LIFT, v);
        pos.push(v.x, v.y, v.z);
        col.push(color.r, color.g, color.b);
      }
      if (k > p0) {
        const q = base + (k - p0) * 2;
        idx.push(q - 2, q - 1, q, q - 1, q + 1, q);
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
