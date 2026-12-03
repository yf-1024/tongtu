import { BufferAttribute, BufferGeometry, Vector3 } from 'three';
import type { Vec2 } from '../core/math/types';
import { toThreeComponents } from './coords';

/** 平放在某个高度上的实心图形的几何累积器：点、线段、圆、箭头都拆成三角形，坐标用游戏坐标（x 东、y 北），建好后合成一个 BufferGeometry。 */
export class FlatShapes {
  private readonly pos: number[] = [];
  private readonly v = new Vector3();

  constructor(private readonly z: number) {}

  private push(p: Vec2): void {
    toThreeComponents(p.x, p.y, this.z, this.v);
    this.pos.push(this.v.x, this.v.y, this.v.z);
  }

  triangle(a: Vec2, b: Vec2, c: Vec2): void {
    this.push(a);
    this.push(b);
    this.push(c);
  }

  /** 以 a→b 为中线、宽 width 的长方形。 */
  bar(a: Vec2, b: Vec2, width: number): void {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-9) return;
    const nx = (-(b.y - a.y) / len) * (width / 2);
    const ny = ((b.x - a.x) / len) * (width / 2);
    const p1 = { x: a.x + nx, y: a.y + ny };
    const p2 = { x: a.x - nx, y: a.y - ny };
    const p3 = { x: b.x - nx, y: b.y - ny };
    const p4 = { x: b.x + nx, y: b.y + ny };
    this.triangle(p1, p2, p3);
    this.triangle(p1, p3, p4);
  }

  /** 顶点在 tip、朝向 dir（单位向量）、底边宽 width、高 length 的三角形箭头头。 */
  head(tip: Vec2, dir: Vec2, length: number, width: number): void {
    const bx = tip.x - dir.x * length;
    const by = tip.y - dir.y * length;
    this.triangle(tip, { x: bx - dir.y * (width / 2), y: by + dir.x * (width / 2) }, { x: bx + dir.y * (width / 2), y: by - dir.x * (width / 2) });
  }

  disc(c: Vec2, r: number, segments = 20): void {
    for (let i = 0; i < segments; i++) {
      const a0 = (i / segments) * Math.PI * 2;
      const a1 = ((i + 1) / segments) * Math.PI * 2;
      this.triangle(c, { x: c.x + Math.cos(a0) * r, y: c.y + Math.sin(a0) * r }, { x: c.x + Math.cos(a1) * r, y: c.y + Math.sin(a1) * r });
    }
  }

  ring(c: Vec2, r0: number, r1: number, segments = 24): void {
    for (let i = 0; i < segments; i++) {
      const a0 = (i / segments) * Math.PI * 2;
      const a1 = ((i + 1) / segments) * Math.PI * 2;
      const p = (r: number, a: number) => ({ x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r });
      this.triangle(p(r0, a0), p(r1, a0), p(r1, a1));
      this.triangle(p(r0, a0), p(r1, a1), p(r0, a1));
    }
  }

  /** 凸多边形（扇形剖分）。 */
  polygon(points: readonly Vec2[]): void {
    for (let i = 1; i + 1 < points.length; i++) this.triangle(points[0]!, points[i]!, points[i + 1]!);
  }

  get empty(): boolean {
    return this.pos.length === 0;
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.computeBoundingSphere();
    return g;
  }
}
