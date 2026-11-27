import { BufferAttribute, BufferGeometry, Color } from 'three';

// 拼低多边形模型用：每块是一个六面体，每个面一种颜色，写进 position、normal、color、paint 和索引（paint 的含义见 instancePaint.ts）。
// 坐标是 Three.js 本地坐标：+x 向前，+y 向上，+z 向右侧以外的一侧（只用于左右对称的模型，不区分左右）。

/** 一个面的颜色：线性 rgb 和 paint（0 = 固定色，1 = 乘实例颜色）。 */
export type FaceColor = readonly [number, number, number, number];

/** 固定色（十六进制 sRGB），不受实例颜色影响。 */
export function fixed(hex: number): FaceColor {
  const c = new Color(hex);
  return [c.r, c.g, c.b, 0];
}

/** 实例颜色乘 k（k < 1 时略深）。 */
export function painted(k = 1): FaceColor {
  return [k, k, k, 1];
}

/** 固定色 hex 和实例颜色按 paint 混合：paint 越小越接近固定色。 */
export function tinted(hex: number, paint: number): FaceColor {
  const c = new Color(hex);
  return [c.r, c.g, c.b, paint];
}

/** 六个面的颜色，顺序 +x、−x、+y、−y、+z、−z；某个面为 null 时不画（如贴地、看不见的底面）。 */
export type FaceColors = readonly (FaceColor | null)[];

/** 六个面同色、不画底面。 */
export function allFaces(c: FaceColor): FaceColors {
  return [c, c, c, null, c, c];
}

/**
 * 沿 x 方向可以前后倾斜、上下宽度可以不同的六面体：底面 x ∈ [bottom[0], bottom[1]]、宽 width[0]，
 * 顶面 x ∈ [top[0], top[1]]、宽 width[1]，高 y ∈ [y0, y1]，以 z = cz 为中线左右对称。
 */
export interface Slab {
  readonly bottom: readonly [number, number];
  readonly top: readonly [number, number];
  readonly y: readonly [number, number];
  readonly width: readonly [number, number];
  readonly cz?: number;
}

/** 长方体：x ∈ [x0, x1]、y ∈ [y0, y1]、宽 w，中线 z = cz。 */
export function cuboid(x0: number, x1: number, y0: number, y1: number, w: number, cz = 0): Slab {
  return { bottom: [x0, x1], top: [x0, x1], y: [y0, y1], width: [w, w], cz };
}

/** 每个面四个角在 corner(xi, yi, zi) 里的序号；面的绕向在 build 时按外法线校正。 */
const FACE_CORNERS: readonly (readonly [number, number, number][])[] = [
  [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]],
  [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]],
  [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]],
  [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
  [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
  [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]],
];

/** 逐块拼模型，最后 build 成一个 BufferGeometry。 */
export class ModelBuilder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];
  private readonly paints: number[] = [];
  private readonly indices: number[] = [];

  add(s: Slab, faces: FaceColors): this {
    const cz = s.cz ?? 0;
    const corner = (xi: number, yi: number, zi: number): [number, number, number] => {
      const xs = yi ? s.top : s.bottom;
      const half = s.width[yi]! / 2;
      return [xs[xi]!, s.y[yi]!, cz + (zi ? half : -half)];
    };
    // 六面体中心，用来判断面的外侧
    const cx = (s.bottom[0] + s.bottom[1] + s.top[0] + s.top[1]) / 4;
    const cy = (s.y[0] + s.y[1]) / 2;
    for (let f = 0; f < 6; f++) {
      const color = faces[f];
      if (!color) continue;
      const q = FACE_CORNERS[f]!.map(([a, b, c]) => corner(a, b, c));
      const p0 = q[0]!;
      const p1 = q[1]!;
      const p3 = q[3]!;
      const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
      const vx = p3[0] - p0[0], vy = p3[1] - p0[1], vz = p3[2] - p0[2];
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;
      const mx = (p0[0] + q[2]![0]) / 2 - cx;
      const my = (p0[1] + q[2]![1]) / 2 - cy;
      const mz = (p0[2] + q[2]![2]) / 2 - cz;
      const flip = nx * mx + ny * my + nz * mz < 0;
      if (flip) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      const base = this.positions.length / 3;
      for (const p of q) {
        this.positions.push(p[0], p[1], p[2]);
        this.normals.push(nx, ny, nz);
        this.colors.push(color[0], color[1], color[2]);
        this.paints.push(color[3]);
      }
      // 三角形绕向与外法线一致（从外面看逆时针）
      if (flip) this.indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
      else this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    return this;
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.positions), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.normals), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.colors), 3));
    g.setAttribute('paint', new BufferAttribute(new Float32Array(this.paints), 1));
    g.setIndex(new BufferAttribute(new Uint16Array(this.indices), 1));
    return g;
  }
}
