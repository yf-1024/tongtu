import type { GeometryCache } from '../core/geometry/GeometryCache';
import type { Vec3 } from '../core/math/types';
import type { EdgeTraffic } from '../sim/engine/edgeStats';
import { EDGE_LANE, type LaneGraph } from '../sim/graph/types';

// 分析图层（拥堵、流量）的数据到颜色（docs/modules/vehicles.md"分析图层"）：按机动车道画，路口内的连接边不画。
// 分档依据见 docs/modules/vehicles.md。

export type TrafficLayerKind = 'congestion' | 'flow';
/** 着色单位：每条车道各自一种颜色，或同一有向路段（一条路的一个行驶方向）的车道共用汇总后的一种颜色。 */
export type TrafficLayerBy = 'road' | 'lane';

export interface LegendBand {
  readonly label: string;
  /** 十六进制 sRGB 颜色。 */
  readonly color: number;
}

/** 路况五档的名称和颜色（docs/design/ui-style.md 路况色）。路段按车速比、路口按延误各自分档，共用这套名称和颜色。 */
export const TRAFFIC_LEVELS: readonly LegendBand[] = [
  { label: '畅通', color: 0x3fb950 },
  { label: '基本畅通', color: 0xa3c93a },
  { label: '轻度拥堵', color: 0xf2b631 },
  { label: '中度拥堵', color: 0xf27a2e },
  { label: '严重拥堵', color: 0xe5484d },
];

export interface TrafficLayerLegend {
  readonly title: string;
  readonly bands: readonly LegendBand[];
}

/**
 * 拥堵分档：车速比（平均车速 ÷ 限速）大于 above 的第一档，即下限不含、上限含。
 * 五档分界按 GB/T 33171-2016 表 2，颜色用 docs/design/ui-style.md 的路况色。末档用 -Infinity，让车速比为 0 也能落到严重拥堵。
 */
export const CONGESTION_BANDS: readonly (LegendBand & { readonly above: number })[] = [
  { above: 0.7, ...TRAFFIC_LEVELS[0]! },
  { above: 0.5, ...TRAFFIC_LEVELS[1]! },
  { above: 0.4, ...TRAFFIC_LEVELS[2]! },
  { above: 0.3, ...TRAFFIC_LEVELS[3]! },
  { above: Number.NEGATIVE_INFINITY, ...TRAFFIC_LEVELS[4]! },
];

/** 流量分档（辆/小时/车道）：不低于 min 的第一档；1400 约为一条车道的设计通行能力（CJJ 37 表 4.3.2）。 */
export const FLOW_BANDS: readonly (LegendBand & { readonly min: number })[] = [
  { min: 1400, label: '≥ 1400', color: 0x6a1fb5 },
  { min: 900, label: '900～1400', color: 0x2f4fd0 },
  { min: 500, label: '500～900', color: 0x3d8bf0 },
  { min: 200, label: '200～500', color: 0x7cc0f5 },
  { min: 0, label: '0～200', color: 0xc6e6ff },
];

export const TRAFFIC_LAYER_LEGENDS: Record<TrafficLayerKind, TrafficLayerLegend> = {
  congestion: { title: '拥堵（平均车速 ÷ 限速）', bands: CONGESTION_BANDS },
  flow: { title: '流量（辆/小时/车道）', bands: FLOW_BANDS },
};

/** 整体车速比所在的路况档（信息面板概览页和右上路况条共用）；没有车（null）时为 null。 */
export function congestionBand(speedRatio: number | null): (typeof CONGESTION_BANDS)[number] | null {
  return speedRatio === null ? null : CONGESTION_BANDS.find((b) => speedRatio > b.above)!;
}

/** 没有观测到的车道（车速比为 NaN）按畅通画，图例只有五档。 */
export function congestionColor(speedRatio: number): number {
  if (Number.isNaN(speedRatio)) return CONGESTION_BANDS[0]!.color;
  return CONGESTION_BANDS.find((b) => speedRatio > b.above)!.color;
}

/** 没有车的车道流量为 0，落到最低一档。 */
export function flowColor(flow: number): number {
  return FLOW_BANDS.find((b) => flow >= b.min)!.color;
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
  /** 每条车道边的宽度（米），色带按它取宽。 */
  readonly width: Float64Array;
  /** 第 i 条车道的点是 pointStart[i] … pointStart[i+1]-1。 */
  readonly pointStart: Uint32Array;
  readonly points: Float64Array;
}

/** 进口道、出口道展宽插进来的车道在基本横断面里宽度是 0，真实宽度只在端部布置里，图层沿用原来的固定宽度。 */
const WIDENED_LANE_WIDTH = 2;

/** 抽出图层要画的车道（复制，不引用车道图的数组）。车道宽从几何缓存取。 */
export function layerLanes(g: LaneGraph, cache: GeometryCache): LayerLanes {
  const edges: number[] = [];
  const groups = new Map<number, number>();
  const group: number[] = [];
  const width: number[] = [];
  let total = 0;
  for (let e = 0; e < g.bikeEdgeStart; e++) {
    const n = g.pointStart[e + 1]! - g.pointStart[e]!;
    if (g.edgeKind[e] !== EDGE_LANE || n < 2) continue;
    edges.push(e);
    const lane = cache.getSegment(g.edgeSegment[e]!)!.lanes.find((l) => l.laneIndex === g.edgeLane[e]!)!;
    width.push(lane.width > 0 ? lane.width : WIDENED_LANE_WIDTH);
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
    width: Float64Array.from(width),
    pointStart,
    points,
  };
}

export interface LayerRibbon {
  readonly points: Vec3[];
  /** 色带宽度（米）。 */
  readonly width: number;
}

/** 按车道宽的 60% 画窄条，相邻车道的色带之间露出路面。 */
const LANE_STRIP_RATIO = 0.6;

/**
 * 每条车道一条色带，给渲染层建几何。按道路画满车道宽，同组相邻车道的色带拼成一整条；
 * 按车道画 60% 宽，一条条分开。
 */
export function laneCurves(lanes: LayerLanes, by: TrafficLayerBy): LayerRibbon[] {
  const ratio = by === 'lane' ? LANE_STRIP_RATIO : 1;
  const out: LayerRibbon[] = [];
  const p = lanes.points;
  for (let i = 0; i < lanes.edges.length; i++) {
    const pts: Vec3[] = [];
    for (let k = lanes.pointStart[i]!; k < lanes.pointStart[i + 1]!; k++) pts.push({ x: p[k * 3]!, y: p[k * 3 + 1]!, z: p[k * 3 + 2]! });
    out.push({ points: pts, width: lanes.width[i]! * ratio });
  }
  return out;
}

/**
 * 按道路汇总每个有向路段的车速比和流量：车速比取有观测的车道里最低的一个（转向专用车道排长队时整条路显示拥堵，
 * 要看是哪条车道用"按车道"；按流量加权会因堵住的车道放不出车、权重近 0 而掩盖拥堵），全没有观测为 NaN；
 * 流量按长度加权平均，仍是辆/小时/车道。
 */
function roadTraffic(lanes: LayerLanes, traffic: EdgeTraffic): { speedRatio: Float64Array; flow: Float64Array } {
  const n = lanes.groupCount;
  const speedRatio = new Float64Array(n).fill(NaN);
  const flowSum = new Float64Array(n);
  const length = new Float64Array(n);
  for (let i = 0; i < lanes.edges.length; i++) {
    const e = lanes.edges[i]!;
    const k = lanes.group[i]!;
    flowSum[k]! += traffic.flow[e]! * lanes.length[i]!;
    length[k]! += lanes.length[i]!;
    const ratio = traffic.speedRatio[e]!;
    if (!Number.isNaN(ratio) && !(ratio >= speedRatio[k]!)) speedRatio[k] = ratio;
  }
  const flow = new Float64Array(n);
  for (let k = 0; k < n; k++) flow[k] = flowSum[k]! / length[k]!;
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
