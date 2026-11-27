import type { LaneGraph } from '../../graph/types';
import type { Gateways } from '../demand/gateways';
import { PlaceGrid, classWeight } from '../placeGrid';
import type { Random } from '../random';
import type { BikeRoutes } from './bikeRoutes';

// 自行车出行的起终点（docs/modules/bikes.md"自行车出行"）：自行车能骑的车道（非机动车道，没有时混行车道）上的随机位置。
// 每条车道边切成不超过 PIECE_LENGTH 的小段，权重 = 长度 × 道路等级系数；抽样方法与步行相同（placeGrid.ts）。
// 掉头段车道边不作为起终点：它只是进口车道末端的一小段。非机动车道只取第 0 列（路线按第 0 列记，biking.ts 出发时再选列）。
// 断头节点上的非机动车道是出入口（docs/modules/bikes.md"边界出入口"）：没有前驱的车道只在起点处当起点，没有后继的车道只在末端当终点。

/** 小段的最大长度（米）。 */
const PIECE_LENGTH = 25;
/** 出入口小段的权重 = 它乘道路等级系数（相当于 4 个普通小段）。 */
const GATEWAY_WEIGHT = 4 * PIECE_LENGTH;

export class BikePlaces {
  /** 小段个数；为 0 时没有自行车能骑的车道，不生成自行车出行。 */
  readonly count: number;
  /** 每个小段：所在的车道边、弧长区间。 */
  readonly edge: Int32Array;
  readonly s0: Float64Array;
  readonly s1: Float64Array;
  /** 每个小段：1 = 出入口小段（断头车道上的进入点或驶出点）。 */
  readonly gateway: Uint8Array;
  /** 起点候选、终点候选的小段编号（升序）和各自的抽样表；下标对应候选里的第几个。 */
  private readonly origins: Int32Array;
  private readonly destinations: Int32Array;
  private readonly originGrid: PlaceGrid;
  private readonly destinationGrid: PlaceGrid;

  /** gateways.byNode 的键就是断头节点（车道边只连着一个路段的节点）。 */
  constructor(g: LaneGraph, routes: BikeRoutes, gateways: Gateways) {
    const edge: number[] = [];
    const s0: number[] = [];
    const s1: number[] = [];
    const weight: number[] = [];
    const mx: number[] = [];
    const my: number[] = [];
    const gateway: number[] = [];
    // 1 = 可以当起点、2 = 可以当终点
    const role: number[] = [];
    const dead = gateways.byNode;
    const hasSuccessor = new Uint8Array(g.edgeCount);
    const hasPredecessor = new Uint8Array(g.edgeCount);
    for (let e = 0; e < g.edgeCount; e++) {
      if (routes.succStart[e + 1] === routes.succStart[e]) continue;
      hasSuccessor[g.edgeFirstColumn[e]!] = 1;
      for (let k = routes.succStart[e]!; k < routes.succStart[e + 1]!; k++) hasPredecessor[g.edgeFirstColumn[routes.succTo[k]!]!] = 1;
    }
    const add = (e: number, a: number, b: number, w: number, r: number, gate: boolean) => {
      edge.push(e);
      s0.push(a);
      s1.push(b);
      weight.push(w);
      mx.push(routes.pointX(e, (a + b) / 2));
      my.push(routes.pointY(e, (a + b) / 2));
      gateway.push(gate ? 1 : 0);
      role.push(r);
    };
    for (let e = 0; e < g.edgeCount; e++) {
      if (routes.lane[e] !== 1 || g.edgeUturnZone[e] === 1 || g.edgeFirstColumn[e] !== e) continue;
      const len = g.edgeLength[e]!;
      if (len <= 0) continue;
      const w = classWeight(g.edgeClassRank[e]!);
      // 断头节点上只有一个方向有后继或前驱的车道是出入口：从没有前驱的车道起点驶入地图，从没有后继的车道末端驶出地图，
      // 这两种车道不再按全长抽起终点（没有前驱的车道上抽不到只能从别处骑进来的终点，没有后继的车道上起点出不去）。
      const entry = hasPredecessor[e] === 0 && hasSuccessor[e] === 1 && dead.has(g.edgeFromNode[e]!);
      const exit = hasSuccessor[e] === 0 && hasPredecessor[e] === 1 && dead.has(g.edgeToNode[e]!);
      if (entry) {
        add(e, 0, Math.min(len, PIECE_LENGTH), GATEWAY_WEIGHT * w, 1, true);
        continue;
      }
      if (exit) {
        add(e, len, len, GATEWAY_WEIGHT * w, 2, true);
        continue;
      }
      const n = Math.ceil(len / PIECE_LENGTH);
      for (let k = 0; k < n; k++) add(e, (len * k) / n, (len * (k + 1)) / n, (len / n) * w, 3, false);
    }
    this.count = edge.length;
    this.edge = Int32Array.from(edge);
    this.s0 = Float64Array.from(s0);
    this.s1 = Float64Array.from(s1);
    this.gateway = Uint8Array.from(gateway);
    const pick = (bit: number) => {
      const index: number[] = [];
      role.forEach((r, i) => {
        if ((r & bit) !== 0) index.push(i);
      });
      return {
        index: Int32Array.from(index),
        grid: new PlaceGrid(Float64Array.from(index, (i) => weight[i]!), Float64Array.from(index, (i) => mx[i]!), Float64Array.from(index, (i) => my[i]!)),
      };
    };
    const o = pick(1);
    const d = pick(2);
    this.origins = o.index;
    this.originGrid = o.grid;
    this.destinations = d.index;
    this.destinationGrid = d.grid;
  }

  /** 按权重抽一个起点小段（取 1 个随机数）；没有起点候选时返回 -1，不取随机数。 */
  pickPiece(rng: Random): number {
    return this.origins.length === 0 ? -1 : this.origins[this.originGrid.pickPiece(rng)]!;
  }

  /** 在中点离 (x, y) 的直线距离在 [lo, hi] 里的终点小段中按权重抽一个（取 1 个随机数）；没有时返回 -1，不取随机数。 */
  pickNear(x: number, y: number, lo: number, hi: number, rng: Random): number {
    const k = this.destinationGrid.pickNear(x, y, lo, hi, rng);
    return k < 0 ? -1 : this.destinations[k]!;
  }
}
