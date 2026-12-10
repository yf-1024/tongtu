import type { Vec2, Vec3 } from '../math/types';
import { offsetPolyline } from '../math/polyline';
import { dot, normalize, rightNormal, sub, withZ } from '../math/vec';
import { type LaneInfo, isMotorUse } from '../network/crossSections';
import type { SegmentId } from '../network/types';
import {
  GUIDE_LINE_DASH,
  GUIDE_LINE_DASH_GAP,
  MARKING_WIDTH,
  STOP_LINE_SETBACK,
  STOP_LINE_WIDTH,
  WAITING_ZONE_DASH,
  WAITING_ZONE_DASH_GAP,
  WAITING_ZONE_STOP_WIDTH,
} from './constants';
import { dashedMarkings, pointAt } from './controlMarkings';
import { bandExit, bandOf } from './crossingBands';
import { type CrossingBand, crosswalkMarkings, junctionCrossings } from './crossings';
import { polyline3 } from './frames';
import { WIDE_STRIP } from './stripEnds';
import { goreMarkings } from './gore';
import { ringIslandMarkings } from './ringIsland';
import type { JunctionLayout } from './junctionLayout';
import { armLaneTable } from './laneConnections';
import type { LaneConnection, Marking, MarkingColor, Polyline3 } from './types';

// 路口里面的标线（docs/modules/junction-markings.md）：人行横道线（crossings.ts）、左转待转区、直行待行区、导向线；分合流节点是三角区的边缘线和 V 形线（gore.ts）。

const xy = (p: { x: number; y: number }): Vec2 => ({ x: p.x, y: p.y });

/**
 * 驶入臂没有人行横道时，待转区边线从端口往进口方向多画的长度：起点落在停止线的下游边上
 * （GB 5768.3-2025 第 5.5.2 条：待转区线起始端与人行横道线或停止线间距不大于 50 cm）。有人行横道时从人行横道远边画起。
 */
const WAITING_ZONE_LEAD = STOP_LINE_SETBACK - STOP_LINE_WIDTH / 2;

/** 一个进口道的一组左转（或直行）连接，按横向位置从左到右（面向行驶方向）。 */
function leftToRight(connections: readonly LaneConnection[], ks: readonly number[]): number[] {
  const first = connections[ks[0]!]!.path.points;
  const right = rightNormal(normalize(sub(xy(first[1]!), xy(first[0]!))));
  const side = (k: number) => dot(xy(connections[k]!.path.points[0]!), right);
  return [...ks].sort((a, b) => side(a) - side(b) || a - b);
}

/** 车道是同向机动车道里最靠左的一条（面向行驶方向）：它左侧是黄色的对向分界线或左侧边缘。 */
function isLeftmostMotorLane(lanes: readonly LaneInfo[], lane: LaneInfo): boolean {
  const sign = lane.direction === 'forward' ? 1 : -1;
  return !lanes.some((l) => l.direction === lane.direction && isMotorUse(l.use) && sign * (l.offset - lane.offset) < 0);
}

interface EdgeLine {
  readonly k: number;
  readonly line: Polyline3;
  readonly color: MarkingColor;
  /** 画边线用的路径长度（含 lead）。 */
  readonly pathLength: number;
}

/**
 * 一组待行区路径的边线，离路径中心半个车道宽：每条路径的左边线（相邻两条路径之间只画一条），
 * 再加右边线：最右一条，以及右边紧挨着的不是相邻车道的（直行待行区的专用直行车道可能隔开）。
 * 路径起点先沿起始方向往回延长 lead。
 * 颜色与所连接的分界线相同（GB 5768.3-2025 第 4.3.2、5.5.2、5.6.2 条）：最左一条在进口车道是同向最左的机动车道时
 * 连着黄线，画黄色；其余连着白色车道分界线，画白色。white 为真时全画白色（直行待行区，GB 51038-2015 第 12.6.2 条）。
 */
function edgeLines(
  connections: readonly LaneConnection[],
  ks: readonly number[],
  lanesOf: ReadonlyMap<number, readonly LaneInfo[]>,
  lead: number,
  white: boolean,
): EdgeLine[] {
  const order = leftToRight(connections, ks);
  const out: EdgeLine[] = [];
  order.forEach((k, i) => {
    const c = connections[k]!;
    const lanes = lanesOf.get(c.from.segment) ?? [];
    const lane = lanes[c.from.laneIndex];
    const half = (lane?.width ?? 3.5) / 2;
    const z = c.path.points[0]!.z;
    const pts = c.path.points.map(xy);
    let pathLength = c.path.lengths[c.path.lengths.length - 1]!;
    if (lead > 0 && pts.length >= 2) {
      const d = normalize(sub(pts[1]!, pts[0]!));
      pts.unshift({ x: pts[0]!.x - d.x * lead, y: pts[0]!.y - d.y * lead });
      pathLength += lead;
    }
    const sides: { off: number; color: MarkingColor }[] = [
      { off: -half, color: !white && i === 0 && lane && isLeftmostMotorLane(lanes, lane) ? 'yellow' : 'white' },
    ];
    const next = order[i + 1];
    const apart = next !== undefined && Math.abs(connections[next]!.from.laneIndex - c.from.laneIndex) !== 1;
    if (next === undefined || apart) sides.push({ off: half, color: 'white' });
    for (const { off, color } of sides) {
      const line = polyline3(offsetPolyline(pts, off).map((p): Vec3 => withZ(p, z)));
      out.push({ k, line, color, pathLength });
    }
  });
  return out;
}

/** 路径上弧长 s 对应的边线弧长：偏移后的折线在弯道内外侧比路径短或长，按比例换算。 */
function alongEdge(e: EdgeLine, s: number): number {
  const lineLen = e.line.lengths[e.line.lengths.length - 1]!;
  return e.pathLength > 0 ? (s * lineLen) / e.pathLength : 0;
}

/** 折线倒过来第一次到达横道带远边处，换算成正向弧长（路径终点在驶出臂端口附近）；到不了时为 null。 */
function bandEntry(band: CrossingBand, line: Polyline3): number | null {
  const total = line.lengths[line.lengths.length - 1]!;
  const back = bandExit(band, polyline3([...line.points].reverse()));
  return back === null ? null : total - back;
}

/** 连接 c 驶出臂的横道带（端口离路径终点最近的一条）；没有时为 null。 */
function exitBandOf(bands: readonly CrossingBand[], c: LaneConnection): CrossingBand | null {
  const p = c.path.points[c.path.points.length - 1]!;
  let best: CrossingBand | null = null;
  let bestD = Infinity;
  for (const b of bands) {
    if (b.segmentId !== c.to.segment) continue;
    const d = Math.hypot(p.x - b.origin.x, p.y - b.origin.y);
    if (d < bestD) {
      best = b;
      bestD = d;
    }
  }
  return best;
}

/** 连接路径左侧、离路径半个车道宽的线（被引导车道的左边缘）。 */
function leftEdgeOf(c: LaneConnection, laneWidth: number): Vec2[] {
  return offsetPolyline(c.path.points.map(xy), -laneWidth / 2);
}

/** 宽分隔带伸进掉头段的端头离黄色导向线的距离（米）：留出路缘带（CJJ 37-2012 表 5.3.5，设计速度低于 60 km/h 时 0.25 m），导向线整条露在路面上。 */
const NOSE_CLEAR = 0.25;
/** 端头轮廓离导向线的距离从路径两端起在这段长度（米）里从 0 增到 NOSE_CLEAR：两端与分隔带边线接上，不留台阶。 */
const NOSE_CLEAR_RAMP = 3;

/**
 * 路段 sid 掉头段里最短一条掉头路径内侧、离黄色导向线 NOSE_CLEAR 的线：宽分隔带在掉头段上游端的端头沿它画（stripEnds.ts）；
 * 没有掉头段里的掉头时为 null。lanes 是这一端的车道。
 */
export function zoneUturnInner(connections: readonly LaneConnection[], lanes: readonly LaneInfo[], sid: SegmentId): Vec2[] | null {
  let best: LaneConnection | null = null;
  const length = (c: LaneConnection) => c.path.lengths[c.path.lengths.length - 1]!;
  for (const c of connections) {
    if (!c.uturnZone || c.from.segment !== sid || c.to.segment !== sid) continue;
    if (!best || length(c) < length(best)) best = c;
  }
  if (!best) return null;
  const from = best.from.laneIndex;
  const half = lanes.find((l) => l.laneIndex === from)!.width / 2;
  const pts = best.path.points.map(xy);
  // 偏移量对每个点是线性的：两条偏移线按离两端的距离插值，等于逐点取不同的偏移量
  const edge = offsetPolyline(pts, -half);
  const inner = offsetPolyline(pts, -(half + NOSE_CLEAR));
  const total = length(best);
  return edge.map((a, k) => {
    const s = best.path.lengths[k]!;
    const t = Math.min(1, Math.min(s, total - s) / NOSE_CLEAR_RAMP);
    const b = inner[k]!;
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  });
}

/**
 * 驶入、驶出车道之间的中央分隔带宽度（米）：两条车道之间方向发生变化处的间隙之和。
 * 同向车道之间、两侧机非分隔带和路缘带不算：主辅路组合路段的掉头越到辅路最外侧车道，侧分带不能一起算进去。
 */
function medianBetween(lanes: readonly (LaneInfo | undefined)[], a: LaneInfo, b: LaneInfo): number {
  const [lo, hi] = a.offset < b.offset ? [a, b] : [b, a];
  const inner = lanes
    .filter((l): l is LaneInfo => l !== undefined && l.offset > lo.offset && l.offset < hi.offset)
    .sort((p, q) => p.offset - q.offset);
  let width = 0;
  let previous = lo;
  for (const lane of [...inner, hi]) {
    if (lane.direction !== previous.direction) width += lane.left - previous.right;
    previous = lane;
  }
  return width;
}

/**
 * 路口导向线（GB 5768.3-2025 第 5.6 条，画在被引导车道左侧）：一个进口有两条及以上车道左转（第 5.6.3 条）时每条左转路径一条，
 * 设了待转区的进口不画（待转区边线已引导）；驶入、驶出车道之间的中央分隔带宽于 WIDE_STRIP 的掉头路径（含掉头段里的掉头）一条，黄色。
 * 从驶入臂人行横道远边画到驶出臂人行横道远边，没有人行横道时画满路径。
 */
function guideLines(
  connections: readonly LaneConnection[],
  lanesOf: ReadonlyMap<number, readonly LaneInfo[]>,
  bands: readonly CrossingBand[],
): Marking[] {
  const out: Marking[] = [];
  const draw = (k: number, color: MarkingColor) => {
    const c = connections[k]!;
    const lane = lanesOf.get(c.from.segment)?.[c.from.laneIndex];
    const z = c.path.points[0]!.z;
    const line = polyline3(leftEdgeOf(c, lane?.width ?? 3.5).map((p): Vec3 => withZ(p, z)));
    const total = line.lengths[line.lengths.length - 1]!;
    const inBand = bandOf(bands, c);
    const outBand = exitBandOf(bands, c);
    const from = (inBand && bandExit(inBand, line)) ?? 0;
    const to = (outBand && bandEntry(outBand, line)) ?? total;
    out.push(...dashedMarkings(line, from, to, GUIDE_LINE_DASH, GUIDE_LINE_DASH_GAP, 'guide-line', MARKING_WIDTH, color));
  };
  const lefts = new Map<number, number[]>();
  connections.forEach((c, k) => {
    const use = lanesOf.get(c.from.segment)?.[c.from.laneIndex]?.use;
    if (c.alternate || !use || !isMotorUse(use)) return;
    if (c.turn === 'left' && c.waitStop === undefined && !c.uturnZone) {
      const list = lefts.get(c.from.segment) ?? [];
      list.push(k);
      lefts.set(c.from.segment, list);
    }
    // 车道横向位置各自相对所在路段中线，只有掉头回到同一路段时才能相减
    if (c.turn === 'uturn' && c.from.segment === c.to.segment) {
      const lanes = lanesOf.get(c.from.segment);
      const a = lanes?.[c.from.laneIndex];
      const b = lanes?.[c.to.laneIndex];
      if (!lanes || !a || !b) return;
      if (medianBetween(lanes, a, b) > WIDE_STRIP) draw(k, 'yellow');
    }
  });
  for (const ks of lefts.values()) {
    if (new Set(ks.map((k) => connections[k]!.from.laneIndex)).size < 2) continue;
    for (const k of ks) draw(k, 'white');
  }
  return out;
}

/** 路口里面的标线：人行横道线、待行区（两侧边线都画，GB 5768.3-2025 图 10）和导向线。 */
export function junctionMarkings(layout: JunctionLayout, connections: readonly LaneConnection[]): Marking[] {
  if (layout.gore) return goreMarkings(layout.gore);
  const lanesOf = new Map(layout.arms.map((a) => [a.segmentId, armLaneTable(a)]));
  const widthOf = (c: LaneConnection) => lanesOf.get(c.from.segment)?.[c.from.laneIndex]?.width ?? 3.5;
  const crossings = junctionCrossings(layout);
  const out: Marking[] = [...crosswalkMarkings(layout)];
  // 边线走出驶入臂人行横道远边处的弧长：待行区边线从这里画起；驶入臂没有人行横道时为 0
  const startOf = (e: EdgeLine) => {
    const band = bandOf(crossings.bands, connections[e.k]!);
    return band ? (bandExit(band, e.line) ?? e.line.lengths[e.line.lengths.length - 1]!) : 0;
  };
  // 同一进口道的左转待转区和直行待行区分开画：两者从人行横道远边（没有人行横道时从停止线）并排出发后分开，不共用边线
  const zones = new Map<string, number[]>();
  connections.forEach((c, k) => {
    // 额外落点与默认落点共用一块待转区，只按默认落点画
    if (c.waitStop === undefined || c.alternate) return;
    const key = `${c.from.segment}:${c.turn}`;
    const list = zones.get(key) ?? [];
    list.push(k);
    zones.set(key, list);
  });
  for (const ks of zones.values()) {
    const white = connections[ks[0]!]!.turn === 'straight';
    const walked = bandOf(crossings.bands, connections[ks[0]!]!) !== null;
    const lead = walked ? 0 : WAITING_ZONE_LEAD;
    for (const e of edgeLines(connections, ks, lanesOf, lead, white)) {
      const to = alongEdge(e, connections[e.k]!.waitStop! + lead);
      out.push(...dashedMarkings(e.line, startOf(e), to, WAITING_ZONE_DASH, WAITING_ZONE_DASH_GAP, 'waiting-zone', MARKING_WIDTH, e.color));
    }
    for (const k of ks) {
      const c = connections[k]!;
      const s = c.waitStop!;
      const p = pointAt(c.path, s);
      const q = pointAt(c.path, Math.min(s + 0.5, c.path.lengths[c.path.lengths.length - 1]!));
      const n = rightNormal(normalize(sub(xy(q), xy(p))));
      const half = widthOf(c) / 2;
      out.push({
        kind: 'waiting-zone-stop',
        color: 'white',
        width: WAITING_ZONE_STOP_WIDTH,
        points: [
          { x: p.x - n.x * half, y: p.y - n.y * half, z: p.z },
          { x: p.x + n.x * half, y: p.y + n.y * half, z: p.z },
        ],
      });
    }
  }
  out.push(...guideLines(connections, lanesOf, crossings.bands));
  out.push(...ringIslandMarkings(layout));
  return out;
}
