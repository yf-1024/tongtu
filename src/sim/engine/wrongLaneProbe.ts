import { VEHICLE_BIKE } from '../../core/vehicleTypes';
import { EDGE_CONNECTION, EDGE_LANE, type LaneGraph } from '../graph/types';
import type { Simulation } from './Simulation';
import { FLAG_MANDATORY, FLAG_ROUTE_INVALID } from './vehicles';

// 走错车道的测量（只给测试用，docs/modules/sim-engine.md"测试入口"）：在模拟外面逐步观察车辆状态，不加引擎里的钩子，
// 所以同一份文件在旧提交上也能跑。每辆车沿"进口道"（从上游路口端口或接缝链起点，沿唯一的零长度直连到下一个路口或分流点
// 的一串车道边）记下怎么进来的、路线什么时候改过、强制变道什么时候开始；走错车道（wrongLaneReroutes 增加）时按这些记录分类。

/** 走错车道的原因。 */
export type WrongLaneReason =
  /** 路线在进口道中途改了，改的时候离实线区已经不到强制变道的起点。 */
  | 'routeChangedLate'
  /** 进入进口道时离实线区已经不到强制变道的起点（路段太短、要跨的车道太多）。 */
  | 'shortApproach'
  /** 进口道够长，强制变道按时开始，一直没找到间隙。 */
  | 'noGap'
  /** 进口道够长，强制变道比起点晚了 20 m 以上才开始（冷却、车身还在路口里等）。 */
  | 'startedLate'
  /** 一直没进入强制变道。 */
  | 'neverMandatory'
  /** 没有跟踪到（车在进口道上时路线已作废等）。 */
  | 'untracked';

export interface WrongLaneEvent {
  readonly time: number;
  /** 走错车道的那条车道边、驶入的边（连接边或分流后的车道边）。 */
  readonly lane: number;
  readonly next: number;
  /** 路口节点（分流时是分流节点）。 */
  readonly node: number;
  /** 进口有向路段（实线区所在的那条）和它的路段 id、车道数、走错的车道从左数第几条（0 起）。 */
  readonly ds: number;
  readonly segment: number;
  /** 路口节点的位置（进口有向路段终点）。 */
  readonly x: number;
  readonly y: number;
  readonly lanes: number;
  readonly laneIndex: number;
  /** 是路口还是分流点。 */
  readonly atDiverge: boolean;
  /** 进口道从上游端口（接缝链起点）到变道窗口终点的长度（米）、中间经过几个接缝。 */
  readonly approachLength: number;
  readonly seams: number;
  /** 进入方式：'spawn' 出入口生成、'L' 'S' 'R' 'U' 从上游路口左转 / 直行 / 右转 / 掉头、'lane' 从别的车道边直连（合流、分幅）。 */
  readonly entry: string;
  /** 从上游路口驶入的出口车道从左数第几条（不是路口进入时为 -1）。 */
  readonly entryLane: number;
  /** 进入时离变道窗口终点多远、要跨几条车道（负数向左）。 */
  readonly entryDist: number;
  readonly entryNeed: number;
  /** 路线在进口道中途最后一次改目标时离窗口终点多远、要跨几条车道（没改过为 NaN / 0）。 */
  readonly changeDist: number;
  readonly changeNeed: number;
  /** 强制变道（最后一次改目标后）第一次开始时离窗口终点多远（没开始为 NaN）、当时要跨几条。 */
  readonly mandatoryDist: number;
  readonly mandatoryNeed: number;
  /** 最后还差几条车道。 */
  readonly needLeft: number;
  /** 在进口道上换过几次车道。 */
  readonly laneChanges: number;
  /** 上一次走错车道之后的第一条进口道（连环走错）。 */
  readonly afterWrong: boolean;
  readonly reason: WrongLaneReason;
  /** 走错之后驶入的下一个路口里的转向（'L' 'S' 'R' 'U'），出行结束或测量结束前没到为 ''。 */
  nextTurn: string;
}

const TURN_CODE = ['-', 'L', 'S', 'R', 'U'];

/** 车道边 e 上变道窗口的终点（与 navigator.ts 的 windowEnd 相同）。 */
function windowEnd(g: LaneGraph, e: number): number {
  return Math.min(g.edgeSolidStart[e]!, g.edgeLaneEnd[e]!);
}

export class WrongLaneProbe {
  readonly events: WrongLaneEvent[] = [];
  /** 观察到的走错车道次数与引擎计数之差（应为 0，不为 0 说明有没认出来的）。 */
  missed = 0;

  /** 按车道边：进口道末端的车道边（-1 没有）、到它要走过几条路段、e 起点到末端窗口终点的距离、末端是不是分流点。 */
  private readonly chainEnd: Int32Array;
  private readonly chainSteps: Int32Array;
  private readonly distEnd: Float64Array;
  private readonly endDiverge: Uint8Array;

  // 按槽位的跟踪记录（id 不同说明槽位被新车复用）
  private recId = new Int32Array(0);
  private recKey = new Int32Array(0);
  private recLastEdge = new Int32Array(0);
  private recEntry: string[] = [];
  private recEntryLane = new Int32Array(0);
  private recEntryDist = new Float64Array(0);
  private recEntryNeed = new Int32Array(0);
  private recTarget = new Int32Array(0);
  private recChangeDist = new Float64Array(0);
  private recChangeNeed = new Int32Array(0);
  private recMandDist = new Float64Array(0);
  private recMandNeed = new Int32Array(0);
  private recNeed = new Int32Array(0);
  private recChanges = new Int32Array(0);
  private recAfterWrong = new Uint8Array(0);
  /** 走错之后等着记下一个转向的事件下标（-1 没有）、那条走错的连接边。 */
  private recPending = new Int32Array(0);
  private recPendingConn = new Int32Array(0);

  // 每步之前的状态
  private preId = new Int32Array(0);
  private preEdge = new Int32Array(0);
  private preFlags = new Uint16Array(0);
  private preCount = 0;

  constructor(private readonly sim: Simulation) {
    const g = sim.engine.g;
    const n = g.laneEdgeCount;
    this.chainEnd = new Int32Array(n).fill(-1);
    this.chainSteps = new Int32Array(n);
    this.distEnd = new Float64Array(n);
    this.endDiverge = new Uint8Array(n);
    const rg = sim.engine.rg;
    const divergeDs = divergeSegments(g, rg.edgeDs);
    for (let e = 0; e < n; e++) {
      // 掉头段车道边与进口车道前一段同属一个有向路段，变道窗口在前一段上（与 laneFit.ts 相同）：进口道末端记成前一段
      if (g.edgeUturnZone[e] === 1) {
        const up = g.pred[g.predStart[e]!]!;
        this.chainEnd[e] = up;
        this.distEnd[e] = windowEnd(g, up) - g.edgeLength[up]!;
        continue;
      }
      let cur = e;
      let dist = 0;
      for (let steps = 0; steps < 12; steps++) {
        const k = g.succStart[cur]!;
        const m = g.succStart[cur + 1]! - k;
        if (m === 0) break;
        if (g.edgeKind[g.succ[k]!] === EDGE_CONNECTION || g.edgeUturnZone[g.succ[k]!] === 1) {
          this.chainEnd[e] = cur;
          this.chainSteps[e] = steps;
          this.distEnd[e] = dist + windowEnd(g, cur);
          break;
        }
        let diverge = divergeDs.has(rg.edgeDs[cur]!);
        for (let j = k + 1; j < k + m; j++) if (rg.edgeDs[g.succ[j]!] !== rg.edgeDs[g.succ[k]!]) diverge = true;
        if (diverge) {
          this.chainEnd[e] = cur;
          this.chainSteps[e] = steps;
          this.distEnd[e] = dist + windowEnd(g, cur);
          this.endDiverge[e] = 1;
          break;
        }
        dist += g.edgeLength[cur]!;
        cur = g.succ[k]!;
      }
    }
  }

  /** 代替 sim.step()：推进一步并记录。 */
  step(): void {
    const st = this.sim.engine;
    const store = st.store;
    this.grow(store.highWater + 1);
    for (let v = 0; v < store.highWater; v++) {
      this.preId[v] = store.alive[v] === 1 ? store.id[v]! : -1;
      this.preEdge[v] = store.edge[v]!;
      this.preFlags[v] = store.flags[v]!;
    }
    this.preCount = store.highWater;
    const before = st.wrongLaneReroutes;
    this.sim.step();
    const delta = st.wrongLaneReroutes - before;
    this.grow(store.highWater + 1);
    let seen = 0;
    if (delta > 0) {
      for (let v = 0; v < Math.min(this.preCount, store.highWater); v++) {
        if (store.alive[v] !== 1 || store.id[v] !== this.preId[v]) continue;
        if (this.preFlags[v]! & FLAG_ROUTE_INVALID || !(store.flags[v]! & FLAG_ROUTE_INVALID)) continue;
        if (store.edge[v] === this.preEdge[v]) continue;
        this.record(v);
        seen++;
      }
    }
    this.missed += delta - seen;
    this.track();
  }

  private record(v: number): void {
    const st = this.sim.engine;
    const { g, rg, store } = st;
    const post = store.edge[v]!;
    const last = g.edgeKind[post] === EDGE_CONNECTION ? g.edgeInLane[post]! : this.preEdge[v]!;
    // 从掉头段车道边驶出时按进口车道前一段记车道和进口道
    const lane = g.edgeUturnZone[last] === 1 ? g.pred[g.predStart[last]!]! : last;
    const next = g.edgeKind[post] === EDGE_CONNECTION ? post : g.succ[g.succStart[lane]!]!;
    const ds = rg.edgeDs[lane]!;
    const tracked = this.recId[v] === store.id[v] && this.recKey[v] === ds;
    const { index, count } = laneIndex(g, lane);
    const { length, seams } = approach(g, lane);
    const reason = tracked ? this.classify(v) : 'untracked';
    const ev: WrongLaneEvent = {
      time: st.time,
      lane,
      next,
      node: g.edgeToNode[last]!,
      ds,
      segment: rg.dsSegment[ds]!,
      x: rg.dsEndX[ds]!,
      y: rg.dsEndY[ds]!,
      lanes: count,
      laneIndex: index,
      atDiverge: g.edgeKind[post] !== EDGE_CONNECTION,
      approachLength: length,
      seams,
      entry: tracked ? this.recEntry[v]! : '?',
      entryLane: tracked ? this.recEntryLane[v]! : -1,
      entryDist: tracked ? this.recEntryDist[v]! : NaN,
      entryNeed: tracked ? this.recEntryNeed[v]! : 0,
      changeDist: tracked ? this.recChangeDist[v]! : NaN,
      changeNeed: tracked ? this.recChangeNeed[v]! : 0,
      mandatoryDist: tracked ? this.recMandDist[v]! : NaN,
      mandatoryNeed: tracked ? this.recMandNeed[v]! : 0,
      needLeft: tracked ? this.recNeed[v]! : 0,
      laneChanges: tracked ? this.recChanges[v]! : 0,
      afterWrong: tracked && this.recAfterWrong[v] === 1,
      reason,
      nextTurn: '',
    };
    this.events.push(ev);
    this.recPending[v] = this.events.length - 1;
    this.recPendingConn[v] = next;
    this.recKey[v] = -1;
    this.recAfterWrong[v] = 1;
  }

  private classify(v: number): WrongLaneReason {
    const c = this.sim.config;
    const req = (n: number) => c.mandatoryDistance + c.mandatoryPerLane * Math.abs(n);
    const cd = this.recChangeDist[v]!;
    if (!Number.isNaN(cd) && this.recChangeNeed[v] !== 0 && cd < req(this.recChangeNeed[v]!)) return 'routeChangedLate';
    if (Number.isNaN(cd) && this.recEntryDist[v]! < req(this.recEntryNeed[v]!)) return 'shortApproach';
    const md = this.recMandDist[v]!;
    if (Number.isNaN(md)) return 'neverMandatory';
    if (md < req(this.recMandNeed[v]!) - 20) return 'startedLate';
    return 'noGap';
  }

  /** 每步之后更新每辆车在进口道上的记录。 */
  private track(): void {
    const st = this.sim.engine;
    const { g, rg, store, pool, nav } = st;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1 || store.type[v] === VEHICLE_BIKE) continue;
      const id = store.id[v]!;
      const e = store.edge[v]!;
      if (this.recId[v] !== id) {
        this.recId[v] = id;
        this.recKey[v] = -1;
        this.recLastEdge[v] = -1;
        this.recAfterWrong[v] = 0;
        this.recPending[v] = -1;
      }
      const last = this.recLastEdge[v]!;
      this.recLastEdge[v] = e;
      if (g.edgeKind[e] !== EDGE_LANE) {
        const p = this.recPending[v]!;
        if (p !== -1 && e !== this.recPendingConn[v]) {
          this.events[p]!.nextTurn = TURN_CODE[g.edgeTurn[e]!]!;
          this.recPending[v] = -1;
        }
        continue;
      }
      if (store.flags[v]! & FLAG_ROUTE_INVALID) continue;
      const a = this.chainEnd[e]!;
      if (a === -1) {
        this.recKey[v] = -1;
        continue;
      }
      const key = rg.edgeDs[a]!;
      const steps = this.chainSteps[e]!;
      const cur = store.cursor[v]!;
      const ti = cur + steps + 1;
      const onRoute = cur + steps < store.routeLength[v]! && pool.get(store.routeStart[v]!, cur + steps) === key;
      const target = onRoute && ti < store.routeLength[v]! ? pool.get(store.routeStart[v]!, ti) : -1;
      const need = target === -1 ? 0 : nav.lanesToTarget(a, target);
      const dist = this.distEnd[e]! - store.s[v]!;
      if (this.recKey[v] !== key) {
        this.recKey[v] = key;
        if (last === -1) {
          this.recEntry[v] = 'spawn';
          this.recEntryLane[v] = -1;
        } else if (g.edgeKind[last] === EDGE_CONNECTION) {
          this.recEntry[v] = TURN_CODE[g.edgeTurn[last]!]!;
          this.recEntryLane[v] = laneIndex(g, g.edgeOutLane[last]!).index;
        } else {
          this.recEntry[v] = 'lane';
          this.recEntryLane[v] = -1;
        }
        this.recEntryDist[v] = dist;
        this.recEntryNeed[v] = need === 0x7fff ? 0 : need;
        this.recTarget[v] = target;
        this.recChangeDist[v] = NaN;
        this.recChangeNeed[v] = 0;
        this.recMandDist[v] = NaN;
        this.recMandNeed[v] = 0;
        this.recChanges[v] = 0;
      } else {
        if (this.recTarget[v] !== target) {
          this.recTarget[v] = target;
          this.recChangeDist[v] = dist;
          this.recChangeNeed[v] = need === 0x7fff ? 0 : need;
          this.recMandDist[v] = NaN;
          this.recMandNeed[v] = 0;
        }
        if (last !== e && last >= 0 && last < g.laneEdgeCount && rg.edgeDs[last] === rg.edgeDs[e]) this.recChanges[v]!++;
        // 离开上一次走错之后的第一条进口道才清掉连环标记
      }
      if (store.flags[v]! & FLAG_MANDATORY && Number.isNaN(this.recMandDist[v]!)) {
        this.recMandDist[v] = dist;
        this.recMandNeed[v] = need === 0x7fff ? 0 : need;
      }
      this.recNeed[v] = need === 0x7fff ? 0 : need;
    }
  }

  private grow(n: number): void {
    if (n <= this.recId.length) return;
    const m = Math.max(n, this.recId.length * 2, 256);
    const i32 = (a: Int32Array, fill = 0) => {
      const b = new Int32Array(m).fill(fill);
      b.set(a);
      return b;
    };
    const f64 = (a: Float64Array) => {
      const b = new Float64Array(m).fill(NaN);
      b.set(a);
      return b;
    };
    this.recId = i32(this.recId, -1);
    this.recKey = i32(this.recKey, -1);
    this.recLastEdge = i32(this.recLastEdge, -1);
    this.recEntryLane = i32(this.recEntryLane);
    this.recEntryDist = f64(this.recEntryDist);
    this.recEntryNeed = i32(this.recEntryNeed);
    this.recTarget = i32(this.recTarget, -1);
    this.recChangeDist = f64(this.recChangeDist);
    this.recChangeNeed = i32(this.recChangeNeed);
    this.recMandDist = f64(this.recMandDist);
    this.recMandNeed = i32(this.recMandNeed);
    this.recNeed = i32(this.recNeed);
    this.recChanges = i32(this.recChanges);
    this.recPending = i32(this.recPending, -1);
    this.recPendingConn = i32(this.recPendingConn, -1);
    const u8 = new Uint8Array(m);
    u8.set(this.recAfterWrong);
    this.recAfterWrong = u8;
    this.preId = i32(this.preId, -1);
    this.preEdge = i32(this.preEdge, -1);
    const f = new Uint16Array(m);
    f.set(this.preFlags);
    this.preFlags = f;
  }
}

/**
 * 快速路分流点所在的有向路段：同一有向路段各车道边的零长度直连后继属于两条以上不同的有向路段（与 navigator.ts 的 findDiverges 相同）。
 * 分流节点上每条车道边只有一个后继（附加车道接匝道、主线车道接下游主线），只看单条车道边认不出来。
 */
function divergeSegments(g: LaneGraph, edgeDs: Int32Array): Set<number> {
  const firstNext = new Map<number, number>();
  const out = new Set<number>();
  for (let e = 0; e < g.laneEdgeCount; e++) {
    for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) {
      const n = g.succ[k]!;
      if (g.edgeKind[n] !== EDGE_LANE || g.edgeUturnZone[n] === 1) continue;
      const d = edgeDs[e]!;
      const f = firstNext.get(d);
      if (f === undefined) firstNext.set(d, edgeDs[n]!);
      else if (f !== edgeDs[n]) out.add(d);
    }
  }
  return out;
}

/** 车道边 e 在本有向路段里从左数第几条（0 起）、共几条（沿可以变道的相邻车道数）。 */
export function laneIndex(g: LaneGraph, e: number): { index: number; count: number } {
  let index = 0;
  for (let l = g.edgeLeft[e]!; l !== -1; l = g.edgeLeft[l]!) index++;
  let count = index + 1;
  for (let r = g.edgeRight[e]!; r !== -1; r = g.edgeRight[r]!) count++;
  return { index, count };
}

/** 进口道长度：从车道边 a 沿唯一的零长度直连前驱往上游走到接缝链起点，加上 a 的变道窗口长度；中间的接缝数。 */
export function approach(g: LaneGraph, a: number): { length: number; seams: number } {
  let length = windowEnd(g, a);
  let seams = 0;
  let cur = a;
  for (let i = 0; i < 12; i++) {
    const k = g.predStart[cur]!;
    if (g.predStart[cur + 1]! - k !== 1) break;
    const p = g.pred[k]!;
    if (g.edgeKind[p] !== EDGE_LANE || g.succStart[p + 1]! - g.succStart[p]! !== 1) break;
    length += g.edgeLength[p]!;
    seams++;
    cur = p;
  }
  return { length, seams };
}

/** 按 key 计数，从多到少。 */
export function tally<T>(events: readonly T[], key: (e: T) => string): [string, number][] {
  const m = new Map<string, number>();
  for (const e of events) m.set(key(e), (m.get(key(e)) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

/** 测量结果的文字汇总（按原因、进入方式、路口、走错后的动作）。 */
export function summarize(events: readonly WrongLaneEvent[], top = 12): string {
  const fmt = (t: [string, number][], n = 99) => t.slice(0, n).map(([k, c]) => `${k} ${c}`).join('，');
  const lines: string[] = [];
  lines.push(`共 ${events.length} 次`);
  lines.push(`原因：${fmt(tally(events, (e) => e.reason))}`);
  lines.push(`进入方式：${fmt(tally(events, (e) => e.entry))}`);
  lines.push(`要跨车道（进入时）：${fmt(tally(events, (e) => String(e.entryNeed)))}`);
  lines.push(`还差车道（走错时）：${fmt(tally(events, (e) => String(e.needLeft)))}`);
  lines.push(`走错后：${fmt(tally(events, (e) => e.nextTurn || '无'))}`);
  lines.push(`连环走错：${events.filter((e) => e.afterWrong).length}；分流点：${events.filter((e) => e.atDiverge).length}`);
  lines.push(`进口道长：${fmt(tally(events, (e) => (e.approachLength < 60 ? '<60' : e.approachLength < 160 ? '60~160' : e.approachLength < 280 ? '160~280' : '>=280')))}`);
  lines.push(`原因 × 进入方式：${fmt(tally(events, (e) => `${e.reason}/${e.entry}`), 16)}`);
  lines.push('按进口（节点/有向路段：次数，车道数，进口道长，接缝，原因，进入方式）：');
  const byApproach = new Map<string, WrongLaneEvent[]>();
  for (const e of events) {
    const k = `${e.node}/${e.ds}`;
    if (!byApproach.has(k)) byApproach.set(k, []);
    byApproach.get(k)!.push(e);
  }
  const sorted = [...byApproach.entries()].sort((a, b) => b[1].length - a[1].length);
  for (const [k, es] of sorted.slice(0, top)) {
    const e0 = es[0]!;
    lines.push(
      `  ${k}（路段 ${e0.segment}，(${e0.x.toFixed(0)}, ${e0.y.toFixed(0)})）：${es.length}，${e0.lanes} 车道，${e0.approachLength.toFixed(0)} m，${e0.seams}；` +
        `${fmt(tally(es, (e) => e.reason))}；${fmt(tally(es, (e) => `${e.entry}${e.entryLane >= 0 ? e.entryLane : ''}→${e.entryNeed}`), 6)}；` +
        `走错后 ${fmt(tally(es, (e) => e.nextTurn || '无'))}`,
    );
  }
  const covered = sorted.slice(0, top).reduce((s, [, es]) => s + es.length, 0);
  lines.push(`  前 ${top} 个进口占 ${covered} 次，共 ${sorted.length} 个进口`);
  return lines.join('\n');
}
