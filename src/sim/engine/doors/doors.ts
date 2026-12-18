import { VEHICLE_CAR } from '../../../core/vehicleTypes';
import { nearestS, pointAt } from '../../graph/query';
import { DIR_FORWARD } from '../../graph/types';
import type { EngineState } from '../state';
import { FLAG_ROUTE_INVALID } from '../vehicles';

// 门（docs/modules/doors.md）：路段上的一个位置，出行从这里出发、到这里结束。车在门内排队（不占路面），
// 等门所在的最右车道有空隙再汇入；到达的车开到门前驶离路网。只能右进右出：门属于一个方向，车只汇入、只驶离这个方向的最右车道。
// 门按平面位置和行驶方向记录，路网修改后在接替的路段上重新找位置（inherit）。

/** 放门时给的位置：路段、方向（DIR_FORWARD 从 start 到 end）、平面位置（米，core 坐标）。 */
export interface DoorSpec {
  readonly segment: number;
  readonly direction: number;
  readonly x: number;
  readonly y: number;
}

/** 地块的门在模拟里的登记：key 是"标记点 id:vehicle"，同一个 key 再次同步时按新位置挪门。 */
export interface KeyedDoor {
  readonly key: string;
  readonly spec: DoorSpec;
}

/** 出行的一端：出入口节点，或门。 */
export type TripEnd = { readonly node: number } | { readonly door: number };

/** 门的测试操作（游戏接口 addDoor、removeDoor、addDoorTrips 和 doors 查询，经 Worker 消息转给 Simulation.doorOp）。 */
export type DoorOp =
  | { readonly kind: 'list' }
  | { readonly kind: 'add'; readonly spec: DoorSpec }
  | { readonly kind: 'remove'; readonly id: number }
  /** 地块的门（Simulation.syncDoors）：没有的 key 放门，位置变了的挪门，不在列表里的 key 拆门；不带 key 的门（测试放的）不动。 */
  | { readonly kind: 'sync'; readonly doors: readonly KeyedDoor[] }
  /** 增加 count 次从 from 到 to 的出行，车型 vehicleType。 */
  | { readonly kind: 'trips'; readonly from: TripEnd; readonly to: TripEnd; readonly count: number; readonly vehicleType: number };

/** 门操作的结果：新门的 id（只有 add 有）和操作后全部门的读数。 */
export interface DoorResult {
  readonly id: number | null;
  readonly doors: readonly DoorReading[];
}

/** 一个门的读数。 */
export interface DoorReading {
  readonly id: number;
  /** 地块的门的 key（KeyedDoor）；测试放的门为 null。 */
  readonly key: string | null;
  /** 所在路段和方向；路段已不存在时是最后所在的路段。 */
  readonly segment: number;
  readonly direction: number;
  /** 在当前车道图上找到了位置。找不到（所在路段被删、反向）时不放车、不能到达，路网恢复后重新找。 */
  readonly placed: boolean;
  /** 门所在的车道边和车头在门前的弧长（米）；没找到位置时为 -1。 */
  readonly lane: number;
  readonly s: number;
  /** 门内排队的出行数。 */
  readonly queued: number;
  /** 累计从门驶出、在门前到达的车数。 */
  readonly departed: number;
  readonly arrived: number;
  /** 驶出的出行在门内等待的时间合计（模拟秒）和在门内放弃的出行数。 */
  readonly waitSum: number;
  readonly gaveUp: number;
}

/** 门离车道边两端至少留的距离（米）：车速最高时一步走约 3 m，门太靠近末端时车一步就越过门和车道边终点。 */
const END_MARGIN = 5;
/** 门离车道边起点至少的距离（米）：从路口驶入左侧车道的车要在门前换到最右车道，太近时来不及换、错过门。 */
const START_MARGIN = 20;
/** 车头越过门不超过这个距离（米）时算到达：一步最多走约 3 m，变道换进门所在车道时也可能已在门前方一点。 */
const ARRIVE_WINDOW = 15;
/** 路网修改后重新找位置：平面位置离新的最右车道超过这个距离（米）就算找不到。 */
const PLACE_TOLERANCE = 30;
/** 找门所在车道时沿右侧相邻车道最多走几条。 */
const MAX_LANE_STEPS = 8;

/** 门的登记记录：位置按放门时的平面点和行驶方向记，排队的出行和累计计数跟着门走，不属于某一张车道图。 */
interface DoorRecord {
  /** 地块的门的 key；测试放的门为 null。 */
  readonly key: string | null;
  segment: number;
  direction: number;
  x: number;
  y: number;
  /** 行驶方向的单位向量（放门时门所在车道在门处的切向）。 */
  hx: number;
  hy: number;
  /** 门内排队：终点出入口编号（终点是门时为 -1）、终点门 id（终点是出入口时为 -1）、车型；从 head 起有效。 */
  dest: number[];
  destDoor: number[];
  type: number[];
  /** 与 dest 同位置：出行进入门内排队的模拟时刻。 */
  since: number[];
  /** 与 dest 同位置：起点地块的标记点 id；不是从地块出发为 -1。 */
  origin: number[];
  head: number;
  departed: number;
  arrived: number;
  /** 已从门驶出的出行在门内等待的时间合计（模拟秒），除以 departed 是平均等待。 */
  waitSum: number;
  /** 在门内等得太久而放弃的出行数。 */
  gaveUp: number;
}

export class Doors {
  private readonly records = new Map<number, DoorRecord>();
  /** 地块的门：key → 门 id。 */
  private readonly keyed = new Map<string, number>();
  private nextId = 1;
  /** 按门 id：当前车道图上门所在的有向路段、车道边、车头在门前的弧长；没找到位置时 ds、lane 为 -1。 */
  private dsOf = new Int32Array(0);
  private laneOf = new Int32Array(0);
  private sOf = new Float64Array(0);
  /** 全部门内排队的出行数。 */
  queued = 0;
  /** 开过门所在车道末端仍没到达、绕行回来的次数。 */
  missed = 0;
  /** 在门内等得太久（spawnFromDoors 的 DOOR_WAIT_MAX）而放弃的出行数。 */
  gaveUp = 0;
  /** 本步从哪个门开始放车（spawnFromDoors 每步轮换，寻路额度不会总被 id 小的门用光）。 */
  spawnTurn = 0;
  /** 最近一次 laneNeed 返回非负数时：车头到门的距离（米）。 */
  toDoor = 0;
  /** 有向路段的键（路段 id × 2 + 方向）→ 编号；第一次放门时才建。 */
  private dsByKey: Map<number, number> | null = null;

  constructor(private readonly st: EngineState) {}

  get count(): number {
    return this.records.size;
  }

  /** 门 id → 从门所在有向路段能到的出入口（开车，惰性计算）；换图后 EngineState 重建，缓存随之清空。 */
  private readonly reachCache = new Map<number, number[]>();

  /**
   * 从门 id 出发能到的出入口（有驶入车道的）编号。门所在路段只能右转进断头路时，只有那里的出入口可达；
   * 出行的终点到不了时换成这里的一个（spawnFromDoors）。第一次问时逐个寻路，之后读缓存。
   */
  reachableGateways(id: number): readonly number[] {
    let r = this.reachCache.get(id);
    if (r !== undefined) return r;
    r = [];
    const { search, gateways, edgeStats } = this.st;
    const ds = this.ds(id);
    if (ds >= 0) {
      for (let i = 0; i < gateways.inDs.length; i++) {
        const goal = gateways.inDs[i]!;
        if (goal >= 0 && search.search(ds, goal, edgeStats, 0, -1, VEHICLE_CAR)) r.push(i);
      }
    }
    this.reachCache.set(id, r);
    return r;
  }

  /** 门 id 存在（不论是否找到位置）。 */
  has(id: number): boolean {
    return this.records.has(id);
  }

  /** 门所在的有向路段；没找到位置为 -1。 */
  ds(id: number): number {
    return id < this.dsOf.length ? this.dsOf[id]! : -1;
  }

  lane(id: number): number {
    return id < this.laneOf.length ? this.laneOf[id]! : -1;
  }

  s(id: number): number {
    return this.sOf[id]!;
  }

  /** 放一个门，返回 id（不复用）。这个方向没有小客车能走的车道、或平面位置离车道太远时抛错。key 是地块的门的 key。 */
  add(spec: DoorSpec, key: string | null = null): number {
    const at = this.locate(spec);
    if (typeof at === 'string') throw new Error(at);
    const id = this.nextId++;
    this.records.set(id, { key, segment: spec.segment, direction: spec.direction, x: spec.x, y: spec.y, hx: at.hx, hy: at.hy, dest: [], destDoor: [], type: [], since: [], origin: [], head: 0, departed: 0, arrived: 0, waitSum: 0, gaveUp: 0 });
    if (key !== null) this.keyed.set(key, id);
    this.grow(id + 1);
    this.setPlace(id, at.ds, at.lane, at.s);
    return id;
  }

  /** 地块的门 key 对应的门 id；没有为 undefined。 */
  idOf(key: string): number | undefined {
    return this.keyed.get(key);
  }

  /** 带 key 的门（地块的门）：key → id。 */
  keyedDoors(): ReadonlyMap<string, number> {
    return this.keyed;
  }

  /** 门 id 记录的位置和 spec 相同（平面点、方向）。 */
  sameSpot(id: number, spec: DoorSpec): boolean {
    const r = this.record(id);
    return r.x === spec.x && r.y === spec.y && r.direction === spec.direction;
  }

  /** 把门 id 挪到 spec：门内排队和计数不变。找不到车道时抛错，门留在原处。 */
  move(id: number, spec: DoorSpec): void {
    const at = this.locate(spec);
    if (typeof at === 'string') throw new Error(at);
    const r = this.record(id);
    r.segment = spec.segment;
    r.direction = spec.direction;
    r.x = spec.x;
    r.y = spec.y;
    r.hx = at.hx;
    r.hy = at.hy;
    this.setPlace(id, at.ds, at.lane, at.s);
  }

  /** spec 在当前车道图上找得到位置。 */
  canPlace(spec: DoorSpec): boolean {
    return typeof this.locate(spec) !== 'string';
  }

  /** spec 在当前车道图上的位置；找不到时返回原因。 */
  private locate(spec: DoorSpec): { ds: number; lane: number; s: number; hx: number; hy: number } | string {
    const { g } = this.st;
    const ds = this.findDs(spec.segment, spec.direction);
    const lane = ds >= 0 ? this.rightmostLane(ds) : -1;
    if (lane < 0) return `路段 ${spec.segment} 的${spec.direction === DIR_FORWARD ? '正向' : '反向'}没有能放门的车道`;
    const s = nearestS(g, lane, spec.x, spec.y);
    const p = pointAt(g, lane, s);
    if (Math.hypot(p.x - spec.x, p.y - spec.y) > PLACE_TOLERANCE) return `门的位置离路段 ${spec.segment} 的车道超过 ${PLACE_TOLERANCE} m`;
    const [hx, hy] = this.heading(lane, s);
    return { ds, lane, s, hx, hy };
  }

  /** 拆掉门：门内排队的出行丢弃（计入 editDroppedTrips）。正开往它的车由调用方改去别处（toGateway）。 */
  remove(id: number): void {
    const r = this.record(id);
    const n = r.dest.length - r.head;
    this.queued -= n;
    this.st.editDroppedTrips += n;
    if (r.key !== null) this.keyed.delete(r.key);
    this.records.delete(id);
    this.setPlace(id, -1, -1, 0);
  }

  /** 在门 id 内排一个出行。dest 是终点出入口编号（终点是门时 -1），destDoor 是终点门 id（终点是出入口时 -1）；originParcel 是起点地块。 */
  push(id: number, dest: number, destDoor: number, type = VEHICLE_CAR, originParcel = -1): void {
    const r = this.record(id);
    r.dest.push(dest);
    r.destDoor.push(destDoor);
    r.type.push(type);
    r.since.push(this.st.time);
    r.origin.push(originParcel);
    this.queued++;
  }

  /** 门 id 排在最前面的出行进入门内的模拟时刻；队列为空时为 Infinity。 */
  frontSince(id: number): number {
    const r = this.record(id);
    return r.head < r.since.length ? r.since[r.head]! : Infinity;
  }

  /** 门 id 排在最前面的出行；队列为空时 dest、destDoor 都是 -1。 */
  frontDest(id: number): number {
    const r = this.record(id);
    return r.head < r.dest.length ? r.dest[r.head]! : -1;
  }

  frontDestDoor(id: number): number {
    const r = this.record(id);
    return r.head < r.dest.length ? r.destDoor[r.head]! : -1;
  }

  frontType(id: number): number {
    const r = this.record(id);
    return r.type[r.head]!;
  }

  /** 门 id 排在最前面的出行的起点地块；不是从地块出发为 -1。 */
  frontOrigin(id: number): number {
    const r = this.record(id);
    return r.head < r.origin.length ? r.origin[r.head]! : -1;
  }

  queueLength(id: number): number {
    const r = this.record(id);
    return r.dest.length - r.head;
  }

  pop(id: number): void {
    const r = this.record(id);
    r.head++;
    this.queued--;
    // 放出去的部分攒多了再挪掉，不每次都移动数组
    if (r.head >= 256 && r.head * 2 >= r.dest.length) {
      r.dest.splice(0, r.head);
      r.destDoor.splice(0, r.head);
      r.type.splice(0, r.head);
      r.since.splice(0, r.head);
      r.origin.splice(0, r.head);
      r.head = 0;
    }
  }

  countDeparted(id: number, wait = 0): void {
    const r = this.record(id);
    r.departed++;
    r.waitSum += wait;
  }

  /** 排在最前面的出行等得太久而放弃：移出队列，计入全部和这个门的放弃数。 */
  giveUp(id: number): void {
    this.pop(id);
    this.gaveUp++;
    this.record(id).gaveUp++;
  }

  /** 按 id 升序的门 id。 */
  ids(): number[] {
    return [...this.records.keys()];
  }

  readings(): DoorReading[] {
    const out: DoorReading[] = [];
    for (const [id, r] of this.records) out.push(this.reading(id, r));
    return out;
  }

  /** 地块的门 key 的读数；没有这个门为 null。 */
  readingOf(key: string): DoorReading | null {
    const id = this.keyed.get(key);
    return id === undefined ? null : this.reading(id, this.records.get(id)!);
  }

  private reading(id: number, r: DoorRecord): DoorReading {
    const placed = this.ds(id) >= 0;
    return {
      id,
      key: r.key,
      segment: r.segment,
      direction: r.direction,
      placed,
      lane: this.lane(id),
      s: placed ? this.sOf[id]! : -1,
      queued: r.dest.length - r.head,
      departed: r.departed,
      arrived: r.arrived,
      waitSum: r.waitSum,
      gaveUp: r.gaveUp,
    };
  }

  /**
   * 车辆 v（终点是门）车头到达门前：在门所在的有向路段上、路线走到最后一段（路线作废时不看），在门所在车道上（或所在车道换不过去），
   * 车头越过门不到 ARRIVE_WINDOW。到达时完成出行并移除车辆，返回 true。
   */
  arrive(v: number): boolean {
    const st = this.st;
    const { g, rg, store } = st;
    const d = store.destDoor[v]!;
    const ds = this.ds(d);
    const e = store.edge[v]!;
    if (ds < 0 || rg.edgeDs[e] !== ds) return false;
    // 路线作废（等重新寻路）的车已在门所在路段上，也在门前到达，不先开过门再绕回来
    if ((store.flags[v]! & FLAG_ROUTE_INVALID) === 0 && store.cursor[v] !== store.routeLength[v]! - 1) return false;
    const lane = this.laneOf[d]!;
    if (e !== lane && this.lanesRight(e, lane) > 0) return false;
    const sd = e === lane ? this.sOf[d]! : (this.sOf[d]! * g.edgeLength[e]!) / g.edgeLength[lane]!;
    const over = store.s[v]! - sd;
    if (over < 0 || over > ARRIVE_WINDOW) return false;
    st.recordCompletedTrip(v);
    st.tripTimeSum += st.time - store.departTime[v]!;
    this.record(d).arrived++;
    st.removeVehicle(v);
    return true;
  }

  /**
   * 车辆 v（终点是门，车头在车道边 e 的弧长 s 处）到门所在车道要向右跨几条车道；车头到门的距离写在 toDoor。
   * 不在门所在的有向路段上、不在路线最后一段、已越过门、或从 e 换不到门所在车道时返回 -1。
   */
  laneNeed(v: number, e: number, s: number): number {
    const { g, rg, store } = this.st;
    const d = store.destDoor[v]!;
    const ds = this.ds(d);
    if (ds < 0 || rg.edgeDs[e] !== ds || store.cursor[v] !== store.routeLength[v]! - 1) return -1;
    const lane = this.laneOf[d]!;
    const need = e === lane ? 0 : this.lanesRight(e, lane);
    if (need < 0) return -1;
    const sd = e === lane ? this.sOf[d]! : (this.sOf[d]! * g.edgeLength[e]!) / g.edgeLength[lane]!;
    this.toDoor = sd - s;
    return this.toDoor > 0 ? need : -1;
  }

  /** 车辆 v 的终点门已拆、找不到位置时改去随机的出入口，路线作废等重新寻路。 */
  toGateway(v: number): void {
    const st = this.st;
    const { store } = st;
    store.destDoor[v] = -1;
    store.dest[v] = st.demand.pickDest(store.origin[v]!, -1, st.rng);
    store.flags[v]! |= FLAG_ROUTE_INVALID;
  }

  /**
   * 路网修改后接过旧状态的门：按记录的平面位置和行驶方向，在原路段（被切分、合并时是接替的路段）上重新找位置。
   * gwMap 是旧出入口编号 → 新编号；门内排队的出行终点出入口没有对应的丢弃，终点门照旧。
   */
  inherit(old: Doors, segMap: ReadonlyMap<number, readonly number[]>, gwMap: Int32Array): void {
    this.nextId = old.nextId;
    for (const [k, id] of old.keyed) this.keyed.set(k, id);
    this.missed = old.missed;
    this.gaveUp = old.gaveUp;
    this.spawnTurn = old.spawnTurn;
    this.grow(old.dsOf.length);
    for (const [id, r] of old.records) {
      const kept: DoorRecord = { ...r, dest: [], destDoor: [], type: [], since: [], origin: [], head: 0 };
      for (let k = r.head; k < r.dest.length; k++) {
        const dest = r.dest[k]! >= 0 ? gwMap[r.dest[k]!]! : -1;
        if (dest < 0 && r.destDoor[k]! < 0) {
          this.st.editDroppedTrips++;
          continue;
        }
        kept.dest.push(dest);
        kept.destDoor.push(r.destDoor[k]!);
        kept.type.push(r.type[k]!);
        kept.since.push(r.since[k]!);
        kept.origin.push(r.origin[k]!);
      }
      this.queued += kept.dest.length;
      this.records.set(id, kept);
      this.place(id, kept, segMap.get(r.segment) ?? [r.segment]);
    }
  }

  /** 在路段 segments 里找门的位置：同向（车道切向与记录的行驶方向夹角小于 90°）的最右车道上离平面位置最近的点。 */
  private place(id: number, r: DoorRecord, segments: readonly number[]): void {
    const { g, rg } = this.st;
    let best = Infinity;
    let bestDs = -1;
    let bestLane = -1;
    let bestS = 0;
    for (const seg of segments) {
      for (let dir = 0; dir < 2; dir++) {
        const ds = this.findDs(seg, dir);
        const lane = ds >= 0 ? this.rightmostLane(ds) : -1;
        if (lane < 0) continue;
        const s = nearestS(g, lane, r.x, r.y);
        const [hx, hy] = this.heading(lane, s);
        if (hx * r.hx + hy * r.hy <= 0) continue;
        const p = pointAt(g, lane, s);
        const dist = Math.hypot(p.x - r.x, p.y - r.y);
        if (dist < best) {
          best = dist;
          bestDs = ds;
          bestLane = lane;
          bestS = s;
        }
      }
    }
    if (best > PLACE_TOLERANCE) {
      this.setPlace(id, -1, -1, 0);
      return;
    }
    r.segment = rg.dsSegment[bestDs]!;
    r.direction = rg.dsDirection[bestDs]!;
    this.setPlace(id, bestDs, bestLane, bestS);
  }

  private setPlace(id: number, ds: number, lane: number, s: number): void {
    this.reachCache.delete(id);
    this.dsOf[id] = ds;
    this.laneOf[id] = lane;
    if (lane < 0) return;
    const len = this.st.g.edgeLength[lane]!;
    const lo = Math.min(START_MARGIN, len / 2);
    const hi = Math.max(len - END_MARGIN, len / 2);
    this.sOf[id] = Math.min(Math.max(s, lo), hi);
  }

  /** 车道边 lane 在弧长 s 处的行驶方向（单位向量）。 */
  private heading(lane: number, s: number): [number, number] {
    const g = this.st.g;
    const len = g.edgeLength[lane]!;
    const a = pointAt(g, lane, Math.max(0, s - 1));
    const b = pointAt(g, lane, Math.min(len, s + 1));
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    return d > 0 ? [(b.x - a.x) / d, (b.y - a.y) / d] : [1, 0];
  }

  /** 有向路段 ds 上门所在的车道：行驶方向最右侧、小客车能走的基本车道（不是附加车道、不是进口道展宽的新车道）；没有为 -1。 */
  private rightmostLane(ds: number): number {
    const { g, rg } = this.st;
    const forward = rg.dsDirection[ds] === DIR_FORWARD;
    let best = -1;
    for (let k = rg.dsLaneStart[ds]!; k < rg.dsLaneStart[ds + 1]!; k++) {
      const e = rg.dsLanes[k]!;
      if (g.edgeAux[e] === 1 || g.edgeChangeFrom[e]! > 0 || (g.edgeVehicleTypes[e]! & (1 << VEHICLE_CAR)) === 0) continue;
      // 车道号从左到右数（面向 start → end）：正向车道号大的在右，反向车道号小的在右
      if (best < 0 || (forward ? g.edgeLane[e]! > g.edgeLane[best]! : g.edgeLane[e]! < g.edgeLane[best]!)) best = e;
    }
    return best;
  }

  /** 从车道边 e 沿右侧相邻车道走到 lane 要几步；走不到为 -1。 */
  private lanesRight(e: number, lane: number): number {
    const g = this.st.g;
    let x = e;
    for (let k = 1; k <= MAX_LANE_STEPS; k++) {
      x = g.edgeRight[x]!;
      if (x === -1) return -1;
      if (x === lane) return k;
    }
    return -1;
  }

  private findDs(segment: number, direction: number): number {
    if (this.dsByKey === null) {
      const rg = this.st.rg;
      this.dsByKey = new Map();
      for (let d = 0; d < rg.count; d++) this.dsByKey.set(rg.dsSegment[d]! * 2 + rg.dsDirection[d]!, d);
    }
    return this.dsByKey.get(segment * 2 + direction) ?? -1;
  }

  private record(id: number): DoorRecord {
    const r = this.records.get(id);
    if (!r) throw new Error(`门 ${id} 不存在`);
    return r;
  }

  private grow(min: number): void {
    if (min <= this.dsOf.length) return;
    const n = Math.max(min, this.dsOf.length * 2, 16);
    const ds = new Int32Array(n).fill(-1);
    ds.set(this.dsOf);
    const lane = new Int32Array(n).fill(-1);
    lane.set(this.laneOf);
    const s = new Float64Array(n);
    s.set(this.sOf);
    this.dsOf = ds;
    this.laneOf = lane;
    this.sOf = s;
  }
}
