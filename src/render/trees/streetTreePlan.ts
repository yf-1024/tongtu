import type { Ground } from '../../core/ground';
import type { JunctionKind, SegmentGeometry } from '../../core/geometry/types';
import type { Vec3 } from '../../core/math/types';
import type { Tree } from './treePlan';
import { stripRanges } from '../roads/roadPieces';
import { FAR_KEEP, hash01 } from './treePlan';

// 行道树的位置（纯函数）：沿横断面里的绿化带和人行道按固定间距种，只由路段几何决定，不进存档。

/** 种树的绿化带最小宽度（米，CJJ 37-2012 单排行道树绿化带最小宽 1.5 m）。 */
export const MEDIAN_MIN_WIDTH = 1.5;
/** 种树的人行道最小宽度（米）：树池和通行宽度都要留。 */
export const SIDEWALK_MIN_WIDTH = 3;
/** 同一排树的间距（米）。 */
export const STREET_TREE_SPACING = 8;
/** 人行道上的树离车行道一侧边缘的距离（米）。 */
const SIDEWALK_INSET = 0.75;
/** 路口端（kind 为 junction）往里不种的长度（米）：横道、信号灯、标志的视线和视距三角形（JTG/T 3322-2026、GB 50647-2011、CJJ 37-2012）。 */
export const JUNCTION_CLEAR = 20;
/** 路段人行横道线周围不种的半径（米）。 */
const CROSSWALK_CLEAR = 10;
/** 分隔带端头、掉头开口前后不种的长度（米）。 */
const OPENING_CLEAR = 6;
/** 离地高度超出这个范围（米）的路面不种：高架桥上、隧道里。 */
const MAX_ABOVE = 1.5;
const MAX_BELOW = -0.5;
const SEED = 0x5712;

/** 路段端留空：死端不留；延续、变宽处留半个间距，两侧路段的树才不会挤在一起；路口、分合流等留 JUNCTION_CLEAR。 */
function endClear(kind: JunctionKind): number {
  if (kind === 'dead-end') return 0;
  if (kind === 'continuation' || kind === 'transition') return STREET_TREE_SPACING / 2;
  return JUNCTION_CLEAR;
}

type Range = readonly [number, number];

/** 路段里的行道树；与散布的树同一结构，keepFar 表示远处精度也画。 */
export function streetTreesFor(g: SegmentGeometry, ground: Ground): Tree[] {
  const out: Tree[] = [];
  const lanes = g.surfaces.filter((s) => s.element.kind === 'lane').map((s) => s.elementIndex);
  // 路段中间的人行横道（路口横道在路口端留空里已经避开）
  const crosswalks = g.markings.filter((m) => m.kind === 'crosswalk').flatMap((m) => m.points);
  const firstLane = lanes.length > 0 ? Math.min(...lanes) : null;
  const ranges = stripRanges(g);
  g.surfaces.forEach((strip, index) => {
    const el = strip.element;
    let offset: number;
    if (el.kind === 'median') {
      if (el.style !== 'green' || el.width < MEDIAN_MIN_WIDTH) return;
      offset = 0.5;
    } else if (el.kind === 'sidewalk') {
      if (el.width < SIDEWALK_MIN_WIDTH) return;
      // 靠车行道的一侧是条带的哪边：车道都在它右边（它在左侧）时是右边缘，反之左边缘
      const f = SIDEWALK_INSET / el.width;
      offset = firstLane === null ? 0.5 : strip.elementIndex < firstLane ? 1 - f : f;
    } else return;
    const n = strip.left.length;
    if (n < 2 || strip.right.length !== n) return;
    const pt = (i: number): Vec3 => {
      const a = strip.left[i]!;
      const b = strip.right[i]!;
      return { x: a.x + (b.x - a.x) * offset, y: a.y + (b.y - a.y) * offset, z: a.z + (b.z - a.z) * offset };
    };
    const s = [0];
    for (let i = 1; i < n; i++) {
      const a = pt(i - 1);
      const b = pt(i);
      s.push(s[i - 1]! + Math.hypot(b.x - a.x, b.y - a.y));
    }
    const total = s[n - 1]!;
    // stations 序号换算成沿条带的弧长；被裁的条带只覆盖一段采样点
    const [i0] = ranges[index]!;
    const at = (i: number): number => s[Math.min(n - 1, Math.max(0, i - i0))]!;
    const blocked: Range[] = [];
    const block = (a: number, b: number): void => {
      blocked.push([Math.min(at(a), at(b)) - OPENING_CLEAR, Math.max(at(a), at(b)) + OPENING_CLEAR]);
    };
    for (const e of g.stripEnds) if (e.strip === index) block(e.base, e.tip);
    for (const z of g.uturnZones) if (z.openedStrips.includes(index)) block(z.far, z.near);
    const from = endClear(g.startKind);
    const to = total - endClear(g.endKind);
    const room = to - from;
    if (room < 0) return;
    const count = Math.floor(room / STREET_TREE_SPACING) + 1;
    // 两端对称：多出的距离平分
    const first = from + (room - (count - 1) * STREET_TREE_SPACING) / 2;
    let seg = 1;
    for (let k = 0; k < count; k++) {
      const d = first + k * STREET_TREE_SPACING;
      if (blocked.some(([a, b]) => d >= a && d <= b)) continue;
      while (seg < n - 1 && s[seg]! < d) seg++;
      const len = s[seg]! - s[seg - 1]!;
      const t = len > 0 ? (d - s[seg - 1]!) / len : 0;
      const a = pt(seg - 1);
      const b = pt(seg);
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t;
      const z = a.z + (b.z - a.z) * t;
      if (crosswalks.some((c) => Math.hypot(c.x - x, c.y - y) < CROSSWALK_CLEAR)) continue;
      const above = z - ground.heightAt(x, y);
      if (above > MAX_ABOVE || above < MAX_BELOW) continue;
      const qx = Math.round(x * 4);
      const qy = Math.round(y * 4);
      out.push({
        x,
        y,
        z: z - 0.05,
        scale: 0.9 + 0.25 * hash01(qx, qy, SEED),
        yaw: hash01(qx, qy, SEED + 1) * Math.PI * 2,
        tint: 0.9 + 0.2 * hash01(qx, qy, SEED + 2),
        keepFar: hash01(qx, qy, SEED + 3) < FAR_KEEP,
      });
    }
  });
  return out;
}
