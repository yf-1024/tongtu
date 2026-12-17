import { STOP_LINE_SETBACK, pedestrianSetting } from '../core/geometry/constants';
import { pedestrianTiming, releaseTable, timedCrosswalks } from '../core/geometry/pedestrianSignal';
import { actuatedMinGreen, cycleLength, planGap } from '../core/network/signals';
import { junctionCrossings } from '../core/geometry/crossings';
import { GeometryCache } from '../core/geometry/GeometryCache';
import { computeJunctionLayout } from '../core/geometry/junctionLayout';
import { capControl, signalTemplate } from '../core/geometry/junctionControl';
import { isIntersection } from '../core/geometry/types';
import { waitingZoneStops } from '../core/geometry/waitingZones';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { SCENARIOS, type ScenarioName, addRoad, buildGrid, buildScenario, v } from '../core/testing/scenarios';
import { compileLaneGraph } from './graph/compile';
import { pointAt } from './graph/query';
import { EDGE_CONNECTION, EDGE_LANE, type LaneGraph, ROAD_CLASS_RANK, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT, TURN_UTURN } from './graph/types';
import { STEP_SECONDS } from './engine/config';
import { J_APPROACH, J_COMMIT, J_GO, J_NONE, J_WAIT_CONFLICT, J_WAIT_CONTROL, J_WAIT_EXIT, J_WAIT_PED, J_WAIT_QUEUE, approachPos } from './engine/junction/rules';
import { FLAG_HOLD, FLAG_ZONE } from './engine/vehicles';
import { VEHICLE_BIKE, VEHICLE_CAR } from '../core/vehicleTypes';
import { DEFAULT_CONFIG, type SimConfig } from './engine/config';
import { BodyOverlapCounter, zoneBodyOverlaps } from './engine/junction/testing';
import { LateralJumps, bodyOverlaps } from './engine/testing';
import { HardBrakes } from './engine/signals/testing';
import { Simulation, type SimStats } from './engine/Simulation';
import { syncNetworkParcels } from './parcelDoorSync';
import { vehicleSlot } from './engine/vehicleInfo';
import { LAZY_CLASSES } from './checkpointClasses';
import { CHECKPOINT_FORMAT, type StateData, captureState, hashState, restoreState } from './checkpoint';
import { STRESS_KEEP_DEMAND, STRESS_SIZE, STRESS_SPACING, STRESS_STUB, STRESS_TARGET_VEHICLES, STRESS_WARM_DEMAND } from './stressScene';

// 测量入口（scripts/measure.mjs 打包后运行，用法见 docs/testing.md"测量"）：给定路网、种子、时长、出行率，
// 每次模拟输出一行车流统计，每个路口每条臂、每条连接输出一行几何量，或按秒追踪指定的车辆。只给脚本和测试用。

export type MeasureWhat = 'sim' | 'trace' | 'arms' | 'connections' | 'plans';

export interface MeasureOptions {
  /** 场景名：scenarios.ts 里的测试场景、stress-grid、stress-traffic；给了 roads 时是 'roads'，给了 save 时是 'save'。 */
  readonly scenes: readonly string[];
  /** 依次修的道路 [x0, y0, x1, y1, 横断面]，与 core/testing/junctions.ts 的 junctionFrom 相同。 */
  readonly roads: readonly (readonly [number, number, number, number, string])[];
  /** 存档文件的内容（RoadNetwork.toJSON，即游戏本地存储的 tongtu.save）；没给为 null。 */
  readonly save: string | null;
  /** 空数组表示按场景取默认（demo 为 1、2、3，其余为 1）。 */
  readonly seeds: readonly number[];
  /** 每分钟出行次数；空数组表示默认（60、300；stress-traffic 为先升后降的出行率，记作 0）。 */
  readonly demand: readonly number[];
  readonly minutes: number;
  readonly signals: readonly boolean[];
  /** 是否考虑行人（core 的 pedestrianSetting 和 SimConfig.pedestrians，同 URL 参数 ?pedestrians=off）。 */
  readonly pedestrians: boolean;
  /** 是否考虑自行车（车道图编进自行车边，同 URL 参数 ?bikes=off）。 */
  readonly bikes: boolean;
  /** 覆盖 SimConfig 的字段（autoSignals、demandPerMinute 由上面的选项决定）。 */
  readonly config: Partial<SimConfig>;
  readonly what: ReadonlySet<MeasureWhat>;
  /** 单车追踪的车辆编号（--vehicles）；--what 含 trace 时要给。 */
  readonly vehicles: readonly number[];
  /** 单车追踪的起始模拟秒（--from，含）。 */
  readonly traceFrom: number;
  /** 单车追踪的结束模拟秒（--to，含）；null 表示到 --minutes 结束。 */
  readonly traceTo: number | null;
  /** 每步检查不变量、路口里车身相交、停止线附近急刹。 */
  readonly checks: boolean;
  /** 每隔多少模拟秒多输出一行（0 表示只在结束时输出）。 */
  readonly every: number;
  /** 对种子求和另输出一行。 */
  readonly sum: boolean;
  /** 只输出这些字段（场景、种子等标识字段总是输出）；空数组表示全部。 */
  readonly fields: readonly string[];
  /** 几何输出只看这些节点；空数组表示全部。 */
  readonly nodes: readonly number[];
  /** 跑到第 minute 分钟时把完整状态存进 file（检查点）；没给为 null。 */
  readonly checkpointSave: { readonly file: string; readonly minute: number } | null;
  /** 从这个检查点文件接着跑；没给为 null。 */
  readonly checkpointLoad: string | null;
  /** --probe-args 的 键=值，传给探针。 */
  readonly probeArgs: Readonly<Record<string, string>>;
  /** 代码版本（git 提交，有未提交改动时带 +dirty），记进检查点；读入时不同只警告。 */
  readonly codeVersion: string;
}

/** 检查点文件内容：头部用来核对能不能续跑，state 是 captureState 的产物。 */
export interface CheckpointFile {
  readonly header: {
    readonly format: number;
    /** 决定模拟结果的参数（场景、存档哈希、种子、出行率、信号、行人、自行车、SimConfig 覆盖）。 */
    readonly params: Readonly<Record<string, unknown>>;
    readonly code: string;
    /** 存的时刻：第几步。 */
    readonly steps: number;
  };
  readonly state: StateData;
}

/** 检查点的文件读写（v8 序列化、fs）由调用方给，本模块不依赖 Node。 */
export interface CheckpointIO {
  save(file: string, data: CheckpointFile): void;
  load(file: string): CheckpointFile;
  warn(message: string): void;
}

export type Row = Record<string, unknown>;

/** 脚本传来的原始参数：`--键 值` 是字符串，不带值的开关是 true。 */
export type RawOptions = Readonly<Record<string, string | boolean | undefined>>;

/** 标识一行的字段，--fields 时也总是输出。 */
const KEY_FIELDS = ['code', 'scene', 'seed', 'demand', 'signals', 'time', 'kind', 'node', 'arm', 'segment', 'end', 'from', 'to', 'turn'];

const list = (s: string | boolean | undefined): string[] =>
  typeof s === 'string' && s.trim() !== '' ? s.split(',').map((x) => x.trim()).filter((x) => x !== '') : [];

function numbers(s: string | boolean | undefined, name: string): number[] {
  return list(s).map((x) => {
    const n = Number(x);
    if (!Number.isFinite(n)) throw new Error(`--${name} 的值 "${x}" 不是数`);
    return n;
  });
}

export function sceneNames(): string[] {
  return [...Object.keys(SCENARIOS), 'stress-grid', 'stress-traffic'];
}

/** 校验并转换脚本传来的参数；写错时抛中文错误。 */
export function normalizeOptions(raw: RawOptions): MeasureOptions {
  const known = new Set(['scene', 'roads', 'save', 'seeds', 'demand', 'minutes', 'signals', 'junction', 'config', 'what', 'no-checks', 'every', 'sum', 'fields', 'nodes', 'pedestrians', 'bikes', 'walk', 'bike', 'vehicles', 'from', 'to', 'checkpoint-save', 'checkpoint-load', 'code-version', 'probe', 'probe-args']);
  for (const k of Object.keys(raw)) if (!known.has(k)) throw new Error(`未知参数 --${k}`);
  const roads = list(typeof raw.roads === 'string' ? raw.roads.replaceAll(';', ',') : undefined);
  if (roads.length % 5 !== 0) throw new Error('--roads 每条路要写 x0,y0,x1,y1,横断面，路之间用分号隔开');
  const parsedRoads: [number, number, number, number, string][] = [];
  for (let i = 0; i < roads.length; i += 5) {
    const [x0, y0, x1, y1] = roads.slice(i, i + 4).map(Number);
    if (![x0, y0, x1, y1].every((n) => Number.isFinite(n))) throw new Error(`--roads 第 ${i / 5 + 1} 条路的坐标不是数`);
    parsedRoads.push([x0!, y0!, x1!, y1!, roads[i + 4]!]);
  }
  const scenes = list(raw.scene);
  if (parsedRoads.length > 0) scenes.push('roads');
  const save = typeof raw.save === 'string' ? raw.save : null;
  if (save !== null) scenes.push('save');
  if (scenes.length === 0) throw new Error(`要给 --scene、--roads 或 --save。场景：${sceneNames().join('、')}`);
  for (const s of scenes) if (s !== 'roads' && s !== 'save' && !sceneNames().includes(s)) throw new Error(`未知场景 "${s}"。场景：${sceneNames().join('、')}`);

  const pedestrians = raw.pedestrians ?? 'on';
  if (pedestrians !== 'on' && pedestrians !== 'off') throw new Error('--pedestrians 只能是 on、off');
  const bikes = raw.bikes ?? 'on';
  if (bikes !== 'on' && bikes !== 'off') throw new Error('--bikes 只能是 on、off');
  const signals = raw.signals ?? 'on';
  if (signals !== 'on' && signals !== 'off' && signals !== 'both') throw new Error('--signals 只能是 on、off、both');

  const config: Record<string, unknown> = {};
  for (const item of list(raw.config)) {
    const [key, value] = item.split('=').map((x) => x.trim());
    if (!key || value === undefined) throw new Error(`--config 要写成 键=值，"${item}" 不是`);
    const def = (DEFAULT_CONFIG as unknown as Record<string, unknown>)[key];
    if (def === undefined || key === 'autoSignals' || key === 'demandPerMinute' || key === 'pedestrians') {
      throw new Error(`--config 不能设 "${key}"（不是 SimConfig 的字段，或要用 --signals、--demand、--pedestrians 设）`);
    }
    if (typeof def === 'number') {
      const n = Number(value);
      if (!Number.isFinite(n)) throw new Error(`--config ${key} 要是数`);
      config[key] = n;
    } else if (typeof def === 'boolean') {
      if (value !== 'true' && value !== 'false') throw new Error(`--config ${key} 要是 true 或 false`);
      config[key] = value === 'true';
    } else if (typeof def === 'string') {
      config[key] = value;
    } else {
      throw new Error(`--config 不能设 "${key}"（不是数、布尔或字符串字段）`);
    }
  }
  if (raw.walk !== undefined) {
    const walk = Number(raw.walk);
    if (!(walk >= 0)) throw new Error('--walk 要是非负数（步行倍数）');
    config.walkMultiplier = walk;
  }
  if (raw.bike !== undefined) {
    const bike = Number(raw.bike);
    if (!(bike >= 0)) throw new Error('--bike 要是非负数（自行车倍数）');
    config.bikeMultiplier = bike;
  }
  if (typeof raw.junction === 'string') {
    if (raw.junction !== 'firstCome' && raw.junction !== 'priority') throw new Error('--junction 只能是 firstCome、priority');
    config.junctionRule = raw.junction;
  }

  const what = new Set<MeasureWhat>();
  for (const w of list(raw.what ?? 'sim')) {
    if (w !== 'sim' && w !== 'trace' && w !== 'arms' && w !== 'connections' && w !== 'plans') throw new Error(`--what 只能是 sim、trace、arms、connections、plans，"${w}" 不是`);
    what.add(w);
  }
  const vehicles: number[] = [];
  for (const id of numbers(raw.vehicles, 'vehicles')) {
    if (!Number.isInteger(id) || id <= 0) throw new Error(`--vehicles 的车辆编号要是正整数，"${id}" 不是`);
    if (!vehicles.includes(id)) vehicles.push(id);
  }
  if (what.has('trace') && vehicles.length === 0) throw new Error('--what trace 要给 --vehicles 车辆编号');
  if (!what.has('trace') && (vehicles.length > 0 || raw.from !== undefined || raw.to !== undefined)) throw new Error('--vehicles、--from、--to 要配合 --what trace');
  const traceFrom = raw.from === undefined ? 0 : Number(raw.from);
  if (!Number.isInteger(traceFrom) || traceFrom < 0) throw new Error('--from 要是非负整数（模拟秒）');
  const traceTo = raw.to === undefined ? null : Number(raw.to);
  if (traceTo !== null && (!Number.isInteger(traceTo) || traceTo < traceFrom)) throw new Error('--to 要是不小于 --from 的整数（模拟秒）');
  const minutes = raw.minutes === undefined ? 10 : Number(raw.minutes);
  if (!(minutes > 0)) throw new Error('--minutes 要是正数');
  if (what.has('trace')) {
    if (traceFrom > minutes * 60) throw new Error(`--from（${traceFrom} 秒）超过了 --minutes（${minutes} 分钟）`);
    if (traceTo !== null && traceTo > minutes * 60) throw new Error(`--to（${traceTo} 秒）超过了 --minutes（${minutes} 分钟）`);
  }
  const every = raw.every === undefined ? 0 : Number(raw.every);
  if (!(every >= 0)) throw new Error('--every 要是非负数');
  let checkpointSave: MeasureOptions['checkpointSave'] = null;
  if (raw['checkpoint-save'] !== undefined) {
    const s = String(raw['checkpoint-save']);
    const at = s.lastIndexOf('@');
    const minute = Number(s.slice(at + 1));
    if (at <= 0 || !(minute > 0)) throw new Error('--checkpoint-save 要写成 文件@分钟，如 cp.bin@120');
    if (minute >= minutes) throw new Error(`--checkpoint-save 的分钟（${minute}）要小于 --minutes（${minutes}）`);
    checkpointSave = { file: s.slice(0, at), minute };
  }
  const checkpointLoad = typeof raw['checkpoint-load'] === 'string' ? raw['checkpoint-load'] : null;
  const probe = typeof raw.probe === 'string' ? raw.probe : null;
  const probeArgs: Record<string, string> = {};
  for (const item of list(raw['probe-args'])) {
    const eq = item.indexOf('=');
    if (eq <= 0) throw new Error(`--probe-args 要写成 键=值，"${item}" 不是`);
    probeArgs[item.slice(0, eq).trim()] = item.slice(eq + 1).trim();
  }
  if (probe === null && raw['probe-args'] !== undefined) throw new Error('--probe-args 要配合 --probe');
  if (probe !== null && (checkpointSave !== null || checkpointLoad !== null)) throw new Error('--probe 不能与检查点同用');
  return {
    scenes,
    roads: parsedRoads,
    save,
    seeds: numbers(raw.seeds, 'seeds'),
    demand: numbers(raw.demand, 'demand'),
    minutes,
    signals: signals === 'both' ? [true, false] : [signals === 'on'],
    pedestrians: pedestrians === 'on',
    bikes: bikes === 'on',
    config: config as Partial<SimConfig>,
    what,
    vehicles,
    traceFrom,
    traceTo,
    checks: raw['no-checks'] !== true,
    every,
    sum: raw.sum === true,
    fields: list(raw.fields),
    nodes: numbers(raw.nodes, 'nodes'),
    checkpointSave,
    checkpointLoad,
    probeArgs,
    codeVersion: typeof raw['code-version'] === 'string' ? raw['code-version'] : '未知',
  };
}

export function buildNetwork(scene: string, roads: MeasureOptions['roads'], save: string | null): RoadNetwork {
  if (scene === 'save') return RoadNetwork.fromJSON(JSON.parse(save!) as unknown);
  if (scene === 'roads') {
    const net = new RoadNetwork();
    for (const [x0, y0, x1, y1, cs] of roads) addRoad(net, v(x0, y0), v(x1, y1), { cs });
    return net;
  }
  if (scene === 'stress-grid' || scene === 'stress-traffic') {
    const net = new RoadNetwork();
    buildGrid(net, STRESS_SIZE, STRESS_SPACING, 'collector-4', scene === 'stress-traffic' ? STRESS_STUB : 0);
    return net;
  }
  return buildScenario(scene as ScenarioName);
}

const round = (x: number): number => Math.round(x * 1000) / 1000;
const deg = (a: number): number => Math.round((a * 180) / Math.PI * 10) / 10;

/** 一个 --fields 名对应输出里的多个字段。 */
const FIELD_GROUPS: Readonly<Record<string, readonly string[]>> = {
  costGap: ['costGap', 'underestimatedTurns', 'underestimatedDs'],
  routeShares: ['routeShares'],
  standing: ['standingSeconds', 'standingOver60', 'standingLongest', 'pedWaitSeconds', 'pedWaitOver60', 'pedWaitLongest', 'uturnConnOver600', 'uturnConnLongest'],
  redPeople: ['redPeopleSeconds', 'redOnCrosswalk'],
  bikeBlock: ['carBlockedByBike', 'rightTurnWaitBike'],
  noSignalWait: ['noSignalConflictBike', 'noSignalConflictMotor', 'noSignalPed', 'noSignalExit', 'noSignalWaitOver30', 'noSignalWaitOver60', 'noSignalWaitLongest'],
  bikeZone: ['zoneBlocked', 'zoneBlockedEmpty', 'twoStageTrips', 'twoStageDelay', 'bikeMovingBrakes', 'zoneMaxStopped', 'zoneMaxStoppedAtNode', 'zoneBodyOverlaps'],
};

function pick(row: Row, fields: readonly string[]): Row {
  if (fields.length === 0) return row;
  const out: Row = {};
  const wanted = new Set(fields.flatMap((f) => [f, ...(FIELD_GROUPS[f] ?? [])]));
  for (const k of Object.keys(row)) if (KEY_FIELDS.includes(k) || wanted.has(k)) out[k] = row[k];
  return out;
}

/** 行人和让行的统计（docs/modules/pedestrians.md"统计"）；不模拟行人时为空。 */
/** 在网机动车数（不含自行车）、其中车速低于 waitSpeed 的车数，寻路次数（RouteSearch.searches，含出发、改道、换终点）。 */
function carRow(sim: Simulation): Row {
  const { store, config, search } = sim.engine;
  let cars = 0;
  let carsStopped = 0;
  for (let v = 0; v < store.highWater; v++) {
    if (store.alive[v] !== 1 || store.type[v] === VEHICLE_BIKE) continue;
    cars++;
    if (store.v[v]! < config.waitSpeed) carsStopped++;
  }
  return { cars, carsStopped, searches: search.searches };
}

function pedestrianRow(sim: Simulation): Row {
  const { pedestrians: p, junctions: j } = sim.engine;
  if (!p) return {};
  return {
    pedestrianCrossings: p.crossings,
    pedestrianWait: p.crossings > 0 ? Math.round((p.waitSum / p.crossings) * 10) / 10 : 0,
    pedestrianWaits: j.pedestrianWaits,
    pedestrianJunctionStops: Math.round(j.pedestrianJunctionStops * 10) / 10,
    crosswalkOverlaps: j.crosswalkOverlaps,
    crosswalkOverlapsBikes: j.crosswalkOverlapsBikes,
    rideEncounters: j.rideEncounters,
    pedestrianAroundParked: p.aroundParked,
    crosswalkGiveWays: p.giveWays,
    ...walkRow(sim),
  };
}

/**
 * 机动车静止统计（--fields standing）：车速低于 waitSpeed 的车·秒、连续静止超过 60 s 的次数、最长连续静止（秒，含还没结束的）。
 */
class Standing {
  private readonly since = new Map<number, number>();
  total = 0;
  over60 = 0;
  longest = 0;
  /** 在停止线前等行人（J_WAIT_PED）：车·秒、连续超过 60 s 的次数、最长连续秒数。 */
  private readonly pedSince = new Map<number, number>();
  pedTotal = 0;
  pedOver60 = 0;
  pedLongest = 0;
  /** 停在掉头段的掉头连接边（edgeEntryS > 0）上：连续静止超过 600 s 的次数、最长连续秒数（M5.7-P8）。 */
  private readonly uturnSince = new Map<number, number>();
  uturnOver600 = 0;
  uturnLongest = 0;
  update(sim: Simulation): void {
    const { store, config, time, g } = sim.engine;
    const seen = new Set<number>();
    const uturnSeen = new Set<number>();
    const pedSeen = new Set<number>();
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1) continue;
      if (store.junctionState[v] === J_WAIT_PED) {
        const id = store.id[v]!;
        pedSeen.add(id);
        this.pedTotal += STEP_SECONDS;
        let from = this.pedSince.get(id);
        if (from === undefined) this.pedSince.set(id, (from = time));
        if (time - from > this.pedLongest) this.pedLongest = time - from;
        if (Math.abs(time - from - 60) < STEP_SECONDS / 2) this.pedOver60++;
      }
      if (store.v[v]! >= config.waitSpeed) continue;
      const id = store.id[v]!;
      if (g.edgeEntryS[store.edge[v]!]! > 0 && store.edge[v]! >= g.laneEdgeCount) {
        uturnSeen.add(id);
        let uf = this.uturnSince.get(id);
        if (uf === undefined) this.uturnSince.set(id, (uf = time));
        if (time - uf > this.uturnLongest) this.uturnLongest = time - uf;
        if (Math.abs(time - uf - 600) < STEP_SECONDS / 2) this.uturnOver600++;
      }
      seen.add(id);
      this.total += STEP_SECONDS;
      let from = this.since.get(id);
      if (from === undefined) this.since.set(id, (from = time));
      if (time - from > this.longest) this.longest = time - from;
      if (Math.abs(time - from - 60) < STEP_SECONDS / 2) this.over60++;
    }
    for (const id of this.since.keys()) if (!seen.has(id)) this.since.delete(id);
    for (const id of this.pedSince.keys()) if (!pedSeen.has(id)) this.pedSince.delete(id);
    for (const id of this.uturnSince.keys()) if (!uturnSeen.has(id)) this.uturnSince.delete(id);
  }
  result(): Row {
    return { standingSeconds: Math.round(this.total), standingOver60: this.over60, standingLongest: Math.round(this.longest),
      pedWaitSeconds: Math.round(this.pedTotal), pedWaitOver60: this.pedOver60, pedWaitLongest: Math.round(this.pedLongest),
      uturnConnOver600: this.uturnOver600, uturnConnLongest: Math.round(this.uturnLongest) };
  }
}

/**
 * 自行车对机动车的影响（--fields bikeBlock），每步按机动车累计（车·秒）：
 * - carBlockedByBike：本车前车（同一条边上紧挨着的前一辆）是自行车，车头到它车尾的间距不超过 20 m，
 *   本车车速低于 6 m/s，并且低于本车限速的 90%（小客车用 edgeSpeed，其他车型用 edgeSpeedOther）。
 * - rightTurnWaitBike：右转机动车在停止线前等冲突（J_WAIT_CONFLICT），或在右转连接边上车速低于 waitSpeed，
 *   并且与它的连接边有冲突的某条连接边上登记着自行车（已承诺或已驶上该连接边），
 *   自行车的车尾还没驶过冲突点。这是上界：同时有机动车占着冲突点时也计入，不判断真正挡住它的那一辆。
 */
const BLOCK_REACH = 20;
const BLOCK_SPEED = 6;
const BLOCK_LIMIT_RATIO = 0.9;
/** 与连接边 conn 有冲突的某条连接边上，登记着已承诺或已过停止线、车尾还没驶过冲突点的自行车。 */
function bikeOnConflict(g: Simulation['engine']['g'], claims: Simulation['engine']['junctions']['claims'], store: Simulation['engine']['store'], conn: number): boolean {
  for (let i = g.edgeConflictStart[conn]!; i < g.edgeConflictStart[conn + 1]!; i++) {
    const k = g.edgeConflicts[i]!;
    const isA = g.conflictA[k] === conn;
    const other = isA ? g.conflictB[k]! : g.conflictA[k]!;
    const point = isA ? g.conflictSB[k]! : g.conflictSA[k]!;
    for (let q = claims.head[other]!; q !== -1; q = claims.next[q]!) {
      const y = claims.vehicle[q]!;
      if (store.type[y] !== VEHICLE_BIKE || (claims.committed[q] !== 1 && claims.pos[q]! < 0)) continue;
      if (claims.pos[q]! - store.length[y]! < point) return true;
    }
  }
  return false;
}
class BikeBlock {
  carBlocked = 0;
  rightWait = 0;
  update(sim: Simulation): void {
    const { store, g, config } = sim.engine;
    const { claims } = sim.engine.junctions;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1 || store.type[v] === VEHICLE_BIKE) continue;
      const e = store.edge[v]!;
      const speed = store.v[v]!;
      const lead = store.ahead[v]!;
      if (lead !== -1 && store.type[lead] === VEHICLE_BIKE && speed < BLOCK_SPEED) {
        const gap = store.s[lead]! - store.length[lead]! - store.s[v]!;
        const limit = store.type[v] === VEHICLE_CAR ? g.edgeSpeed[e]! : g.edgeSpeedOther[e]!;
        if (gap <= BLOCK_REACH && speed < limit * BLOCK_LIMIT_RATIO) this.carBlocked += STEP_SECONDS;
      }
      const onConnection = g.edgeKind[e] === EDGE_CONNECTION;
      const conn = onConnection ? e : store.junctionEdge[v]!;
      if (conn === -1 || g.edgeTurn[conn] !== TURN_RIGHT) continue;
      const waiting = onConnection ? speed < config.waitSpeed : store.junctionState[v] === J_WAIT_CONFLICT;
      if (waiting && bikeOnConflict(g, claims, store, conn)) this.rightWait += STEP_SECONDS;
    }
  }
  result(): Row {
    return { carBlockedByBike: Math.round(this.carBlocked), rightTurnWaitBike: Math.round(this.rightWait) };
  }
}

/**
 * 无信号路口停止线前机动车的等待（--fields noSignalWait），按原因累计（车·秒）：
 * conflictBike：等冲突，且冲突连接边上登记着自行车（上界，同 bikeBlock 的 rightTurnWaitBike，不判断真正挡住它的那一辆）；
 * conflictMotor：等冲突，冲突连接边上没有自行车；ped：等行人；exit：等出口。
 * 另给一辆车在无信号路口停止线前连续等待（上述任一状态）的最长秒数和超过 30 s、60 s 的次数。
 */
class NoSignalWait {
  conflictBike = 0;
  conflictMotor = 0;
  ped = 0;
  exit = 0;
  over30 = 0;
  over60 = 0;
  longest = 0;
  private readonly since = new Map<number, number>();
  update(sim: Simulation): void {
    const { store, g, time } = sim.engine;
    const { claims } = sim.engine.junctions;
    const seen = new Set<number>();
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1 || store.type[v] === VEHICLE_BIKE) continue;
      const conn = store.junctionEdge[v]!;
      if (conn === -1 || sim.engine.signals.atSignal(conn)) continue;
      const state = store.junctionState[v];
      if (state === J_WAIT_CONFLICT) {
        if (bikeOnConflict(g, claims, store, conn)) this.conflictBike += STEP_SECONDS;
        else this.conflictMotor += STEP_SECONDS;
      } else if (state === J_WAIT_PED) this.ped += STEP_SECONDS;
      else if (state === J_WAIT_EXIT) this.exit += STEP_SECONDS;
      else continue;
      const id = store.id[v]!;
      seen.add(id);
      let from = this.since.get(id);
      if (from === undefined) this.since.set(id, (from = time));
      if (time - from > this.longest) this.longest = time - from;
      if (Math.abs(time - from - 30) < STEP_SECONDS / 2) this.over30++;
      if (Math.abs(time - from - 60) < STEP_SECONDS / 2) this.over60++;
    }
    for (const id of this.since.keys()) if (!seen.has(id)) this.since.delete(id);
  }
  result(): Row {
    return { noSignalConflictBike: Math.round(this.conflictBike), noSignalConflictMotor: Math.round(this.conflictMotor), noSignalPed: Math.round(this.ped), noSignalExit: Math.round(this.exit),
      noSignalWaitOver30: this.over30, noSignalWaitOver60: this.over60, noSignalWaitLongest: Math.round(this.longest) };
  }
}

/**
 * 红灯时还在信号横道上的人（--fields redPeople）：行人灯红灯的每个模拟步里，已起步、还没走完横道的人数累计（人·秒），
 * 以及行人灯由非红变红的那一步横道上的人次（redOnCrosswalk：红灯后横道上剩下的人数）。
 */
class RedPeople {
  private readonly wasRed = new Map<number, boolean>();
  seconds = 0;
  atRed = 0;
  update(sim: Simulation): void {
    const { pedestrians: p, signals, time } = sim.engine;
    if (!p) return;
    for (let w = 0; w < p.people.length; w++) {
      const c = p.people[w];
      if (!c || signals.crosswalkSignal[w]! < 0) continue;
      const red = signals.walkRedNow(w);
      if (!red) {
        this.wasRed.set(w, false);
        continue;
      }
      const length = sim.engine.g.crosswalkLength[w]!;
      let n = 0;
      for (const x of c.walking) if (x.start <= time && x.start + length / x.speed > time) n++;
      this.seconds += n * STEP_SECONDS;
      if (!this.wasRed.get(w)) this.atRed += n;
      this.wasRed.set(w, true);
    }
  }
  result(): Row {
    return { redPeopleSeconds: Math.round(this.seconds), redOnCrosswalk: this.atRed };
  }
}

/** 步行出行的统计（docs/modules/walk-trips.md"统计"）；步行倍数为 0 时为空。 */
function walkRow(sim: Simulation): Row {
  const w = sim.walkStats();
  if (!w || w.multiplier <= 0) return {};
  const r2 = (x: number | null) => (x === null ? 0 : Math.round(x * 100) / 100);
  return {
    walkers: w.walkers,
    walkDeparted: w.departed,
    walkCompleted: w.completed,
    walkUnreachable: w.unreachable,
    walkNoDestination: w.noDestination,
    walkEditRemoved: w.editRemoved,
    walkDetour: r2(w.averageDetour),
    walkDetourOver2: r2(w.detourOver2Share),
    walkTripTime: Math.round(w.averageTripTime ?? 0),
    walkCrowdSlowed: w.crowdSlowed,
    walkSidewalkLevel1: r2(w.sidewalkLevels?.[0] ?? null),
    walkMaxQueue: w.crosswalkMaxQueue,
    walkLeftovers: w.crosswalkLeftovers,
  };
}

/**
 * 自行车驶入路口的次数（--fields bikeFlow，累计）：自行车从车道边驶上连接边的次数，按信号 / 无信号和转向分类，
 * 合计和每秒平均次数。看自行车通过路口的能力用。
 */
class BikeFlow {
  private readonly last = new Map<number, boolean>();
  readonly entries = new Map<string, number>();
  seconds = 0;
  update(sim: Simulation): void {
    const { store, g } = sim.engine;
    this.seconds += STEP_SECONDS;
    const seen = new Set<number>();
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1 || store.type[v] !== VEHICLE_BIKE) continue;
      const id = store.id[v]!;
      const e = store.edge[v]!;
      const inside = g.edgeKind[e] === EDGE_CONNECTION;
      seen.add(id);
      if (inside && this.last.get(id) === false) {
        const key = `${sim.engine.signals.atSignal(e) ? '信号' : '无信号'}${TURN_NAMES[g.edgeTurn[e]!] ?? '掉头'}`;
        this.entries.set(key, (this.entries.get(key) ?? 0) + 1);
      }
      this.last.set(id, inside);
    }
    if (this.last.size > seen.size) for (const id of this.last.keys()) if (!seen.has(id)) this.last.delete(id);
  }
  result(): Row {
    let total = 0;
    for (const n of this.entries.values()) total += n;
    return { bikeFlow: { 次数: Object.fromEntries([...this.entries].sort()), 合计: total, 每秒: Math.round((total / Math.max(1, this.seconds)) * 100) / 100 } };
  }
}

/**
 * 自行车堵塞快照（--fields bikeJam，每个输出行取一次当前状态，不累计）：把在骑的自行车按位置分类，各类的"静止数/车数"（静止 = 车速低于 waitSpeed）。
 * 位置：路段上（排队或行驶）、停止线前（已登记连接边，按转向和路口状态）、路口里（在连接边上）。
 * 排满的车道边数：静止自行车不少于 10 辆的车道边数；topEdges：静止自行车最多的 8 条车道边（编号、起终节点、长度 m、静止数、车数）。
 */
function bikeJam(sim: Simulation): Row {
  const { store, g, config } = sim.engine;
  const kinds = new Map<string, { n: number; still: number }>();
  const perEdge = new Map<number, { n: number; still: number }>();
  for (let v = 0; v < store.highWater; v++) {
    if (store.alive[v] !== 1 || store.type[v] !== VEHICLE_BIKE) continue;
    const e = store.edge[v]!;
    const inside = g.edgeKind[e] === EDGE_CONNECTION;
    const conn = inside ? e : store.junctionEdge[v]!;
    const state = STATE_NAMES[store.junctionState[v]!];
    const key = inside ? `路口里-${state}` : conn === -1 ? '路段上' : `停止线前${TURN_NAMES[g.edgeTurn[conn]!] ?? '掉头'}-${state}`;
    const still = store.v[v]! < config.waitSpeed ? 1 : 0;
    const k = kinds.get(key) ?? { n: 0, still: 0 };
    k.n++;
    k.still += still;
    kinds.set(key, k);
    const pe = perEdge.get(e) ?? { n: 0, still: 0 };
    pe.n++;
    pe.still += still;
    if (!inside) perEdge.set(e, pe);
  }
  let columnLength = 0;
  for (let e = g.bikeEdgeStart; e < g.edgeCount; e++) if (g.edgeKind[e] === EDGE_LANE) columnLength += g.edgeLength[e]!;
  let queued = 0;
  for (const x of perEdge.values()) if (x.still >= 10) queued++;
  const top = [...perEdge].sort((a, b) => b[1].still - a[1].still).slice(0, 8).map(([e, x]) => ({ edge: e, from: g.edgeFromNode[e], to: g.edgeToNode[e], length: Math.round(g.edgeLength[e]!), still: x.still, n: x.n }));
  return { bikeJam: { 非机动车道各列总长: Math.round(columnLength), 排满的车道边数: queued, 位置: Object.fromEntries([...kinds].sort((a, b) => b[1].n - a[1].n).map(([k, x]) => [k, `${x.still}/${x.n}`])), topEdges: top } };
}

/** 自行车出行的统计（docs/modules/bikes.md"自行车出行"）；自行车倍数为 0 时为空。 */
function bikeRow(sim: Simulation): Row {
  const b = sim.bikeStats();
  if (b.multiplier <= 0) return {};
  return {
    bikers: b.riders,
    bikeWaiting: b.waiting,
    bikeDeparted: b.departed,
    bikeCompleted: b.completed,
    bikeUnreachable: b.unreachable,
    bikeNoDestination: b.noDestination,
    bikeEditRemoved: b.editRemoved,
    bikeLost: b.lost,
    bikeGridlockRemoved: b.gridlockRemoved,
    bikeGaveUp: b.gaveUp,
    bikeTripTime: Math.round(b.averageTripTime ?? 0),
    bikeMixedShare: b.mixedShare === null ? 0 : Math.round(b.mixedShare * 100) / 100,
  };
}

/** 地块出行的统计（Simulation.tripStats）：各方式的出行数、完成、不可达、放弃，门内等待；没有地块出行计划时为空。 */
function parcelRow(sim: Simulation): Row {
  const t = sim.tripStats(sim.walkStats(), sim.bikeStats());
  if (!t.active) return {};
  const out: Row = { parcelDoorWaiting: t.doorWaiting, parcelNoMode: t.counts.noMode, parcelNoDestination: t.counts.noDestination };
  for (const mode of ['walk', 'bike', 'car'] as const) {
    const m = t[mode];
    out[`parcel${mode[0]!.toUpperCase()}${mode.slice(1)}Generated`] = m.generated;
    out[`parcel${mode[0]!.toUpperCase()}${mode.slice(1)}Completed`] = m.completed;
    out[`parcel${mode[0]!.toUpperCase()}${mode.slice(1)}Unreachable`] = m.unreachable;
    out[`parcel${mode[0]!.toUpperCase()}${mode.slice(1)}GaveUp`] = m.gaveUp;
  }
  return out;
}

/** SimStats 里输出的字段：标量计数和平均值；每步耗时与机器有关，不输出。 */
function statsRow(s: SimStats): Row {
  const out: Row = {};
  for (const [k, x] of Object.entries(s)) {
    if (k === 'stepMs') continue;
    if (typeof x === 'number') out[k] = round(x);
    else if (Array.isArray(x)) out[k] = x.map((y: number) => round(y));
    else if (x !== null) out[k] = x;
  }
  return out;
}

/**
 * 按位置数掉头：车驶入掉头连接边时计一次，键是"类别@节点坐标"。类别：开口（路段中间的掉头开口）、
 * 掉头段（停止线上游的掉头段，连接终点在驶出车道中间，edgeEntryS > 0）、路口内。
 */
class UturnSites {
  readonly counts = new Map<string, number>();
  private readonly lastEdge = new Map<number, number>();

  constructor(private readonly net: RoadNetwork, private readonly g: ReturnType<typeof compileLaneGraph>) {}

  update(sim: Simulation): void {
    const { store } = sim.engine;
    const g = this.g;
    for (let v = 0; v < store.count; v++) {
      const id = store.id[v]!;
      const e = store.edge[v]!;
      if (this.lastEdge.get(id) === e) continue;
      this.lastEdge.set(id, e);
      if (g.edgeKind[e] !== EDGE_CONNECTION || g.edgeTurn[e] !== TURN_UTURN || e >= g.bikeEdgeStart) continue;
      const node = this.net.getNode(g.edgeFromNode[e]!)!;
      const kind = node.uturnOpening ? '开口' : g.edgeEntryS[e]! > 0 ? '掉头段' : '路口内';
      const key = `${kind}@${Math.round(node.position.x)},${Math.round(node.position.y)}`;
      this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    }
  }

  row(): Record<string, number> {
    return Object.fromEntries([...this.counts].sort((a, b) => b[1] - a[1]));
  }
}

const TURN_NAMES: Readonly<Record<number, string>> = { [TURN_LEFT]: '左转', [TURN_STRAIGHT]: '直行', [TURN_RIGHT]: '右转' };

/**
 * 按转向（左转、直行、右转；掉头不计）和路口控制（信号、无信号）分开的路口车流：驶入连接边的车次（passes），
 * 停止线前约 20 m 内（junctionEdge 已设上的车，每条车道约前 3 辆）停着（慢于 waitSpeed）、正在接近这个连接边的车·秒
 * （stopped，不含更远的排队），
 * 其中在停止线前等行人（J_WAIT_PED）的车·秒（pedestrian）。
 */
class TurnFlow {
  private readonly rows = new Map<string, { passes: number; stopped: number; pedestrian: number }>();
  private readonly lastEdge = new Map<number, number>();

  private row(sim: Simulation, conn: number) {
    const turn = TURN_NAMES[sim.engine.g.edgeTurn[conn]!];
    if (!turn) return null;
    const key = `${sim.engine.signals.atSignal(conn) ? '信号' : '无信号'}${turn}`;
    let r = this.rows.get(key);
    if (!r) this.rows.set(key, (r = { passes: 0, stopped: 0, pedestrian: 0 }));
    return r;
  }

  update(sim: Simulation): void {
    const { store, g, config } = sim.engine;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1) continue;
      const id = store.id[v]!;
      const e = store.edge[v]!;
      if (this.lastEdge.get(id) !== e) {
        this.lastEdge.set(id, e);
        if (g.edgeKind[e] === EDGE_CONNECTION) {
          const r = this.row(sim, e);
          if (r) r.passes++;
        }
      }
      const conn = store.junctionEdge[v]!;
      if (conn === -1 || store.junctionState[v] === J_COMMIT || store.v[v]! >= config.waitSpeed) continue;
      const r = this.row(sim, conn);
      if (!r) continue;
      r.stopped += STEP_SECONDS;
      if (store.junctionState[v] === J_WAIT_PED) r.pedestrian += STEP_SECONDS;
    }
  }

  result(): Record<string, { passes: number; stopped: number; pedestrian: number }> {
    const out: Record<string, { passes: number; stopped: number; pedestrian: number }> = {};
    for (const k of [...this.rows.keys()].sort()) {
      const r = this.rows.get(k)!;
      out[k] = { passes: r.passes, stopped: Math.round(r.stopped), pedestrian: Math.round(r.pedestrian) };
    }
    return out;
  }
}

const STATE_NAMES: Readonly<Record<number, string>> = {
  [J_NONE]: '无', [J_APPROACH]: '接近', [J_GO]: '获准', [J_COMMIT]: '已承诺', [J_WAIT_CONFLICT]: '等冲突',
  [J_WAIT_EXIT]: '等出口', [J_WAIT_QUEUE]: '排队', [J_WAIT_CONTROL]: '等灯', [J_WAIT_PED]: '等行人',
};

/** 自行车连续静止超过这个时长（秒）记一次长时间停住：比示例城市信号路口的周期长。 */
const BIKE_STALL_SECONDS = 90;

/**
 * 自行车长时间停住：连续慢于 waitSpeed 超过 BIKE_STALL_SECONDS 时记一次，按位置（停止线前：已登记连接边、还在进口车道上；
 * 路口里：在连接边上；路段上：其余）、转向、列号和到时那一刻的路口状态分类，如"停止线前右转第0列-等行人"。
 */
class BikeStalls {
  private readonly still = new Map<number, number>();
  readonly counts = new Map<string, number>();

  update(sim: Simulation): void {
    const { store, g, config } = sim.engine;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1 || store.type[v] !== VEHICLE_BIKE) continue;
      const id = store.id[v]!;
      if (store.acc[v]! < -4) {
        const e0 = store.edge[v]!;
        const c0 = g.edgeKind[e0] === EDGE_CONNECTION ? e0 : store.junctionEdge[v]!;
        const k0 = `${c0 === -1 ? '路段' : g.edgeKind[e0] === EDGE_CONNECTION ? '路口里' : '停止线前'}${c0 === -1 ? '' : TURN_NAMES[g.edgeTurn[c0]!] ?? '掉头'}`;
        this.brakes.set(k0, (this.brakes.get(k0) ?? 0) + 1);
      }
      if (store.v[v]! >= config.waitSpeed) {
        this.still.delete(id);
        continue;
      }
      const t = (this.still.get(id) ?? 0) + STEP_SECONDS;
      this.still.set(id, t);
      this.addWait(v, sim);
      if (t - STEP_SECONDS >= BIKE_STALL_SECONDS || t < BIKE_STALL_SECONDS) continue;
      const e = store.edge[v]!;
      const inside = g.edgeKind[e] === EDGE_CONNECTION;
      const conn = inside ? e : store.junctionEdge[v]!;
      const place = inside ? '路口里' : conn !== -1 ? '停止线前' : '路段上';
      const turn = conn === -1 ? '' : TURN_NAMES[g.edgeTurn[conn]!] ?? '掉头';
      const column = e - g.edgeFirstColumn[e]!;
      const state = conn === -1 ? '' : `-${STATE_NAMES[store.junctionState[v]!]}${store.flags[v]! & FLAG_HOLD ? '(等待点)' : ''}`;
      if (store.junctionState[v] === J_WAIT_QUEUE || place === '路段上') continue;
      const key = `${place}${turn}第${column}列${state}`;
      this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    }
  }

  /** 在停止线前（已登记连接边）静止的自行车按转向和状态累计的车·秒，排队（J_WAIT_QUEUE）和等灯不计。 */
  readonly waits = new Map<string, number>();
  /** 自行车减速度超过 4 m/s² 的车·步，按位置和转向。 */
  readonly brakes = new Map<string, number>();

  private addWait(v: number, sim: Simulation): void {
    const { store, g } = sim.engine;
    const conn = store.junctionEdge[v]!;
    const state = store.junctionState[v]!;
    if (conn === -1 || state === J_WAIT_QUEUE || state === J_WAIT_CONTROL || state === J_COMMIT) return;
    const key = `${TURN_NAMES[g.edgeTurn[conn]!] ?? '掉头'}-${STATE_NAMES[state]}`;
    this.waits.set(key, (this.waits.get(key) ?? 0) + STEP_SECONDS);
  }

  result(): Record<string, unknown> {
    const waits = Object.fromEntries([...this.waits].sort().map(([k, x]) => [k, Math.round(x)]));
    return { 长时间停住: Object.fromEntries([...this.counts].sort((a, b) => b[1] - a[1])), 静止车秒: waits, 急刹: Object.fromEntries([...this.brakes].sort()) };
  }
}

/**
 * 二次左转待行区统计（--fields bikeZone）：
 * - zoneBlocked：自行车在停止线前停着、待行区开放但本列待行区放不下的次数（同一辆车对同一条连接边只算一次）；
 * - twoStageTrips、twoStageDelay：完成二次左转的车次、平均延误（秒）。延误 = 车头进入进口车道末端 30 m 起，到驶出二次过街连接边的用时，
 *   减去这段路程按该车期望速度走的用时；
 * - bikeMovingBrakes：自行车在停止线前、路口里车速不低于 waitSpeed 时减速度超过 4 m/s² 的车·步（停着的车在间距不足时算出的负加速度不计）；
 * - zoneBodyOverlaps：二次过街连接边上同一条连接边里两辆自行车车身相交的车对·步（含错开的横向偏移）；
 * - zoneMaxStopped：同一条连接边（一列待行区）里同时停着的最多车数；zoneMaxStoppedAtNode：同一个路口所有待行区里同时停着的最多车数。
 */
class BikeZone {
  private readonly blocked = new Set<string>();
  private readonly trips = new Map<number, { t0: number; speed: number; dist: number }>();
  blockedCount = 0;
  emptyBlocked = 0;
  tripCount = 0;
  delaySum = 0;
  maxStopped = 0;
  maxAtNode = 0;
  movingBrakes = 0;
  bodyOverlaps = 0;

  update(sim: Simulation): void {
    const { store, g, config, time, junctions } = sim.engine;
    this.bodyOverlaps += zoneBodyOverlaps(sim.engine);
    const holds = junctions.holds;
    const perEdge = new Map<number, number>();
    const perNode = new Map<number, number>();
    const seen = new Set<number>();
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1 || store.type[v] !== VEHICLE_BIKE) continue;
      const id = store.id[v]!;
      const e = store.edge[v]!;
      const onConn = g.edgeKind[e] === EDGE_CONNECTION;
      const still = store.v[v]! < config.waitSpeed;
      if (store.acc[v]! < -4 && store.v[v]! >= config.waitSpeed && (onConn || store.junctionEdge[v]! >= 0)) this.movingBrakes++;
      if (onConn && g.edgeFirstMovement[e]! >= 0) {
        seen.add(id);
        const t = this.trips.get(id);
        if (t !== undefined && t.dist === 0) t.dist = TWO_STAGE_WATCH + g.edgeLength[e]!;
        if (still && (store.flags[v]! & FLAG_ZONE) !== 0) {
          perEdge.set(e, (perEdge.get(e) ?? 0) + 1);
          const node = g.edgeFromNode[e]!;
          perNode.set(node, (perNode.get(node) ?? 0) + 1);
        }
        continue;
      }
      if (!onConn) {
        const conn = store.junctionEdge[v]!;
        if (still && (store.flags[v]! & FLAG_ZONE) === 0 && conn !== -1 && g.edgeFirstMovement[conn]! >= 0 && holds.zoneOpen(conn) && !holds.zoneFits(conn)) {
          const key = `${id}:${conn}`;
          if (!this.blocked.has(key)) {
            this.blocked.add(key);
            this.blockedCount++;
            if (holds.zoneUsed[holds.zoneSlot[conn]!]! === 0) this.emptyBlocked++;
          }
        }
        const toEnd = g.edgeLength[e]! - store.s[v]!;
        if ((this.trips.get(id)?.dist ?? 0) > 0) this.finish(id, time);
        else if (e >= g.bikeEdgeStart && toEnd <= TWO_STAGE_WATCH) {
          seen.add(id);
          if (!this.trips.has(id)) this.trips.set(id, { t0: time, speed: store.desiredSpeedOn(g, v, e), dist: 0 });
        }
      }
    }
    for (const [id, t] of this.trips) {
      if (seen.has(id)) continue;
      if (t.dist > 0) this.finish(id, time);
      this.trips.delete(id);
    }
    for (const n of perEdge.values()) if (n > this.maxStopped) this.maxStopped = n;
    for (const n of perNode.values()) if (n > this.maxAtNode) this.maxAtNode = n;
  }

  /** 完成二次左转：延误 = 用时 - (进口末端 30 m + 二次过街连接边长度) ÷ 期望速度。 */
  private finish(id: number, time: number): void {
    const t = this.trips.get(id);
    if (t === undefined) return;
    this.trips.delete(id);
    this.tripCount++;
    this.delaySum += time - t.t0 - t.dist / t.speed;
  }

  result(): Row {
    return {
      zoneBlocked: this.blockedCount,
      zoneBlockedEmpty: this.emptyBlocked,
      twoStageTrips: this.tripCount,
      twoStageDelay: this.tripCount > 0 ? Math.round((this.delaySum / this.tripCount) * 10) / 10 : 0,
      bikeMovingBrakes: this.movingBrakes,
      zoneMaxStopped: this.maxStopped,
      zoneMaxStoppedAtNode: this.maxAtNode,
      zoneBodyOverlaps: this.bodyOverlaps,
    };
  }
}
const TWO_STAGE_WATCH = 30;

/**
 * 车身压在人行横道带上停着（慢于 waitSpeed）的辆次：同一辆车在同一条横道上从压上到离开算一次，按第一次停下时的情况分类：
 * 等待点（许可左转等待点前）、待行区、出口（压在连接边后半段的横道，即出口横道）、左转、右转、直行（压在本进口横道）。
 * 只看机动车连接边。
 */
class CrosswalkParked {
  private readonly open = new Map<number, { hit: number; kind: string }>();
  readonly count: Record<string, number> = {};
  /** 同样分类：停在横道带上、这条横道行人绿灯（含斑马线）时的车·秒，即挡着行人的时长。 */
  readonly green: Record<string, number> = {};

  update(sim: Simulation): void {
    const { store, g, config, signals } = sim.engine;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1) continue;
      const id = store.id[v]!;
      const e = store.edge[v]!;
      let conn = -1;
      let head = 0;
      if (g.edgeKind[e] === EDGE_CONNECTION) {
        conn = e;
        head = store.s[v]!;
      } else if (store.tailEdge[v]! >= 0) {
        conn = store.tailEdge[v]!;
        head = g.edgeLength[conn]! + store.s[v]! - g.edgeEntryS[conn]!;
      } else if (store.junctionEdge[v]! >= 0) {
        conn = store.junctionEdge[v]!;
        head = approachPos(g, e, store.s[v]!, conn);
      }
      let hit = -1;
      if (conn >= 0 && conn < g.bikeEdgeStart) {
        const tail = head - store.length[v]!;
        for (let i = g.edgeCrossingStart[conn]!; i < g.edgeCrossingStart[conn + 1]!; i++) {
          if (tail < g.crossingSOut[i]! && head > g.crossingSIn[i]!) hit = i;
        }
      }
      if (hit < 0) {
        this.open.delete(id);
        continue;
      }
      if (store.v[v]! >= config.waitSpeed) continue;
      let o = this.open.get(id);
      if (o?.hit !== hit) {
        const f = store.flags[v]!;
        let kind: string;
        if ((f & FLAG_ZONE) !== 0) kind = '待行区';
        else if ((f & FLAG_HOLD) !== 0) kind = '等待点';
        else if (g.crossingSIn[hit]! > g.edgeLength[conn]! / 2) kind = '出口';
        else kind = TURN_NAMES[g.edgeTurn[conn]!] ?? '其他';
        o = { hit, kind };
        this.open.set(id, o);
        this.count[kind] = (this.count[kind] ?? 0) + 1;
      }
      if (signals.walkGreenNow(g.crossingWalk[hit]!)) this.green[o.kind] = (this.green[o.kind] ?? 0) + STEP_SECONDS;
    }
  }

  greenRow(): Record<string, number> {
    return Object.fromEntries(Object.entries(this.green).map(([k, x]) => [k, Math.round(x)]));
  }
}

const CLASS_NAMES = ['匝道', '支路', '次干路', '主干路', '快速路', '高速公路'];

/**
 * 按路口控制（信号、无信号）和进口道路等级分开的进口平均延误（秒），算法与 SimStats.junctionDelay 相同：进口车道上每步损失
 * dt × (1 − v / 期望速度)，除以驶入连接边的车次加结束时还在进口车道上的车数。进口车道的控制按它接出的连接边取。
 * 另给每个无信号路口（节点 id）的支路进口累计延误（车·秒），找延误集中在哪些路口。
 */
class ControlDelay {
  private readonly sum = new Map<string, number>();
  private readonly passes = new Map<string, number>();
  private readonly lastEdge = new Map<number, number>();
  private readonly nodeLocal = new Map<number, number>();
  private laneSignal: Int8Array | null = null;

  private key(sim: Simulation, e: number): string {
    return `${this.laneSignal![e] === 1 ? '信号' : '无信号'}${CLASS_NAMES[sim.engine.g.edgeClassRank[e]!]}`;
  }

  update(sim: Simulation): void {
    const { store, g } = sim.engine;
    if (!this.laneSignal) {
      this.laneSignal = new Int8Array(g.edgeCount).fill(-1);
      for (let c = 0; c < g.edgeCount; c++) {
        if (g.edgeKind[c] !== EDGE_CONNECTION) continue;
        this.laneSignal[g.edgeInLane[c]!] = sim.engine.signals.atSignal(c) ? 1 : 0;
      }
    }
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1) continue;
      const id = store.id[v]!;
      const e = store.edge[v]!;
      if (this.lastEdge.get(id) !== e) {
        const prev = this.lastEdge.get(id);
        this.lastEdge.set(id, e);
        if (prev !== undefined && g.edgeKind[e] === EDGE_CONNECTION && this.laneSignal[prev]! >= 0) {
          const k = this.key(sim, prev);
          this.passes.set(k, (this.passes.get(k) ?? 0) + 1);
        }
      }
      if (this.laneSignal[e]! < 0) continue;
      const lost = 1 - store.v[v]! / store.desiredSpeedOn(g, v, e);
      if (lost <= 0) continue;
      const k = this.key(sim, e);
      this.sum.set(k, (this.sum.get(k) ?? 0) + lost * STEP_SECONDS);
      if (this.laneSignal[e] === 0 && g.edgeClassRank[e] === ROAD_CLASS_RANK.local) {
        const n = g.edgeToNode[e]!;
        this.nodeLocal.set(n, (this.nodeLocal.get(n) ?? 0) + lost * STEP_SECONDS);
      }
    }
  }

  result(sim: Simulation): Record<string, unknown> {
    const { store } = sim.engine;
    const n = new Map(this.passes);
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1 || this.laneSignal![store.edge[v]!]! < 0) continue;
      const k = this.key(sim, store.edge[v]!);
      n.set(k, (n.get(k) ?? 0) + 1);
    }
    const out: Record<string, unknown> = {};
    for (const k of [...this.sum.keys()].sort()) out[k] = { delay: round(this.sum.get(k)! / (n.get(k) ?? 1)), passes: this.passes.get(k) ?? 0 };
    out.无信号支路按节点 = Object.fromEntries([...this.nodeLocal].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, x]) => [k, Math.round(x)]));
    return out;
  }
}

/** 每个启用的信号路口的实际平均周期（秒）：相位序号变小（转回前面的相位）算一个周期，取第一次到最后一次之间的平均。 */
class Cycles {
  private readonly last = new Map<number, number>();
  private readonly first = new Map<number, number>();
  private readonly latest = new Map<number, number>();
  private readonly count = new Map<number, number>();

  update(sim: Simulation): void {
    const s = sim.engine.signals;
    const t = sim.engine.time;
    for (let i = 0; i < s.count; i++) {
      const node = s.node[i]!;
      const p = s.phase[i]!;
      const prev = this.last.get(node);
      this.last.set(node, p);
      if (prev === undefined || p >= prev) continue;
      if (!this.first.has(node)) this.first.set(node, t);
      this.latest.set(node, t);
      this.count.set(node, (this.count.get(node) ?? 0) + 1);
    }
  }

  result(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [node, n] of this.count) if (n > 1) out[node] = round((this.latest.get(node)! - this.first.get(node)!) / (n - 1));
    return out;
  }
}

/**
 * 寻路代价与实际（--fields costGap、routeShares，决策记录"寻路考虑拥堵"），每个输出窗口（--every）清零重算：
 * - costGap：按转向 u → w 统计窗口内车辆从驶入 u 到驶入 w 的实际用时（含等灯、过路口），和此刻寻路代价里的时间部分
 *   dsTime[u] + turnExtra + 路口等待（RouteSearch.succDelay，不含转向惩罚）比，
 *   列出低估最多的 8 个转向（至少 5 辆车）；underestimatedTurns 是实际超过代价 3 倍的转向数，
 *   underestimatedDs 是按有向路段合并后实际超过 dsTime + 平均路口等待 3 倍的路段数。
 * - routeShares：窗口内出发最多的 5 对起终点（出入口节点 id），各条出发路线的车数；路线按这对起终点里第一次出现的先后编号，
 *   跨窗口不变，比较相邻窗口就能看出路线是否来回摆动。
 * 只统计机动车。
 */
class RouteWatch {
  private id = new Int32Array(0);
  private ds = new Int32Array(0);
  private enter = new Float64Array(0);
  private sum: Float64Array;
  private n: Float64Array;
  /** 起终点 → 路线 → 编号；窗口内起终点 → 各编号的车数。 */
  private readonly routeIds = new Map<string, Map<string, number>>();
  private window = new Map<string, number[]>();

  constructor(succCount: number) {
    this.sum = new Float64Array(succCount);
    this.n = new Float64Array(succCount);
  }

  update(sim: Simulation): void {
    const { store, rg, time, pool, gateways } = sim.engine;
    if (this.id.length < store.highWater) this.grow(store.capacity);
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1 || store.type[v] === VEHICLE_BIKE) continue;
      const e = store.edge[v]!;
      const d = rg.edgeDs[e]!;
      if (this.id[v] !== store.id[v]) {
        this.id[v] = store.id[v]!;
        this.ds[v] = d;
        this.enter[v] = time;
        // 只有这一步驶入路网的车算出发；从检查点续跑时已在途中的车只记下，它们的路线是剩下的一段
        if (store.departTime[v]! < time - 1.5 * STEP_SECONDS) continue;
        const parts: number[] = [];
        for (let i = 0; i < store.routeLength[v]!; i++) parts.push(pool.get(store.routeStart[v]!, i));
        const end = (gateway: number, door: number): string => (door >= 0 ? `门${door}` : `${gateways.node[gateway]}`);
        const od = `${end(store.origin[v]!, store.originDoor[v]!)}→${end(store.dest[v]!, store.destDoor[v]!)}`;
        let ids = this.routeIds.get(od);
        if (!ids) this.routeIds.set(od, (ids = new Map()));
        const key = parts.join(',');
        let r = ids.get(key);
        if (r === undefined) ids.set(key, (r = ids.size));
        let counts = this.window.get(od);
        if (!counts) this.window.set(od, (counts = []));
        counts[r] = (counts[r] ?? 0) + 1;
        continue;
      }
      const u = this.ds[v]!;
      if (d < 0 || d === u) continue;
      if (u >= 0) {
        for (let k = rg.succStart[u]!; k < rg.succStart[u + 1]!; k++) {
          if (rg.succ[k] !== d) continue;
          this.sum[k]! += time - this.enter[v]!;
          this.n[k]!++;
          break;
        }
      }
      this.ds[v] = d;
      this.enter[v] = time;
    }
  }

  result(sim: Simulation): Row {
    const { rg, edgeStats, search } = sim.engine;
    const turns: { k: number; u: number; actual: number; cost: number }[] = [];
    let overTurns = 0;
    const dsSum = new Float64Array(rg.count);
    const dsN = new Float64Array(rg.count);
    for (let u = 0; u < rg.count; u++) {
      for (let k = rg.succStart[u]!; k < rg.succStart[u + 1]!; k++) {
        dsSum[u]! += this.sum[k]!;
        dsN[u]! += this.n[k]!;
        if (this.n[k]! < 5) continue;
        const actual = this.sum[k]! / this.n[k]!;
        const cost = edgeStats.dsTime[u]! + edgeStats.turnExtra[k]! + search.succDelay[k]!;
        turns.push({ k, u, actual, cost });
        if (actual > 3 * cost) overTurns++;
      }
    }
    let overDs = 0;
    // 按有向路段：路口等待取这个路段各转向的平均
    for (let u = 0; u < rg.count; u++) {
      if (dsN[u]! < 5) continue;
      let wait = 0;
      for (let k = rg.succStart[u]!; k < rg.succStart[u + 1]!; k++) wait += search.succDelay[k]!;
      wait /= Math.max(1, rg.succStart[u + 1]! - rg.succStart[u]!);
      if (dsSum[u]! / dsN[u]! > 3 * (edgeStats.dsTime[u]! + wait)) overDs++;
    }
    turns.sort((a, b) => b.actual - b.cost - (a.actual - a.cost));
    const costGap = turns.slice(0, 8).map(({ k, u, actual, cost }) => ({
      turn: `${rg.dsFromNode[u]}→${rg.dsToNode[u]}→${rg.dsToNode[rg.succ[k]!]}`,
      length: Math.round(rg.dsLength[u]!),
      lanes: rg.dsLaneStart[u + 1]! - rg.dsLaneStart[u]!,
      vehicles: this.n[k],
      actual: Math.round(actual),
      dsTime: Math.round(edgeStats.dsTime[u]!),
      turnExtra: Math.round(edgeStats.turnExtra[k]!),
      wait: Math.round(search.succDelay[k]!),
      free: Math.round(rg.dsLength[u]! / rg.dsSpeedLimit[u]!),
    }));
    const top = [...this.window].sort((a, b) => total(b[1]) - total(a[1]) || (a[0] < b[0] ? -1 : 1)).slice(0, 5);
    const routeShares = Object.fromEntries(top.map(([od, c]) => [od, Array.from(c, (x) => x ?? 0)]));
    this.sum.fill(0);
    this.n.fill(0);
    this.window = new Map();
    return { costGap, underestimatedTurns: overTurns, underestimatedDs: overDs, routeShares };
  }

  private grow(capacity: number): void {
    const id = new Int32Array(capacity).fill(-1);
    id.set(this.id);
    const ds = new Int32Array(capacity);
    ds.set(this.ds);
    const enter = new Float64Array(capacity);
    enter.set(this.enter);
    this.id = id;
    this.ds = ds;
    this.enter = enter;
  }
}

const total = (c: number[]): number => c.reduce((a, x) => a + x, 0);

const round1 = (x: number): number => Math.round(x * 10) / 10;
const round2 = (x: number): number => Math.round(x * 100) / 100;
const vehicleKind = (type: number): string => (type === VEHICLE_BIKE ? '自行车' : '机动车');
/** 连接边转向的英文名，与 --what connections 的 turn 取值相同。 */
const TRACE_TURNS: Readonly<Record<number, string>> = { [TURN_LEFT]: 'left', [TURN_STRAIGHT]: 'straight', [TURN_RIGHT]: 'right', [TURN_UTURN]: 'uturn' };

/**
 * 单车追踪的一行（--what trace）。base 是这次模拟的标识字段，与汇总行相同。
 * 车辆不在路网上（还没出发、已到达）时只有标识、t、id、state；否则位置取所在边的 pointAt，
 * 等待原因和剩余路线取 vehicleInfo。只读，不改变模拟状态。
 */
function traceRow(sim: Simulation, g: LaneGraph, base: Row, id: number, t: number): Row {
  const { store } = sim.engine;
  const slot = vehicleSlot(sim.engine, id);
  if (slot < 0) return { ...base, t, id, state: 'absent' };
  const info = sim.vehicleInfo(id)!;
  const e = store.edge[slot]!;
  const p = pointAt(g, e, store.s[slot]!);
  const row: Row = {
    ...base,
    t,
    id,
    type: vehicleKind(info.type),
    x: round1(p.x),
    y: round1(p.y),
    speed: round2(info.speed),
    edgeKind: g.edgeKind[e] === EDGE_CONNECTION ? '连接' : '车道',
    segment: g.edgeSegment[e]!,
    direction: g.edgeDirection[e]!,
    lane: g.edgeLane[e]!,
    s: round1(store.s[slot]!),
  };
  if (g.edgeKind[e] === EDGE_CONNECTION) {
    row.node = g.edgeFromNode[e]!;
    row.turn = TRACE_TURNS[g.edgeTurn[e]!]!;
    row.inLane = g.edgeInLane[e]!;
    row.outLane = g.edgeOutLane[e]!;
  }
  row.wait = {
    kind: info.wait.kind,
    blocker: info.wait.blocker === null ? null : { id: info.wait.blocker.id, type: vehicleKind(info.wait.blocker.type) },
    crosswalk: info.wait.crosswalk,
  };
  row.route = info.route.map((r) => [r.segment, r.direction]);
  row.remaining = info.remainingDistance === null ? null : round1(info.remainingDistance);
  return row;
}

let warnedDemand = false;

/** 一次模拟：每隔 every 秒和结束时调用 emit。 */
function runSim(
  net: RoadNetwork,
  cache: GeometryCache,
  scene: string,
  g: ReturnType<typeof compileLaneGraph>,
  seed: number,
  demand: number,
  autoSignals: boolean,
  opt: MeasureOptions,
  emit: (row: Row) => void,
  emitTrace: (row: Row) => void,
  io: CheckpointIO | null,
): void {
  const stress = scene === 'stress-traffic' && demand === 0;
  const config: Partial<SimConfig> = {
    ...opt.config,
    demandPerMinute: stress ? STRESS_WARM_DEMAND : demand,
    autoSignals,
    pedestrians: opt.pedestrians,
    debugInvariants: opt.checks || opt.config.debugInvariants === true,
  };
  const sim = new Simulation(g, config, seed);
  syncNetworkParcels(sim, net, cache);
  if (opt.demand.length > 0 && sim.tripStats(null, sim.bikeStats()).active && !warnedDemand) {
    warnedDemand = true;
    process.stderr.write('警告：这个场景有地块出行计划，--demand 不起作用；调出行量用 --config tripMultiplier=<倍数>\n');
  }
  const sites = opt.fields.includes('uturnSites') ? new UturnSites(net, g) : null;
  const turns = opt.fields.includes('turns') ? new TurnFlow() : null;
  const cycles = opt.fields.includes('cycles') ? new Cycles() : null;
  const redPeople = opt.fields.includes('redPeople') ? new RedPeople() : null;
  const standing = opt.fields.includes('standing') ? new Standing() : null;
  const bikeBlock = opt.fields.includes('bikeBlock') ? new BikeBlock() : null;
  const noSignalWait = opt.fields.includes('noSignalWait') ? new NoSignalWait() : null;
  const flow = opt.fields.includes('bikeFlow') ? new BikeFlow() : null;
  const stalls = opt.fields.includes('bikeStalls') ? new BikeStalls() : null;
  const zones = opt.fields.includes('bikeZone') ? new BikeZone() : null;
  const delays = opt.fields.includes('controlDelay') ? new ControlDelay() : null;
  const routes = opt.fields.includes('costGap') || opt.fields.includes('routeShares') ? new RouteWatch(sim.engine.rg.succ.length) : null;
  const parked = opt.fields.includes('crosswalkParked') ? new CrosswalkParked() : null;
  const jumps = opt.fields.includes('lateralJumps') || opt.fields.includes('lateralFast') ? new LateralJumps() : null;
  const body = opt.checks ? new BodyOverlapCounter() : null;
  const brakes = opt.checks ? new HardBrakes() : null;
  // 检查点存的根：模拟、统计收集器和循环里的计数。收集器只放这次用到的，--fields 与存检查点时不同也能续跑
  // （多出的从检查点时刻开始统计，少了的跳过）；读回时原地写进上面这些对象，所以局部变量照常用
  const collectors = { sites, turns, cycles, redPeople, standing, bikeBlock, noSignalWait, flow, stalls, zones, delays, parked, jumps, body, brakes, routes };
  const run = {
    sim,
    collectors: Object.fromEntries(Object.entries(collectors).filter(([, x]) => x !== null)),
    steps: 0,
    // 车道上画面车身相交（变道时斜车身擦到相邻车道的车）的车辆对·步，与 laneDropAfterJunction.test.ts 一样每 5 步查一次
    laneBody: 0,
    switched: false,
  };
  const externals = new Map<object, string>([[g, 'laneGraph'], [sim.config, 'config'], [net, 'network']]);
  const params = checkpointParams(scene, seed, demand, autoSignals, opt);
  if (opt.checkpointLoad !== null) {
    const cp = io!.load(opt.checkpointLoad);
    checkCheckpoint(cp, params, opt, io!);
    for (const w of restoreState(run, cp.state, new Map([...externals].map(([k, v]) => [v, k])), LAZY_CLASSES)) io!.warn(w);
  }
  const steps = Math.round(opt.minutes * 600);
  const everySteps = Math.round(opt.every * 10);
  const saveStep = opt.checkpointSave ? Math.round(opt.checkpointSave.minute * 600) : -1;
  if (saveStep >= 0 && saveStep <= run.steps) throw new Error(`--checkpoint-save 的时刻（第 ${saveStep} 步）不在读入的检查点（第 ${run.steps} 步）之后`);
  if (steps <= run.steps) throw new Error(`--minutes 要大于检查点的时刻（${run.steps / 600} 分钟）`);
  // 每秒（10 步）采样一次：逐 0.1 s 步输出太多。--from、--to 含两端；连续 absent 只输出第一行
  const traceIds = opt.vehicles;
  const traceFromStep = opt.traceFrom * 10;
  const traceToStep = opt.traceTo === null ? steps : opt.traceTo * 10;
  const traceBase: Row = { scene, seed, demand: stress ? `${STRESS_WARM_DEMAND}→${STRESS_KEEP_DEMAND}` : demand, signals: autoSignals ? 'on' : 'off' };
  const absent = new Set<number>();
  const traceAt = (k: number): void => {
    if (traceIds.length === 0 || k % 10 !== 0 || k < traceFromStep || k > traceToStep) return;
    const t = k / 10;
    for (const id of traceIds) {
      const row = traceRow(sim, g, traceBase, id, t);
      if (row.state === 'absent') {
        if (absent.has(id)) continue;
        absent.add(id);
      } else {
        absent.delete(id);
      }
      emitTrace(row);
    }
  };
  traceAt(run.steps);
  for (let k = run.steps + 1; k <= steps; k++) {
    sim.step();
    run.steps = k;
    if (stress && !run.switched && sim.engine.store.count >= STRESS_TARGET_VEHICLES) {
      sim.setDemandRate(STRESS_KEEP_DEMAND);
      run.switched = true;
    }
    sites?.update(sim);
    turns?.update(sim);
    cycles?.update(sim);
    stalls?.update(sim);
    flow?.update(sim);
    zones?.update(sim);
    standing?.update(sim);
    bikeBlock?.update(sim);
    noSignalWait?.update(sim);
    redPeople?.update(sim);
    delays?.update(sim);
    routes?.update(sim);
    jumps?.update(sim);
    parked?.update(sim);
    body?.update(sim.engine);
    brakes?.update(sim.engine);
    if (opt.checks && k % 5 === 0) run.laneBody += bodyOverlaps(sim).length;
    traceAt(k);
    if (opt.what.has('sim') && (k === steps || (everySteps > 0 && k % everySteps === 0))) {
      const row: Row = { scene, seed, demand: stress ? `${STRESS_WARM_DEMAND}→${STRESS_KEEP_DEMAND}` : demand, signals: autoSignals ? 'on' : 'off', ...statsRow(sim.stats()), ...carRow(sim), uturnTrips: sim.engine.uturnTrips, uturnPasses: sim.engine.uturnPasses, routeWaiting: sim.routeWaiting, deadlockBreaksAtSignal: sim.engine.junctions.deadlockBreaksAtSignal, deadlockBreaksNoSignal: sim.engine.junctions.deadlockBreaksNoSignal, ...pedestrianRow(sim), ...bikeRow(sim), ...parcelRow(sim) };
      if (sites) row.uturnSites = sites.row();
      if (turns) row.turns = turns.result();
      if (cycles) row.cycles = cycles.result();
      if (stalls) row.bikeStalls = stalls.result();
      if (flow) Object.assign(row, flow.result());
      if (opt.fields.includes('bikeJam')) Object.assign(row, bikeJam(sim));
      if (zones) Object.assign(row, zones.result());
      if (standing) Object.assign(row, standing.result());
      if (bikeBlock) Object.assign(row, bikeBlock.result());
      if (noSignalWait) Object.assign(row, noSignalWait.result());
      if (redPeople) Object.assign(row, redPeople.result());
      if (parked) {
        row.crosswalkParked = { ...parked.count };
        row.crosswalkParkedGreen = parked.greenRow();
      }
      if (delays) row.controlDelay = delays.result(sim);
      if (routes) Object.assign(row, routes.result(sim));
      if (jumps) {
        row.lateralJumps = jumps.count;
        row.lateralFast = jumps.fast;
      }
      if (opt.checks) {
        const r = sim.invariants;
        Object.assign(row, {
          overlaps: r.overlaps,
          conflictOccupied: r.conflictOccupied,
          overSpeed: r.overSpeed,
          negativeSpeed: r.negativeSpeed,
          offRoute: r.offRoute,
          laneEndCrossed: r.laneEndCrossed,
          bodyOverlapHits: body!.hits,
          bodyOverlapPairs: body!.pairs.size,
          // 路口里车身相交的最大深度（米）、按两车所在连接边的转向组合（如"左转-左转"）统计的车对数
          bodyOverlapDepth: round(body!.maxDepth),
          // 按两车类型分：机动车对机动车、自行车对机动车、自行车对自行车的车对数和最大深度
          bodyOverlapPairsVehicleVehicle: body!.pairsByKind.vehicleVehicle,
          bodyOverlapPairsBikeVehicle: body!.pairsByKind.bikeVehicle,
          bodyOverlapPairsBikeBike: body!.pairsByKind.bikeBike,
          bodyOverlapDepthVehicleVehicle: round(body!.depthByKind.vehicleVehicle),
          bodyOverlapDepthBikeVehicle: round(body!.depthByKind.bikeVehicle),
          bodyOverlapDepthBikeBike: round(body!.depthByKind.bikeBike),
          bodyOverlapTurns: Object.fromEntries([...body!.byTurns].sort()),
          laneBodyOverlaps: run.laneBody,
          hardBrakes: brakes!.count,
          hardBrakesYellow: brakes!.yellow,
        });
      }
      // 模拟的完整状态哈希（不含 measure 的收集器）：比较从检查点续跑与不中断是否逐位相同
      if (opt.fields.includes('stateHash')) row.stateHash = hashState(captureState(sim, externals));
      emit(row);
    }
    if (k === saveStep) {
      io!.save(opt.checkpointSave!.file, { header: { format: CHECKPOINT_FORMAT, params, code: opt.codeVersion, steps: k }, state: captureState(run, externals) });
    }
  }
}

/** 决定模拟结果的参数，记进检查点；读入时逐项相同才续跑。--fields、--no-checks、--every、--minutes 不影响模拟，可以不同。 */
function checkpointParams(scene: string, seed: number, demand: number, autoSignals: boolean, opt: MeasureOptions): Record<string, unknown> {
  const config = Object.fromEntries(Object.entries(opt.config).filter(([k]) => k !== 'debugInvariants').sort(([a], [b]) => (a < b ? -1 : 1)));
  return {
    scene,
    roads: opt.roads,
    save: opt.save === null ? null : hashState({ nodes: [], root: opt.save }),
    seed,
    demand,
    signals: autoSignals,
    pedestrians: opt.pedestrians,
    bikes: opt.bikes,
    config,
  };
}

const PARAM_NAMES: Readonly<Record<string, string>> = { scene: '场景', roads: '--roads', save: '存档（哈希）', seed: '种子', demand: '出行率', signals: '--signals', pedestrians: '--pedestrians', bikes: '--bikes', config: '--config / --walk / --bike / --junction' };

/** 存档或参数对不上时拒绝；代码版本不同只警告（改了模拟代码后从检查点续跑正是主要用途）。 */
function checkCheckpoint(cp: CheckpointFile, params: Record<string, unknown>, opt: MeasureOptions, io: CheckpointIO): void {
  if (cp.header.format !== CHECKPOINT_FORMAT) throw new Error(`检查点格式版本 ${cp.header.format}，这份代码只认 ${CHECKPOINT_FORMAT}`);
  const diff = Object.keys(PARAM_NAMES).filter((k) => JSON.stringify(cp.header.params[k]) !== JSON.stringify(params[k]));
  if (diff.length > 0) {
    const lines = diff.map((k) => `  ${PARAM_NAMES[k]}：检查点 ${JSON.stringify(cp.header.params[k])}，这次 ${JSON.stringify(params[k])}`);
    throw new Error(`检查点 ${opt.checkpointLoad} 与这次的参数对不上，不能续跑：\n${lines.join('\n')}`);
  }
  if (cp.header.code !== opt.codeVersion) io.warn(`检查点由代码 ${cp.header.code} 存，这次是 ${opt.codeVersion}：结果不再等于从 0 跑`);
}

/** 求和行里取平均的字段（平均值和结束时刻的车辆数、排队数）和取第一个种子的值的字段（与种子无关）；其余求和。 */
const MEAN_FIELDS = new Set(['time', 'averageSpeed', 'averageTripTime', 'vehicles', 'queued', 'pendingReroutes', 'walkers', 'walkDetour', 'walkDetourOver2', 'walkTripTime', 'bikers', 'bikeWaiting', 'bikeTripTime', 'bikeMixedShare', 'parcelDoorWaiting']);
const SAME_FIELDS = new Set(['demand', 'seed', 'gateways']);

function sumRows(rows: readonly Row[]): Row {
  const out: Row = { ...rows[0]!, seed: rows.map((r) => r.seed).join('+') };
  for (const k of Object.keys(out)) {
    const xs = rows.map((r) => r[k]);
    if (typeof xs[0] === 'number' && !SAME_FIELDS.has(k)) {
      const total = (xs as number[]).reduce((a, b) => a + b, 0);
      out[k] = round(MEAN_FIELDS.has(k) ? total / xs.length : total);
    } else if (k === 'uturnSites') {
      const total = new Map<string, number>();
      for (const x of xs as Record<string, number>[]) for (const [site, n] of Object.entries(x)) total.set(site, (total.get(site) ?? 0) + n);
      out[k] = Object.fromEntries([...total].sort((a, b) => b[1] - a[1]));
    } else if (Array.isArray(xs[0])) {
      out[k] = (xs[0] as number[]).map((_, i) => round((xs as number[][]).reduce((a, b) => a + (b[i] ?? 0), 0) / (k === 'junctionDelay' ? xs.length : 1)));
    }
  }
  return out;
}

function armRows(scene: string, net: RoadNetwork, cache: GeometryCache, nodes: readonly number[], emit: (row: Row) => void): void {
  for (const id of net.nodeIds()) {
    if (nodes.length > 0 && !nodes.includes(id)) continue;
    const j = cache.getJunction(id);
    if (!j || j.kind === 'dead-end' || j.kind === 'continuation') continue;
    const layout = computeJunctionLayout(net, id);
    const bands = layout ? junctionCrossings(layout).bands : [];
    const template = isIntersection(j) ? signalTemplate('fourPhase', j) : null;
    j.arms.forEach((a, i) => {
      const seg = cache.getSegment(a.segmentId);
      const band = bands.find((b) => b.segmentId === a.segmentId && b.end === a.end) ?? null;
      const trimmed = seg ? seg.length - seg.startCutback - seg.endCutback : 0;
      emit({
        scene,
        kind: 'arm',
        node: id,
        junctionKind: j.kind,
        control: j.control?.kind ?? null,
        arm: i,
        segment: a.segmentId,
        end: a.end,
        crossSection: seg?.crossSectionId ?? null,
        angle: deg(a.angle),
        cutback: round(a.cutback),
        requiredCutback: round(a.requiredCutback),
        capped: a.capped,
        // 与 segment.ts 一致：停止线（让行线）中心离端口 STOP_LINE_SETBACK，路段很短时退到中点；
        // 只有路口有停止线，无信号路口里有让行标志时优先方向的进口不画（capControl 的 noStopLine）
        stopLine: isIntersection(j) && layout && !capControl(layout, a.segmentId).noStopLine ? round(Math.min(STOP_LINE_SETBACK, trimmed / 2)) : null,
        crosswalk: band ? [round(band.near), round(band.far)] : null,
        waitingZone: template ? waitingZoneStops(j, template, a.segmentId).size > 0 : null,
      });
    });
  }
}

/**
 * 每个信号路口一行配时：相位数、周期（按最长绿灯；感应控制另给按最短绿灯的周期）、主干路直行绿信比
 * （主干路进口直行亮绿灯的相位的绿灯之和 / 周期，按最长绿灯；没有主干路进口时为 null）、
 * 要算行人最短绿灯的最长横道（米），以及行人红灯最长的一条横道的红灯（秒，按最长绿灯）。
 */
function planRows(scene: string, net: RoadNetwork, cache: GeometryCache, nodes: readonly number[], emit: (row: Row) => void): void {
  for (const id of net.nodeIds()) {
    if (nodes.length > 0 && !nodes.includes(id)) continue;
    const j = cache.getJunction(id);
    if (j?.control?.kind !== 'signal') continue;
    const plan = j.control.plan;
    const cycle = cycleLength(plan);
    const minCycle = plan.actuated ? cycleLength({ ...plan, phases: plan.phases.map((p) => ({ ...p, green: actuatedMinGreen(p) })) }) : cycle;
    const classOf = (s: number) => net.getCrossSection(net.getSegment(s)!.crossSectionId)?.roadClass;
    const arterial = new Set(j.arms.filter((a) => classOf(a.segmentId) === 'arterial').map((a) => a.segmentId));
    const arterialStraight = j.movements.filter((m) => m.turn === 'straight' && arterial.has(m.from));
    const lit = plan.phases.filter((p) => p.movements.some((x) => arterialStraight.some((m) => m.from === x.from && m.to === x.to)));
    const crosswalks = timedCrosswalks(cache.getCrosswalks(id));
    const table = releaseTable(plan.phases, j.movements, crosswalks);
    const greens = plan.phases.map((p) => p.green);
    emit({
      scene,
      kind: 'plan',
      node: id,
      actuated: plan.actuated === true,
      auto: j.control.autoPlan,
      phases: plan.phases.length,
      cycle,
      minCycle,
      arterialGreen: arterialStraight.length > 0 ? round(lit.reduce((t, p) => t + p.green, 0) / cycle) : null,
      longestCrosswalk: crosswalks.length > 0 ? round(Math.max(...crosswalks.map((c) => c.length))) : null,
      longestPedRed: crosswalks.length > 0 ? Math.max(...table.map((r) => pedestrianTiming(r, greens, planGap(plan)).longestRed)) : null,
    });
  }
}

function connectionRows(scene: string, net: RoadNetwork, cache: GeometryCache, nodes: readonly number[], emit: (row: Row) => void): void {
  for (const id of net.nodeIds()) {
    if (nodes.length > 0 && !nodes.includes(id)) continue;
    const j = cache.getJunction(id);
    if (!j) continue;
    for (const c of j.connections) {
      emit({
        scene,
        kind: 'connection',
        node: id,
        from: `${c.from.segment}:${c.from.laneIndex}`,
        to: `${c.to.segment}:${c.to.laneIndex}`,
        turn: c.turn,
        length: round(c.path.lengths[c.path.lengths.length - 1] ?? 0),
        crosswalkExit: c.crosswalkExit === undefined ? null : round(c.crosswalkExit),
        waitStop: c.waitStop === undefined ? null : round(c.waitStop),
      });
    }
  }
}

/** 按选项跑全部场景，每行调用一次 emit。 */
export function measure(opt: MeasureOptions, emit: (row: Row) => void, io: CheckpointIO | null = null): void {
  const out = (row: Row) => emit(pick(row, opt.fields));
  // 几何缓存不随开关失效，在创建 GeometryCache 之前设好
  pedestrianSetting.enabled = opt.pedestrians;
  for (const scene of opt.scenes) {
    const net = buildNetwork(scene, opt.roads, opt.save);
    const cache = new GeometryCache(net);
    if (opt.what.has('arms')) armRows(scene, net, cache, opt.nodes, out);
    if (opt.what.has('connections')) connectionRows(scene, net, cache, opt.nodes, out);
    if (opt.what.has('plans')) planRows(scene, net, cache, opt.nodes, out);
    if (!opt.what.has('sim') && !opt.what.has('trace')) continue;
    const g = compileLaneGraph(net, cache, { bikes: opt.bikes });
    const seeds = opt.seeds.length > 0 ? opt.seeds : scene === 'demo' ? [1, 2, 3] : [1];
    const demands = opt.demand.length > 0 ? opt.demand : scene === 'stress-traffic' ? [0] : [60, 300];
    if ((opt.checkpointSave || opt.checkpointLoad) && (opt.scenes.length * seeds.length * demands.length * opt.signals.length !== 1 || !io)) {
      throw new Error('用检查点时只能跑一次模拟：--scene（或 --save、--roads）、--seeds、--demand 各给一个值，--signals 不能是 both');
    }
    for (const demand of demands) {
      for (const autoSignals of opt.signals) {
        const finals: Row[] = [];
        for (const seed of seeds) {
          let last: Row | null = null;
          runSim(net, cache, scene, g, seed, demand, autoSignals, opt, (row) => {
            last = row;
            out(row);
          }, emit, io);
          if (opt.what.has('sim')) finals.push(last!);
        }
        if (opt.sum && opt.what.has('sim') && seeds.length > 1) out(sumRows(finals));
      }
    }
  }
}
