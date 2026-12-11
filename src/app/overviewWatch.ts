import type { RoadNetwork } from '../core/network/RoadNetwork';
import type { NodeId, RoadClass } from '../core/network/types';
import { ROAD_CLASS_NAMES } from '../ui/roadClassNames';
import { ROAD_CLASS_RANK } from '../sim/graph/types';
import type { BusyJunction } from '../sim/engine/junctionStats';
import { isBusyLevel, levelOfDelay, type JunctionLevel } from './junctionLevels';
import { type TrendValues, TrendHistory } from './trendHistory';
import type { TrafficSim } from './TrafficSim';

// 信息面板概览页的数据：整体车速比、最堵的路口、和 5 分钟前的对比。概览页打开时按 OPEN_INTERVAL 查询，
// 关着时按 CLOSED_INTERVAL 查询，让 5 分钟前的对比一直有数据。

/** 最堵路口列几个。 */
export const BUSIEST_COUNT = 3;
const OPEN_INTERVAL = 2;
const CLOSED_INTERVAL = 10;
/** 查询等这么久（真实秒）还没结果就重发。 */
const RETRY_AFTER = 5;

export interface BusiestJunctionRow {
  readonly node: NodeId;
  /** 如"主干路 × 次干路"。 */
  readonly name: string;
  readonly delay: number;
  /** 排队最长的进口的排队长度（米）。 */
  readonly queueLength: number;
  /** 按平均延误分的档，名称和颜色与路段路况色同一套（junctionLevels.ts）。 */
  readonly level: JunctionLevel;
}

export interface OverviewInfo {
  /** 整体车速比（平均车速 ÷ 限速）；路网上没有车时为 null。 */
  readonly speedRatio: number | null;
  readonly busiest: readonly BusiestJunctionRow[];
  /** 5 分钟前的值；模拟还没运行满 5 分钟时为 null。 */
  readonly before: TrendValues | null;
}

/** 路口名：进口里等级最高的两条路，"主干路 × 次干路"；只有一条路时写"主干路路口"。 */
export function junctionName(network: RoadNetwork, node: NodeId): string {
  const classes: RoadClass[] = [];
  for (const id of network.getNode(node)?.segments ?? []) {
    const seg = network.getSegment(id);
    const cross = seg && network.getCrossSection(seg.crossSectionId);
    if (cross) classes.push(cross.roadClass);
  }
  classes.sort((a, b) => ROAD_CLASS_RANK[b] - ROAD_CLASS_RANK[a]);
  if (classes.length < 2) return classes[0] ? `${ROAD_CLASS_NAMES[classes[0]]}路口` : '路口';
  return `${ROAD_CLASS_NAMES[classes[0]!]} × ${ROAD_CLASS_NAMES[classes[1]!]}`;
}

/** 只列轻度拥堵及以上（平均延误超过 20 秒/车）的路口，门槛和颜色由 junctionLevels.ts 决定。 */
export function busiestRows(busy: readonly BusyJunction[], network: RoadNetwork): BusiestJunctionRow[] {
  return busy.flatMap((b) => {
    const level = levelOfDelay(b.delay);
    if (!isBusyLevel(level) || !network.getNode(b.node)) return [];
    return [{ node: b.node, name: junctionName(network, b.node), delay: b.delay, queueLength: b.queueLength, level }];
  });
}

export class OverviewWatch {
  private readonly history = new TrendHistory();
  private timer = 0;
  /** 已发出、还没收到结果的查询已等待的真实时间（秒）；null 表示没有在等。换地图后旧请求的回调不会再来，等太久就重发。 */
  private waited: number | null = null;
  private serial = 0;
  private wasOpen = false;

  constructor(
    private readonly traffic: TrafficSim,
    private readonly network: () => RoadNetwork,
    /** 当前的统计：车速、出行时间、模拟时间、车辆数。 */
    private readonly latest: () => { simTime: number; averageSpeedKmh: number; averageTripTime: number; vehicles: number } | null,
    private readonly push: (overview: OverviewInfo | null) => void,
  ) {}

  /** 每帧调用：realDt 是真实时间（秒）；open 为概览页是否打开。 */
  frame(open: boolean, realDt: number): void {
    // 刚打开概览页时马上查一次，不等关着时的 10 秒定时
    if (open && !this.wasOpen) this.timer = 0;
    this.wasOpen = open;
    this.timer -= realDt;
    if (this.waited !== null) {
      this.waited += realDt;
      if (this.waited < RETRY_AFTER) return;
    }
    if (this.timer > 0 && this.waited === null) return;
    this.timer = open ? OPEN_INTERVAL : CLOSED_INTERVAL;
    this.waited = 0;
    const serial = ++this.serial;
    this.traffic.inspectOverview(BUSIEST_COUNT, (overview) => {
      // 重发后旧请求的回调晚到时丢弃
      if (serial !== this.serial) return;
      this.waited = null;
      const info = this.latest();
      // 查询成功但还没有车速比、而且已经有车时 2 秒后再查，别等关着时 10 秒的定时；查询出错（结果为 null）不加速
      if (overview !== null && overview.speedRatio === null && info !== null && info.vehicles > 0) this.timer = Math.min(this.timer, OPEN_INTERVAL);
      if (!overview || !info) {
        this.push(null);
        return;
      }
      const now: TrendValues = {
        speedRatio: overview.speedRatio,
        speedKmh: info.averageSpeedKmh,
        tripTime: info.averageTripTime > 0 ? info.averageTripTime : null,
      };
      // 先取 5 分钟前的值再记录这一份：记录会丢掉比对比基准更早的采样
      const before = this.history.before(info.simTime);
      this.history.record(info.simTime, now);
      this.push({ speedRatio: overview.speedRatio, busiest: busiestRows(overview.busiest, this.network()), before });
    });
  }
}
