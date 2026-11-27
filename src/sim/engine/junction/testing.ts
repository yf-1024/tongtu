import { pointAt } from '../../graph/query';
import { EDGE_CONNECTION, ROAD_CLASS_COUNT } from '../../graph/types';
import { VEHICLE_BIKE, VEHICLE_SPECS } from '../../../core/vehicleTypes';
import type { EngineState } from '../state';

// 路口测试用的测量工具（只给测试用）：路口里车身矩形的相交、进口车道最前面的车连续静止的时间。

/** 机动车的车身宽度（米），与路口冲突加宽用的车宽 junctionBodyWidth 的默认值一致（docs/modules/junction-yield.md"车身宽度"）；自行车按自己的车宽。 */
const BODY_WIDTH = 1.8;

interface Body {
  readonly cx: number;
  readonly cy: number;
  /** 车头方向的单位向量。 */
  readonly ux: number;
  readonly uy: number;
  readonly half: number;
  /** 半车宽（米）。 */
  readonly side: number;
  /** 车身覆盖的边：所在边和车尾所在边。共用一条边的两车是前后跟驰，由防重叠不变量检查。 */
  readonly e0: number;
  readonly e1: number;
  /** 是自行车。 */
  readonly bike: boolean;
}

/** 相交车对按两车类型分的类别：机动车对机动车、自行车对机动车、自行车对自行车。 */
export type OverlapKind = 'vehicleVehicle' | 'bikeVehicle' | 'bikeBike';

/** 车身覆盖了连接边的车（在连接边上，或车尾还在连接边上）的矩形：中心在车头、车尾两点连线的中点，方向沿连线。 */
function junctionBody(st: EngineState, v: number): Body | null {
  const { g, store } = st;
  const e = store.edge[v]!;
  const s = store.s[v]!;
  const len = store.length[v]!;
  let rearEdge: number;
  let rearS: number;
  if (g.edgeKind[e] === EDGE_CONNECTION) {
    if (s >= len) [rearEdge, rearS] = [e, s - len];
    else [rearEdge, rearS] = [g.edgeInLane[e]!, g.edgeLength[g.edgeInLane[e]!]! + s - len];
  } else {
    const t = store.tailEdge[v]!;
    if (t === -1 || s - g.edgeEntryS[t]! >= len) return null;
    [rearEdge, rearS] = [t, g.edgeLength[t]! + s - g.edgeEntryS[t]! - len];
  }
  const f = pointAt(g, e, s);
  const r = pointAt(g, rearEdge, rearS);
  const dx = f.x - r.x;
  const dy = f.y - r.y;
  const d = Math.hypot(dx, dy) || 1;
  const bike = store.type[v] === VEHICLE_BIKE;
  const side = (bike ? VEHICLE_SPECS[VEHICLE_BIKE]!.width : BODY_WIDTH) / 2;
  const ux = dx / d;
  const uy = dy / d;
  // 待行区里错开停放的横向偏移（与快照 snapshotWriter.ts 同一个法向）
  const off = store.zoneOffset[v]!;
  return { cx: (f.x + r.x) / 2 + off * uy, cy: (f.y + r.y) / 2 - off * ux, ux, uy, half: len / 2, side, e0: e, e1: rearEdge, bike };
}

const TURN_NAMES = ['', '左转', '直行', '右转', '掉头'];

/** 车身所在连接边的转向（车头已驶出时取车尾所在的连接边）。 */
function turnName(st: EngineState, b: Body): string {
  const e = st.g.edgeKind[b.e0] === EDGE_CONNECTION ? b.e0 : b.e1;
  return TURN_NAMES[st.g.edgeTurn[e]!]!;
}

/** 两个矩形相交的深度（分离轴判定：各轴上投影重叠量的最小值，米）；不相交时不大于 0。 */
function overlapDepth(a: Body, b: Body): number {
  const axes = [
    [a.ux, a.uy],
    [-a.uy, a.ux],
    [b.ux, b.uy],
    [-b.uy, b.ux],
  ] as const;
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  let depth = Infinity;
  for (const [ax, ay] of axes) {
    const ra = a.half * Math.abs(a.ux * ax + a.uy * ay) + a.side * Math.abs(-a.uy * ax + a.ux * ay);
    const rb = b.half * Math.abs(b.ux * ax + b.uy * ay) + b.side * Math.abs(-b.uy * ax + b.ux * ay);
    depth = Math.min(depth, ra + rb - Math.abs(dx * ax + dy * ay));
  }
  return depth;
}

/**
 * 二次过街连接边上同一条连接边里两辆自行车车身矩形相交的车对数（含错开的横向偏移）。BodyOverlapCounter 不看共用一条边的前后跟驰，
 * 待行区里错开停放的车要单独查。相交深度不大于 0.15 m 的不算（示例城市列宽 1.167 m 时错开的两车横向相距 0.567 m，比车宽少 3 cm，
 * 相交深度约 0.1 m）。两车车身方向相差超过 0.3 rad 的不算：示例城市里待行区起点就在路径 90° 转弯处，
 * 车头车尾连线的矩形在拐角上会高估相交（深度可到 0.34 m），不是车身真的叠在一起。
 */
export function zoneBodyOverlaps(st: EngineState): number {
  const { g, store } = st;
  const byEdge = new Map<number, Body[]>();
  for (let v = 0; v < store.highWater; v++) {
    if (store.alive[v] !== 1 || store.type[v] !== VEHICLE_BIKE) continue;
    const e = store.edge[v]!;
    if (g.edgeKind[e] !== EDGE_CONNECTION || g.edgeFirstMovement[e]! < 0) continue;
    const b = junctionBody(st, v);
    if (b === null) continue;
    const list = byEdge.get(e);
    if (list) list.push(b);
    else byEdge.set(e, [b]);
  }
  let n = 0;
  for (const list of byEdge.values()) {
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!;
        const b = list[j]!;
        if (Math.abs(a.ux * b.uy - a.uy * b.ux) <= 0.3 && overlapDepth(a, b) > 0.15) n++;
      }
  }
  return n;
}

/** 每步统计路口里车身矩形相交的车对。 */
export class BodyOverlapCounter {
  constructor(private readonly eventLimit = 20) {}
  /** 相交的"步 × 车对"次数。 */
  hits = 0;
  /** 相交过的不同车对（按车辆编号）。 */
  readonly pairs = new Set<string>();
  /** 每对车第一次相交时的描述（最多 20 条），测试失败时查看。 */
  readonly events: string[] = [];
  /** 相交深度的最大值（米）。 */
  maxDepth = 0;
  /** 按两车所在连接边的转向组合（如"左转-左转"）统计的相交车对数。 */
  readonly byTurns = new Map<string, number>();
  /** 按两车类型分的相交车对数和最大深度（米）。 */
  readonly pairsByKind: Record<OverlapKind, number> = { vehicleVehicle: 0, bikeVehicle: 0, bikeBike: 0 };
  readonly depthByKind: Record<OverlapKind, number> = { vehicleVehicle: 0, bikeVehicle: 0, bikeBike: 0 };

  /** 相交深度每次刷新最大值时的描述（保留最后 30 条）。 */
  readonly maxEvents: string[] = [];

  private describe(st: EngineState, depth: number, x: number, a: Body, y: number, b: Body): string {
    const g = st.g;
    const one = (body: Body): string => {
      const c = g.edgeKind[body.e0] === EDGE_CONNECTION ? body.e0 : body.e1;
      const inLane = g.edgeInLane[c]!;
      return `${body.bike ? '自行车' : '机动车'}${turnName(st, body)}，进口第 ${inLane - g.edgeFirstColumn[inLane]!} 列，位置 (${body.cx.toFixed(1)}, ${body.cy.toFixed(1)})`;
    };
    return `t=${st.time.toFixed(1)} 深度 ${depth.toFixed(2)} 车 ${x}（边 ${a.e0}/${a.e1}；${one(a)}）与车 ${y}（边 ${b.e0}/${b.e1}；${one(b)}）`;
  }

  update(st: EngineState): void {
    const bodies: { id: number; b: Body }[] = [];
    for (let v = 0; v < st.store.highWater; v++) {
      if (st.store.alive[v] !== 1) continue;
      const b = junctionBody(st, v);
      if (b) bodies.push({ id: st.store.id[v]!, b });
    }
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i]!.b;
        const b = bodies[j]!.b;
        if (a.e0 === b.e0 || a.e0 === b.e1 || a.e1 === b.e0 || a.e1 === b.e1) continue;
        if (Math.hypot(a.cx - b.cx, a.cy - b.cy) > a.half + b.half + BODY_WIDTH) continue;
        const depth = overlapDepth(a, b);
        if (depth <= 0) continue;
        this.hits++;
        if (depth > this.maxDepth) {
          this.maxEvents.push(this.describe(st, depth, bodies[i]!.id, a, bodies[j]!.id, b));
          if (this.maxEvents.length > 30) this.maxEvents.shift();
        }
        this.maxDepth = Math.max(this.maxDepth, depth);
        const kind: OverlapKind = a.bike && b.bike ? 'bikeBike' : a.bike || b.bike ? 'bikeVehicle' : 'vehicleVehicle';
        this.depthByKind[kind] = Math.max(this.depthByKind[kind], depth);
        const x = bodies[i]!.id;
        const y = bodies[j]!.id;
        const key = x < y ? `${x}-${y}` : `${y}-${x}`;
        if (this.pairs.has(key)) continue;
        if (this.events.length < this.eventLimit) {
          this.events.push(this.describe(st, depth, bodies[i]!.id, a, bodies[j]!.id, b));
        }
        this.pairs.add(key);
        this.pairsByKind[kind]++;
        const turns = [turnName(st, a), turnName(st, b)].sort().join('-');
        this.byTurns.set(turns, (this.byTurns.get(turns) ?? 0) + 1);
      }
    }
  }
}

/** 进口车道最前面的车在停止线前连续静止（车速 < waitSpeed）的最长时间。 */
export class StopLineWait {
  max = 0;
  /** 按进口道路等级（ROAD_CLASS_RANK）分别统计的最长时间。 */
  readonly maxByRank: number[] = Array.from({ length: ROAD_CLASS_COUNT }, () => 0);
  private readonly since = new Map<number, number>();

  update(st: EngineState): void {
    const { g, store, lists, config: c } = st;
    const seen = new Set<number>();
    for (let e = 0; e < g.laneEdgeCount; e++) {
      const v = lists.front[e]!;
      if (v === -1 || store.v[v]! >= c.waitSpeed) continue;
      if (store.junctionEdge[v] === -1 || g.edgeKind[store.junctionEdge[v]!] !== EDGE_CONNECTION) continue;
      const id = store.id[v]!;
      seen.add(id);
      const t0 = this.since.get(id) ?? st.time;
      this.since.set(id, t0);
      this.max = Math.max(this.max, st.time - t0);
      const r = g.edgeClassRank[e]!;
      this.maxByRank[r] = Math.max(this.maxByRank[r]!, st.time - t0);
    }
    for (const id of this.since.keys()) if (!seen.has(id)) this.since.delete(id);
  }
}

/** 按进口（路口节点 + 进口路段）分别统计的通过次数和停止线前最长连续静止时间。 */
export class ApproachStats {
  /** 进口 → 驶入连接边的次数。 */
  readonly passes = new Map<string, number>();
  /** 进口 → 进口车道最前面的车在停止线前连续静止（车速 < waitSpeed）的最长时间（秒）。 */
  readonly maxStop = new Map<string, number>();
  private readonly lastEdge = new Map<number, number>();
  private readonly since = new Map<number, number>();

  /** 编译后的车道图里所有机动车进口（有机动车连接边接出的车道边所在的路段 + 路口节点），通过次数初始为 0。 */
  constructor(st: EngineState) {
    const g = st.g;
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
      const key = approachKey(st, g.edgeInLane[e]!);
      this.passes.set(key, 0);
      this.maxStop.set(key, 0);
    }
  }

  update(st: EngineState): void {
    const { g, store, lists, config: c } = st;
    const alive = new Set<number>();
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1) continue;
      const id = store.id[v]!;
      alive.add(id);
      const e = store.edge[v]!;
      if (g.edgeKind[e] === EDGE_CONNECTION && this.lastEdge.get(id) !== e) {
        const key = approachKey(st, g.edgeInLane[e]!);
        this.passes.set(key, (this.passes.get(key) ?? 0) + 1);
      }
      this.lastEdge.set(id, e);
    }
    for (const id of this.lastEdge.keys()) if (!alive.has(id)) this.lastEdge.delete(id);
    const seen = new Set<number>();
    for (let e = 0; e < g.laneEdgeCount; e++) {
      const v = lists.front[e]!;
      if (v === -1 || store.v[v]! >= c.waitSpeed) continue;
      if (store.junctionEdge[v] === -1 || g.edgeKind[store.junctionEdge[v]!] !== EDGE_CONNECTION) continue;
      const id = store.id[v]!;
      seen.add(id);
      const t0 = this.since.get(id) ?? st.time;
      this.since.set(id, t0);
      const key = approachKey(st, e);
      this.maxStop.set(key, Math.max(this.maxStop.get(key) ?? 0, st.time - t0));
    }
    for (const id of this.since.keys()) if (!seen.has(id)) this.since.delete(id);
  }

  /** 逐个进口的"通过次数 / 最长静止秒数"。 */
  describe(): string {
    return [...this.passes.keys()]
      .sort()
      .map((k) => `${k}：${this.passes.get(k)} / ${this.maxStop.get(k)!.toFixed(0)} s`)
      .join('；');
  }
}

/** 车道边 e 作为进口的标识："路口 (x, y) 东/西/南/北进口"：路口位置取进口车道终点四舍五入到 20 m，方位按车道起点相对终点。 */
function approachKey(st: EngineState, lane: number): string {
  const g = st.g;
  // 掉头段里的掉头从掉头段车道边的前一段出发，与这条车道的其他转向是同一个进口：按掉头段车道边的终点算
  let e = lane;
  for (let k = g.succStart[lane]!; k < g.succStart[lane + 1]!; k++) if (g.edgeUturnZone[g.succ[k]!] === 1) e = g.succ[k]!;
  const a = pointAt(g, e, 0);
  const b = pointAt(g, e, g.edgeLength[e]!);
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const side = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? '东' : '西') : dy > 0 ? '北' : '南';
  const r = (x: number) => Math.round(x / 20) * 20 + 0;
  return `(${r(b.x)}, ${r(b.y)}) ${side}进口`;
}
