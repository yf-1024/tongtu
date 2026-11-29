import type { Vec3 } from '../core/math/types';
import type { EdgeTraffic } from '../sim/engine/edgeStats';
import { EDGE_LANE, type LaneGraph } from '../sim/graph/types';

// 分析图层（拥堵、流量）的数据到颜色（docs/modules/vehicles.md"路段统计"）：按机动车道画，路口内的连接边不画。
// 分档依据见任务说明 M8-A1 和 docs/modules/vehicles.md。

export type TrafficLayerKind = 'congestion' | 'flow';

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
  /** 第 i 条车道的点是 pointStart[i] … pointStart[i+1]-1。 */
  readonly pointStart: Uint32Array;
  readonly points: Float64Array;
}

/** 抽出图层要画的车道（复制，不引用车道图的数组）。 */
export function layerLanes(g: LaneGraph): LayerLanes {
  const edges: number[] = [];
  let total = 0;
  for (let e = 0; e < g.bikeEdgeStart; e++) {
    const n = g.pointStart[e + 1]! - g.pointStart[e]!;
    if (g.edgeKind[e] !== EDGE_LANE || n < 2) continue;
    edges.push(e);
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
  return { motorEdgeCount: g.bikeEdgeStart, edges: Int32Array.from(edges), pointStart, points };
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
 * 每条车道的颜色。traffic 来自 Worker 消息（入口，architecture.md 第 14 节）：数组长度与车道图的机动车边数不符时返回 null，
 * 由调用方报错。
 */
export function layerColors(kind: TrafficLayerKind, lanes: LayerLanes, traffic: EdgeTraffic): Uint32Array | null {
  if (traffic.speedRatio.length !== lanes.motorEdgeCount || traffic.flow.length !== lanes.motorEdgeCount) return null;
  const out = new Uint32Array(lanes.edges.length);
  for (let i = 0; i < out.length; i++) {
    const e = lanes.edges[i]!;
    out[i] = kind === 'congestion' ? congestionColor(traffic.speedRatio[e]!) : flowColor(traffic.flow[e]!);
  }
  return out;
}
