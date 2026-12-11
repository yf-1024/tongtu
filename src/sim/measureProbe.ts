import { type HeadlessGame, wrapHeadlessGame } from '../api/headless';
import type { GameApi } from '../api/GameApi';
import { pedestrianSetting } from '../core/geometry/constants';
import { GeometryCache } from '../core/geometry/GeometryCache';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import { compileLaneGraph } from './graph/compile';
import type { LaneGraph } from './graph/types';
import { DEFAULT_CONFIG, type SimConfig } from './engine/config';
import { Simulation } from './engine/Simulation';
import { type MeasureOptions, type Row, buildNetwork } from './measure';

// measure.mjs --probe 的运行部分：对每个 场景 × 种子 × 出行率 调用一次探针函数，每次输出一行 JSON。
// 探针是任意文件的默认导出函数（可以是 async），用法见 docs/testing.md"测量"。

/** 传给探针的上下文。模拟、车道图只在用到时才创建，只读几何、常量的探针几秒内出结果。 */
export interface ProbeContext {
  readonly scene: string;
  readonly seed: number;
  /** 每分钟出行次数。 */
  readonly demand: number;
  /** 路网信号灯是否自动装（--signals）。 */
  readonly signals: boolean;
  /** --minutes 换算的步数（每步 0.1 s）。 */
  readonly steps: number;
  /** --probe-args k=v,... 给的自定义参数，值都是字符串。 */
  readonly args: Readonly<Record<string, string>>;
  readonly network: RoadNetwork;
  readonly cache: GeometryCache;
  /** 车道图（首次读取时编译，同一次调用里只编译一次）。 */
  readonly graph: LaneGraph;
  /** 模拟（首次读取时创建，起点是第 0 步）；可以自己 sim.step()，也可以用 run。 */
  readonly sim: Simulation;
  /** 把模拟从当前位置推进到 --minutes 结束，每步（0.1 s）后调用 onStep(sim, 当前步数)。 */
  run(onStep?: (sim: Simulation, step: number) => void): Simulation;
  /**
   * 游戏接口会话（首次读取时创建，包的就是上面的 network、cache、sim）：用 game.api 查运行数据、改路网，
   * game.run(秒) 推进，game.fork() 复制一份各自推进。用了 game 之后路网由接口修改，不要再自己改 network、不要混用 run。
   */
  readonly game: HeadlessGame;
  /** game.api 的简写。 */
  readonly api: GameApi;
}

export type Probe = (ctx: ProbeContext) => unknown;

export async function measureProbe(opt: MeasureOptions, probe: Probe, args: Readonly<Record<string, string>>, emit: (row: Row) => void): Promise<void> {
  // 几何缓存不随开关失效，在创建 GeometryCache 之前设好
  pedestrianSetting.enabled = opt.pedestrians;
  const steps = Math.round(opt.minutes * 600);
  for (const scene of opt.scenes) {
    const seeds = opt.seeds.length > 0 ? opt.seeds : scene === 'demo' ? [1, 2, 3] : [1];
    const demands = opt.demand.length > 0 ? opt.demand : [60, 300];
    for (const demand of demands) {
      for (const signals of opt.signals) {
        for (const seed of seeds) {
          const network = buildNetwork(scene, opt.roads, opt.save);
          const cache = new GeometryCache(network);
          let graph: LaneGraph | null = null;
          let sim: Simulation | null = null;
          const getGraph = (): LaneGraph => (graph ??= compileLaneGraph(network, cache, { bikes: opt.bikes }));
          const getSim = (): Simulation => {
            if (sim === null) {
              const config: Partial<SimConfig> = { ...opt.config, demandPerMinute: demand, autoSignals: signals, pedestrians: opt.pedestrians, debugInvariants: opt.config.debugInvariants ?? DEFAULT_CONFIG.debugInvariants };
              sim = new Simulation(getGraph(), config, seed);
            }
            return sim;
          };
          let game: HeadlessGame | null = null;
          const getGame = (): HeadlessGame => (game ??= wrapHeadlessGame(network, cache, getSim(), getGraph(), seed, opt.bikes));
          const ctx: ProbeContext = {
            scene,
            seed,
            demand,
            signals,
            steps,
            args,
            network,
            cache,
            get graph() {
              return getGraph();
            },
            get sim() {
              return getSim();
            },
            get game() {
              return getGame();
            },
            get api() {
              return getGame().api;
            },
            run(onStep) {
              const s = getSim();
              for (let k = s.engine.steps + 1; k <= steps; k++) {
                s.step();
                onStep?.(s, k);
              }
              return s;
            },
          };
          const value = await probe(ctx);
          emit({ scene, seed, demand, signals: signals ? 'on' : 'off', value: value === undefined ? null : value });
        }
      }
    }
  }
}
