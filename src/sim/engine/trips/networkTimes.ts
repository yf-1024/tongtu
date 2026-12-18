import { BIKE_SPEED, type RoadTimes, WALK_SPEED } from '../../../core/trips/tripModel';
import { TURN_LEFT, TURN_NONE, TURN_RIGHT, TURN_STRAIGHT, TURN_UTURN } from '../../graph/types';
import type { EngineState } from '../state';
import { TimeSearch } from './timeSearch';

// 地块之间的路网用时表（docs/modules/parcel-trips.md"路网用时"）：每对地块的步行、骑车、开车用时（秒，门到门之间的路上部分），
// 在路网上按最短用时算。一次"轮"：对每个地块各算一遍三种方式的一对多最短用时，再填进表；每步只做固定数量的工作（预算），
// 算不完下一步接着算，不卡模拟步。预算按顶点数计、不看墙钟，同样的输入结果逐位相同。
// 一轮没算完时出行生成继续用上一张表；上一张表没有的地块（新地块）用直线距离估算。

/** 每步的工作量：最多处理这么多个图顶点（一个地块的一种方式约要处理全图的顶点数）。 */
export const NETWORK_BUDGET = 4000;
/** 算一个地块的位置（找最近的人行道、自行车车道）折合的工作量。 */
const ANCHOR_COST = 50;
/**
 * 各方式（步行、骑车、开车）用时超过这个值（秒）的目的地不算：当作到不了。
 * 步行 3600 秒：步行上限取 1200 秒时网格场景只有 20% 的地块对能步行，步行比例达不到目标（决策记录"地块出行的生成"）；骑车、开车沿用原值。
 */
export const TIME_HORIZON: readonly [number, number, number] = [3600, 1800, 3600];
/** 表算完之后隔多久（模拟秒）重新算一轮，让开车用时跟上路况。 */
export const REFRESH_INTERVAL = 1800;

/** 地块在三张图上的位置。没有的方式为 null。 */
export interface PlaceAnchor {
  /** 开车出发、到达的有向路段，和在其中的位置（0 起点、1 终点）。 */
  readonly carFrom: { readonly ds: number; readonly frac: number } | null;
  readonly carTo: { readonly ds: number; readonly frac: number } | null;
  readonly walk: { readonly edge: number; readonly s: number } | null;
  readonly bike: { readonly lane: number; readonly s: number } | null;
}

/** 一张算好的表：下标按地块（标记点 id），行是出发、列是到达，Infinity 表示到不了。 */
class TimeTable {
  readonly walk: Float32Array;
  readonly bike: Float32Array;
  readonly car: Float32Array;

  constructor(
    readonly index: ReadonlyMap<number, number>,
    readonly size: number,
  ) {
    this.walk = new Float32Array(size * size).fill(Infinity);
    this.bike = new Float32Array(size * size).fill(Infinity);
    this.car = new Float32Array(size * size).fill(Infinity);
  }

  get bytes(): number {
    return this.walk.byteLength * 3;
  }
}

/** 一个引擎状态（一张车道图）上的三张用时图，换图后重建。 */
class Graphs {
  readonly walk: TimeSearch | null;
  readonly bike: TimeSearch;
  readonly bikeEdgeTime: Float64Array;

  constructor(readonly st: EngineState) {
    const walk = st.g.walk;
    if (walk && st.walking) {
      const start = walk.vertexEdgeStart;
      const to = new Int32Array(walk.vertexEdges.length);
      const weight = new Float64Array(walk.vertexEdges.length);
      for (let u = 0; u < walk.vertexCount; u++) {
        for (let k = start[u]!; k < start[u + 1]!; k++) {
          const e = walk.vertexEdges[k]!;
          to[k] = walk.edgeFrom[e] === u ? walk.edgeTo[e]! : walk.edgeFrom[e]!;
          weight[k] = walk.edgeLength[e]! / WALK_SPEED + st.walking.extraCost(e);
        }
      }
      this.walk = new TimeSearch(walk.vertexCount, start, to, weight);
    } else this.walk = null;
    const bike = st.biking.routes.timeGraph(BIKE_SPEED);
    this.bike = new TimeSearch(st.g.edgeCount, bike.start, bike.to, bike.weight);
    this.bikeEdgeTime = bike.edgeTime;
  }
}

/** 一轮计算的进度。 */
interface Round {
  readonly graphs: Graphs;
  readonly table: TimeTable;
  readonly anchors: PlaceAnchor[];
  /** 开车图：用时取这一轮开始时的路况。 */
  readonly car: TimeSearch;
  readonly dsTime: Float64Array;
  /** 正在算的出发地块、方式（0 步行、1 骑车、2 开车）和这个起点的搜索是否已经开始。 */
  source: number;
  mode: number;
  started: boolean;
  readonly startedAt: number;
  work: number;
  steps: number;
  ms: number;
}

/** 最近一轮的信息（开发用、测试用）。 */
export interface NetworkTimesInfo {
  readonly places: number;
  /** 当前表的大小（字节）。 */
  readonly bytes: number;
  /** 已经算完的轮数。 */
  readonly rounds: number;
  /** 最近一轮算完用的模拟步数、处理的图顶点数、耗时（毫秒，墙钟，只作参考）。 */
  readonly lastSteps: number;
  readonly lastWork: number;
  readonly lastMs: number;
  /** 正在算的一轮的进度（0～1）；没有在算为 1。 */
  readonly progress: number;
}

export class NetworkTimes {
  private ids: readonly number[] = [];
  /** 每个地块在出行计划里的一项（取第一项，它的门和位置代表整个地块）。 */
  private rep: readonly number[] = [];
  private table: TimeTable | null = null;
  private round: Round | null = null;
  private graphs: Graphs | null = null;
  private placesChanged = false;
  private lastStart = -Infinity;
  /** 每换一张表加一：缓存了用时的结果（累计权重表）要作废。 */
  version = 0;
  private done = { rounds: 0, steps: 0, work: 0, ms: 0 };

  /** 出行计划变了：地块 ids（标记点 id，去重）和各自的计划项序号。下一次 tick 开始新一轮，这一轮算完之前沿用旧表。 */
  setPlaces(ids: readonly number[], rep: readonly number[]): void {
    this.ids = ids;
    this.rep = rep;
    this.placesChanged = true;
    this.round = null;
  }

  /** 表里有 from、to 两个地块时把步行、骑车、开车的路上用时（秒，Infinity 为到不了）写进 out 并返回 true；否则返回 false。 */
  lookup(from: number, to: number, out: RoadTimes): boolean {
    const t = this.table;
    if (t === null) return false;
    const a = t.index.get(from);
    const b = t.index.get(to);
    if (a === undefined || b === undefined) return false;
    const k = a * t.size + b;
    out.walk = t.walk[k]!;
    out.bike = t.bike[k]!;
    out.car = t.car[k]!;
    return true;
  }

  info(): NetworkTimesInfo {
    const r = this.round;
    return {
      places: this.table?.size ?? 0,
      bytes: this.table?.bytes ?? 0,
      rounds: this.done.rounds,
      lastSteps: this.done.steps,
      lastWork: this.done.work,
      lastMs: this.done.ms,
      progress: r === null ? 1 : (r.source * 3 + r.mode) / Math.max(1, r.table.size * 3),
    };
  }

  /** 每个模拟步调用一次：必要时开始新一轮，再做至多 budget 的工作。anchorOf 给出计划项的位置。 */
  tick(st: EngineState, budget: number, anchorOf: (planIndex: number) => PlaceAnchor): void {
    if (this.ids.length === 0) return;
    if (this.graphs === null || this.graphs.st !== st) {
      this.graphs = new Graphs(st);
      this.round = null;
      this.placesChanged = true;
    }
    if (this.round === null) {
      if (!this.placesChanged && st.time - this.lastStart < REFRESH_INTERVAL) return;
      this.placesChanged = false;
      this.lastStart = st.time;
      this.round = this.begin(st, this.graphs);
    }
    const r = this.round;
    const t0 = performance.now();
    r.steps++;
    let left = budget;
    const n = r.table.size;
    while (left > 0) {
      if (r.anchors.length < n) {
        r.anchors.push(anchorOf(this.rep[r.anchors.length]!));
        left -= ANCHOR_COST;
        continue;
      }
      if (r.source >= n) break;
      const used = this.work(r, left);
      left -= used;
      r.work += used;
    }
    r.ms += performance.now() - t0;
    if (r.source >= n) {
      this.table = r.table;
      this.version++;
      this.done = { rounds: this.done.rounds + 1, steps: r.steps, work: r.work, ms: r.ms };
      this.round = null;
    }
  }

  private begin(st: EngineState, graphs: Graphs): Round {
    const rg = st.rg;
    const dsTime = Float64Array.from(st.edgeStats.dsTime);
    const penalty = turnPenalties(st);
    const weight = new Float64Array(rg.succ.length);
    for (let k = 0; k < weight.length; k++) weight[k] = dsTime[rg.succ[k]!]! + st.edgeStats.turnExtra[k]! + penalty[rg.succTurns[k]!]!;
    const index = new Map<number, number>();
    this.ids.forEach((id, i) => index.set(id, i));
    return {
      graphs,
      table: new TimeTable(index, this.ids.length),
      anchors: [],
      car: new TimeSearch(rg.count, rg.succStart, rg.succ, weight),
      dsTime,
      source: 0,
      mode: 0,
      started: false,
      startedAt: st.time,
      work: 0,
      steps: 0,
      ms: 0,
    };
  }

  /** 推进当前起点、当前方式的搜索，最多 left 个顶点；算完就把这一行填进表，换到下一个方式、下一个起点。返回用掉的工作量。 */
  private work(r: Round, left: number): number {
    const n = r.table.size;
    const a = r.anchors[r.source]!;
    const search = r.mode === 0 ? r.graphs.walk : r.mode === 1 ? r.graphs.bike : r.car;
    if (!r.started) {
      r.started = true;
      if (search === null || !this.seedSource(r, a, search)) {
        this.advance(r);
        return 1;
      }
    }
    const finished = search!.run(left);
    const pops = search!.popped;
    if (!finished) return Math.max(1, pops);
    this.fillRow(r, search!);
    this.advance(r);
    // 处理的顶点数加填一行（n 项）的工作量，都从本步预算里扣
    return Math.max(1, pops + n);
  }

  private advance(r: Round): void {
    r.started = false;
    if (++r.mode === 3) {
      r.mode = 0;
      r.source++;
    }
  }

  /** 把起点放进搜索；这个地块没有这种方式的位置时返回 false。 */
  private seedSource(r: Round, a: PlaceAnchor, search: TimeSearch): boolean {
    search.begin(TIME_HORIZON[r.mode]!);
    const st = r.graphs.st;
    if (r.mode === 0) {
      if (a.walk === null) return false;
      const w = st.g.walk!;
      const len = w.edgeLength[a.walk.edge]!;
      search.seed(w.edgeFrom[a.walk.edge]!, a.walk.s / WALK_SPEED);
      search.seed(w.edgeTo[a.walk.edge]!, (len - a.walk.s) / WALK_SPEED);
      return true;
    }
    if (r.mode === 1) {
      if (a.bike === null) return false;
      const lane = st.g.edgeFirstColumn[a.bike.lane]!;
      search.seedArcs(lane, r.graphs.bikeEdgeTime[lane]! * (1 - a.bike.s / st.g.edgeLength[lane]!));
      return true;
    }
    if (a.carFrom === null) return false;
    search.seedArcs(a.carFrom.ds, r.dsTime[a.carFrom.ds]! * (1 - a.carFrom.frac));
    return true;
  }

  /** 读搜索结果，填当前起点的一行。 */
  private fillRow(r: Round, search: TimeSearch): void {
    const n = r.table.size;
    const st = r.graphs.st;
    const a = r.anchors[r.source]!;
    const out = r.mode === 0 ? r.table.walk : r.mode === 1 ? r.table.bike : r.table.car;
    const base = r.source * n;
    for (let j = 0; j < n; j++) {
      if (j === r.source) continue;
      const b = r.anchors[j]!;
      let t = Infinity;
      if (r.mode === 0) {
        if (b.walk !== null) {
          const w = st.g.walk!;
          const e = b.walk.edge;
          if (a.walk!.edge === e) t = Math.abs(b.walk.s - a.walk!.s) / WALK_SPEED;
          else t = Math.min(search.get(w.edgeFrom[e]!) + b.walk.s / WALK_SPEED, search.get(w.edgeTo[e]!) + (w.edgeLength[e]! - b.walk.s) / WALK_SPEED);
        }
      } else if (r.mode === 1) {
        if (b.bike !== null) {
          const lane = st.g.edgeFirstColumn[b.bike.lane]!;
          const from = st.g.edgeFirstColumn[a.bike!.lane]!;
          const time = r.graphs.bikeEdgeTime[lane]!;
          const frac = b.bike.s / st.g.edgeLength[lane]!;
          if (lane === from && b.bike.s >= a.bike!.s) t = (b.bike.s - a.bike!.s) / st.g.edgeLength[lane]! * time;
          else t = search.get(lane) - time * (1 - frac);
        }
      } else if (b.carTo !== null) {
        const ds = b.carTo.ds;
        const time = r.dsTime[ds]!;
        if (a.carFrom!.ds === ds && b.carTo.frac >= a.carFrom!.frac) t = (b.carTo.frac - a.carFrom!.frac) * time;
        else t = search.get(ds) - time * (1 - b.carTo.frac);
      }
      out[base + j] = t < TIME_HORIZON[r.mode]! ? Math.max(0, t) : Infinity;
    }
  }
}

/** 转向位掩码 → 惩罚（秒，取掩码里最小的），和寻路（routing/astar.ts）一致。 */
function turnPenalties(st: EngineState): Float64Array {
  const c = st.config;
  const byTurn = [0, c.turnPenaltyLeft, c.turnPenaltyStraight, c.turnPenaltyRight, c.turnPenaltyUturn];
  const out = new Float64Array(1 << (TURN_UTURN + 1));
  for (let mask = 1; mask < out.length; mask++) {
    let best = Infinity;
    for (const t of [TURN_NONE, TURN_LEFT, TURN_STRAIGHT, TURN_RIGHT, TURN_UTURN]) if (mask & (1 << t)) best = Math.min(best, byTurn[t]!);
    out[mask] = best;
  }
  return out;
}
