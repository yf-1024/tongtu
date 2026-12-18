// 车辆状态：每个属性一个 TypedArray（docs/modules/vehicles.md"车辆状态"）。
// 槽位编号就是数组下标；删除的槽位进空闲表，下次添加时复用；容量不够时按两倍增长。
// 热循环只读写这些数组，不分配对象。

import { VEHICLE_BIKE, VEHICLE_CAR } from '../../core/vehicleTypes';
import type { LaneGraph } from '../graph/types';

/** 车辆标志位。 */
export const FLAG_ROUTE_INVALID = 1;
/** 已在"尽快重新寻路"队列里。 */
export const FLAG_QUEUED_URGENT = 2;
/** 已在"定期重新寻路"队列里。 */
export const FLAG_QUEUED_PERIODIC = 4;
/** 防死锁兜底选中的车：不再等对方优先的车，只避让已承诺的车（junction/control.ts）。驶入连接边时清除。 */
export const FLAG_JUNCTION_FORCED = 8;
/** 本步在路口申请进入（junction/control.ts 每步登记时设置）。 */
export const FLAG_JUNCTION_REQUEST = 16;
/** 本步开始时停着且没有加速，即被前车或停车点挡住（junction/control.ts 每步登记时设置）。 */
export const FLAG_STOPPED = 32;
/** 在强制变道的范围内（laneChange/laneChanger.ts 判定时设置）：不受"不从右侧超车"的限制。 */
export const FLAG_MANDATORY = 64;
/** 停车让行的进口：本车已在停止线前停住过，可以申请进入（junction/signalRules.ts）。驶入连接边时清除。 */
export const FLAG_SIGN_STOPPED = 128;
/** 信号路口：本车在不是红灯时承诺通过当前接近的连接边（黄灯前已来不及停下），红灯时驶入不算闯红灯。驶入连接边或改走别的连接时清除。 */
export const FLAG_SIGNAL_CLEARED = 256;
/**
 * 信号路口：本车获准驶过停止线、停在连接边上的等待点前（junction/holds.ts）：许可左转在路口里等对向直行的空档，
 * 或在待转区里等左转绿灯（同时有 FLAG_ZONE）。放行或改走别的连接时清除。
 */
export const FLAG_HOLD = 512;
/** 信号路口：本车在左转红灯时驶入待转区（junction/holds.ts），驶入时不算闯红灯；左转绿灯亮起时清除。 */
export const FLAG_ZONE = 1024;

export class VehicleStore {
  capacity: number;
  /** 槽位上界：所有在用槽位都 < highWater。 */
  highWater = 0;
  count = 0;
  /** 在用车辆数里机动车的数量（不含自行车），随 add、remove 维护。 */
  motorCount = 0;

  /** 1 = 在用。 */
  alive!: Uint8Array;
  /** 全局唯一编号，槽位复用时变化；排队中的重新寻路请求用它确认车辆还是同一辆。 */
  id!: Int32Array;
  /** 所在边。 */
  edge!: Int32Array;
  /** 车头在边上的弧长（米）。 */
  s!: Float64Array;
  v!: Float64Array;
  acc!: Float64Array;
  length!: Float64Array;
  /** 车型（core/vehicleTypes.ts 的 VEHICLE_*）。 */
  type!: Uint8Array;
  /** 本车的最大加速度（IDM 的 a，m/s²）和最高车速（m/s），按车型取值（vehicleTypes.ts）。 */
  accel!: Float64Array;
  maxSpeed!: Float64Array;
  /** 期望速度系数：v0 = 边限速 × 系数。 */
  speedFactor!: Float64Array;
  /** IDM 车头时距（秒）。 */
  headway!: Float64Array;
  /** 寻路种子：决定这辆车对每条有向路段的代价系数（routing/astar.ts 的 routeCostFactor）。 */
  routeSeed!: Int32Array;
  /** 路线在路线池里的偏移、长度（有向路段的个数）。 */
  routeStart!: Int32Array;
  routeLength!: Int32Array;
  /** 每次 RoutePool.assign 改写路线时加一（导航的下一条边缓存按它判断路线没变）；车型在生成后不得再改。 */
  routeVersion!: Int32Array;
  /** 路线游标：车辆所在车道边（或所在连接边的出口车道）属于 route[cursor]。 */
  cursor!: Int32Array;
  /** 距离下一次允许变道的时间（秒）。 */
  laneChangeCooldown!: Float64Array;
  /** 显示位置相对所在车道中心的横向偏移（米，向右为正）：变道后设为一个车道间距，再逐渐衰减到 0，只用于显示。 */
  lateralOffset!: Float64Array;
  /** 二次过街待行区里错开停放的横向偏移（米，向右为正）和所在一侧（-1、0、1；0 为没错开），只用于显示和跟车间距（biking/zoneStagger.ts）。 */
  zoneOffset!: Float64Array;
  zoneSide!: Int8Array;
  /**
   * 强制变道找不到间隙时，要让到其后方的目标车道上的车：本车车头到它车尾的距离（按相同弧长比例投影到本车道）和它的车速。
   * 每步由变道判定重新设置；没有为 Infinity。
   */
  mergeGap!: Float64Array;
  mergeSpeed!: Float64Array;
  /** 连续低速的时间（秒），用于"等待过久重新寻路"。 */
  waitTime!: Float64Array;
  /** 车速上次回到 waitSpeed 以上之后，等待过久触发重新寻路的次数：下一次要静止 waitReroute × 2^次数 秒。 */
  waitReroutes!: Uint8Array;
  /** 本次出行累计的低速（低于 waitSpeed）时间（秒）；车辆详情用。 */
  stopTime!: Float64Array;
  /** 本次出行已驶出的边上，实际用时比按期望速度走完整条边多出的时间之和（秒，可为负）；车辆详情用。 */
  delayTime!: Float64Array;
  /** 驶入路网的时刻、驶入当前边的时刻（模拟秒）。 */
  departTime!: Float64Array;
  edgeEnterTime!: Float64Array;
  /** 下一次定期重新寻路的时刻。 */
  nextReroute!: Float64Array;
  /** 起点、终点出入口的编号（demand/gateways.ts）；从门出发、到门的一端为 -1。 */
  origin!: Int32Array;
  dest!: Int32Array;
  /** 起点、终点门的 id（doors/doors.ts）；不是门为 -1。终点是门时 dest 为 -1。 */
  originDoor!: Int32Array;
  destDoor!: Int32Array;
  /** 起点地块的标记点 id（经营数据的完成数用）；不是从地块出发为 -1。 */
  originParcel!: Int32Array;
  /** 掉头出行还没掉头时的掉头对：从有向路段 viaFrom 掉头进入对向的 viaTo；没有为 -1。驶入 viaTo 时清除（routing/viaRoute.ts）。 */
  viaFrom!: Int32Array;
  viaTo!: Int32Array;
  /** 自行车：终点在路线最后一条车道边上的弧长（biking/biking.ts）；机动车为 Infinity。 */
  goalS!: Float64Array;
  /** 本车的停车点：在 stopEdge 的 stopS 处有一辆静止的前车（车尾在 stopS）；没有为 -1。 */
  stopEdge!: Int32Array;
  stopS!: Float64Array;
  /** 同一条边上的前车、后车（弧长更大、更小的相邻车辆）；没有为 -1。 */
  ahead!: Int32Array;
  behind!: Int32Array;
  flags!: Uint16Array;
  /** 路口：正在接近或正在通过的连接边；没有为 -1（junction/control.ts）。 */
  junctionEdge!: Int32Array;
  /** 路口：J_* 状态（junction/rules.ts）。 */
  junctionState!: Uint8Array;
  /** 路口：在当前路口累计的等待时间（秒），驶入连接边时清零。 */
  junctionWait!: Float64Array;
  /** 路口：在当前路口连续因冲突等待（J_WAIT_CONFLICT）的时间（秒），驶入连接边或换成其他等待时清零。防死锁兜底只看它：排队和等出口腾位的时间不是互相避让。 */
  conflictWait!: Float64Array;
  /** 刚驶出的连接边：车尾还在路口里时，车身仍占着这条连接边的末端；没有为 -1。 */
  tailEdge!: Int32Array;
  /**
   * 左前车（左侧相邻车道上本车前方最近的车）的槽位和编号，自由变道判定时记下（laneChange/keepRight.ts）；没有为 -1。
   * 之后每步只检查它是否仍在本车所在车道的左侧相邻车道上、仍在本车前方。
   */
  leftLeader!: Int32Array;
  leftLeaderId!: Int32Array;

  private free: Int32Array;
  private freeCount = 0;
  private nextId = 1;

  constructor(initialCapacity = 256) {
    this.capacity = Math.max(1, initialCapacity);
    this.free = new Int32Array(this.capacity);
    this.allocate(this.capacity, 0);
  }

  /** 车辆 slot 在限速为 limit（m/s）的路上的期望速度：限速 × 个体系数，不超过本车型最高车速。 */
  desiredSpeed(slot: number, limit: number): number {
    return Math.min(limit * this.speedFactor[slot]!, this.maxSpeed[slot]!);
  }

  /** 车辆 slot 在边 e 上的期望速度：小客车按 edgeSpeed，其余车型按分车型限速 edgeSpeedOther。 */
  desiredSpeedOn(g: LaneGraph, slot: number, e: number): number {
    return this.desiredSpeed(slot, this.type[slot] === VEHICLE_CAR ? g.edgeSpeed[e]! : g.edgeSpeedOther[e]!);
  }

  /** 取一个槽位并把所有属性重置为默认值；车型在这里定下，调用方再填写其余属性。 */
  add(type = VEHICLE_CAR): number {
    let slot: number;
    if (this.freeCount > 0) {
      slot = this.free[--this.freeCount]!;
    } else {
      if (this.highWater >= this.capacity) this.allocate(this.capacity * 2, this.highWater);
      slot = this.highWater++;
    }
    this.alive[slot] = 1;
    this.id[slot] = this.nextId++;
    this.edge[slot] = -1;
    this.s[slot] = 0;
    this.v[slot] = 0;
    this.acc[slot] = 0;
    this.length[slot] = 0;
    this.type[slot] = type;
    this.accel[slot] = 0;
    this.maxSpeed[slot] = Infinity;
    this.speedFactor[slot] = 1;
    this.headway[slot] = 0;
    this.routeSeed[slot] = 0;
    this.routeStart[slot] = 0;
    this.routeLength[slot] = 0;
    this.routeVersion[slot]!++;
    this.cursor[slot] = 0;
    this.laneChangeCooldown[slot] = 0;
    this.lateralOffset[slot] = 0;
    this.zoneOffset[slot] = 0;
    this.zoneSide[slot] = 0;
    this.mergeGap[slot] = Infinity;
    this.mergeSpeed[slot] = 0;
    this.waitTime[slot] = 0;
    this.waitReroutes[slot] = 0;
    this.stopTime[slot] = 0;
    this.delayTime[slot] = 0;
    this.departTime[slot] = 0;
    this.edgeEnterTime[slot] = 0;
    this.nextReroute[slot] = Infinity;
    this.origin[slot] = -1;
    this.dest[slot] = -1;
    this.originDoor[slot] = -1;
    this.destDoor[slot] = -1;
    this.originParcel[slot] = -1;
    this.viaFrom[slot] = -1;
    this.viaTo[slot] = -1;
    this.goalS[slot] = Infinity;
    this.stopEdge[slot] = -1;
    this.stopS[slot] = 0;
    this.ahead[slot] = -1;
    this.behind[slot] = -1;
    this.flags[slot] = 0;
    this.junctionEdge[slot] = -1;
    this.junctionState[slot] = 0;
    this.junctionWait[slot] = 0;
    this.conflictWait[slot] = 0;
    this.tailEdge[slot] = -1;
    this.leftLeader[slot] = -1;
    this.leftLeaderId[slot] = 0;
    this.count++;
    if (type !== VEHICLE_BIKE) this.motorCount++;
    return slot;
  }

  /** 释放槽位。调用方先把车辆从边上的列表里摘掉、释放路线。 */
  remove(slot: number): void {
    if (this.alive[slot] !== 1) throw new Error(`槽位 ${slot} 没有车辆`);
    this.alive[slot] = 0;
    this.edge[slot] = -1;
    this.count--;
    if (this.type[slot] !== VEHICLE_BIKE) this.motorCount--;
    if (this.freeCount >= this.free.length) {
      const f = new Int32Array(this.free.length * 2);
      f.set(this.free);
      this.free = f;
    }
    this.free[this.freeCount++] = slot;
  }

  private allocate(capacity: number, keep: number): void {
    const f64 = (old: Float64Array | undefined) => grow(Float64Array, old, capacity, keep);
    const i32 = (old: Int32Array | undefined) => grow(Int32Array, old, capacity, keep);
    const u8 = (old: Uint8Array | undefined) => grow(Uint8Array, old, capacity, keep);
    const u16 = (old: Uint16Array | undefined) => grow(Uint16Array, old, capacity, keep);
    this.alive = u8(this.alive);
    this.id = i32(this.id);
    this.edge = i32(this.edge);
    this.s = f64(this.s);
    this.v = f64(this.v);
    this.acc = f64(this.acc);
    this.length = f64(this.length);
    this.type = u8(this.type);
    this.accel = f64(this.accel);
    this.maxSpeed = f64(this.maxSpeed);
    this.speedFactor = f64(this.speedFactor);
    this.headway = f64(this.headway);
    this.routeSeed = i32(this.routeSeed);
    this.routeStart = i32(this.routeStart);
    this.routeLength = i32(this.routeLength);
    this.routeVersion = i32(this.routeVersion);
    this.cursor = i32(this.cursor);
    this.laneChangeCooldown = f64(this.laneChangeCooldown);
    this.lateralOffset = f64(this.lateralOffset);
    this.zoneOffset = f64(this.zoneOffset);
    this.zoneSide = grow(Int8Array, this.zoneSide, capacity, keep);
    this.mergeGap = f64(this.mergeGap);
    this.mergeSpeed = f64(this.mergeSpeed);
    this.waitTime = f64(this.waitTime);
    this.waitReroutes = u8(this.waitReroutes);
    this.stopTime = f64(this.stopTime);
    this.delayTime = f64(this.delayTime);
    this.departTime = f64(this.departTime);
    this.edgeEnterTime = f64(this.edgeEnterTime);
    this.nextReroute = f64(this.nextReroute);
    this.origin = i32(this.origin);
    this.dest = i32(this.dest);
    this.originDoor = i32(this.originDoor);
    this.destDoor = i32(this.destDoor);
    this.originParcel = i32(this.originParcel);
    this.viaFrom = i32(this.viaFrom);
    this.viaTo = i32(this.viaTo);
    this.goalS = f64(this.goalS);
    this.stopEdge = i32(this.stopEdge);
    this.stopS = f64(this.stopS);
    this.ahead = i32(this.ahead);
    this.behind = i32(this.behind);
    this.flags = u16(this.flags);
    this.junctionEdge = i32(this.junctionEdge);
    this.junctionState = u8(this.junctionState);
    this.junctionWait = f64(this.junctionWait);
    this.conflictWait = f64(this.conflictWait);
    this.tailEdge = i32(this.tailEdge);
    this.leftLeader = i32(this.leftLeader);
    this.leftLeaderId = i32(this.leftLeaderId);
    this.capacity = capacity;
  }
}

type TypedArrayCtor<T> = new (n: number) => T;

function grow<T extends { set(a: ArrayLike<number>): void; subarray(a: number, b: number): ArrayLike<number> }>(
  Ctor: TypedArrayCtor<T>,
  old: T | undefined,
  capacity: number,
  keep: number,
): T {
  const out = new Ctor(capacity);
  if (old && keep > 0) out.set(old.subarray(0, keep));
  return out;
}
