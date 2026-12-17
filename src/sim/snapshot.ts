import { demandDisabledText } from './engine/demand/demand';
import type { SimStats } from './engine/Simulation';
import { ROAD_CLASS_COUNT } from './graph/types';
import type { ClockState } from '../core/dayClock';

// 车辆快照的二进制格式（docs/modules/sim-engine.md"快照"）。Worker 写，主线程读；缓冲区在两个线程之间来回转移，不复制。
//
// 布局（小端，与运行平台一致）：
// - 头部 HEADER_BYTES 字节，按 Float64 读：版本、模拟时间、车辆数、累计步数，然后是 STAT_FIELDS 顺序的统计、
//   按道路等级的路口延误和通过次数（各 ROAD_CLASS_COUNT 个）、不生成车辆的原因编号、启用的信号路口数、过街人数、人行道行人数、
//   一天里的时刻（秒）、时钟是否锁定（1 锁定、0 走）。
// - 之后每辆车 RECORD_FLOATS 个 4 字节数：编号（Uint32），x、y、z、朝向、速度（Float32），车型（Uint32，core/vehicleTypes.ts）。
//   x、y、z 是车身中心（车头、车尾两点的中点），已经加上变道的横向偏移（沿车道右侧法向，向右为正）；
//   朝向是从车尾指向车头的方向角（从 +x 轴起逆时针，弧度）；速度单位 m/s。
//   车辆按槽位顺序排列，两次快照之间顺序可能变化，渲染层按编号对应。编号在车辆的整个生命周期里不变，也不会复用。
// - 车辆记录之后，每个启用的信号路口 SIGNAL_FLOATS 个 Float64：节点 id、当前相位（plan.phases 的序号）、
//   阶段（0 绿灯、1 黄灯、2 全红）、当前相位绿灯开始以来的秒数（与 core 的 fixedTimeState 的 elapsed 同义）。
//   按节点 id 升序。渲染层按几何里的方案和这个状态给每个流向上色（movementLight）。
//   车辆记录每条 28 字节，车辆记录区的长度补到 8 的倍数，信号记录的起点总是 8 字节对齐。
// - 信号记录之后，人行横道上每个过街的人 PERSON_FLOATS 个 4 字节数（docs/modules/pedestrians.md"画面"）：
//   节点 id、横穿的路段 id、标志（Uint32：第 0 位横道在路段 end 端，第 1 位方向 dir，第 2～4 位横道的段 leg：0 整条、1 … n + 1 是 n 个方框分出的各段），到达时刻、起步时刻（Float32，相对快照时间的秒数，
//   还在等的人起步时刻为 +∞），外观编号、步行出行的人的编号（Uint32，泊松到达的人为 NO_PERSON），本人过横道的步速（Float32，m/s）。同一条横道的人连在一起，先在等的、再在走的。
//   位置由渲染层按显示时间和本人步速算。
// - 过街记录之后，人行道（含转角）上走的步行出行的人 WALKER_FLOATS 个 4 字节数（docs/modules/walk-trips.md"画面"）：
//   人的编号（Uint32），快照时刻的 x、y、z（人行道中线高程，已加横向分散）、朝向（走的方向）、速度（m/s）、
//   在这条边上已走的距离（Float32，渲染层按显示时间往回推时不超过它），外观编号（Uint32）。只写 PeopleView 范围内的人。

export const SNAPSHOT_VERSION = 8;

/** 头部里按顺序存放的统计字段。 */
export const STAT_FIELDS = [
  'vehicles',
  'averageSpeed',
  'queued',
  'completedTrips',
  'averageTripTime',
  'antiOverlap',
  'deadlockBreaks',
  'redLightEntries',
  'stopSignSkips',
  'invariantViolations',
  'laneChanges',
  'mandatoryLaneChanges',
  'wrongLaneReroutes',
  'reroutes',
  'pendingReroutes',
  'unroutable',
  'lostVehicles',
  'laneEndRuns',
  'droppedTrips',
  'editRemovedVehicles',
  'editDroppedTrips',
  'gateways',
  'stepMs',
] as const satisfies readonly (keyof SimStats)[];

/** 道路等级的个数（ROAD_CLASS_RANK 的取值 0 … ROAD_CLASS_COUNT − 1）。 */
const CLASS_COUNT = ROAD_CLASS_COUNT;
const H_VERSION = 0;
const H_TIME = 1;
const H_COUNT = 2;
const H_STEPS = 3;
const H_STATS = 4;
const H_DELAY = H_STATS + STAT_FIELDS.length;
const H_PASSES = H_DELAY + CLASS_COUNT;
const H_DISABLED = H_PASSES + CLASS_COUNT;
const H_SIGNALS = H_DISABLED + 1;
const H_PEOPLE = H_SIGNALS + 1;
const H_WALKERS = H_PEOPLE + 1;
const H_CLOCK = H_WALKERS + 1;
const H_CLOCK_LOCKED = H_CLOCK + 1;
const HEADER_FLOATS = 46;
export const HEADER_BYTES = HEADER_FLOATS * 8;
export const RECORD_FLOATS = 7;
const RECORD_BYTES = RECORD_FLOATS * 4;
export const SIGNAL_FLOATS = 4;
const SIGNAL_BYTES = SIGNAL_FLOATS * 8;
export const PERSON_FLOATS = 8;
const PERSON_BYTES = PERSON_FLOATS * 4;
/** 过街记录里泊松到达的人（不属于步行出行）的人编号。 */
export const NO_PERSON = 0xffffffff;
export const WALKER_FLOATS = 8;
const WALKER_BYTES = WALKER_FLOATS * 4;

/** 写人行道行人的地面范围（core 坐标，米）；Simulation.setPeopleView 设置。 */
export interface PeopleView {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}
const STAGES = ['green', 'yellow', 'allRed'] as const;

if (H_CLOCK_LOCKED >= HEADER_FLOATS) throw new Error('快照头部放不下全部统计');

/** 统计字段 field 在头部的字节偏移。 */
export function statByteOffset(field: (typeof STAT_FIELDS)[number]): number {
  return (H_STATS + STAT_FIELDS.indexOf(field)) * 8;
}

/** count 辆车的记录区字节数，补到 8 的倍数（信号记录按 Float64 读，起点要 8 字节对齐）。 */
function recordAreaBytes(count: number): number {
  return Math.ceil((count * RECORD_BYTES) / 8) * 8;
}

/** 放下 count 辆车、signals 个信号路口、people 个过街的人、walkers 个人行道上的人的快照需要的字节数。 */
export function snapshotBytes(count: number, signals = 0, people = 0, walkers = 0): number {
  return HEADER_BYTES + recordAreaBytes(count) + signals * SIGNAL_BYTES + people * PERSON_BYTES + walkers * WALKER_BYTES;
}

/** 写头部。records 由调用方按 recordView 写入，信号路口按 signalView、过街的人按 personViews 写入。 */
export function writeHeader(
  buffer: ArrayBuffer,
  time: number,
  count: number,
  steps: number,
  stats: SimStats,
  disabledCode: number,
  signals: number,
  people: number,
  walkers: number,
  clock: ClockState,
): void {
  const h = new Float64Array(buffer, 0, HEADER_FLOATS);
  h[H_VERSION] = SNAPSHOT_VERSION;
  h[H_TIME] = time;
  h[H_COUNT] = count;
  h[H_STEPS] = steps;
  for (let i = 0; i < STAT_FIELDS.length; i++) h[H_STATS + i] = stats[STAT_FIELDS[i]!];
  for (let r = 0; r < CLASS_COUNT; r++) {
    h[H_DELAY + r] = stats.junctionDelay[r] ?? 0;
    h[H_PASSES + r] = stats.junctionPasses[r] ?? 0;
  }
  h[H_DISABLED] = disabledCode;
  h[H_SIGNALS] = signals;
  h[H_PEOPLE] = people;
  h[H_WALKERS] = walkers;
  h[H_CLOCK] = clock.time;
  h[H_CLOCK_LOCKED] = clock.locked ? 1 : 0;
}

/** 信号路口记录区（在 count 辆车的记录之后）。 */
export function signalView(buffer: ArrayBuffer, count: number, signals: number): Float64Array {
  return new Float64Array(buffer, HEADER_BYTES + recordAreaBytes(count), signals * SIGNAL_FLOATS);
}

/** 过街的人的记录区（在信号记录之后）的两个视图：f32 读写时刻，u32 读写编号和标志。 */
export function personViews(buffer: ArrayBuffer, count: number, signals: number, people: number): { f32: Float32Array; u32: Uint32Array } {
  const at = HEADER_BYTES + recordAreaBytes(count) + signals * SIGNAL_BYTES;
  return { f32: new Float32Array(buffer, at, people * PERSON_FLOATS), u32: new Uint32Array(buffer, at, people * PERSON_FLOATS) };
}

/** 人行道上的人的记录区（在过街记录之后）的两个视图。 */
export function walkerViews(
  buffer: ArrayBuffer,
  count: number,
  signals: number,
  people: number,
  walkers: number,
): { f32: Float32Array; u32: Uint32Array } {
  const at = HEADER_BYTES + recordAreaBytes(count) + signals * SIGNAL_BYTES + people * PERSON_BYTES;
  return { f32: new Float32Array(buffer, at, walkers * WALKER_FLOATS), u32: new Uint32Array(buffer, at, walkers * WALKER_FLOATS) };
}

/** 车辆记录区的两个视图（同一段内存）：f32 读写坐标，u32 读写编号。 */
export function recordViews(buffer: ArrayBuffer, count: number): { f32: Float32Array; u32: Uint32Array } {
  return {
    f32: new Float32Array(buffer, HEADER_BYTES, count * RECORD_FLOATS),
    u32: new Uint32Array(buffer, HEADER_BYTES, count * RECORD_FLOATS),
  };
}

/** 读快照。只在缓冲区到达时建一次视图，读单辆车不分配对象。 */
export class SnapshotView {
  readonly buffer: ArrayBuffer;
  readonly time: number;
  readonly count: number;
  /** 模拟从开始累计推进的步数。 */
  readonly steps: number;
  /** 启用的信号路口数。 */
  readonly signalCount: number;
  /** 人行横道上过街的人数（在等的和在走的）。 */
  readonly personCount: number;
  /** 人行道（含转角）上走的人数。 */
  readonly walkerCount: number;
  /** 一天里的时刻（秒）和时钟是否锁定。 */
  readonly clock: ClockState;
  private readonly header: Float64Array;
  private readonly f32: Float32Array;
  private readonly u32: Uint32Array;
  private readonly sig: Float64Array;
  private readonly pf32: Float32Array;
  private readonly pu32: Uint32Array;
  private readonly wf32: Float32Array;
  private readonly wu32: Uint32Array;

  constructor(buffer: ArrayBuffer) {
    this.buffer = buffer;
    this.header = new Float64Array(buffer, 0, HEADER_FLOATS);
    if (this.header[H_VERSION] !== SNAPSHOT_VERSION) throw new Error(`快照版本不对：${this.header[H_VERSION]}`);
    this.time = this.header[H_TIME]!;
    this.count = this.header[H_COUNT]!;
    this.steps = this.header[H_STEPS]!;
    this.signalCount = this.header[H_SIGNALS]!;
    const views = recordViews(buffer, this.count);
    this.f32 = views.f32;
    this.u32 = views.u32;
    this.sig = signalView(buffer, this.count, this.signalCount);
    this.personCount = this.header[H_PEOPLE]!;
    const people = personViews(buffer, this.count, this.signalCount, this.personCount);
    this.pf32 = people.f32;
    this.pu32 = people.u32;
    this.walkerCount = this.header[H_WALKERS]!;
    this.clock = { time: this.header[H_CLOCK]!, locked: this.header[H_CLOCK_LOCKED] === 1 };
    const walkers = walkerViews(buffer, this.count, this.signalCount, this.personCount, this.walkerCount);
    this.wf32 = walkers.f32;
    this.wu32 = walkers.u32;
  }

  /** 第 p 个过街的人所在横道的节点 id。 */
  personNode(p: number): number {
    return this.pu32[p * PERSON_FLOATS]!;
  }
  /** 横道横穿的路段 id。 */
  personSegment(p: number): number {
    return this.pu32[p * PERSON_FLOATS + 1]!;
  }
  /** 横道在路段的哪一端。 */
  personEnd(p: number): 'start' | 'end' {
    return (this.pu32[p * PERSON_FLOATS + 2]! & 1) === 0 ? 'start' : 'end';
  }
  /** 带方框的横道的哪一段：0 = 整条，1 … n + 1 = 各段（LaneGraph.crosswalkLeg）。 */
  personLeg(p: number): number {
    return (this.pu32[p * PERSON_FLOATS + 2]! >> 2) & 7;
  }
  /** 方向：0 从横道 x = 0 一端走向另一端，1 相反（x 的量法见 docs/modules/pedestrians.md"车道图里的横道"）。 */
  personDir(p: number): 0 | 1 {
    return (this.pu32[p * PERSON_FLOATS + 2]! >> 1) & 1 ? 1 : 0;
  }
  /** 到达横道端的模拟时刻。 */
  personArrive(p: number): number {
    return this.time + this.pf32[p * PERSON_FLOATS + 3]!;
  }
  /** 起步时刻；还在等时为 Infinity。 */
  personStart(p: number): number {
    return this.time + this.pf32[p * PERSON_FLOATS + 4]!;
  }
  /** 外观编号：同一个人在各份快照里相同。 */
  personLook(p: number): number {
    return this.pu32[p * PERSON_FLOATS + 5]!;
  }

  /** 本人过横道的步速（m/s）。 */
  personSpeed(p: number): number {
    return this.pf32[p * PERSON_FLOATS + 7]!;
  }

  /** 步行出行的人的编号；泊松到达的人为 -1。 */
  personId(p: number): number {
    const id = this.pu32[p * PERSON_FLOATS + 6]!;
    return id === NO_PERSON ? -1 : id;
  }

  /** 人行道上第 k 个人的编号（步行出行的人的编号，与 personId 同一套）。 */
  walkerId(k: number): number {
    return this.wu32[k * WALKER_FLOATS]!;
  }
  walkerX(k: number): number {
    return this.wf32[k * WALKER_FLOATS + 1]!;
  }
  walkerY(k: number): number {
    return this.wf32[k * WALKER_FLOATS + 2]!;
  }
  walkerZ(k: number): number {
    return this.wf32[k * WALKER_FLOATS + 3]!;
  }
  /** 走的方向（从 +x 轴起逆时针，弧度）。 */
  walkerHeading(k: number): number {
    return this.wf32[k * WALKER_FLOATS + 4]!;
  }
  walkerSpeed(k: number): number {
    return this.wf32[k * WALKER_FLOATS + 5]!;
  }
  /** 在所在边上从进入这条边起已走的距离（米）。 */
  walkerBack(k: number): number {
    return this.wf32[k * WALKER_FLOATS + 6]!;
  }
  walkerLook(k: number): number {
    return this.wu32[k * WALKER_FLOATS + 7]!;
  }

  /** 第 i 个信号路口的节点 id（按节点 id 升序）。 */
  signalNode(i: number): number {
    return this.sig[i * SIGNAL_FLOATS]!;
  }
  /** 当前相位：plan.phases 的序号。 */
  signalPhase(i: number): number {
    return this.sig[i * SIGNAL_FLOATS + 1]!;
  }
  signalStage(i: number): 'green' | 'yellow' | 'allRed' {
    return STAGES[this.sig[i * SIGNAL_FLOATS + 2]!]!;
  }
  /** 当前相位绿灯开始以来的秒数（包括已经过去的黄灯、全红），与 fixedTimeState 的 elapsed 同义。 */
  signalElapsed(i: number): number {
    return this.sig[i * SIGNAL_FLOATS + 3]!;
  }

  id(k: number): number {
    return this.u32[k * RECORD_FLOATS]!;
  }
  x(k: number): number {
    return this.f32[k * RECORD_FLOATS + 1]!;
  }
  y(k: number): number {
    return this.f32[k * RECORD_FLOATS + 2]!;
  }
  z(k: number): number {
    return this.f32[k * RECORD_FLOATS + 3]!;
  }
  heading(k: number): number {
    return this.f32[k * RECORD_FLOATS + 4]!;
  }
  speed(k: number): number {
    return this.f32[k * RECORD_FLOATS + 5]!;
  }
  type(k: number): number {
    return this.u32[k * RECORD_FLOATS + 6]!;
  }

  /** 头部里的统计（每次调用新建对象，界面按节流频率读取）。 */
  stats(): SimStats {
    const h = this.header;
    const out: Record<string, unknown> = { time: this.time };
    for (let i = 0; i < STAT_FIELDS.length; i++) out[STAT_FIELDS[i]!] = h[H_STATS + i]!;
    out.junctionDelay = Array.from(h.subarray(H_DELAY, H_DELAY + CLASS_COUNT));
    out.junctionPasses = Array.from(h.subarray(H_PASSES, H_PASSES + CLASS_COUNT));
    out.demandDisabledReason = demandDisabledText(h[H_DISABLED]!, h[H_STATS + STAT_FIELDS.indexOf('gateways')]!);
    return out as unknown as SimStats;
  }
}
