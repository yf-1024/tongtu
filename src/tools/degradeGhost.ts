import { BufferAttribute, BufferGeometry, Vector3 } from 'three';
import type { DegradeFootprint } from '../core/network/degrades';
import { pointAtLength } from '../core/math/polyline';
import type { Vec2 } from '../core/math/types';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import type { SegmentId } from '../core/network/types';
import { segmentElevationAt } from '../core/network/view';
import { toThreeComponents } from '../render/coords';

// 降级预览：把"缺的那部分"在路上画成虚线轮廓（进出口放不下的变速车道、新增车道的位置），和绿色的将建部分区分开。

const DASH = 3;
const GAP = 2;
const LINE_WIDTH = 0.4;
const LIFT = 0.35;
/** 沿路取样间隔（米）。 */
const STEP = 4;

class Tris {
  readonly pos: number[] = [];
  private readonly v = new Vector3();
  /** 三角形朝上：平面上逆时针。 */
  tri(a: Vec2, b: Vec2, c: Vec2, z: number): void {
    const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    const pts = cross >= 0 ? [a, b, c] : [a, c, b];
    for (const p of pts) this.pos.push(...toThreeComponents(p.x, p.y, z, this.v).toArray());
  }
  geometry(): BufferGeometry {
    const geom = new BufferGeometry();
    geom.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    const normal = new Float32Array(this.pos.length);
    for (let i = 1; i < normal.length; i += 3) normal[i] = 1;
    geom.setAttribute('normal', new BufferAttribute(normal, 3));
    geom.computeBoundingSphere();
    return geom;
  }
}

/** 折线上的虚线：每段 DASH 米、间隔 GAP 米，线宽 LINE_WIDTH 米。 */
function dashes(out: Tris, line: readonly Vec2[], z: number): void {
  const w = LINE_WIDTH / 2;
  let carry = 0;
  let on = true;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!;
    const b = line[i]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-9) continue;
    const dx = (b.x - a.x) / len;
    const dy = (b.y - a.y) / len;
    let t = 0;
    while (t < len - 1e-9) {
      const period = on ? DASH : GAP;
      const step = Math.min(len - t, period - carry);
      if (on) {
        const p = { x: a.x + dx * t, y: a.y + dy * t };
        const q = { x: a.x + dx * (t + step), y: a.y + dy * (t + step) };
        const l = { x: -dy * w, y: dx * w };
        out.tri({ x: p.x + l.x, y: p.y + l.y }, { x: p.x - l.x, y: p.y - l.y }, { x: q.x - l.x, y: q.y - l.y }, z);
        out.tri({ x: p.x + l.x, y: p.y + l.y }, { x: q.x - l.x, y: q.y - l.y }, { x: q.x + l.x, y: q.y + l.y }, z);
      }
      t += step;
      carry += step;
      if (carry >= period - 1e-9) {
        carry = 0;
        on = !on;
      }
    }
  }
}

/** 路段 segmentId 上、弧长 s 处的进出口缺的车道（footprint）的虚线轮廓；超出路段两端的部分截掉。没有可画的时返回 null。 */
export function footprintOutline(net: RoadNetwork, segmentId: SegmentId, s: number, footprints: readonly DegradeFootprint[]): BufferGeometry | null {
  const seg = net.getSegment(segmentId);
  const c = net.getCurve(segmentId);
  if (!seg || !c || footprints.length === 0) return null;
  const out = new Tris();
  let z = 0;
  for (const fp of footprints) {
    const from = Math.max(0, s + fp.s0);
    const to = Math.min(c.length, s + fp.s1);
    if (to - from < 1) continue;
    z = segmentElevationAt(net, seg, (from + to) / 2, c.length) + LIFT;
    const left: Vec2[] = [];
    const right: Vec2[] = [];
    const n = Math.max(1, Math.ceil((to - from) / STEP));
    for (let i = 0; i <= n; i++) {
      const p = pointAtLength(c.points, c.stations, from + ((to - from) * i) / n);
      // 向右为正的横向偏移
      const rx = p.tangent.y;
      const ry = -p.tangent.x;
      left.push({ x: p.point.x + rx * (fp.center - fp.width / 2), y: p.point.y + ry * (fp.center - fp.width / 2) });
      right.push({ x: p.point.x + rx * (fp.center + fp.width / 2), y: p.point.y + ry * (fp.center + fp.width / 2) });
    }
    dashes(out, left, z);
    dashes(out, right, z);
    dashes(out, [left[0]!, right[0]!], z);
    dashes(out, [left[n]!, right[n]!], z);
  }
  return out.pos.length === 0 ? null : out.geometry();
}

/** 进出口开口范围（BendGeometry.sideArea：驶出车道和驶入车道靠分隔带一侧的两条边界之间）的半透明面，只盖开口所在的一侧，不盖满路宽。 */
export function openingAreaGeometry(area: readonly Vec2[], z: number): BufferGeometry | null {
  const n = area.length;
  if (n < 4 || n % 2 !== 0) return null;
  const out = new Tris();
  const half = n / 2;
  for (let i = 0; i + 1 < half; i++) {
    const a = area[i]!;
    const a2 = area[i + 1]!;
    const b = area[n - 1 - i]!;
    const b2 = area[n - 2 - i]!;
    out.tri(a, b, b2, z);
    out.tri(a, b2, a2, z);
  }
  return out.geometry();
}
