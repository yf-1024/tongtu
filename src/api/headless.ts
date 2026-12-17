import { BlockCache } from '../core/blocks/BlockCache';
import { GeometryCache } from '../core/geometry/GeometryCache';
import { ParcelCache } from '../core/parcels/ParcelCache';
import { UndoStack } from '../core/commands/UndoStack';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { captureState, hashState, restoreState } from '../sim/checkpoint';
import { LAZY_CLASSES } from '../sim/checkpointClasses';
import { type SimConfig } from '../sim/engine/config';
import { Simulation } from '../sim/engine/Simulation';
import { GraphSync } from '../sim/graphSync';
import { simDoors } from '../sim/parcelDoorSync';
import { tripParcels } from '../core/trips/tripParcels';
import { DoorPlanner } from '../core/parcels/doors';
import type { LaneGraph } from '../sim/graph/types';
import { SnapshotView } from '../sim/snapshot';
import { type GameApi, createGameApi } from './GameApi';
import { buildLaneTable, type LaneTable } from './laneTable';
import type { SimBackend, VehiclePoint } from './simBackend';
import type { ActionHost, RuntimeHost } from './types';

// Node 里不开界面的游戏：路网、模拟和游戏接口在同一个进程里，api 的查询和操作与浏览器相同。
// 模拟按 0.1 秒一步同步推进，只在 run 里前进；路网修改（api.apply）在下一次 run 或 fork 前才同步到模拟。
// 一次运行的结果只取决于路网、选项和调用顺序，同样的脚本跑两遍逐位相同。

export interface HeadlessOptions {
  readonly network: RoadNetwork;
  /** 随机数种子，默认 1。 */
  readonly seed?: number;
  /** 模拟配置（出行率、autoSignals、pedestrians 等），字段含义见 SimConfig。 */
  readonly config?: Partial<SimConfig>;
  /** 车道图是否编进自行车，默认 true（对应 URL 参数 &bikes=off）。 */
  readonly bikes?: boolean;
}

export interface HeadlessGame {
  readonly api: GameApi;
  readonly network: RoadNetwork;
  readonly geometry: GeometryCache;
  /** 街坊缓存：路网修改后按几何变更增量更新。 */
  readonly blocks: BlockCache;
  /** 地块缓存：按街坊和切分线算出地块。 */
  readonly parcels: ParcelCache;
  /** 模拟引擎；测试和自定义统计直接读 sim.engine。 */
  readonly sim: Simulation;
  /** 当前模拟时间（秒）。 */
  readonly time: number;
  /** 推进 seconds 模拟秒（按 0.1 秒一步，四舍五入），返回推进后的模拟时间。先把未同步的路网修改换进模拟。 */
  run(seconds: number): number;
  /** 复制一份：路网、几何、模拟状态全部独立，之后两边各自修改、推进互不影响。撤销栈不复制（新的是空的）。 */
  fork(): HeadlessGame;
  /** 模拟完整状态的哈希（同 measure.mjs 的 stateHash），比较两份是否逐位相同。 */
  stateHash(): string;
}

/** 用现成的路网新建：几何、车道图、模拟都由它创建，路网之后只通过 api 修改。 */
export function createHeadlessGame(opts: HeadlessOptions): HeadlessGame {
  const geometry = new GeometryCache(opts.network);
  const bikes = opts.bikes ?? true;
  const sync = new GraphSync(opts.network, geometry, { bikes });
  const graph = sync.compile();
  const sim = new Simulation(graph, opts.config ?? {}, opts.seed ?? 1);
  return new Game(opts.network, geometry, sync, sim, graph, opts.seed ?? 1, bikes);
}

/** 已经有路网、几何和模拟时包一层（measureProbe 用）；graph 必须是 sim 当前用的那张车道图。 */
export function wrapHeadlessGame(network: RoadNetwork, geometry: GeometryCache, sim: Simulation, graph: LaneGraph, seed: number, bikes: boolean): HeadlessGame {
  return new Game(network, geometry, new GraphSync(network, geometry, { bikes }), sim, graph, seed, bikes);
}

const STEP_SECONDS = 0.1;

class Game implements HeadlessGame {
  readonly api: GameApi;
  readonly blocks: BlockCache;
  readonly parcels: ParcelCache;
  private readonly undoStack: UndoStack;
  private table: LaneTable;
  private view: SnapshotView | null = null;
  private dirty = false;
  /** 路网或标记点改过，地块的门要重新同步进模拟；新建时同步一次（读进来的路网可能已有门）。 */
  private doorsDirty = true;
  private speed: 0 | 1 | 2 | 4 | 6 = 4;
  /** 交通组成的整数百分比；Demand 只存累计阈值，读不回来，所以这里记一份。 */
  private mixPercent: number[];

  constructor(
    readonly network: RoadNetwork,
    readonly geometry: GeometryCache,
    private readonly sync: GraphSync,
    readonly sim: Simulation,
    private graph: LaneGraph,
    private readonly seed: number,
    private readonly bikes: boolean,
    mixPercent?: readonly number[],
  ) {
    this.blocks = new BlockCache(network, geometry);
    this.parcels = new ParcelCache(network, this.blocks);
    network.events.on('change', () => (this.dirty = this.doorsDirty = true));
    network.events.on('parcels', () => (this.doorsDirty = true));
    this.undoStack = new UndoStack(network, (cs) => this.parcels.execute(cs));
    this.table = buildLaneTable(graph);
    this.mixPercent = mixPercent ? [...mixPercent] : sim.config.vehicleMix.map((x) => Math.round(x * 100));
    const host: ActionHost = { undoStack: this.undoStack, runtime: this.runtimeHost() };
    this.api = createGameApi(() => ({ network, geometry, blocks: this.blocks, parcels: this.parcels, sim: this.backend() }), () => host);
  }

  get time(): number {
    return this.sim.time;
  }

  run(seconds: number): number {
    this.syncGraph();
    const steps = Math.round(seconds / STEP_SECONDS);
    for (let k = 0; k < steps; k++) this.sim.step();
    return this.sim.time;
  }

  fork(): HeadlessGame {
    this.syncGraph();
    const network = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(this.network.toJSON())) as unknown);
    const geometry = new GeometryCache(network);
    const sync = new GraphSync(network, geometry, { bikes: this.bikes });
    const graph = sync.compile();
    const sim = new Simulation(graph, { ...this.sim.config }, this.seed);
    const data = captureState(this.sim, this.externals(this.graph, this.sim));
    const named = new Map<string, object>([['laneGraph', graph], ['config', sim.config]]);
    const warnings = restoreState(sim, data, named, LAZY_CLASSES);
    if (warnings.length > 0) throw new Error(`fork 读回状态有对不上的字段：${warnings.join('；')}`);
    return new Game(network, geometry, sync, sim, graph, this.seed, this.bikes, this.mixPercent);
  }

  stateHash(): string {
    return hashState(captureState(this.sim, this.externals(this.graph, this.sim)));
  }

  private externals(graph: LaneGraph, sim: Simulation): Map<object, string> {
    return new Map<object, string>([[graph, 'laneGraph'], [sim.config, 'config']]);
  }

  /** 路网修改后重新编译车道图换进模拟，再同步地块的门；编译出错直接抛出（没有界面可以提示）。 */
  private syncGraph(): void {
    if (this.dirty) {
      const graph = this.sync.compile();
      this.sim.setGraph(graph, this.sync.takeSplits());
      this.graph = graph;
      this.table = buildLaneTable(graph);
      this.view = null;
      this.dirty = false;
    }
    if (this.doorsDirty) {
      const planned = new DoorPlanner(this.parcels, this.geometry).all();
      this.sim.syncDoors(simDoors(planned));
      this.sim.syncTripParcels(tripParcels(planned));
      this.doorsDirty = false;
    }
  }

  /** 当前步数的快照；同一步内的多次查询共用一份。 */
  private snapshot(): SnapshotView {
    const steps = this.sim.engine.steps;
    if (this.view === null || this.view.steps !== steps) {
      const buffer = new ArrayBuffer(this.sim.snapshotBytes());
      this.sim.writeSnapshot(buffer);
      this.view = new SnapshotView(buffer);
    }
    return this.view;
  }

  private backend(): SimBackend {
    const sim = this.sim;
    return {
      time: () => sim.time,
      stats: () => sim.stats(),
      signal: (node) => {
        const view = this.snapshot();
        for (let i = 0; i < view.signalCount; i++) {
          if (view.signalNode(i) === node) return { phase: view.signalPhase(i), stage: view.signalStage(i), elapsed: view.signalElapsed(i) };
        }
        return null;
      },
      vehicles: () => {
        const view = this.snapshot();
        const out: VehiclePoint[] = [];
        for (let k = 0; k < view.count; k++) out.push({ id: view.id(k), type: view.type(k), x: view.x(k), y: view.y(k), z: view.z(k), speed: view.speed(k) });
        return out;
      },
      overview: async (limit) => sim.overview(limit),
      junction: async (node) => sim.junctionStats(node),
      roadUse: async (segment) => sim.roadUse(segment),
      lanes: async () => ({ table: this.table, load: sim.laneLoad() }),
      vehicle: async (id) => sim.vehicleInfo(id),
      doors: async (op) => {
        this.syncGraph();
        return sim.doorOp(op);
      },
    };
  }

  private runtimeHost(): RuntimeHost {
    const sim = this.sim;
    return {
      get: () => ({
        demandPerMinute: sim.engine.demand.rate,
        speed: this.speed,
        walkMultiplier: sim.engine.walking?.walkMultiplier ?? null,
        bikeMultiplier: sim.engine.biking.bikeMultiplier,
        vehicleMixPercent: this.mixPercent,
        time: sim.time,
      }),
      setDemandPerMinute: (v) => sim.setDemandRate(v),
      setSpeed: (v) => {
        this.speed = v;
      },
      setWalkMultiplier: (v) => sim.setWalkMultiplier(v),
      setBikeMultiplier: (v) => sim.setBikeMultiplier(v),
      setVehicleMix: (percents) => {
        this.mixPercent = [...percents];
        sim.setVehicleMix(percents.map((x) => x / 100));
      },
      fastForward: async (seconds) => this.run(seconds),
    };
  }
}
