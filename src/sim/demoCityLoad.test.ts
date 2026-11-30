import { describe, expect, it } from 'vitest';
import { FULL } from '../core/testing/tier';
import { DEFAULT_VEHICLE_MIX } from '../core/vehicleTypes';
import { compileScenario } from './graph/testing';
import { type SimStats, Simulation } from './engine/Simulation';
import { bodyOverlaps } from './engine/testing';
import { FLAG_JUNCTION_FORCED } from './engine/vehicles';
import { WrongLaneProbe, summarize } from './engine/wrongLaneProbe';

// 示例城市每分钟 300 次出行、10 分钟（验收档）。原来散在 5 个文件里（错过出口改路线、快速路上等并线、信号路口不死锁、
// 走错车道、变道不穿模），同一条轨迹被跑了 4～5 遍；现在种子 1～3 各按信号自动装灯、关掉各跑一次，
// 每一步把各项检查要的统计一起收集，各条测试共用（M5-P13）。下面的观察器都只读：合并前后各条测试打印的统计逐项相同。

/** 车速低于这个值（m/s）算停车；本车道前车间距大于 s0 + 6 m、加速度低于 0.5 m/s²（不是跟车、不是起步）算等并线。 */
const STOP_SPEED = 1;
const FOLLOW_SLACK = 6;
const DRIVE_OFF = 0.5;

interface DemoRun {
  readonly sim: Simulation;
  readonly s: SimStats;
  /** 快速路主线左侧、中间车道（3 车道快速路的车道 0、1）上等并线的车·步（只在自动装灯时数）。 */
  readonly mergeStops: number;
  /** 防死锁兜底发生在信号路口的次数（应为 0）和兜底过的无信号路口。 */
  readonly forcedAtSignal: number;
  readonly unsignalized: ReadonlySet<number>;
  /** 走错车道的观察（只在自动装灯时有）。 */
  readonly probe: WrongLaneProbe | null;
  /** 每 2 步查一次的车身相交车辆对·步（只在种子 1 自动装灯时数）。 */
  readonly overlaps: number;
}

const { net, g } = FULL ? compileScenario('demo') : { net: null, g: null };
const runs = new Map<string, DemoRun>();

function demoRun(seed: number, autoSignals: boolean): DemoRun {
  const key = `${seed}/${autoSignals}`;
  if (!runs.has(key)) runs.set(key, play(seed, autoSignals));
  return runs.get(key)!;
}

function play(seed: number, autoSignals: boolean): DemoRun {
  // 不变量检查只有种子 1 的两次要（信号路口不死锁那条），它很费时
  const sim = new Simulation(g!, { demandPerMinute: 300, autoSignals, debugInvariants: seed === 1 }, seed);
  const st = sim.engine;
  const { store, config: c } = st;
  const watched = new Uint8Array(g!.laneEdgeCount);
  for (let e = 0; e < g!.laneEdgeCount; e++) {
    const seg = net!.getSegment(g!.edgeSegment[e]!)!;
    if (seg.crossSectionId === 'expressway-1way-3' && g!.edgeLane[e]! < 2) watched[e] = 1;
  }
  const probe = autoSignals ? new WrongLaneProbe(sim) : null;
  let mergeStops = 0;
  let breaks = 0;
  let forcedAtSignal = 0;
  const unsignalized = new Set<number>();
  let overlaps = 0;
  for (let k = 0; k < 6000; k++) {
    if (probe) probe.step();
    else sim.step();
    if (autoSignals) {
      for (let v = 0; v < store.highWater; v++) {
        if (store.alive[v] !== 1 || store.v[v]! >= STOP_SPEED) continue;
        const e = store.edge[v]!;
        if (e >= g!.laneEdgeCount || watched[e] !== 1) continue;
        st.leader.find(v, e, store.s[v]!, store.cursor[v]!, st.leaderRange(v), store.ahead[v]!);
        if (st.leader.gap > c.idmMinGap + FOLLOW_SLACK && store.acc[v]! < DRIVE_OFF) mergeStops++;
      }
    }
    // 防死锁兜底只允许出现在无信号路口：先到先走的路口排队回溢时会互相等住，与信号灯无关（见决策记录"信号灯和让行标志的模拟"
    // 的影响）；信号路口里（在路口里互相避让的车）不能有
    if (st.junctions.deadlockBreaks !== breaks) {
      breaks = st.junctions.deadlockBreaks;
      const released = st.junctions.stuck.released;
      for (let v = 0; v < store.highWater; v++) {
        if (store.alive[v] !== 1) continue;
        if ((store.flags[v]! & FLAG_JUNCTION_FORCED) === 0 && !released.has(store.id[v]!)) continue;
        const conn = store.junctionEdge[v]!;
        if (st.signals.atSignal(conn)) forcedAtSignal++;
        unsignalized.add(st.g.edgeFromNode[conn]!);
      }
    }
    if (seed === 1 && autoSignals && k % 2 === 0) overlaps += bodyOverlaps(sim).length;
  }
  return { sim, s: sim.stats(), mergeStops, forcedAtSignal, unsignalized, probe, overlaps };
}

const SEEDS = [1, 2, 3];

/**
 * 快速路上等并线：完成出行数的基线，取 #118（环线放射式示例城市）之后同样配置的结果
 * 993、977、1004（模拟是确定的，与机器无关）。M5-P197 的旧布局关掉行人时为 1123、1072、1111：转弯车在横道前等人、
 * 感应控制按行人呼叫轮到没有车的相位、配时按行人最短绿灯加长（M5-P195），完成数少约 12%（M5-P198 种子 1～5 合计 −12.6%）。
 * 完成数按三个种子合计比：单个种子随路网里任何小改动有约 ±3.5% 的混沌波动（M5-P7 量了种子 1～12，合计只差 −0.04%），
 * 逐个种子比会让无关的改动随机地失败。
 */
const COMPLETED_BASELINE = [993, 977, 1004];

describe.runIf(FULL)('示例城市每分钟 300 次出行 10 分钟（种子 1～3 自动装灯，种子 1 另跑一次无信号）', () => {
  // 错过出口的车改去能到的出入口（M5-T14），原 engine/routing/nearestExit.test.ts
  it('错过出口改去能到的出入口：没有不可达', () => {
    for (const seed of SEEDS) {
      // 无信号只跑种子 1：种子 2、3 的无信号变体守的是同一条改路线规则
      for (const autoSignals of seed === 1 ? [false, true] : [true]) {
        const { s } = demoRun(seed, autoSignals);
        console.log(`demo 种子 ${seed}${autoSignals ? ' 自动装灯' : ' 无信号'}：完成 ${s.completedTrips}，改去能到的出入口 ${s.nearestExitReroutes}，不可达 ${s.unroutable}`);
        expect(s.unroutable).toBe(0);
        expect(s.lostVehicles).toBe(0);
      }
    }
  }, 600_000);

  // 想下匝道的车不在快速路车道内停车等并线（M5-T16），原 engine/ramp/demoCity.test.ts
  it('自动装灯：快速路左侧、中间车道上没有等并线的停车；完成出行数与改动前相当', () => {
    const runs = SEEDS.map((seed) => demoRun(seed, true));
    console.log(
      `示例城市每分钟 300 次 10 分钟（种子 1～3）：${runs.map((r) => `完成 ${r.s.completedTrips}，走错车道 ${r.s.wrongLaneReroutes}，等并线 ${r.mergeStops}`).join('；')}`,
    );
    for (const r of runs) {
      expect(r.mergeStops).toBe(0);
      expect(r.s.antiOverlap).toBe(0);
      expect(r.s.unroutable).toBe(0);
    }
    // 排不进出口的车错过出口、绕到别的出入口，出行变长，完成数允许略少
    const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
    expect(sum(runs.map((r) => r.s.completedTrips))).toBeGreaterThan(sum(COMPLETED_BASELINE) * 0.95);
  }, 600_000);

  // 原 sim/demoCity.test.ts 的验收档
  it('种子 1：信号路口不死锁、不闯红灯；记录与无信号相比的完成出行数', () => {
    const check = (r: DemoRun) => {
      const s = r.s;
      if (s.deadlockBreaks > 0) console.log(`防死锁兜底 ${s.deadlockBreaks} 次，都在无信号路口（节点 ${[...r.unsignalized].join('、')}）`);
      expect(r.forcedAtSignal).toBe(0);
      expect(s.antiOverlap).toBe(0);
      expect(s.redLightEntries).toBe(0);
      // 错过出口的车改去能到的出入口（M5-T14），不会被移除
      expect(s.unroutable).toBe(0);
      expect(r.sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
      return s;
    };
    const off = check(demoRun(1, false));
    const on = check(demoRun(1, true));
    const line = (s: SimStats) =>
      `完成 ${s.completedTrips}，路网上 ${s.vehicles} 辆，排队 ${s.queued}，平均车速 ${s.averageSpeed.toFixed(1)} m/s，不可达 ${s.unroutable}，` +
      `路口延误 ${s.junctionDelay.map((x) => x.toFixed(1)).join(' / ')} s（匝道 / 支路 / 次干路 / 主干路 / 快速路）`;
    console.log(`示例城市每分钟 300 次 10 分钟（${g!.signalCount} 个信号路口）
无信号：${line(off)}
自动装灯：${line(on)}`);
    // 自动配时改为三车道进口也用两相位、许可左转在路口里等空档后约为无信号的 76%（M4-B2，改之前 45%）；
    // M5-T9 改成双幅快速路和真实出入口后，种子 1 是 1652 / 2092 = 79%；M5-T15 改成三组立交、相邻立交之间贯通辅助车道后
    // 1622 / 1942 = 84%
    expect(on.completedTrips).toBeGreaterThan(0.7 * off.completedTrips);
  }, 600_000);

  // 走错车道（docs/modules/lane-change.md"目标车道"）。"改动前"指短进口道前不按再下一个转向选车道、寻路不加短进口道惩罚
  // （routing/laneFit.ts 的 targetNeed、shortfall、chainShortfall）。示例城市路口相距约 100 m 处的变道窗口只有十来米到二十几米
  // （转角半径按 GB 50647、人行横道从路缘石延长线后退，M5-P75），在这份几何上改动前种子 1～3 是 809 / 766 / 828，
  // 当时 193 / 176 / 247（完成出行 1636 / 1601 / 1646）。
  for (const seed of SEEDS) {
    it(`自动装灯，种子 ${seed}：走错车道都认得出，完成出行、防重叠正常`, () => {
      const { s, probe } = demoRun(seed, true);
      console.log(
        `种子 ${seed}：走错车道 ${s.wrongLaneReroutes}，完成 ${s.completedTrips}，变道 ${s.laneChanges}（强制 ${s.mandatoryLaneChanges}），` +
          `重新寻路 ${s.reroutes}，没认出 ${probe!.missed}\n${summarize(probe!.events)}`,
      );
      expect(probe!.missed).toBe(0);
      // 单个种子的完成出行有约 ±3.5% 的混沌波动（M5-P7），门槛取 COMPLETED_BASELINE 最少一个的约 93%
      expect(s.completedTrips).toBeGreaterThan(900);
      expect(s.antiOverlap).toBe(0);
    }, 600_000);
  }

  // 剩下的走错车道多是左转车道排满、直行驶入的车找不到空当（lane-change.md"限制"），单个种子波动大，所以按三个种子合计，
  // 改动前合计 2403。不加 chainShortfall 时合计 807（多出的主要是"右转驶入窗口 11 m 的进口、下一个路口直行、再下一个路口左转"）。
  // 门槛 800：示例城市 y = 200 北侧 x = 80 的右进右出支路（M5-P91）有两段固有的短并道，合计从 616 增到 750：
  // (200, 200) 西进口丁字路口到掉头段约 35 m，东行车要并到最左车道掉头，每个种子约 43 次；支路出口到 (0, 200) 约 29 m，
  // 出支路要在 (0, 200) 左转的车，每个种子约 25 次。
  // 门槛 1600：M5-P178 加高速公路和苜蓿叶后合计 555 → 1471。其中苜蓿叶集散车道的三个分流点（(−1936, 8) 西行快速路、
  // (−2592, −664) 北行和 (−2608, 664) 南行高速公路）合计 311 次，都是在最左车道到了分流点仍没换到集散车道
  // （样例场景 cloverleafCD 每分钟 60 次、种子 1～3 也有 90 次）；路网上的车从约 1370 辆增到约 1950 辆。
  // 门槛 1400：M5-P196、P197 行人让行后路口排队变长、进路口的车变少，合计 1245（关掉行人 1560），门槛按同样约 10% 的余量下调。
  // 门槛 1400：M5-P252 合并 P251 后 1424，M5-P249 加速度标定后 1505（长进口道上不提前换道的车只在末端约 220 m 的强制窗口里找不到空档）；
  // M5-P257 提前换道后 1388。剩下的主要是苜蓿叶集散车道进口：车已提前换到最右主线车道，最后一步换进减速车道时被出口排队挡住。
  it('自动装灯，种子 1～3 合计：走错车道不超过门槛', () => {
    const total = SEEDS.reduce((sum, seed) => sum + demoRun(seed, true).s.wrongLaneReroutes, 0);
    console.log(`种子 1～3 走错车道合计 ${total}`);
    // #118 换成环线放射式示例城市后合计 1382（513 / 435 / 434），门槛放到 1500 留约 8% 余量
    expect(total).toBeLessThan(1500);
  }, 600_000);

  // 变道画面不穿模（M5-P1），原 engine/laneChange/bodyOverlap.test.ts 验收档的示例城市。改动前 1896 车辆对·步
  it('自动装灯，种子 1：车身不相交', () => {
    const r = demoRun(1, true);
    console.log(`demo：变道 ${r.s.laneChanges} 次，车身相交 ${r.overlaps} 车辆对·步`);
    expect(r.overlaps).toBe(0);
  }, 600_000);

  // 混合车型（M5-P23）：游戏里的默认交通组成（含 12 m 的大货车、大客车）跑 10 分钟。门槛只定基本正确性，
  // 货车加速慢、车身长带来的延误和走错车道增加不设门槛，数字打印出来供比较
  it('默认交通组成，种子 1：不重叠、不超速、没有丢车、没有不可达', () => {
    const sim = new Simulation(g!, { demandPerMinute: 300, autoSignals: true, debugInvariants: true, vehicleMix: DEFAULT_VEHICLE_MIX }, 1);
    let overlaps = 0;
    for (let k = 0; k < 6000; k++) {
      sim.step();
      if (k % 2 === 0) overlaps += bodyOverlaps(sim).length;
    }
    const s = sim.stats();
    console.log(`demo 默认交通组成 种子 1：完成 ${s.completedTrips}，走错车道 ${s.wrongLaneReroutes}，防死锁 ${s.deadlockBreaks}，车身相交 ${overlaps} 车辆对·步`);
    expect(s.antiOverlap).toBe(0);
    expect(s.unroutable).toBe(0);
    expect(s.lostVehicles).toBe(0);
    // 种子 1 完成 919（M5-P196 让行人之后），门槛取约 93%
    expect(s.completedTrips).toBeGreaterThan(850);
    expect(sim.invariants).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  }, 600_000);
});
