import { BufferAttribute, BufferGeometry, ShapeUtils, Vector2, Vector3 } from 'three';
import type { Ground } from '../../core/ground';
import type { Vec2 } from '../../core/math/types';
import { toThreeComponents } from '../coords';

// 贴地的平面图形（草坪、花园、内部路）：每个顶点各取地面高度；起伏地形上把大三角形切到不长于 MAX_EDGE，免得钻进地面。

const MAX_EDGE = 12;
const BAR_STEP = 8;

export class GroundPatch {
  private readonly pos: number[] = [];
  private readonly v = new Vector3();

  constructor(
    private readonly ground: Ground,
    private readonly lift: number,
  ) {}

  /** 多边形填满，扣掉洞（earcut）。 */
  fill(polygon: readonly Vec2[], holes: readonly (readonly Vec2[])[] = []): void {
    const all = [...polygon, ...holes.flat()];
    const v = (p: Vec2) => new Vector2(p.x, p.y);
    const faces = ShapeUtils.triangulateShape(polygon.map(v), holes.map((h) => h.map(v)));
    for (const f of faces) this.tri(all[f[0]!]!, all[f[1]!]!, all[f[2]!]!, this.ground.flat ? 0 : 6);
  }

  /** 以 a→b 为中线、宽 width 的长条；round 时两端各加六边形的圆头（环路拐角衔接用）。 */
  bar(a: Vec2, b: Vec2, width: number, round = false): void {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-6) return;
    const nx = (-(b.y - a.y) / len) * (width / 2);
    const ny = ((b.x - a.x) / len) * (width / 2);
    const k = this.ground.flat ? 1 : Math.max(1, Math.ceil(len / BAR_STEP));
    for (let i = 0; i < k; i++) {
      const p = { x: a.x + ((b.x - a.x) * i) / k, y: a.y + ((b.y - a.y) * i) / k };
      const q = { x: a.x + ((b.x - a.x) * (i + 1)) / k, y: a.y + ((b.y - a.y) * (i + 1)) / k };
      this.tri({ x: p.x + nx, y: p.y + ny }, { x: p.x - nx, y: p.y - ny }, { x: q.x - nx, y: q.y - ny }, 0);
      this.tri({ x: p.x + nx, y: p.y + ny }, { x: q.x - nx, y: q.y - ny }, { x: q.x + nx, y: q.y + ny }, 0);
    }
    if (round) {
      this.disc(a, width / 2);
      this.disc(b, width / 2);
    }
  }

  private disc(c: Vec2, r: number): void {
    const n = 6;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2;
      const a1 = ((i + 1) / n) * Math.PI * 2;
      this.tri(c, { x: c.x + Math.cos(a0) * r, y: c.y + Math.sin(a0) * r }, { x: c.x + Math.cos(a1) * r, y: c.y + Math.sin(a1) * r }, 0);
    }
  }

  /** depth 是还允许再切的次数；最长边超过 MAX_EDGE 就从中点切开。 */
  private tri(a: Vec2, b: Vec2, c: Vec2, depth: number): void {
    if (depth > 0) {
      const ab = Math.hypot(b.x - a.x, b.y - a.y);
      const bc = Math.hypot(c.x - b.x, c.y - b.y);
      const ca = Math.hypot(a.x - c.x, a.y - c.y);
      const longest = Math.max(ab, bc, ca);
      if (longest > MAX_EDGE) {
        if (longest === ab) {
          const m = mid(a, b);
          this.tri(a, m, c, depth - 1);
          this.tri(m, b, c, depth - 1);
        } else if (longest === bc) {
          const m = mid(b, c);
          this.tri(a, b, m, depth - 1);
          this.tri(a, m, c, depth - 1);
        } else {
          const m = mid(c, a);
          this.tri(a, b, m, depth - 1);
          this.tri(m, b, c, depth - 1);
        }
        return;
      }
    }
    // 朝上：core 里逆时针
    const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    if (cross >= 0) this.push3(a, b, c);
    else this.push3(a, c, b);
  }

  private push3(a: Vec2, b: Vec2, c: Vec2): void {
    for (const p of [a, b, c]) {
      toThreeComponents(p.x, p.y, this.ground.heightAt(p.x, p.y) + this.lift, this.v);
      this.pos.push(this.v.x, this.v.y, this.v.z);
    }
  }

  build(): BufferGeometry | null {
    if (this.pos.length === 0) return null;
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

function mid(a: Vec2, b: Vec2): Vec2 {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
