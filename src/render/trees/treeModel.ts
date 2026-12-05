import { BufferGeometry, Color, ConeGeometry, CylinderGeometry, Float32BufferAttribute, IcosahedronGeometry } from 'three';

// 树的三档模型（Three.js 坐标，树脚在 y = 0）：近处树干加两层树冠，中距离单层树冠，远处四棱锥。
// 颜色写在顶点上（树种色），实例颜色再乘上明度和色相（treeColor.ts）。

const TRUNK = new Color(0x5e4a36);
const CROWN_LOW = new Color(0x4c7842);
const CROWN_HIGH = new Color(0x5a8a4a);

function part(g: BufferGeometry, y: number, color: Color): BufferGeometry {
  const flat = g.index ? g.toNonIndexed() : g;
  flat.translate(0, y, 0);
  flat.computeVertexNormals();
  const n = flat.getAttribute('position').count;
  const colors = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) color.toArray(colors, i * 3);
  flat.setAttribute('color', new Float32BufferAttribute(colors, 3));
  flat.deleteAttribute('uv');
  return flat;
}

function merge(parts: BufferGeometry[]): BufferGeometry {
  const out = new BufferGeometry();
  for (const name of ['position', 'normal', 'color']) {
    const arrays = parts.map((p) => p.getAttribute(name).array as Float32Array);
    const all = new Float32Array(arrays.reduce((s, a) => s + a.length, 0));
    let off = 0;
    for (const a of arrays) {
      all.set(a, off);
      off += a.length;
    }
    out.setAttribute(name, new Float32BufferAttribute(all, 3));
  }
  for (const p of parts) p.dispose();
  return out;
}

/** 近：树干 + 两层树冠（约 40 个三角形）。 */
export function treeNear(): BufferGeometry {
  return merge([
    part(new CylinderGeometry(0.22, 0.3, 2, 5, 1, true), 1, TRUNK),
    part(new ConeGeometry(3.0, 5, 6, 1, true), 4.3, CROWN_LOW),
    part(new ConeGeometry(2.1, 4, 6, 1, true), 6.2, CROWN_HIGH),
  ]);
}

/** 中：单层树冠（10 个三角形）。 */
export function treeMid(): BufferGeometry {
  return merge([part(new ConeGeometry(2.9, 7, 5, 1, true), 3.5, CROWN_LOW)]);
}

/** 远：四棱锥（4 个三角形）。 */
export function treeFar(): BufferGeometry {
  return merge([part(new ConeGeometry(3.0, 8, 4, 1, true), 4, CROWN_LOW)]);
}

// 行道树：圆冠阔叶树，树干高、树冠圆，与散布的锥形树区分。
const STREET_CROWN = new Color(0x5f9a4c);

/** 行道树近：树干加两层球冠。 */
export function streetNear(): BufferGeometry {
  return merge([
    part(new CylinderGeometry(0.16, 0.24, 3, 5, 1, true), 1.5, TRUNK),
    part(new IcosahedronGeometry(2.3, 1), 5.2, STREET_CROWN),
  ]);
}

/** 行道树中：低面数球冠。 */
export function streetMid(): BufferGeometry {
  return merge([part(new IcosahedronGeometry(2.3, 0), 4.8, STREET_CROWN)]);
}

/** 行道树远：四棱锥。 */
export function streetFar(): BufferGeometry {
  return merge([part(new ConeGeometry(2.4, 6, 4, 1, true), 3.5, STREET_CROWN)]);
}

// 灌木：压扁的低面数球，近处才画；半径 1 m，高约 1 m（实例缩放决定实际大小）。
const SHRUB = new Color(0x4f8a45);

export function shrubModel(): BufferGeometry {
  const g = new IcosahedronGeometry(1, 0);
  g.scale(1, 0.9, 1);
  return merge([part(g, 0.3, SHRUB)]);
}
