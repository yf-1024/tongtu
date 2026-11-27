import { VEHICLE_CAR } from '../../../core/vehicleTypes';
import { TURN_UTURN } from '../../graph/types';
import type { Gateways } from '../demand/gateways';
import type { EngineState } from '../state';
import type { RouteGraph } from './routeGraph';

// 掉头出行的路线（docs/modules/routing.md"掉头出行"）：起点 → 有向路段 A → 掉头 → 对向路段 B → 终点。
// A、B 是同一路段的两个方向，A 的终点节点有小客车能走的掉头连接（路口的掉头段、路段中间的掉头开口）。

const GOALS = new WeakMap<Gateways, Int32Array>();

/** 有向路段 → 以它为驶入车道的出入口（没有为 -1）；同一有向路段是几个出入口的驶入车道时取编号最小的。按出入口对象缓存。 */
export function gatewayOfDs(gw: Gateways, dsCount: number): Int32Array {
  let goals = GOALS.get(gw);
  if (!goals || goals.length !== dsCount) {
    goals = new Int32Array(dsCount).fill(-1);
    for (let i = gw.count - 1; i >= 0; i--) if (gw.inDs[i]! >= 0) goals[gw.inDs[i]!] = i;
    GOALS.set(gw, goals);
  }
  return goals;
}

/** 试过的候选个数：每个候选要寻路两次，超过后按普通出行处理。 */
const ATTEMPTS = 3;

export class ViaRoute {
  /** 可以掉头的有向路段对：from 是进口方向，to 是它的对向。 */
  readonly from: Int32Array;
  readonly to: Int32Array;
  /** plan 成功后：路线、长度、终点出入口、所用的掉头对。 */
  path = new Int32Array(64);
  length = 0;
  dest = -1;
  usedFrom = -1;
  usedTo = -1;

  constructor(
    rg: RouteGraph,
    private readonly maxLegSegments: number,
  ) {
    const from: number[] = [];
    const to: number[] = [];
    const bit = 1 << TURN_UTURN;
    for (let a = 0; a < rg.count; a++) {
      for (let k = rg.succStart[a]!; k < rg.succStart[a + 1]!; k++) {
        const b = rg.succ[k]!;
        if (rg.dsSegment[b] !== rg.dsSegment[a] || rg.dsDirection[b] === rg.dsDirection[a]) continue;
        if ((rg.succTurns[k]! & bit) === 0 || (rg.succVehicleTypes[k]! & (1 << VEHICLE_CAR)) === 0) continue;
        from.push(a);
        to.push(b);
      }
    }
    this.from = Int32Array.from(from);
    this.to = Int32Array.from(to);
  }

  get pairCount(): number {
    return this.from.length;
  }

  /**
   * 出发时：从 pick 起依次试几个掉头对，起点到 A、B 到终点都有路线时成功。
   * B 到不了 dest 时改去从 B 出发最近的出入口（常是来路的出入口）。成功时结果在 path、length、dest、usedFrom、usedTo。
   */
  plan(st: EngineState, src: number, dest: number, seed: number, type: number, pick: number): boolean {
    const n = this.from.length;
    if (n === 0) return false;
    const stride = Math.floor(n / ATTEMPTS) + 1;
    for (let k = 0; k < Math.min(ATTEMPTS, n); k++) {
      const i = (pick + k * stride) % n;
      if (this.planFixed(st, src, -1, this.from[i]!, this.to[i]!, dest, seed, type)) return true;
    }
    return false;
  }

  /** 从 src（firstLane ≥ 0 时第一个转向只能走这条车道边的后继）经掉头对 a → b 到 dest。 */
  planFixed(st: EngineState, src: number, firstLane: number, a: number, b: number, dest: number, seed: number, type: number): boolean {
    const { search, edgeStats, gateways } = st;
    // 车头在实线区里（firstLane ≥ 0）且已在 a 上：只能走所在车道的后继，这条车道接不上 b 就不能掉头
    if (src === a && firstLane >= 0 && !st.nav.laneReaches(firstLane, b)) return false;
    st.routeBudget--;
    if (!search.search(src, a, edgeStats.dsTime, seed, firstLane, type) || search.pathLength > this.maxLegSegments) return false;
    const first = search.pathLength;
    this.ensure(first + 1);
    this.path.set(search.path.subarray(0, first));
    st.routeBudget--;
    let goal = dest;
    let ok = search.search(b, gateways.inDs[dest]!, edgeStats.dsTime, seed, -1, type);
    if (!ok) {
      goal = search.nearestGoal(b, gatewayOfDs(gateways, st.rg.count), -1, edgeStats.dsTime, seed, -1, type);
      ok = goal >= 0;
    }
    if (!ok) return false;
    const second = search.pathLength;
    this.ensure(first + second);
    this.path.set(search.path.subarray(0, second), first);
    this.length = first + second;
    this.dest = goal;
    this.usedFrom = a;
    this.usedTo = b;
    return true;
  }

  private ensure(n: number): void {
    if (n <= this.path.length) return;
    const grown = new Int32Array(Math.max(n, this.path.length * 2));
    grown.set(this.path);
    this.path = grown;
  }
}
