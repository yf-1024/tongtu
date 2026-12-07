import type { Ground } from '../../core/ground';
import type { JunctionKind, SegmentGeometry } from '../../core/geometry/types';
import type { Vec3 } from '../../core/math/types';
import type { Tree } from './treePlan';
import { stripRanges } from '../roads/roadPieces';
import { FAR_KEEP, hash01 } from './treePlan';

// 行道树和灌木的位置（纯函数）：沿横断面里的绿化带和人行道分层种，只由路段几何决定，不进存档。
// 宽绿带（≥ 3 m）乔木加灌木；窄绿带只种灌木（CJJ 37-2012 第 16.2.2 条：< 1.5 m 的分隔带不宜种乔木，乔木、灌木相结合）；人行道只种乔木。

/** 绿化带种乔木的最小宽度（米）：游戏自己的取值，不是条文数值（条文只说 < 1.5 m 不宜种）；圆冠约 4.6 m，再窄的带树冠会压到两侧车道上方。快速路中间带不宜种乔木（CJJ 37-2012 第 16.2.2 条）这一条没实现，几何里没有道路等级。 */
export const MEDIAN_MIN_WIDTH = 3;
/** 种树的人行道最小宽度（米）：树池和通行宽度都要留。 */
export const SIDEWALK_MIN_WIDTH = 3;
/** 同一排树的间距（米）。 */
export const STREET_TREE_SPACING = 12;
/** 灌木的间距（米）。 */
export const SHRUB_SPACING = 2.5;
/** 灌木带最窄宽度（米）：再窄放不下一排灌木。 */
export const SHRUB_MIN_WIDTH = 0.8;
/** 人行道上的树离车行道一侧边缘的距离（米）。 */
const SIDEWALK_INSET = 0.75;
/** 路口端（kind 为 junction）往里不种的长度（米）：横道、信号灯、标志的视线和视距三角形（JTG/T 3322-2026、GB 50647-2011、CJJ 37-2012）。 */
export const JUNCTION_CLEAR = 20;
/** 人行道树的路口端留空（米）：树干通透，只避开横道和信号灯；分隔带的乔木仍按 JUNCTION_CLEAR。 */
export const SIDEWALK_JUNCTION_CLEAR = 12;
/** 灌木避开路段中间人行横道的半径（米）。 */
const SHRUB_CROSSWALK_CLEAR = 3;
/** 路段人行横道线周围不种的半径（米）。 */
const CROSSWALK_CLEAR = 10;
/** 分隔带端头、掉头开口前后不种的长度（米）。 */
const OPENING_CLEAR = 6;
/** 离地高度超出这个范围（米）的路面不种：高架桥上、隧道里。 */
const MAX_ABOVE = 1.5;
const MAX_BELOW = -0.5;
const SEED = 0x5712;

/** 路段端留空：死端不留；延续、变宽处留半个间距，两侧路段的树才不会挤在一起；路口、分合流等留 clear。 */
function endClear(kind: JunctionKind, clear: number): number {
  if (kind === 'dead-end') return 0;
  if (kind === 'continuation' || kind === 'transition') return STREET_TREE_SPACING / 2;
  return clear;
}

export interface StreetPlanting {
  /** 行道树（乔木）。 */
  readonly trees: Tree[];
  /** 灌木（scale 是半径，米）。 */
  readonly shrubs: Tree[];
}

type Range = readonly [number, number];

/** 点到线段 ab 的距离（米，水平面）。 */
function distToSegment(x: number, y: number, a: Vec3, b: Vec3): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / len2));
  return Math.hypot(x - (a.x + dx * t), y - (a.y + dy * t));
}

/** 路段里的行道树和灌木；与散布的树同一结构，keepFar 表示远处精度也画。 */
export function streetPlantingFor(g: SegmentGeometry, ground: Ground): StreetPlanting {
  const out: Tree[] = [];
  const shrubs: Tree[] = [];
  const lanes = g.surfaces.filter((s) => s.element.kind === 'lane').map((s) => s.elementIndex);
  // 路段中间的人行横道（路口横道在路口端留空里已经避开）
  const crosswalks = g.markings.filter((m) => m.kind === 'crosswalk').map((m) => m.points);
  const nearCrosswalk = (x: number, y: number, r: number): boolean => crosswalks.some((c) => distToSegment(x, y, c[0]!, c[1]!) < r);
  const firstLane = lanes.length > 0 ? Math.min(...lanes) : null;
  const ranges = stripRanges(g);
  g.surfaces.forEach((strip, index) => {
    const el = strip.element;
    let offset: number;
    let isShrubStrip = false;
    let junctionClear = JUNCTION_CLEAR;
    if (el.kind === 'median') {
      if (el.style !== 'green' || el.width < SHRUB_MIN_WIDTH) return;
      offset = 0.5;
      isShrubStrip = true;
    } else if (el.kind === 'sidewalk') {
      junctionClear = SIDEWALK_JUNCTION_CLEAR;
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
    // 乔木按路段中心线弧长定位：两侧条带长度不同（弯道内外侧），各按自己的弧长排会错位；条带采样点 i 对应的中心线弧长
    const base0 = g.stations[0]!;
    const cs = s.map((_, i) => g.stations[Math.min(g.stations.length - 1, i0 + i)]! - base0);
    const centerAt = (i: number): number => g.stations[Math.min(g.stations.length - 1, Math.max(0, i))]! - base0;
    const blocked: Range[] = [];
    // 主路单独下穿、上跨：分隔带不画（主幅同层）或在暗埋段上方（顶板上没有土，虽然画了草）的范围里不种
    const noGreen: Range[] = [];
    const block = (a: number, b: number): void => {
      blocked.push([Math.min(centerAt(a), centerAt(b)) - OPENING_CLEAR, Math.max(centerAt(a), centerAt(b)) + OPENING_CLEAR]);
    };
    for (const e of g.stripEnds) if (e.strip === index) block(e.base, e.tip);
    for (const z of g.uturnZones) if (z.openedStrips.includes(index)) block(z.far, z.near);
    for (const span of [...(g.hiddenStrips ?? []), ...(g.coveredStrips ?? [])]) {
      if (span.strip !== index) continue;
      const from = Math.max(0, span.from - i0);
      const to = Math.min(n - 1, span.to - i0);
      if (to <= from) continue;
      blocked.push([centerAt(span.from), centerAt(span.to)]);
      noGreen.push([at(from), at(to)]);
    }
    // d 是沿 arcs（条带自己的弧长或中心线弧长）的距离
    const place = (d: number, arcs: readonly number[] = s): Vec3 => {
      let seg = 1;
      while (seg < n - 1 && arcs[seg]! < d) seg++;
      const len = arcs[seg]! - arcs[seg - 1]!;
      const t = len > 0 ? Math.min(1, Math.max(0, (d - arcs[seg - 1]!) / len)) : 0;
      const a = pt(seg - 1);
      const b = pt(seg);
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
    };
    const growable = (p: Vec3): boolean => {
      const above = p.z - ground.heightAt(p.x, p.y);
      return above <= MAX_ABOVE && above >= MAX_BELOW;
    };
    // 灌木：沿绿带中线连续种，低矮通透，所以乔木避让的路口端、分隔带端头也种；只避开横道和掉头开口（它们之间是通道）
    if (isShrubStrip) {
      // 掉头开口和分隔带端头（半圆收口，比整带窄）里不种，灌木球会压到路面上；下穿段不画绿化的范围也不种
      const open: Range[] = [
        ...g.uturnZones.filter((z) => z.openedStrips.includes(index)).map((z): Range => [Math.min(at(z.far), at(z.near)), Math.max(at(z.far), at(z.near))]),
        ...g.stripEnds.filter((e) => e.strip === index).map((e): Range => [Math.min(at(e.base), at(e.tip)), Math.max(at(e.base), at(e.tip))]),
        ...noGreen,
      ];
      const radius = Math.min(0.9, Math.max(0.4, el.width * 0.4));
      for (let d = SHRUB_SPACING / 2; d < total; d += SHRUB_SPACING) {
        if (open.some(([a, b]) => d >= a && d <= b)) continue;
        const p = place(d);
        if (nearCrosswalk(p.x, p.y, SHRUB_CROSSWALK_CLEAR)) continue;
        if (!growable(p)) continue;
        const qx = Math.round(p.x * 4);
        const qy = Math.round(p.y * 4);
        shrubs.push({
          x: p.x,
          y: p.y,
          z: p.z - 0.05,
          scale: radius * (0.85 + 0.3 * hash01(qx, qy, SEED + 4)),
          stretch: 0.9 + 0.2 * hash01(qx, qy, SEED + 9),
          yaw: hash01(qx, qy, SEED + 5) * Math.PI * 2,
          tint: 0.85 + 0.3 * hash01(qx, qy, SEED + 6),
          hue: 2 * hash01(qx, qy, SEED + 7) - 1,
          keepFar: false,
        });
      }
      if (el.width < MEDIAN_MIN_WIDTH) return;
    }
    const from = endClear(g.startKind, junctionClear);
    const centerTotal = g.stations[g.stations.length - 1]! - base0;
    const to = centerTotal - endClear(g.endKind, junctionClear);
    const room = to - from;
    if (room < 0) return;
    const count = Math.floor(room / STREET_TREE_SPACING) + 1;
    // 两端对称：多出的距离平分
    const first = from + (room - (count - 1) * STREET_TREE_SPACING) / 2;
    for (let k = 0; k < count; k++) {
      const d = first + k * STREET_TREE_SPACING;
      if (blocked.some(([a, b]) => d >= a && d <= b)) continue;
      // 被裁的条带只覆盖中心线的一段，范围外没有这条带
      if (d < cs[0]! || d > cs[n - 1]!) continue;
      const { x, y, z } = place(d, cs);
      if (nearCrosswalk(x, y, CROSSWALK_CLEAR)) continue;
      if (!growable({ x, y, z })) continue;
      const qx = Math.round(x * 4);
      const qy = Math.round(y * 4);
      out.push({
        x,
        y,
        z: z - 0.05,
        scale: 0.9 + 0.25 * hash01(qx, qy, SEED),
        stretch: 0.94 + 0.12 * hash01(qx, qy, SEED + 8),
        yaw: hash01(qx, qy, SEED + 1) * Math.PI * 2,
        tint: 0.88 + 0.24 * hash01(qx, qy, SEED + 2),
        hue: 2 * hash01(qx, qy, SEED + 10) - 1,
        keepFar: hash01(qx, qy, SEED + 3) < FAR_KEEP,
      });
    }
  });
  return { trees: out, shrubs };
}
