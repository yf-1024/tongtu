import type { RoadClass } from '../../../core/network/types';
import { mixThresholds, pickVehicleType } from '../../../core/vehicleTypes';
import { ROAD_CLASS_RANK } from '../../graph/types';
import type { Random } from '../random';
import type { Gateways } from './gateways';

// 临时出行需求（docs/modules/demand.md"出行生成"）：出行按泊松过程到达，起点按驶出车道数加权，终点在从起点能到达的其他出入口中均匀选取；
// 有对外出入口时，对外出入口的起点、终点权重再按道路等级和车道数放大。起点一个都到不了时不生成这次出行。
// 生成的出行先进入起点出入口的排队，由 Simulation 在有空间、有寻路额度时放进路网。

export class TripQueues {
  /** 每个出入口一段环形缓冲区：第 i 个出入口占 [i × limit, (i + 1) × limit)。 */
  private readonly dest: Int32Array;
  /** 与 dest 同位置：出行的车型。 */
  private readonly type: Uint8Array;
  /** 与 dest 同位置：掉头出行的候选序号（随机数，用来在掉头对里挑）；普通出行为 -1。 */
  private readonly via: Int32Array;
  /** 与 dest 同位置：终点门的 id（doors/doors.ts）；终点是出入口时为 -1，终点是门时 dest 为 -1。 */
  private readonly door: Int32Array;
  /** 与 dest 同位置：起点地块的标记点 id（经营数据的完成数用）；不是从地块出发为 -1。 */
  private readonly originParcel: Int32Array;
  private readonly head: Int32Array;
  readonly length: Int32Array;
  total = 0;
  /** 因排队已满丢弃的出行数。 */
  dropped = 0;

  constructor(
    count: number,
    readonly limit: number,
  ) {
    this.dest = new Int32Array(count * limit);
    this.type = new Uint8Array(count * limit);
    this.via = new Int32Array(count * limit).fill(-1);
    this.door = new Int32Array(count * limit).fill(-1);
    this.originParcel = new Int32Array(count * limit).fill(-1);
    this.head = new Int32Array(count);
    this.length = new Int32Array(count);
  }

  push(gateway: number, dest: number, type = 0, via = -1, door = -1, originParcel = -1): void {
    const n = this.length[gateway]!;
    if (n >= this.limit) {
      this.dropped++;
      return;
    }
    const at = gateway * this.limit + ((this.head[gateway]! + n) % this.limit);
    this.dest[at] = dest;
    this.type[at] = type;
    this.via[at] = via;
    this.door[at] = door;
    this.originParcel[at] = originParcel;
    this.length[gateway] = n + 1;
    this.total++;
  }

  /** 排在最前面的出行的终点；队列为空时为 -1。 */
  peek(gateway: number): number {
    if (this.length[gateway] === 0) return -1;
    return this.dest[gateway * this.limit + this.head[gateway]!]!;
  }

  /** 出入口 gateway 排队中第 k 个出行（从最前面数起）的终点。 */
  at(gateway: number, k: number): number {
    return this.dest[gateway * this.limit + ((this.head[gateway]! + k) % this.limit)]!;
  }

  /** 出入口 gateway 排队中第 k 个出行的车型（k = 0 是排在最前面的）。 */
  typeAt(gateway: number, k: number): number {
    return this.type[gateway * this.limit + ((this.head[gateway]! + k) % this.limit)]!;
  }

  /** 出入口 gateway 排队中第 k 个出行的掉头候选序号；普通出行为 -1。 */
  viaAt(gateway: number, k: number): number {
    return this.via[gateway * this.limit + ((this.head[gateway]! + k) % this.limit)]!;
  }

  /** 出入口 gateway 排队中第 k 个出行的终点门；终点是出入口时为 -1。 */
  doorAt(gateway: number, k: number): number {
    return this.door[gateway * this.limit + ((this.head[gateway]! + k) % this.limit)]!;
  }

  /** 出入口 gateway 排队中第 k 个出行的起点地块；不是从地块出发为 -1。 */
  originAt(gateway: number, k: number): number {
    return this.originParcel[gateway * this.limit + ((this.head[gateway]! + k) % this.limit)]!;
  }

  /** 改写排在最前面的出行的终点（终点不可达时换终点用）。 */
  setFront(gateway: number, dest: number): void {
    this.dest[gateway * this.limit + this.head[gateway]!] = dest;
  }

  pop(gateway: number): void {
    if (this.length[gateway] === 0) return;
    this.head[gateway] = (this.head[gateway]! + 1) % this.limit;
    this.length[gateway]!--;
    this.total--;
  }
}

/**
 * 对外出入口按道路等级的权重系数：起点权重 = 驶出车道数 × 系数，终点权重 = 驶入车道数 × 系数。
 * 内部断头起点权重是驶出车道数、终点权重是 1（M6 地块出行上线前，内部断头照常生成车）。
 */
export const BORDER_CLASS_WEIGHT: Readonly<Record<RoadClass, number>> = {
  highway: 6,
  expressway: 4,
  arterial: 3,
  collector: 2,
  local: 1,
  ramp: 1,
};

const WEIGHT_BY_RANK: readonly number[] = (() => {
  const w: number[] = [];
  for (const [cls, rank] of Object.entries(ROAD_CLASS_RANK)) w[rank] = BORDER_CLASS_WEIGHT[cls as RoadClass];
  return w;
})();

/** 不生成车辆的原因编号（快照里只能放数字）：0 = 能生成。 */
export const DEMAND_OK = 0;
export const DEMAND_TOO_FEW_GATEWAYS = 1;
export const DEMAND_NO_LANES = 2;
export const DEMAND_SINGLE_GATEWAY = 3;
export const DEMAND_UNREACHABLE = 4;

/** 原因编号对应的界面文字；gateways 是出入口个数。 */
export function demandDisabledText(code: number, gateways: number): string | null {
  switch (code) {
    case DEMAND_TOO_FEW_GATEWAYS:
      return `出入口不足 2 个（当前 ${gateways} 个）`;
    case DEMAND_NO_LANES:
      return '出入口没有能进出的车道';
    case DEMAND_SINGLE_GATEWAY:
      return '只有一个出入口，至少需要 2 个';
    case DEMAND_UNREACHABLE:
      return '出入口之间无法互通';
    default:
      return null;
  }
}

export class DemandGenerator {
  /** 不生成车辆的原因编号（DEMAND_*）。 */
  readonly disabledCode: number;
  /** 不生成车辆的原因；能生成时为 null。 */
  readonly disabledReason: string | null;
  private ratePerMinute = 0;
  private mix = mixThresholds([1, 0, 0, 0]);
  private nextArrival = Infinity;
  private uturnShare = 0;
  /** 起点候选（有驶出车道的出入口）的累计权重。 */
  private readonly originIds: Int32Array;
  private readonly originCum: Float64Array;
  private readonly destIds: Int32Array;
  /** 出入口作为终点的权重；没有对外出入口时为 null，终点均匀抽取。 */
  private readonly destWeight: Float64Array | null;
  /** 有地块出行时为真：不再按出入口随机生成出行，由 ParcelTrips 生成（docs/design/trips.md"从哪里进出路网"）。 */
  parcelMode = false;
  /** 对外出入口作为起点、终点的抽样表（地块出行的城外出行和过境车流用）；没有对外出入口时为空。 */
  private readonly borderOriginIds: Int32Array;
  private readonly borderOriginCum: Float64Array;
  private readonly borderDestIds: Int32Array;
  /** 每个出入口作为城外终点的权重：对外出入口 = 驶入车道数 × 道路等级系数，内部断头 0。 */
  private readonly borderDestWeight: Float64Array;

  constructor(
    private readonly gw: Gateways,
    /** 出行序列：只用于到达间隔、起点、终点；车辆怎么跑不影响它被取用的次数，所以出行的时间、入口、目的地只取决于路网和流量设置。 */
    readonly rng: Random,
  ) {
    const origins: number[] = [];
    const cum: number[] = [];
    const dests: number[] = [];
    let total = 0;
    const border = (i: number) => (gw.side[i]! >= 0 ? WEIGHT_BY_RANK[gw.classRank[i]!]! : 0);
    this.destWeight = gw.borderCount > 0 ? new Float64Array(gw.count) : null;
    for (let i = 0; i < gw.count; i++) {
      const lanes = gw.outLaneStart[i + 1]! - gw.outLaneStart[i]!;
      if (this.destWeight) this.destWeight[i] = gw.side[i]! >= 0 ? gw.inLaneCount[i]! * border(i) : 1;
      if (lanes > 0) {
        total += gw.side[i]! >= 0 ? lanes * border(i) : lanes;
        origins.push(i);
        cum.push(total);
      }
      if (gw.inDs[i]! >= 0) dests.push(i);
    }
    const bo: number[] = [];
    const boCum: number[] = [];
    const bd: number[] = [];
    let boTotal = 0;
    this.borderDestWeight = new Float64Array(gw.count);
    for (let i = 0; i < gw.count; i++) {
      if (gw.side[i]! < 0) continue;
      const lanes = gw.outLaneStart[i + 1]! - gw.outLaneStart[i]!;
      if (lanes > 0) {
        boTotal += lanes * border(i);
        bo.push(i);
        boCum.push(boTotal);
      }
      if (gw.inDs[i]! >= 0) {
        bd.push(i);
        this.borderDestWeight[i] = gw.inLaneCount[i]! * border(i);
      }
    }
    this.borderOriginIds = Int32Array.from(bo);
    this.borderOriginCum = Float64Array.from(boCum);
    this.borderDestIds = Int32Array.from(bd);
    this.originIds = Int32Array.from(origins);
    this.originCum = Float64Array.from(cum);
    this.destIds = Int32Array.from(dests);
    if (gw.count < 2) this.disabledCode = DEMAND_TOO_FEW_GATEWAYS;
    else if (origins.length === 0 || dests.length === 0) this.disabledCode = DEMAND_NO_LANES;
    else if (origins.length === 1 && dests.length === 1 && origins[0] === dests[0]) this.disabledCode = DEMAND_SINGLE_GATEWAY;
    else if (gw.reach.length === 0) this.disabledCode = DEMAND_UNREACHABLE;
    else this.disabledCode = DEMAND_OK;
    this.disabledReason = demandDisabledText(this.disabledCode, gw.count);
  }

  get rate(): number {
    return this.ratePerMinute;
  }

  setRate(perMinute: number, now: number): void {
    this.ratePerMinute = Math.max(0, perMinute);
    this.nextArrival = this.ratePerMinute > 0 && this.disabledReason === null ? now + this.rng.exponential(60 / this.ratePerMinute) : Infinity;
  }

  /** 交通组成（四种车型的比例）；只影响之后生成的出行。 */
  setMix(mix: readonly number[]): void {
    this.mix = mixThresholds(mix);
  }

  /** 掉头出行的比例（SimConfig.uturnShare）；为 0 时不取随机数，出行序列与没有这项功能时相同。 */
  setUturnShare(share: number): void {
    this.uturnShare = share;
  }

  /** 换图时沿用旧生成器的交通组成、掉头比例和地块出行状态。 */
  copyMix(from: DemandGenerator): void {
    this.mix = from.mix;
    this.uturnShare = from.uturnShare;
    this.parcelMode = from.parcelMode;
  }

  /** 按交通组成把 [0, 1) 的随机数折成车型。 */
  pickType(r: number): number {
    return pickVehicleType(this.mix, r);
  }

  /** 按驶出车道数和道路等级抽一个对外出入口作为城外来的起点（取 1 个随机数）；没有时返回 -1，不取随机数。 */
  pickBorderOrigin(rng: Random): number {
    const cum = this.borderOriginCum;
    if (cum.length === 0) return -1;
    const x = rng.next() * cum[cum.length - 1]!;
    let i = 0;
    while (i < cum.length - 1 && cum[i]! <= x) i++;
    return this.borderOriginIds[i]!;
  }

  /**
   * 按驶入车道数和道路等级抽一个对外出入口作为城外去的终点（取 1 个随机数）。origin 是从出入口进城的车的起点（只在它能到达的对外出入口里抽，排除自己），
   * origin 为 -1（从地块出发）时在全部对外出入口里抽。没有可选的返回 -1，不取随机数。
   */
  pickBorderDest(origin: number, rng: Random): number {
    const all = origin < 0;
    const ids = all ? this.borderDestIds : this.gw.reach;
    const a = all ? 0 : this.gw.reachStart[origin]!;
    const b = all ? ids.length : this.gw.reachStart[origin + 1]!;
    let total = 0;
    for (let i = a; i < b; i++) if (ids[i] !== origin) total += this.borderDestWeight[ids[i]!]!;
    if (total <= 0) return -1;
    let x = rng.next() * total;
    let last = -1;
    for (let i = a; i < b; i++) {
      const w = ids[i] === origin ? 0 : this.borderDestWeight[ids[i]!]!;
      if (w <= 0) continue;
      last = ids[i]!;
      x -= w;
      if (x < 0) return last;
    }
    return last;
  }

  /**
   * 生成到 now 为止到达的出行，放进排队。每次出行固定取 1 个随机数定车型（不管比例、是否生成成功），
   * 出行序列被取用的次数只取决于到达的出行数，改交通组成不会改变出行的时间、起点和终点。
   */
  generate(now: number, queues: TripQueues): void {
    if (this.parcelMode) return;
    while (this.nextArrival <= now) {
      const origin = this.pickOrigin();
      const dest = this.pickDest(origin, -1, this.rng);
      const type = pickVehicleType(this.mix, this.rng.next());
      // 比例大于 0 时每次出行固定取 1 个随机数定是否掉头，被选中的再取 1 个定候选序号
      const via = this.uturnShare > 0 && this.rng.next() < this.uturnShare ? this.rng.int(1 << 30) : -1;
      if (dest >= 0) queues.push(origin, dest, type, via);
      this.nextArrival += this.rng.exponential(60 / this.ratePerMinute);
    }
  }

  /**
   * 在从 origin 能到达的出入口中，除 exclude 外均匀选一个；origin 为 -1（不是从出入口出发的车）时在全部有驶入车道的出入口中选。
   * 没有可选的返回 -1。rng 由调用方给：出行生成用出行序列，车辆行为触发的换终点用车辆序列。
   */
  pickDest(origin: number, exclude: number, rng: Random): number {
    const all = origin < 0;
    const ids = all ? this.destIds : this.gw.reach;
    const a = all ? 0 : this.gw.reachStart[origin]!;
    const b = all ? ids.length : this.gw.reachStart[origin + 1]!;
    if (this.destWeight) return this.pickWeighted(ids, a, b, exclude, rng, this.destWeight);
    let n = 0;
    for (let i = a; i < b; i++) if (ids[i] !== exclude) n++;
    if (n === 0) return -1;
    let k = rng.int(n);
    for (let i = a; i < b; i++) {
      if (ids[i] === exclude) continue;
      if (k-- === 0) return ids[i]!;
    }
    return -1;
  }

  /** ids[a..b) 里除 exclude 外按权重抽一个；没有可选的返回 -1。 */
  private pickWeighted(ids: Int32Array, a: number, b: number, exclude: number, rng: Random, weight: Float64Array): number {
    let total = 0;
    for (let i = a; i < b; i++) if (ids[i] !== exclude) total += weight[ids[i]!]!;
    if (total <= 0) return -1;
    let x = rng.next() * total;
    let last = -1;
    for (let i = a; i < b; i++) {
      if (ids[i] === exclude) continue;
      last = ids[i]!;
      x -= weight[last]!;
      if (x < 0) return last;
    }
    return last;
  }

  private pickOrigin(): number {
    const cum = this.originCum;
    const x = this.rng.next() * cum[cum.length - 1]!;
    let i = 0;
    while (i < cum.length - 1 && cum[i]! <= x) i++;
    return this.originIds[i]!;
  }
}
