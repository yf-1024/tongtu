import { approachShortName, compassName } from '../core/geometry/directions';
import type { Vec2 } from '../core/math/types';
import type { JunctionStats } from '../sim/engine/junctionStats';
import type { RoadUse } from '../sim/engine/roadUse';

// 路段用车、路口统计的面板数据（纯计算，docs/modules/sim-engine.md"路段用车与路口统计"）。

/** 各起终点组的颜色（十六进制 sRGB），按车数从多到少。 */
export const GROUP_COLORS: readonly number[] = [0x3d8bf0, 0xf59e0b, 0x2ecc71, 0xb06af0, 0xe74c3c];

export interface RoadUsePanel {
  readonly kind: 'road';
  readonly segment: number;
  readonly directions: readonly {
    /** 行驶方向，如"向东"。 */
    readonly name: string;
    readonly count: number;
    /** 占当前路网机动车数的百分比（整数）。 */
    readonly percent: number;
    readonly groups: readonly { readonly color: number; readonly originNode: number; readonly destNode: number; readonly count: number }[];
  }[];
  readonly totalVehicles: number;
}

export interface JunctionPanel {
  readonly kind: 'junction';
  readonly node: number;
  readonly approaches: readonly {
    /** 如"南进口"。两条臂在同一个八方位时名称相同，用 segment、direction 区分。 */
    readonly name: string;
    readonly segment: number;
    readonly direction: number;
    readonly queueCount: number;
    readonly queueLength: number;
    readonly delay: number | null;
    readonly left: number;
    readonly straight: number;
    readonly right: number;
    readonly uturn: number;
    /** 排队最长的进口（排队长度大于 0 时只有一个）。 */
    readonly worst: boolean;
  }[];
}

export type RoadAnalysisPanel = RoadUsePanel | JunctionPanel;

/** 折线上从 from 起沿 step 方向、离它至少 distance 米的第一个点（都不够远时取折线端点）：用来量方位。 */
function pointAway(points: readonly Vec2[], from: number, step: 1 | -1, distance: number): Vec2 {
  const p = points[from]!;
  let i = from + step;
  while (i + step >= 0 && i + step < points.length && Math.hypot(points[i]!.x - p.x, points[i]!.y - p.y) < distance) i += step;
  return points[Math.min(points.length - 1, Math.max(0, i))]!;
}

/** 有向路段在行驶方向上的方位角（从正东起逆时针，弧度）；direction 0 从 start 到 end，1 反向。 */
export function headingAngle(centerline: readonly Vec2[], direction: number): number {
  const from = direction === 0 ? 0 : centerline.length - 1;
  const a = centerline[from]!;
  const b = pointAway(centerline, from, direction === 0 ? 1 : -1, 10);
  return Math.atan2(b.y - a.y, b.x - a.x);
}

/** 进口名，如"南进口"：按车辆驶来的方向写，即臂从节点伸出的方位角。direction 是车辆驶入节点时在路段上的方向（0 时节点在 end）。 */
export function approachName(centerline: readonly Vec2[], direction: number): string {
  const from = direction === 0 ? centerline.length - 1 : 0;
  const node = centerline[from]!;
  const other = pointAway(centerline, from, direction === 0 ? -1 : 1, 10);
  return approachShortName(Math.atan2(other.y - node.y, other.x - node.x));
}

export function headingName(centerline: readonly Vec2[], direction: number): string {
  return `向${compassName(headingAngle(centerline, direction))}`;
}

export function roadUsePanel(use: RoadUse, name: (direction: number) => string): RoadUsePanel {
  return {
    kind: 'road',
    segment: use.segment,
    totalVehicles: use.totalVehicles,
    directions: use.directions.map((d) => ({
      name: name(d.direction),
      count: d.count,
      percent: use.totalVehicles > 0 ? Math.round((d.count / use.totalVehicles) * 100) : 0,
      groups: d.groups.map((g, i) => ({ color: GROUP_COLORS[i % GROUP_COLORS.length]!, originNode: g.originNode, destNode: g.destNode, count: g.count })),
    })),
  };
}

export function junctionPanel(stats: JunctionStats, name: (segment: number, direction: number) => string): JunctionPanel {
  const longest = Math.max(0, ...stats.approaches.map((a) => a.queueLength));
  let marked = false;
  return {
    kind: 'junction',
    node: stats.node,
    approaches: stats.approaches.map((a) => {
      const worst = !marked && longest > 0 && a.queueLength === longest;
      if (worst) marked = true;
      return { name: name(a.segment, a.direction), segment: a.segment, direction: a.direction, queueCount: a.queueCount, queueLength: a.queueLength, delay: a.delay, left: a.left, straight: a.straight, right: a.right, uturn: a.uturn, worst };
    }),
  };
}
