import { Vector3 } from 'three';
import type { Vec2, Vec3 } from '../../core/math/types';
import { toThree } from '../coords';
import type { Rgb } from './palette';

/** 一块已经展开成三角形（非索引）的网格数据，Three.js 坐标。 */
export interface MeshData {
  readonly position: Float32Array;
  readonly normal: Float32Array;
  readonly color: Float32Array;
  /** 顶点数。 */
  readonly count: number;
}

export const EMPTY_MESH: MeshData = {
  position: new Float32Array(0),
  normal: new Float32Array(0),
  color: new Float32Array(0),
  count: 0,
};

const _a = new Vector3();
const _n = new Vector3();

/**
 * 逐三角形写入的网格构建器。输入是 core 坐标，写入时经 coords.ts 转成 Three.js 坐标。
 * 每个三角形独立顶点 + 面法向：低多边形的平直着色，也让多个对象的数据可以直接拼接。
 * 朝向由调用方给出的"外侧"决定，不依赖输入点的顺序。
 */
export class MeshBuilder {
  private pos: Float32Array = new Float32Array(3 * 256);
  private nrm: Float32Array = new Float32Array(3 * 256);
  private col: Float32Array = new Float32Array(3 * 256);
  private n = 0;

  get count(): number {
    return this.n;
  }

  /** 朝上的三角形（顶面）。 */
  triUp(a: Vec3, b: Vec3, c: Vec3, color: Rgb): void {
    this.tri(a, b, c, color, 0, 0, 1);
  }

  /** 朝下的三角形（桥面底面）。 */
  triDown(a: Vec3, b: Vec3, c: Vec3, color: Rgb): void {
    this.tri(a, b, c, color, 0, 0, -1);
  }

  /** 四边形 a-b-c-d（按顺序首尾相连），法向朝 hint 一侧。 */
  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: Rgb, hint: Vec3): void {
    this.tri(a, b, c, color, hint.x, hint.y, hint.z);
    this.tri(a, c, d, color, hint.x, hint.y, hint.z);
  }

  quadUp(a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: Rgb): void {
    this.tri(a, b, c, color, 0, 0, 1);
    this.tri(a, c, d, color, 0, 0, 1);
  }

  /** 竖直的墙：从 top 边（a → b）向下到 bottom 高度，法向朝水平方向 out。 */
  wall(a: Vec3, b: Vec3, bottomA: number, bottomB: number, color: Rgb, out: Vec2): void {
    if (a.z - bottomA < 1e-4 && b.z - bottomB < 1e-4) return;
    const a0 = { x: a.x, y: a.y, z: bottomA };
    const b0 = { x: b.x, y: b.y, z: bottomB };
    this.quad(a0, b0, b, a, color, { x: out.x, y: out.y, z: 0 });
  }

  /** 三角形法向（core 坐标）与 (hx, hy, hz) 同侧；面积为 0 的三角形丢弃。 */
  tri(a: Vec3, b: Vec3, c: Vec3, color: Rgb, hx: number, hy: number, hz: number): void {
    const ux = b.x - a.x;
    const uy = b.y - a.y;
    const uz = b.z - a.z;
    const vx = c.x - a.x;
    const vy = c.y - a.y;
    const vz = c.z - a.z;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-9) return;
    nx /= len;
    ny /= len;
    nz /= len;
    let p1 = b;
    let p2 = c;
    if (nx * hx + ny * hy + nz * hz < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
      p1 = c;
      p2 = b;
    }
    this.reserve(3);
    // 法向是方向向量，同样经 coords.ts 旋转
    toThree({ x: nx, y: ny, z: nz }, _n);
    this.vertex(a, _n, color);
    this.vertex(p1, _n, color);
    this.vertex(p2, _n, color);
  }

  /** 拷贝出紧凑的数组（构建器本身可以继续复用）。 */
  finish(): MeshData {
    if (this.n === 0) return EMPTY_MESH;
    return {
      position: this.pos.slice(0, this.n * 3),
      normal: this.nrm.slice(0, this.n * 3),
      color: this.col.slice(0, this.n * 3),
      count: this.n,
    };
  }

  reset(): void {
    this.n = 0;
  }

  private vertex(p: Vec3, normal: Vector3, color: Rgb): void {
    const i = this.n * 3;
    toThree(p, _a);
    this.pos[i] = _a.x;
    this.pos[i + 1] = _a.y;
    this.pos[i + 2] = _a.z;
    this.nrm[i] = normal.x;
    this.nrm[i + 1] = normal.y;
    this.nrm[i + 2] = normal.z;
    this.col[i] = color[0];
    this.col[i + 1] = color[1];
    this.col[i + 2] = color[2];
    this.n++;
  }

  private reserve(vertices: number): void {
    const need = (this.n + vertices) * 3;
    if (need <= this.pos.length) return;
    let size = this.pos.length * 2;
    while (size < need) size *= 2;
    const grow = (old: Float32Array): Float32Array => {
      const a = new Float32Array(size);
      a.set(old.subarray(0, this.n * 3));
      return a;
    };
    this.pos = grow(this.pos);
    this.nrm = grow(this.nrm);
    this.col = grow(this.col);
  }
}

/** 把多块网格数据拼接成一组数组；objectIds 与 parts 一一对应，写进每个顶点。 */
export function concatMeshData(
  parts: readonly MeshData[],
  objectIds: readonly number[],
): { position: Float32Array; normal: Float32Array; color: Float32Array; objectId: Float32Array; count: number } {
  let count = 0;
  for (const p of parts) count += p.count;
  const position = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  const color = new Float32Array(count * 3);
  const objectId = new Float32Array(count);
  let v = 0;
  for (let k = 0; k < parts.length; k++) {
    const p = parts[k]!;
    if (p.count === 0) continue;
    position.set(p.position, v * 3);
    normal.set(p.normal, v * 3);
    color.set(p.color, v * 3);
    objectId.fill(objectIds[k]!, v, v + p.count);
    v += p.count;
  }
  return { position, normal, color, objectId, count };
}
