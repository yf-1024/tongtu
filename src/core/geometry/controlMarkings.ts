import type { Vec3 } from '../math/types';
import type { ApproachSignKind, SegmentId } from '../network/types';
import {
  GIVE_WAY_DASH,
  GIVE_WAY_DASH_GAP,
  GIVE_WAY_LINE_GAP,
  GIVE_WAY_LINE_WIDTH,
  STOP_LINE_WIDTH,
  YIELD_TRIANGLE_BASE,
  YIELD_TRIANGLE_BASE_WIDTH,
  YIELD_TRIANGLE_GAP,
  YIELD_TRIANGLE_HEIGHT,
  YIELD_TRIANGLE_SIDE_WIDTH,
} from './constants';
import type { JunctionGeometry, LaneTurns, Marking, MarkingColor, MarkingKind, Polyline3, SegmentEndCap } from './types';

// 路口控制的标线（docs/modules/junction-markings.md"停止线和让行线"）：让行线和待行区的虚线。

/** 停止线（sign 没有值）或让行线在路段方向上从中心到上游边的距离：进口方向的纵向标线截到这里。 */
export function stopMarkingHalfDepth(sign: ApproachSignKind | undefined): number {
  if (!sign) return STOP_LINE_WIDTH / 2;
  return (GIVE_WAY_LINE_WIDTH + GIVE_WAY_LINE_GAP) / 2 + GIVE_WAY_LINE_WIDTH / 2;
}

/** 让行线上游的倒三角要画在哪：机动车道的横向范围、上游方向、停止线位置往上游还有多长的路面。 */
export interface YieldTriangles {
  /** 每条机动车道的 [左边缘, 右边缘] 横向偏移；非机动车道不画倒三角（GB 5768.3-2025 第 6.2.4 条）。 */
  readonly lanes: readonly (readonly [number, number])[];
  /** 上游方向在 ds 上的符号。 */
  readonly up: 1 | -1;
  /** 停止线位置往上游的路面长度（米）：放不下倒三角时不画。 */
  readonly room: number;
}

/**
 * 信号路口里右转不受灯控（不在 plan.controlledRight 里）的进口道上，只能右转的车道（laneIndex）：右转车在这里减速让行人，
 * 停止线换成减速让行线（CJJ 152-2010 第 4.5.4 条第 6 款"右转专用车道上游设置减速让行线"）。直行和右转合用的车道仍画停止线。
 */
export function rightYieldLanes(j: JunctionGeometry, segmentId: SegmentId, laneTurns: readonly LaneTurns[]): number[] {
  if (j.control?.kind !== 'signal' || j.control.plan.controlledRight?.includes(segmentId)) return [];
  return laneTurns.filter((t) => t.turns.length === 1 && t.turns[0] === 'right').map((t) => t.laneIndex);
}

/** 这一端有没有画倒三角的减速让行线：设了减速让行标志，或有右转减速让行的车道。 */
export function hasYieldTriangles(cap: Pick<SegmentEndCap, 'sign' | 'rightYieldLanes'>): boolean {
  return cap.sign === 'yield' || (cap.rightYieldLanes?.length ?? 0) > 0;
}

/** 导向箭头第一组尖端离停止线中心的距离：有倒三角时放到倒三角尖端上游 1 m（GB 5768.3-2025 图 78 箭头在倒三角上游）。 */
export function firstArrowGap(triangles: boolean, plain: number): number {
  return triangles ? yieldTriangleDepths().apex + 1 : plain;
}

/** 减速让行线上游的倒三角离让行线中心的距离（底线中心、尖端）。 */
function yieldTriangleDepths(): { base: number; apex: number } {
  const edge = GIVE_WAY_LINE_WIDTH + GIVE_WAY_LINE_GAP / 2;
  const base = edge + YIELD_TRIANGLE_GAP + YIELD_TRIANGLE_BASE_WIDTH / 2;
  return { base, apex: base - YIELD_TRIANGLE_BASE_WIDTH / 2 + YIELD_TRIANGLE_HEIGHT };
}

/**
 * 代替停止线的让行线：两条平行线，中心各离停止线位置 ±(线宽 + 净距) / 2；减速让行再在每条机动车道上游画倒三角（空心，底线加腰线）。
 * at(offset, ds) 给出离停止线位置 ds（沿路段方向）、横向偏移 offset 处的路面点；横线从 left 画到 right。
 */
export function giveWayMarkings(
  sign: ApproachSignKind,
  at: (offset: number, ds: number) => Vec3,
  left: number,
  right: number,
  triangles: YieldTriangles,
): Marking[] {
  const h = (GIVE_WAY_LINE_WIDTH + GIVE_WAY_LINE_GAP) / 2;
  const out: Marking[] = [];
  if (sign === 'yield') out.push(...yieldTriangleMarkings(at, triangles));
  for (const ds of [-h, h]) {
    if (sign === 'stop') {
      out.push({ kind: 'stop-sign-line', color: 'white', width: GIVE_WAY_LINE_WIDTH, points: [at(left, ds), at(right, ds)] });
      continue;
    }
    for (let a = left; a < right; a += GIVE_WAY_DASH + GIVE_WAY_DASH_GAP) {
      const b = Math.min(a + GIVE_WAY_DASH, right);
      if (b - a < 0.05) continue;
      out.push({ kind: 'yield-line', color: 'white', width: GIVE_WAY_LINE_WIDTH, points: [at(a, ds), at(b, ds)] });
    }
  }
  return out;
}

/** 每条机动车道中间一个倒三角：底线横跨 YIELD_TRIANGLE_BASE，两条腰线从底线两端收到上游的尖端。 */
function yieldTriangleMarkings(at: (offset: number, ds: number) => Vec3, t: YieldTriangles): Marking[] {
  const { base, apex } = yieldTriangleDepths();
  if (t.room < apex) return [];
  const out: Marking[] = [];
  const half = YIELD_TRIANGLE_BASE / 2;
  for (const [l, r] of t.lanes) {
    const c = (l + r) / 2;
    const b = t.up * base;
    const tip = at(c, t.up * apex);
    out.push({ kind: 'yield-triangle', color: 'white', width: YIELD_TRIANGLE_BASE_WIDTH, points: [at(c - half, b), at(c + half, b)] });
    // 腰线从底线上游边起画，不与底线叠成更粗的角
    const b2 = t.up * (base + YIELD_TRIANGLE_BASE_WIDTH / 2);
    for (const side of [-1, 1]) {
      out.push({ kind: 'yield-triangle', color: 'white', width: YIELD_TRIANGLE_SIDE_WIDTH, points: [at(c + side * half, b2), tip] });
    }
  }
  return out;
}

/** 折线在弧长 s 处的点（s 夹到 [0, 总长]）。 */
export function pointAt(line: Polyline3, s: number): Vec3 {
  const { points, lengths } = line;
  const last = points.length - 1;
  if (s <= 0) return points[0]!;
  if (s >= lengths[last]!) return points[last]!;
  let i = 0;
  while (i < last - 1 && lengths[i + 1]! < s) i++;
  const a = points[i]!;
  const b = points[i + 1]!;
  const seg = lengths[i + 1]! - lengths[i]!;
  const u = seg > 0 ? (s - lengths[i]!) / seg : 0;
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, z: a.z + (b.z - a.z) * u };
}

/** 折线在弧长区间 [a, b] 上的一段（含两端的插值点）。 */
export function sliceLine(line: Polyline3, a: number, b: number): Vec3[] {
  const out: Vec3[] = [pointAt(line, a)];
  line.lengths.forEach((s, i) => {
    if (s > a && s < b) out.push(line.points[i]!);
  });
  out.push(pointAt(line, b));
  return out;
}

/** 折线在 [from, to] 弧长区间上按 线段-间隔 拆成虚线，从 from 开始。 */
export function dashedMarkings(
  line: Polyline3,
  from: number,
  to: number,
  dash: number,
  gap: number,
  kind: MarkingKind,
  width: number,
  color: MarkingColor,
): Marking[] {
  const out: Marking[] = [];
  for (let a = from; a < to; a += dash + gap) {
    const b = Math.min(a + dash, to);
    if (b - a < 0.1) continue;
    out.push({ kind, color, width, points: sliceLine(line, a, b) });
  }
  return out;
}
