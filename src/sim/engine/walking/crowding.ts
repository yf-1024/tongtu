import { WALK_CROSSWALK, type WalkGraph } from '../../graph/walkTypes';

// 人行道的拥挤（docs/modules/walk-trips.md"通行能力"）：每条人行道、转角边上的人数，按人均面积定走上这条边的人的速度上限，
// 按近一段时间的平均人数定服务水平。依据 CJJ 37-2012（2016 年版）表 4.5.2 人行道服务水平分级。

/** 服务水平一、二、三级的人均面积下限（m²/人），低于三级下限为四级。 */
const LEVEL_AREA = [2.0, 1.2, 0.5] as const;
/** 人均面积到速度上限的折线（m²/人 → m/s）：表 4.5.2 各级的步行速度；2.0～4.0 从 1.1 升到 1.5 是游戏取值，让速度连续变化；0 处取提案第 5 节的下限 0.3 m/s。 */
const CAP_AREA = [0, 0.5, 1.2, 2.0, 4.0] as const;
const CAP_SPEED = [0.3, 0.8, 1.0, 1.1, 1.5] as const;
/**
 * 算人均面积时边长至少按这么长（米）：转角、横道端的连接边只有一两米，按实长算时一个人的人均面积也不到 4 m²，
 * 独自走也会被限速；人走路时占用前方一段人行道，短边按这段长度算。游戏取值。
 */
const AREA_MIN_LENGTH = 10;
/** 服务水平按这么长时间（秒）的指数平均人数算，不随一个人进出跳变。 */
const LEVEL_SECONDS = 60;

/** 人均面积 area（m²/人）时的速度上限（m/s）；area ≥ 4.0 时不限（Infinity）。 */
export function crowdSpeedCap(area: number): number {
  if (area >= CAP_AREA[4]) return Infinity;
  let i = 0;
  while (area > CAP_AREA[i + 1]!) i++;
  const f = (area - CAP_AREA[i]!) / (CAP_AREA[i + 1]! - CAP_AREA[i]!);
  return CAP_SPEED[i]! + f * (CAP_SPEED[i + 1]! - CAP_SPEED[i]!);
}

/** 人均面积 area（m²/人）的服务水平：1～4 级。 */
export function serviceLevel(area: number): 1 | 2 | 3 | 4 {
  if (area >= LEVEL_AREA[0]) return 1;
  if (area >= LEVEL_AREA[1]) return 2;
  if (area >= LEVEL_AREA[2]) return 3;
  return 4;
}

/** 每条人行道、转角边上的人数和近一段时间的平均人数。横道边不计（横道上的人在 Pedestrians 里）。 */
export class Crowding {
  /** 每条边算人均面积用的面积（max(长度, AREA_MIN_LENGTH) × 有效宽度，m²）。 */
  private readonly area: Float64Array;
  /** 现在在这条边上的人数。 */
  readonly count: Int32Array;
  /** 平均人数和它对应的时刻。 */
  private readonly mean: Float64Array;
  private readonly meanTime: Float64Array;

  constructor(private readonly walk: WalkGraph) {
    const n = walk.edgeCount;
    this.area = new Float64Array(n);
    for (let e = 0; e < n; e++) this.area[e] = Math.max(walk.edgeLength[e]!, AREA_MIN_LENGTH) * walk.edgeWidth[e]!;
    this.count = new Int32Array(n);
    this.mean = new Float64Array(n);
    this.meanTime = new Float64Array(n);
  }

  /** 是否计拥挤（人行道、转角边）。 */
  counts(e: number): boolean {
    return this.walk.edgeKind[e] !== WALK_CROSSWALK;
  }

  /** 一个人在 t 走上边 e：返回按走上后的人数算的速度上限（m/s）。 */
  enter(e: number, t: number): number {
    this.settle(e, t);
    const n = ++this.count[e]!;
    return crowdSpeedCap(this.area[e]! / n);
  }

  /** 一个人在 t 离开边 e。 */
  leave(e: number, t: number): void {
    this.settle(e, t);
    this.count[e]!--;
  }

  /** 边 e 在 t 的服务水平（按平均人数）；横道边为 0。 */
  level(e: number, t: number): 0 | 1 | 2 | 3 | 4 {
    if (!this.counts(e)) return 0;
    const m = this.meanAt(e, t);
    return m > 0 ? serviceLevel(this.area[e]! / m) : 1;
  }

  /** 换图：old 的边 oe 的平均人数接到本图的边 e 上（人数由走上新边的人重新计）。 */
  inheritMean(e: number, old: Crowding, oe: number, t: number): void {
    this.mean[e] = old.meanAt(oe, t);
    this.meanTime[e] = t;
  }

  private meanAt(e: number, t: number): number {
    const n = this.count[e]!;
    return n + (this.mean[e]! - n) * Math.exp(-(t - this.meanTime[e]!) / LEVEL_SECONDS);
  }

  /** 人数要变之前，把平均人数推进到 t。 */
  private settle(e: number, t: number): void {
    this.mean[e] = this.meanAt(e, t);
    this.meanTime[e] = t;
  }
}
