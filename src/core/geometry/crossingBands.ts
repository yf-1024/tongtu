import type { Vec3 } from '../math/types';
import { dot, sub } from '../math/vec';
import { type CrossingBand, junctionCrossings } from './crossings';
import type { JunctionLayout } from './junctionLayout';
import type { LaneConnection, Polyline3 } from './types';

// 横道带与车辆路径的关系：路径几时出横道带、属于哪条臂的横道带（docs/modules/junction-markings.md"横道带与车辆路径"）。

/** 折线上第一次到达横道带远边处的弧长（折线的起点在端口附近）；到不了时为 null。 */
export function bandExit(band: Pick<CrossingBand, 'origin' | 'inward' | 'far'>, line: Polyline3): number | null {
  const { points, lengths } = line;
  const depth = (p: Vec3) => dot(sub(p, band.origin), band.inward);
  let prev = depth(points[0]!);
  if (prev >= band.far) return 0;
  for (let i = 1; i < points.length; i++) {
    const d = depth(points[i]!);
    if (d >= band.far) return lengths[i - 1]! + ((lengths[i]! - lengths[i - 1]!) * (band.far - prev)) / (d - prev);
    prev = d;
  }
  return null;
}

/** 连接 c 的驶入臂的横道带（首尾在同一节点的路段取端口离路径起点近的一条）；没有时为 null。 */
export function bandOf(bands: readonly CrossingBand[], c: LaneConnection): CrossingBand | null {
  let best: CrossingBand | null = null;
  let bestD = Infinity;
  const p = c.path.points[0];
  if (!p) return null;
  for (const b of bands) {
    if (b.segmentId !== c.from.segment) continue;
    const d = Math.hypot(p.x - b.origin.x, p.y - b.origin.y);
    if (d < bestD) {
      best = b;
      bestD = d;
    }
  }
  return best;
}

/**
 * 给每条驶入臂画了人行横道的连接加上 crosswalkExit：路径走出人行横道远边处的弧长（返回新数组）。
 * 待行区从这里画起（GB 5768.3-2025 第 5.5.2 条：起始端与人行横道线间距不大于 50 cm）。
 */
export function withCrosswalkExits(layout: JunctionLayout, connections: readonly LaneConnection[]): LaneConnection[] {
  const { bands } = junctionCrossings(layout);
  if (bands.length === 0) return [...connections];
  return connections.map((c) => {
    const b = bandOf(bands, c);
    const s = b ? bandExit(b, c.path) : null;
    return s === null ? c : { ...c, crosswalkExit: s };
  });
}

/**
 * 连接穿过一条人行横道的位置：横道是 junctionCrosswalks(layout) 的第 crosswalk 条（与横道带同序）。
 * 横向位置 x 从横道一端量起（米）：x = 0 在面向路口时横道的右端（驶入这条臂的车道一侧），x = 横道长度在左端。
 */
export interface ConnectionCrossing {
  readonly crosswalk: number;
  /** 路径在横道带里的弧长区间（米）。 */
  readonly sIn: number;
  readonly sOut: number;
  /** 路径中心线在横道带里经过的横向区间（米），不含车身宽度。 */
  readonly lo: number;
  readonly hi: number;
}

/**
 * 每条连接穿过的人行横道（驶入臂、驶出臂的横道带各查一次），与 connections 同序；掉头和没有横道的连接为空。
 * 横道带的横向用端口处车行道的中点和指向路口的方向定，路径与横道带相交的部分按折线线性插值。
 */
export function connectionCrossings(layout: JunctionLayout, connections: readonly LaneConnection[]): readonly (readonly ConnectionCrossing[])[] {
  const { bands } = junctionCrossings(layout);
  const { arms } = layout;
  return connections.map((c) => {
    if (bands.length === 0 || c.turn === 'uturn') return [];
    // 路段横道只有一条横道带（记在 arms[0] 名下），每条连接都直接穿过它，路径与横道带的相交与行驶方向无关
    if (layout.crossing) {
      const a = arms[0]!;
      const hit = crossBand(bands[0]!, Math.abs(a.carriageRightOffset - a.carriageLeftOffset), c.path);
      return hit ? [{ crosswalk: 0, ...hit }] : [];
    }
    const out: ConnectionCrossing[] = [];
    const first = c.path.points[0];
    const last = c.path.points[c.path.points.length - 1];
    if (!first || !last) return out;
    for (const [segment, p] of [
      [c.from.segment, first],
      [c.to.segment, last],
    ] as const) {
      const k = nearestBand(bands, segment, p);
      if (k < 0) continue;
      const a = arms[bands[k]!.arm]!;
      const hit = crossBand(bands[k]!, Math.abs(a.carriageRightOffset - a.carriageLeftOffset), c.path);
      if (hit) out.push({ crosswalk: k, ...hit });
    }
    return out;
  });
}

/**
 * 沿横道带骑过去的路径（自行车掉头，sim/graph/bikeRide.ts）穿过的横道记录：横道是 junctionCrosswalks 的第 crosswalk 条，length 是它的长度。
 * 路径在横道带里的区间和横向区间按 connectionCrossings 同一算法；路径不进横道带时为 null。
 */
export function rideCrossing(band: CrossingBand, crosswalk: number, length: number, line: Polyline3): ConnectionCrossing | null {
  const hit = crossBand(band, length, line);
  return hit ? { crosswalk, ...hit } : null;
}

/** 路段 segment 的横道带里端口离 p 最近的一条的序号；没有为 -1。 */
function nearestBand(bands: readonly CrossingBand[], segment: number, p: Vec3): number {
  let best = -1;
  let bestD = Infinity;
  bands.forEach((b, k) => {
    if (b.segmentId !== segment) return;
    const d = Math.hypot(p.x - b.origin.x, p.y - b.origin.y);
    if (d < bestD) {
      best = k;
      bestD = d;
    }
  });
  return best;
}

/** 折线在横道带（深度 near … far）里的弧长区间和横向区间；不相交时为 null。length 是横道长度。 */
function crossBand(band: CrossingBand, length: number, line: Polyline3): Omit<ConnectionCrossing, 'crosswalk'> | null {
  const { points, lengths } = line;
  const lx = -band.inward.y;
  const ly = band.inward.x;
  const depth = (p: Vec3) => (p.x - band.origin.x) * band.inward.x + (p.y - band.origin.y) * band.inward.y;
  const across = (p: Vec3) => Math.min(length, Math.max(0, (p.x - band.origin.x) * lx + (p.y - band.origin.y) * ly + length / 2));
  let sIn = Infinity;
  let sOut = -Infinity;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 1; i < points.length; i++) {
    const p0 = points[i - 1]!;
    const p1 = points[i]!;
    const d0 = depth(p0);
    const d1 = depth(p1);
    // 这一小段里深度在 [near, far] 内的参数区间
    let t0 = 0;
    let t1 = 1;
    if (d0 === d1) {
      if (d0 < band.near || d0 > band.far) continue;
    } else {
      const ta = (band.near - d0) / (d1 - d0);
      const tb = (band.far - d0) / (d1 - d0);
      t0 = Math.max(0, Math.min(ta, tb));
      t1 = Math.min(1, Math.max(ta, tb));
      if (t0 > t1) continue;
    }
    const len = lengths[i]! - lengths[i - 1]!;
    sIn = Math.min(sIn, lengths[i - 1]! + t0 * len);
    sOut = Math.max(sOut, lengths[i - 1]! + t1 * len);
    for (const t of [t0, t1]) {
      const x = across({ x: p0.x + (p1.x - p0.x) * t, y: p0.y + (p1.y - p0.y) * t, z: 0 });
      lo = Math.min(lo, x);
      hi = Math.max(hi, x);
    }
  }
  return sIn <= sOut ? { sIn, sOut, lo, hi } : null;
}
