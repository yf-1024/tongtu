import type { Vec2, Vec3 } from '../math/types';
import { offsetPolyline } from '../math/polyline';
import { dot, normalize, rightNormal, sub, withZ } from '../math/vec';
import { type LaneInfo, isMotorUse } from '../network/crossSections';
import {
  MARKING_WIDTH,
  STOP_LINE_SETBACK,
  STOP_LINE_WIDTH,
  WAITING_ZONE_DASH,
  WAITING_ZONE_DASH_GAP,
  WAITING_ZONE_STOP_WIDTH,
} from './constants';
import { dashedMarkings, pointAt } from './controlMarkings';
import { bandExit, bandOf } from './crossingBands';
import { crosswalkMarkings, junctionCrossings } from './crossings';
import { polyline3 } from './frames';
import { goreMarkings } from './gore';
import type { JunctionLayout } from './junctionLayout';
import { armLaneTable } from './laneConnections';
import type { LaneConnection, Marking, MarkingColor, Polyline3 } from './types';

// 路口里面的标线（docs/modules/junction-markings.md）：人行横道线（crossings.ts）、左转待转区、直行待行区；分合流节点是三角区的边缘线和 V 形线（gore.ts）。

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

/** 路口里面的标线：人行横道线和待行区（两侧边线都画，GB 5768.3-2025 图 10）。不画左转导向线（GB 5768.3-2025 第 5.6 节为"可设置"）。 */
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
  return out;
}
