import type { Vec3 } from '../core/math/types';
import type { EdgeTraffic } from '../sim/engine/edgeStats';
import { EDGE_LANE, type LaneGraph } from '../sim/graph/types';

// 分析图层（拥堵、流量）的数据到颜色（docs/modules/vehicles.md"路段统计"）：按机动车道画，路口内的连接边不画。
// 分档依据见任务说明 M8-A1 和 docs/modules/vehicles.md。

export type TrafficLayerKind = 'congestion' | 'flow';
/** 着色单位：每条车道各自一种颜色，或同一有向路段（一条路的一个行驶方向）的车道共用汇总后的一种颜色。 */
export type TrafficLayerBy = 'road' | 'lane';

export interface LegendBand {
  readonly label: string;
  /** 十六进制 sRGB 颜色。 */
  readonly color: number;
}

export interface TrafficLayerLegend {
  readonly title: string;
  readonly bands: readonly LegendBand[];
}

const NO_TRAFFIC = 0x9a9a9a;

/** 拥堵分档：车速比（平均车速 ÷ 限速）不低于 min 的第一档。参考国内路段运行状况五级分级按主干路换算，"畅通"含"基本畅通"。 */
export const CONGESTION_BANDS: readonly (LegendBand & { readonly min: number })[] = [
  { min: 0.5, label: '畅通', color: 0x35d06b },
  { min: 0.35, label: '缓行', color: 0xffd23f },
  { min: 0.25, label: '拥堵', color: 0xff3b30 },
  { min: 0, label: '严重拥堵', color: 0x8e0f1f },
];

/** 流量分档（辆/小时/车道）：不低于 min 的第一档；1400 约为一条车道的设计通行能力（CJJ 37 表 4.3.2）。 */
export const FLOW_BANDS: readonly (LegendBand & { readonly min: number })[] = [
  { min: 1400, label: '≥ 1400', color: 0x6a1fb5 },
  { min: 900, label: '900～1400', color: 0x2f4fd0 },
  { min: 500, label: '500～900', color: 0x3d8bf0 },
  { min: 200, label: '200～500', color: 0x7cc0f5 },
  { min: 1, label: '1～200', color: 0xc6e6ff },
];

export const TRAFFIC_LAYER_LEGENDS: Record<TrafficLayerKind, TrafficLayerLegend> = {
  congestion: { title: '拥堵（平均车速 ÷ 限速）', bands: [...CONGESTION_BANDS, { label: '没有车', color: NO_TRAFFIC }] },
  flow: { title: '流量（辆/小时/车道）', bands: [...FLOW_BANDS, { label: '没有车', color: NO_TRAFFIC }] },
};

export function congestionColor(speedRatio: number): number {
  if (Number.isNaN(speedRatio)) return NO_TRAFFIC;
  return CONGESTION_BANDS.find((b) => speedRatio >= b.min)!.color;
}

export function flowColor(flow: number): number {
  return FLOW_BANDS.find((b) => flow >= b.min)?.color ?? NO_TRAFFIC;
}

/** 图层画的车道：车道图转移给 Worker 之前抽出来的机动车道边编号和折线点（core 坐标，扁平 xyz）。 */
export interface LayerLanes {
  /** 车道图的机动车边数（bikeEdgeStart），Worker 回来的数组长度应等于它。 */
  readonly motorEdgeCount: number;
  readonly edges: Int32Array;
  /** 每条车道所属有向路段的组号（0 起，连续），按道路着色时同组共用一种颜色。 */
  readonly group: Int32Array;
  readonly groupCount: number;
  /** 每条车道边的长度（米），汇总时的权重。 */
  readonly length: Float64Array;
  /** 第 i 条车道的点是 pointStart[i] … pointStart[i+1]-1。 */
  readonly pointStart: Uint32Array;
  readonly points: Float64Array;
}

/** 抽出图层要画的车道（复制，不引用车道图的数组）。 */
export function layerLanes(g: LaneGraph): LayerLanes {
  const edges: number[] = [];
  const groups = new Map<number, number>();
  const group: number[] = [];
  let total = 0;
  for (let e = 0; e < g.bikeEdgeStart; e++) {
    const n = g.pointStart[e + 1]! - g.pointStart[e]!;
    if (g.edgeKind[e] !== EDGE_LANE || n < 2) continue;
    edges.push(e);
    const key = g.edgeSegment[e]! * 2 + g.edgeDirection[e]!;
    if (!groups.has(key)) groups.set(key, groups.size);
    group.push(groups.get(key)!);
    total += n;
  }
  const pointStart = new Uint32Array(edges.length + 1);
  const points = new Float64Array(total * 3);
  let k = 0;
  edges.forEach((e, i) => {
    const a = g.pointStart[e]! * 3;
    const b = g.pointStart[e + 1]! * 3;
    points.set(g.points.subarray(a, b), k);
    k += b - a;
    pointStart[i + 1] = k / 3;
  });
  return {
    motorEdgeCount: g.bikeEdgeStart,
    edges: Int32Array.from(edges),
    group: Int32Array.from(group),
    groupCount: groups.size,
    length: Float64Array.from(edges, (e) => g.edgeLength[e]!),
    pointStart,
    points,
  };
}

/** 每条车道的折线，给渲染层建带子。 */
export function laneCurves(lanes: LayerLanes): Vec3[][] {
  const out: Vec3[][] = [];
  const p = lanes.points;
  for (let i = 0; i < lanes.edges.length; i++) {
    const pts: Vec3[] = [];
    for (let k = lanes.pointStart[i]!; k < lanes.pointStart[i + 1]!; k++) pts.push({ x: p[k * 3]!, y: p[k * 3 + 1]!, z: p[k * 3 + 2]! });
    out.push(pts);
  }
  return out;
}

/**
 * 按道路汇总每个有向路段的车速比和流量：车速比按"流量 × 长度"加权平均（路段上都没有流量时按长度），没有观测的车道不计，全没有为 NaN，
 * 这样一条车道排长队、其余车道畅通时，路段颜色偏向车多的车道；流量按长度加权平均，仍是辆/小时/车道。
 */
function roadTraffic(lanes: LayerLanes, traffic: EdgeTraffic): { speedRatio: Float64Array; flow: Float64Array } {
  const n = lanes.groupCount;
  const ratioSum = new Float64Array(n);
  const weight = new Float64Array(n);
  const lengthOnly = new Float64Array(n);
  const ratioByLength = new Float64Array(n);
  const flowSum = new Float64Array(n);
  const length = new Float64Array(n);
  for (let i = 0; i < lanes.edges.length; i++) {
    const e = lanes.edges[i]!;
    const k = lanes.group[i]!;
    const len = lanes.length[i]!;
    const flow = traffic.flow[e]!;
    const ratio = traffic.speedRatio[e]!;
    flowSum[k]! += flow * len;
    length[k]! += len;
    if (Number.isNaN(ratio)) continue;
    ratioSum[k]! += ratio * flow * len;
    weight[k]! += flow * len;
    ratioByLength[k]! += ratio * len;
    lengthOnly[k]! += len;
  }
  const speedRatio = new Float64Array(n);
  const flow = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    speedRatio[k] = weight[k]! > 0 ? ratioSum[k]! / weight[k]! : lengthOnly[k]! > 0 ? ratioByLength[k]! / lengthOnly[k]! : NaN;
    flow[k] = flowSum[k]! / length[k]!;
  }
  return { speedRatio, flow };
}

/**
 * 每条车道的颜色。traffic 来自 Worker 消息（入口，architecture.md 第 14 节）：数组长度与车道图的机动车边数不符时返回 null，
 * 由调用方报错。by 为 'road' 时同一有向路段的车道颜色相同。
 */
export function layerColors(kind: TrafficLayerKind, lanes: LayerLanes, traffic: EdgeTraffic, by: TrafficLayerBy = 'road'): Uint32Array | null {
  if (traffic.speedRatio.length !== lanes.motorEdgeCount || traffic.flow.length !== lanes.motorEdgeCount) return null;
  const out = new Uint32Array(lanes.edges.length);
  const road = by === 'road' ? roadTraffic(lanes, traffic) : null;
  for (let i = 0; i < out.length; i++) {
    const e = lanes.edges[i]!;
    const ratio = road ? road.speedRatio[lanes.group[i]!]! : traffic.speedRatio[e]!;
    const flow = road ? road.flow[lanes.group[i]!]! : traffic.flow[e]!;
    out[i] = kind === 'congestion' ? congestionColor(ratio) : flowColor(flow);
  }
  return out;
}
