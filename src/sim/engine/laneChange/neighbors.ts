import { pointAt } from '../../graph/query';
import { EDGE_LANE, type LaneGraph } from '../../graph/types';
import { idmAcceleration } from '../idm';
import type { EngineState } from '../state';

// 变道判定用到的查找：相邻车道上投影位置前后的车、车道间距、按 IDM 估计某辆车在给定前车下的加速度。
// 结果写在字段上，不返回对象。

/** 车道图里没有可用的路径点时（不应出现）使用的车道间距（米）。 */
const FALLBACK_SPACING = 3.5;

export class LaneNeighbors {
  /** 投影位置之前、之后最近的车（同一条边上）；没有为 -1。 */
  ahead = -1;
  behind = -1;
  /** 投影位置之后的车：本边上没有时取前驱边上最靠前的车；没有为 -1。 */
  follower = -1;
  /** 后车车头到投影位置车尾的距离（米）。 */
  followerGap = Infinity;
  /** 每条车道边到它左侧、右侧相邻车道的中心距离（米）；没有相邻车道为 0。 */
  readonly leftSpacing: Float64Array;
  readonly rightSpacing: Float64Array;

  constructor(private readonly st: EngineState) {
    const g = st.g;
    this.leftSpacing = new Float64Array(g.edgeCount);
    this.rightSpacing = new Float64Array(g.edgeCount);
    // 非机动车道的列（自行车边）也有左右相邻
    for (let e = 0; e < g.edgeCount; e++) {
      if (e >= g.laneEdgeCount && e < g.bikeEdgeStart) continue;
      const l = g.edgeLeft[e]!;
      if (l !== -1) this.leftSpacing[e] = laneSpacing(g, e, l);
      const r = g.edgeRight[e]!;
      if (r !== -1) this.rightSpacing[e] = laneSpacing(g, e, r);
    }
  }

  /**
   * 从车道边 from 换到相邻车道边 to 的横向距离（米）。按 from 自己的左右相邻取：相邻关系可以是单向的
   * （主线车道换入减速车道时，减速车道没有左侧相邻车道）。
   */
  spacing(from: number, to: number): number {
    return this.st.g.edgeLeft[from] === to ? this.leftSpacing[from]! : this.rightSpacing[from]!;
  }

  /**
   * 车头在边 t 的弧长 s、车长 len 的车在 t 上的前车和后车。弧长与 s 相同的车算前车（与 EdgeLists.insert 的顺序一致）。
   * 本边上没有后车时，看前驱边（路口连接边、延续的上游车道）上最靠前的车，取离得最近的一辆。
   */
  find(t: number, s: number, len: number): void {
    const { g, store, lists } = this.st;
    let behind = -1;
    let ahead = lists.rear[t]!;
    while (ahead !== -1 && store.s[ahead]! < s) {
      behind = ahead;
      ahead = store.ahead[ahead]!;
    }
    this.ahead = ahead;
    this.behind = behind;
    this.follower = behind;
    this.followerGap = behind === -1 ? Infinity : s - len - store.s[behind]!;
    if (behind !== -1) return;
    for (let k = g.predStart[t]!; k < g.predStart[t + 1]!; k++) {
      const p = g.pred[k]!;
      const f = lists.front[p]!;
      if (f === -1) continue;
      const gap = g.edgeLength[p]! - store.s[f]! + s - len;
      if (gap < this.followerGap) {
        this.followerGap = gap;
        this.follower = f;
      }
    }
  }
}

/** 车辆 slot 在边 e 上、前车间距 gap、前车车速 leaderSpeed 时的 IDM 加速度。 */
export function idmFor(st: EngineState, slot: number, e: number, gap: number, leaderSpeed: number): number {
  const { g, store, config: c } = st;
  const v = store.v[slot]!;
  return idmAcceleration(v, store.desiredSpeedOn(g, slot, e), gap, v - leaderSpeed, store.headway[slot]!, store.accel[slot]!, c.idmDecel, c.idmMinGap, c.idmDelta);
}

/** 两条相邻车道中点处的水平距离。车道图里没有宽度，横断面里两条相邻车道之间没有其他元素，所以中心距就是两者半宽之和。 */
function laneSpacing(g: LaneGraph, a: number, b: number): number {
  if (g.edgeKind[a] !== EDGE_LANE || g.edgeKind[b] !== EDGE_LANE) return FALLBACK_SPACING;
  const pa = pointAt(g, a, g.edgeLength[a]! / 2);
  const pb = pointAt(g, b, g.edgeLength[b]! / 2);
  const d = Math.hypot(pa.x - pb.x, pa.y - pb.y);
  return d > 0.5 && Number.isFinite(d) ? d : FALLBACK_SPACING;
}
