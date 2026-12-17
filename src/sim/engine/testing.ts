import type { Vec2 } from '../../core/math/types';
import { VEHICLE_BIKE } from '../../core/vehicleTypes';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { addRoad, v } from '../../core/testing/scenarios';
import { type Compiled, compileNetwork } from '../graph/testing';
import { EDGE_CONNECTION, EDGE_LANE, type LaneGraph } from '../graph/types';
import { type InvariantReport, checkInvariants as checkEngineInvariants } from './invariants';
import { SnapshotView } from '../snapshot';
import type { Simulation } from './Simulation';

export { type InvariantReport, newReport } from './invariants';

// 模拟引擎测试共用的工具（只给测试用）。

/** 一条从 (0,0) 到 (length,0) 的直路。 */
export function straightRoad(length: number, cs: string): Compiled {
  const net = new RoadNetwork();
  addRoad(net, v(0, 0), v(length, 0), { cs });
  return compileNetwork(net);
}

/**
 * n × n 的网格（间距 spacing），每条路向两端各伸出 stub 米：伸出的端点是断头，充当出入口（共 4n 个）。
 * core/testing 的 buildGrid 是闭合的网格，没有断头节点。
 */
export function gridWithGateways(n: number, spacing: number, stub: number, cs = 'collector-4'): Compiled {
  const net = new RoadNetwork();
  const ext = (n - 1) * spacing;
  const lo = -ext / 2;
  for (let i = 0; i < n; i++) addRoad(net, v(lo - stub, lo + i * spacing), v(lo + ext + stub, lo + i * spacing), { cs });
  for (let i = 0; i < n; i++) addRoad(net, v(lo + i * spacing, lo - stub), v(lo + i * spacing, lo + ext + stub), { cs });
  return compileNetwork(net);
}

/** 坐标 p 处（0.5 m 内）的节点 id。 */
export function nodeAt(net: RoadNetwork, p: Vec2): number {
  for (const id of net.nodeIds()) {
    const q = net.getNode(id)!.position;
    if (Math.hypot(q.x - p.x, q.y - p.y) < 0.5) return id;
  }
  throw new Error(`(${p.x},${p.y}) 没有节点`);
}

/** 节点 a、b 之间的路段 id。 */
export function segmentBetween(net: RoadNetwork, a: number, b: number): number {
  for (const sid of net.getNode(a)!.segments) {
    const seg = net.getSegment(sid)!;
    if ((seg.start === a && seg.end === b) || (seg.start === b && seg.end === a)) return sid;
  }
  throw new Error(`节点 ${a}、${b} 之间没有路段`);
}

export interface SideRoutes extends Compiled {
  /** 起点、终点出入口的节点。 */
  readonly west: number;
  readonly east: number;
  /** 北侧、南侧路线中段（东西向）的路段 id。 */
  readonly north: number;
  readonly south: number;
}

/**
 * 从 W (-300,0) 到 E (900,0) 的两条路线：J1 (0,0) 向北绕到 y = northY 再回到 J2 (600,0)，或向南绕到 y = -southY。
 * 四个折角各伸出一段 100 m 的断头路，让折角成为路口：北侧路线依次左、右、右、左转，南侧依次右、左、左、右转，
 * 两条路线的转向惩罚相同；northY = southY 时两条路线代价相同（只差左右车道在折角处长度的细微差别）。
 * before 在修这些路之前调用，可以先修别的路（路段 id 更小）。
 */
export function sideRoutes(northY: number, southY: number, before?: (net: RoadNetwork) => void): SideRoutes {
  const net = new RoadNetwork();
  before?.(net);
  addRoad(net, v(-300, 0), v(0, 0));
  addRoad(net, v(600, 0), v(900, 0));
  for (const y of [northY, -southY]) {
    const out = Math.sign(y) * 100;
    addRoad(net, v(0, 0), v(0, y));
    addRoad(net, v(0, y), v(600, y));
    addRoad(net, v(600, y), v(600, 0));
    addRoad(net, v(0, y), v(0, y + out));
    addRoad(net, v(600, y), v(600, y + out));
  }
  const c = compileNetwork(net);
  const between = (a: Vec2, b: Vec2) => segmentBetween(net, nodeAt(net, a), nodeAt(net, b));
  return {
    ...c,
    west: nodeAt(net, v(-300, 0)),
    east: nodeAt(net, v(900, 0)),
    north: between(v(0, northY), v(600, northY)),
    south: between(v(0, -southY), v(600, -southY)),
  };
}

/** 换掉所有边的限速，其余不变（用来在同一几何上比较不同限速）。 */
export function withSpeed(g: LaneGraph, speed: number): LaneGraph {
  return { ...g, edgeSpeed: new Float64Array(g.edgeCount).fill(speed), edgeSpeedOther: new Float64Array(g.edgeCount).fill(speed) };
}

/** 检查当前状态的不变量，累加到 report（invariants.ts）。 */
export function checkInvariants(sim: Simulation, report: InvariantReport): void {
  checkEngineInvariants(sim.engine, report);
}

/** 机动车的车身宽度（米），与路口冲突加宽用的车宽 junctionBodyWidth 的默认值一致（docs/modules/junction-yield.md"车身宽度"）。 */
export const BODY_WIDTH = 1.8;

/** 车身矩形：中心、朝向单位向量、半长。 */
interface BodyRect {
  readonly x: number;
  readonly y: number;
  readonly ux: number;
  readonly uy: number;
  readonly hl: number;
}

/** 两个车身矩形（半宽都是 hw）是否相交：分离轴检验，轴取两个矩形各自的两条边方向。 */
function bodiesIntersect(a: BodyRect, b: BodyRect, hw: number): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  // 矩形 c 在轴 (ax, ay) 上的投影半径
  const radius = (c: BodyRect, ax: number, ay: number) => c.hl * Math.abs(c.ux * ax + c.uy * ay) + hw * Math.abs(-c.uy * ax + c.ux * ay);
  for (const [ax, ay] of [
    [a.ux, a.uy],
    [-a.uy, a.ux],
    [b.ux, b.uy],
    [-b.uy, b.ux],
  ] as const) {
    if (Math.abs(dx * ax + dy * ay) >= radius(a, ax, ay) + radius(b, ax, ay)) return false;
  }
  return true;
}

/**
 * 按快照里的位置和朝向画出的车身矩形（车长 × BODY_WIDTH，各边向内缩 margin）相交的车辆对。只看车身完全在车道边上的车：
 * 路口里的车按冲突点避让，画面上的交叉不是变道造成的。motorOnly 为 true 时不看自行车（自行车并排骑行的少量重叠可接受）。
 * 返回相交的车辆对（快照里的车辆编号）。
 */
export function bodyOverlaps(sim: Simulation, margin = 0.05, motorOnly = false): [number, number][] {
  const st = sim.engine;
  const { g, store } = st;
  const buf = new ArrayBuffer(sim.snapshotBytes());
  sim.writeSnapshot(buf);
  const view = new SnapshotView(buf);
  const cars: { id: number; x: number; y: number; z: number; ux: number; uy: number; hl: number }[] = [];
  let k = 0;
  for (let v = 0; v < store.highWater; v++) {
    if (store.alive[v] !== 1) continue;
    const i = k++;
    if (g.edgeKind[store.edge[v]!] !== EDGE_LANE || store.tailEdge[v] !== -1 || store.s[v]! < store.length[v]!) continue;
    if (motorOnly && store.type[v] === VEHICLE_BIKE) continue;
    const h = view.heading(i);
    cars.push({ id: view.id(i), x: view.x(i), y: view.y(i), z: view.z(i), ux: Math.cos(h), uy: Math.sin(h), hl: store.length[v]! / 2 - margin });
  }
  const hw = BODY_WIDTH / 2 - margin;
  const out: [number, number][] = [];
  cars.sort((a, b) => a.x - b.x);
  for (let i = 0; i < cars.length; i++) {
    const a = cars[i]!;
    for (let j = i + 1; j < cars.length && cars[j]!.x - a.x < 6; j++) {
      const b = cars[j]!;
      const dy = b.y - a.y;
      // 上下两层的路（高架跨过地面道路）上的车不算
      if (Math.abs(dy) >= 6 || Math.abs(b.z - a.z) > 2) continue;
      if (bodiesIntersect(a, b, hw)) out.push([a.id, b.id]);
    }
  }
  return out;
}

// ---- 车身相交的分类计数（docs/modules/sim-engine.md"测试入口"）----

const TURN_NAME = ['', '左', '直', '右', '掉头'];

/** 普查里的一辆车：快照里的车身矩形和车身覆盖的边。 */
interface CensusCar {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly ux: number;
  readonly uy: number;
  readonly hl: number;
  /** 车头所在的边。 */
  readonly front: number;
  /** 车尾所在的另一条边（连接边上的车是进口车道，刚出路口的车是连接边）；车身在一条边上时为 -1。 */
  readonly tail: number;
  /** 车身覆盖的连接边；不在路口里为 -1。 */
  readonly conn: number;
}

export interface OverlapCount {
  /** 相交的"车辆对 · 步"次数。 */
  hits: number;
  /** 相交过的不同车辆对。 */
  readonly pairs: Set<string>;
}

/**
 * 按快照里的位置和朝向（画面上看到的样子）画出的车身矩形（车长 × BODY_WIDTH，各边向内缩 margin）两两相交的分类计数，
 * 不分在车道边还是连接边；上下两层（高程差 > 2 m）的不算。类别（"/" 分隔，第一段是大类）：
 * - 同边前后：两车覆盖同一条边（防重叠不变量的范围）；
 * - 路口内/有冲突|无冲突/两车转向：两车都覆盖同一路口的连接边；
 * - 路口-车道/出口|进口/相邻|不相邻/转向/路口里|刚出：一车覆盖连接边，另一车完全在这个路口的出口（进口）车道上，
 *   是否与连接边的出口（进口）车道相邻；转向和最后一项说的是覆盖连接边的车；
 * - 车道：两车都完全在车道边上（变道相关）。
 */
export class OverlapCensus {
  readonly counts = new Map<string, OverlapCount>();
  /** 每对车第一次相交时的描述（不含同边前后，最多 maxExamples 条）。 */
  readonly examples: string[] = [];

  constructor(
    readonly maxExamples = 40,
    readonly margin = 0.05,
  ) {}

  /** motorOnly 为 true 时不看自行车。 */
  update(sim: Simulation, motorOnly = false): void {
    const st = sim.engine;
    const { g, store } = st;
    const buf = new ArrayBuffer(sim.snapshotBytes());
    sim.writeSnapshot(buf);
    const view = new SnapshotView(buf);
    const cars: CensusCar[] = [];
    let k = 0;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1) continue;
      const i = k++;
      if (motorOnly && store.type[v] === VEHICLE_BIKE) continue;
      const e = store.edge[v]!;
      const len = store.length[v]!;
      let tail = -1;
      if (store.s[v]! < len) {
        if (g.edgeKind[e] === EDGE_CONNECTION) tail = g.edgeInLane[e]!;
        else if (store.tailEdge[v]! >= 0) tail = store.tailEdge[v]!;
        else if (g.predStart[e + 1]! - g.predStart[e]! === 1) tail = g.pred[g.predStart[e]!]!;
      }
      const conn = g.edgeKind[e] === EDGE_CONNECTION ? e : tail >= 0 && g.edgeKind[tail] === EDGE_CONNECTION ? tail : -1;
      const h = view.heading(i);
      cars.push({ id: view.id(i), x: view.x(i), y: view.y(i), z: view.z(i), ux: Math.cos(h), uy: Math.sin(h), hl: len / 2 - this.margin, front: e, tail, conn });
    }
    const hw = BODY_WIDTH / 2 - this.margin;
    cars.sort((a, b) => a.x - b.x);
    for (let i = 0; i < cars.length; i++) {
      const a = cars[i]!;
      for (let j = i + 1; j < cars.length && cars[j]!.x - a.x < 7; j++) {
        const b = cars[j]!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        if (Math.abs(dy) >= 7 || Math.abs(b.z - a.z) > 2) continue;
        if (!bodiesIntersect(a, b, hw)) continue;
        const [cat, node] = classifyPair(g, a, b);
        let c = this.counts.get(cat);
        if (!c) this.counts.set(cat, (c = { hits: 0, pairs: new Set() }));
        c.hits++;
        const key = a.id < b.id ? `${a.id}-${b.id}` : `${b.id}-${a.id}`;
        if (!c.pairs.has(key) && this.examples.length < this.maxExamples && cat !== '同边前后') {
          // b 的中心在 a 的车身坐标里的纵向、横向位置
          const lon = dx * a.ux + dy * a.uy;
          const lat = -dx * a.uy + dy * a.ux;
          const car = (c: CensusCar) => `车 ${c.id}（${describeEdge(g, c.front)}${c.tail >= 0 ? `，车尾 ${describeEdge(g, c.tail)}` : ''}）`;
          this.examples.push(`t=${st.time.toFixed(1)} 节点 ${node} ${cat}：${car(a)} 与 ${car(b)}，纵向 ${lon.toFixed(1)}、横向 ${lat.toFixed(1)} m`);
        }
        c.pairs.add(key);
      }
    }
  }

  /** 大类（类别名以 prefix 开头）的合计。 */
  total(prefix: string): { hits: number; pairs: number } {
    let hits = 0;
    let pairs = 0;
    for (const [cat, c] of this.counts) {
      if (!cat.startsWith(prefix)) continue;
      hits += c.hits;
      pairs += c.pairs.size;
    }
    return { hits, pairs };
  }

  /** 按类别逐行的"车辆对·步 / 不同车对数"。 */
  describe(): string {
    return [...this.counts.keys()]
      .sort()
      .map((cat) => `  ${cat}：${this.counts.get(cat)!.hits} / ${this.counts.get(cat)!.pairs.size}`)
      .join('\n');
  }
}

/** 一对相交的车的类别和所在节点（见 OverlapCensus）。 */
function classifyPair(g: LaneGraph, a: CensusCar, b: CensusCar): [string, number] {
  const covers = (c: CensusCar, e: number) => e >= 0 && (c.front === e || c.tail === e);
  if (covers(b, a.front) || covers(b, a.tail)) return ['同边前后', a.conn >= 0 ? g.edgeFromNode[a.conn]! : g.edgeToNode[a.front]!];
  if (a.conn >= 0 && b.conn >= 0) {
    const n = g.edgeFromNode[a.conn]!;
    if (n !== g.edgeFromNode[b.conn]!) return ['其他/两个路口', n];
    const turns = [TURN_NAME[g.edgeTurn[a.conn]!]!, TURN_NAME[g.edgeTurn[b.conn]!]!].sort().join('-');
    return [`路口内/${hasConflict(g, a.conn, b.conn) ? '有冲突' : '无冲突'}/${turns}`, n];
  }
  if (a.conn < 0 && b.conn < 0) return ['车道', g.edgeToNode[a.front]!];
  const [j, l] = a.conn >= 0 ? [a, b] : [b, a];
  const n = g.edgeFromNode[j.conn]!;
  const where = j.front === j.conn ? '路口里' : '刚出';
  const turn = TURN_NAME[g.edgeTurn[j.conn]!]!;
  const lanes = [l.front, l.tail].filter((e) => e >= 0);
  const exit = lanes.find((e) => g.edgeFromNode[e] === n);
  if (exit !== undefined) return [`路口-车道/出口/${adjacentLanes(g, exit, g.edgeOutLane[j.conn]!) ? '相邻' : '不相邻'}/${turn}/${where}`, n];
  const entry = lanes.find((e) => g.edgeToNode[e] === n);
  if (entry !== undefined) return [`路口-车道/进口/${adjacentLanes(g, entry, g.edgeInLane[j.conn]!) ? '相邻' : '不相邻'}/${turn}/${where}`, n];
  return [`路口-车道/其他/${turn}/${where}`, n];
}

/** 两条连接边之间是否有冲突。 */
function hasConflict(g: LaneGraph, a: number, b: number): boolean {
  for (let i = g.edgeConflictStart[a]!; i < g.edgeConflictStart[a + 1]!; i++) {
    const k = g.edgeConflicts[i]!;
    if (g.conflictA[k] === b || g.conflictB[k] === b) return true;
  }
  return false;
}

/** 同一路段、同方向、车道号相差 1 的两条车道边。 */
function adjacentLanes(g: LaneGraph, a: number, b: number): boolean {
  return g.edgeSegment[a] === g.edgeSegment[b] && g.edgeDirection[a] === g.edgeDirection[b] && Math.abs(g.edgeLane[a]! - g.edgeLane[b]!) === 1;
}

/** 边的简短描述：车道边"边 e（段 s 道 l）"，连接边再加转向和进出口车道。 */
function describeEdge(g: LaneGraph, e: number): string {
  if (g.edgeKind[e] === EDGE_CONNECTION) {
    return `连接 ${e}（${TURN_NAME[g.edgeTurn[e]!]}，${describeEdge(g, g.edgeInLane[e]!)}→${describeEdge(g, g.edgeOutLane[e]!)}）`;
  }
  return `边 ${e}（段 ${g.edgeSegment[e]} 道 ${g.edgeLane[e]}）`;
}

/**
 * 画面上一步横移：相邻两步的快照里，同一辆车垂直于上一步朝向的位移超过 LATERAL_JUMP（米）的次数。
 * 正常变道的横移约 1 m/s，一步（0.1 s）只走约 0.1 m，超过 1 m 的是显示位置一步跳过去（ghostRate 一步移开）；
 * 超过 LATERAL_FAST（米）的是 ghostRate 加快后横着快滑（正常最快约 0.3 m）。
 */
const LATERAL_JUMP = 1;
const LATERAL_FAST = 0.5;

export class LateralJumps {
  count = 0;
  /** 一步横移超过 LATERAL_FAST 的次数（含超过 LATERAL_JUMP 的）。 */
  fast = 0;
  private buffer = new ArrayBuffer(0);
  private last = new Map<number, [number, number, number]>();

  update(sim: Simulation): void {
    const bytes = sim.snapshotBytes();
    if (this.buffer.byteLength < bytes) this.buffer = new ArrayBuffer(bytes * 2);
    sim.writeSnapshot(this.buffer);
    const view = new SnapshotView(this.buffer);
    const next = new Map<number, [number, number, number]>();
    for (let k = 0; k < view.count; k++) {
      const id = view.id(k);
      const x = view.x(k);
      const y = view.y(k);
      const prev = this.last.get(id);
      if (prev) {
        const side = Math.abs(-(x - prev[0]) * Math.sin(prev[2]) + (y - prev[1]) * Math.cos(prev[2]));
        if (side > LATERAL_JUMP) this.count++;
        if (side > LATERAL_FAST) this.fast++;
      }
      next.set(id, [x, y, view.heading(k)]);
    }
    this.last = next;
  }
}

/** 给第 e 条边设舒适车速采样点（LaneGraph.comfortSpeed），其余边没有；用来不依赖路网几何地测舒适车速对车辆的作用。 */
export function withComfort(g: LaneGraph, e: number, speeds: readonly number[]): LaneGraph {
  const start = new Uint32Array(g.edgeCount + 1);
  for (let i = 0; i <= g.edgeCount; i++) start[i] = i <= e ? 0 : speeds.length;
  return { ...g, edgeComfortStart: start, comfortSpeed: Float64Array.from(speeds) };
}
