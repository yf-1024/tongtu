import { BufferGeometry, Color, ConeGeometry, CylinderGeometry, Float32BufferAttribute } from 'three';

// 树的三档模型（Three.js 坐标，树脚在 y = 0）：近处树干加两层树冠，中距离单层树冠，远处四棱锥。
// 颜色写在顶点上，实例颜色只做亮度变化。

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
  return merge([part(new ConeGeometry(2.9, 7, 5, 1, true), 4.5, CROWN_LOW)]);
}

/** 远：四棱锥（4 个三角形）。 */
export function treeFar(): BufferGeometry {
  return merge([part(new ConeGeometry(3.0, 8, 4, 1, true), 4.5, CROWN_LOW)]);
}
