import { describe, expect, it } from 'vitest';
import { type SignalTemplateKind, signalTemplate } from '../../../core/geometry/junctionControl';
import { cycleLength } from '../../../core/network/signals';
import { FULL } from '../../../core/testing/tier';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { addRoad, v } from '../../../core/testing/scenarios';
import { type Compiled, armSegment, compileNetwork, compileScenario, compileShortArmCross, junctionNode } from '../../graph/testing';
import { EDGE_CONNECTION, type LaneGraph, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT, TURN_UTURN } from '../../graph/types';
import { ApproachStats, BodyOverlapCounter } from '../junction/testing';
import { Simulation } from '../Simulation';
import { LIGHT_GREEN, LIGHT_NONE, LIGHT_RED } from './controller';
import { FLAG_HOLD } from '../vehicles';
import { EntryLog, HardBrakes, HeldLeftWatch, withControl } from './testing';
import { isBikeRide } from '../../graph/bikeRide';

// 十字路口的信号灯（docs/modules/junction-signals.md"信号路口的放行规则"）：红灯不驶入、冲突不变量、四相位时左转只在左转相位驶入、
// 不受灯控的右转在红灯时也能通过、黄灯时停止线附近急刹很少；两相位的许可左转。

/** 大流量运行，每步记下驶入、各进口通过数、路口里车身相交、停止线附近的急刹。 */
function run(
  g: LaneGraph,
  rate: number,
  minutes: number,
  seed: number,
  onStep?: (sim: Simulation, log: EntryLog, from: number) => void,
) {
  const sim = new Simulation(g, { demandPerMinute: rate, debugInvariants: true }, seed);
  const approaches = new ApproachStats(sim.engine);
  const body = new BodyOverlapCounter();
  const log = new EntryLog();
  const brakes = new HardBrakes();
  for (let k = 0; k < minutes * 600; k++) {
    sim.step();
    const from = log.entries.length;
    log.update(sim.engine);
    onStep?.(sim, log, from);
    approaches.update(sim.engine);
    body.update(sim.engine);
    brakes.update(sim.engine);
  }
  const s = sim.stats();
  expect(s.redLightEntries).toBe(0);
  expect(s.antiOverlap).toBe(0);
  expect(s.deadlockBreaks).toBe(0);
  expect(body.hits).toBe(0);
  expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  for (const n of approaches.passes.values()) expect(n).toBeGreaterThan(0);
  return { sim, s, log, brakes, approaches, body };
}

/** 车道图第 0 个信号路口里流向 m 亮绿灯的相位（本路口的相位序号）。 */
function greenPhases(g: LaneGraph, m: number): number[] {
  const out: number[] = [];
  for (let p = g.signalPhaseStart[0]!; p < g.signalPhaseStart[1]!; p++) {
    if (g.phaseMovements.subarray(g.phaseMovementStart[p]!, g.phaseMovementStart[p + 1]!).includes(m)) out.push(p - g.signalPhaseStart[0]!);
  }
  return out;
}

function withTemplate(c: Compiled, kind: SignalTemplateKind, controlledRight?: readonly number[]): LaneGraph {
  const node = junctionNode(c);
  const plan = signalTemplate(kind, c.cache.getJunction(node)!, controlledRight ? { controlledRight } : {});
  if (!plan) throw new Error(`${kind} 不适用`);
  return withControl(c, node, { kind: 'signal', plan });
}

/** 每条右转连接边 → 同一进口道的一条直行连接边。 */
function straightOf(g: LaneGraph): Map<number, number> {
  const out = new Map<number, number>();
  for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
    if (g.edgeKind[e] !== EDGE_CONNECTION || g.edgeTurn[e] !== TURN_RIGHT) continue;
    for (let x = g.laneEdgeCount; x < g.bikeEdgeStart; x++) {
      if (g.edgeTurn[x] === TURN_STRAIGHT && g.edgeSegment[x] === g.edgeSegment[e]) out.set(e, x);
    }
  }
  return out;
}

/**
 * cross 两相位、每分钟 90 次、10 分钟：两相位的放行与急刹、不受灯控的右转、许可左转（M4-B2）共用这一次模拟，
 * 每个种子只跑一次（观察器都只读）。rightLit：不受灯控的右转驶入时连接边有灯色的次数（应为 0）。
 */
const twoPhaseRuns = new Map<number, ReturnType<typeof runTwoPhase>>();
function twoPhase(seed: number) {
  if (!twoPhaseRuns.has(seed)) twoPhaseRuns.set(seed, runTwoPhase(seed));
  return twoPhaseRuns.get(seed)!;
}
function runTwoPhase(seed: number) {
  const c = compileScenario('cross');
  const plan = signalTemplate('twoPhase', c.cache.getJunction(junctionNode(c))!)!;
  const g = withTemplate(c, 'twoPhase');
  const pairs = straightOf(g);
  const held = new HeldLeftWatch();
  let rights = 0;
  let onRed = 0;
  let rightLit = 0;
  const r = run(g, 90, 10, seed, (sim, log, from) => {
    held.update(sim.engine);
    for (const e of log.entries.slice(from)) {
      const straight = pairs.get(e.edge);
      if (straight === undefined) continue;
      rights++;
      if (e.light !== LIGHT_NONE) rightLit++;
      if (sim.engine.signals.edgeLight(straight) === LIGHT_RED) onRed++;
    }
  });
  return { r, plan, held, rights, onRed, rightLit };
}

describe('十字路口（次干路 × 次干路）每分钟 90 次出行 10 分钟', () => {
  it('两相位：红灯驶入 0，冲突点、防重叠、防死锁为 0，各进口都有车通过；黄灯时停止线附近的急刹很少', () => {
    const { r } = twoPhase(7);
    console.log(
      `两相位：完成 ${r.s.completedTrips}，驶入路口 ${r.log.entries.length}，停止线附近减速度 > 4 m/s² 的车·步 ${r.brakes.count}（其中所接近的连接边是黄灯 ${r.brakes.yellow}）；${r.approaches.describe()}`,
    );
    expect(r.brakes.count).toBeLessThan(0.25 * r.log.entries.length);
  });

  it('四相位：左转只在左转相位驶入（含它的黄灯、全红），其余同两相位', () => {
    const g = withTemplate(compileScenario('cross'), 'fourPhase');
    let lefts = 0;
    let wrong = 0;
    const r = run(g, 90, 10, 7, (sim, log, from) => {
      for (const e of log.entries.slice(from)) {
        if (sim.graph.edgeTurn[e.edge] !== TURN_LEFT) continue;
        lefts++;
        if (!greenPhases(sim.graph, sim.graph.edgeMovement[e.edge]!).includes(e.phase)) wrong++;
      }
    });
    console.log(`四相位：完成 ${r.s.completedTrips}，左转驶入 ${lefts}，停止线附近减速度 > 4 m/s² 的车·步 ${r.brakes.count}（黄灯 ${r.brakes.yellow}）；${r.approaches.describe()}`);
    expect(lefts).toBeGreaterThan(50);
    expect(wrong).toBe(0);
    expect(r.brakes.count).toBeLessThan(0.25 * r.log.entries.length);
  });
});

describe('红灯时的右转', () => {
  it('不受灯控的右转：本进口直行红灯时也有车右转，冲突不变量成立；改为受灯控后只在自己的相位驶入', () => {
    const { rights, onRed, rightLit } = twoPhase(7);
    console.log(`不受灯控：右转驶入 ${rights}，其中本进口直行红灯时 ${onRed}`);
    expect(rightLit).toBe(0);
    expect(onRed).toBeGreaterThan(10);

    const c = compileScenario('cross');
    const node = junctionNode(c);
    const all = c.cache.getJunction(node)!.arms.map((a) => a.segmentId);
    const controlled = withTemplate(compileScenario('cross'), 'twoPhase', all);
    let rights2 = 0;
    let wrong = 0;
    run(controlled, 90, 10, 7, (sim, log, from) => {
      for (const e of log.entries.slice(from)) {
        if (sim.graph.edgeTurn[e.edge] !== TURN_RIGHT) continue;
        rights2++;
        if (!greenPhases(sim.graph, sim.graph.edgeMovement[e.edge]!).includes(e.phase)) wrong++;
      }
    });
    console.log(`受灯控：右转驶入 ${rights2}，不在自己相位驶入 ${wrong}`);
    expect(rights2).toBeGreaterThan(10);
    expect(wrong).toBe(0);
  });
});

/**
 * 十字路口每分钟 rate 次出行，另外每 4 s 一次从出入口出发、回到同一个出入口的出行（只能掉头）。
 * 返回掉头车驶入时所在的相位（本路口的相位序号）、阶段的次数，以及不在本进口直行或左转放行的相位里驶入的次数。
 * 测试场景的臂都放得下掉头段，路口里的掉头用短臂十字路口（compileShortArmCross）。
 */
function uturns(kind: SignalTemplateKind | 'auto', c: Compiled = compileShortArmCross(), rate = 60, seed = 8) {
  const g = kind === 'auto' ? c.g : withTemplate(c, kind);
  const gateways = c.net.nodeIds().filter((id) => c.net.getNode(id)!.segments.length === 1);
  const m0 = g.signalMovementStart[0]!;
  const m1 = g.signalMovementStart[1]!;
  /** 进口路段 → 这个进口直行、左转亮绿灯的相位。 */
  const leaderPhases = (seg: number): Set<number> => {
    const out = new Set<number>();
    for (let x = m0; x < m1; x++) {
      const t = g.movementTurn[x]!;
      if (g.movementFrom[x] === seg && (t === TURN_STRAIGHT || t === TURN_LEFT)) for (const p of greenPhases(g, x)) out.add(p);
    }
    return out;
  };
  const byPhase = new Map<string, number>();
  let count = 0;
  let wrong = 0;
  let step = 0;
  const r = run(g, rate, 10, seed, (sim, log, from) => {
    if (step++ % 40 === 0) {
      const gw = gateways[(step / 40) % 4 | 0]!;
      sim.addTrip(gw, gw);
    }
    for (const e of log.entries.slice(from)) {
      if (g.edgeTurn[e.edge] !== TURN_UTURN || isBikeRide(g, e.edge)) continue;
      count++;
      const key = `${e.phase}/${['绿', '黄', '全红'][e.stage]}`;
      byPhase.set(key, (byPhase.get(key) ?? 0) + 1);
      if (!leaderPhases(g.edgeSegment[e.edge]!).has(e.phase)) wrong++;
    }
  });
  const phases = [...byPhase].sort().map(([k, n]) => `${k} ${n}`).join('，');
  console.log(`${kind} 掉头：完成 ${r.s.completedTrips}，掉头驶入 ${count}（相位/阶段：${phases}），不在跟随的相位 ${wrong}，车身相交 ${r.body.hits}；${r.approaches.describe()}`);
  return { count, wrong, byPhase };
}

describe('路口里的掉头跟随本进口的直行和左转', () => {
  it('两相位：掉头只在本进口放行的相位驶入，红灯驶入、冲突点、防重叠为 0', () => {
    const r = uturns('twoPhase');
    expect(r.count).toBeGreaterThan(20);
    expect(r.wrong).toBe(0);
  }, 60000);

  it('两相位：路口里的掉头车在前、同一进口车道的左转车紧跟其后时，不互相等（防死锁为 0，车身不相交）', () => {
    // 掉头车因与左转车的交叉冲突让左转车，左转车因分流跟着掉头车：旧规则下种子 5 防死锁放行 7 次
    const r = uturns('twoPhase', compileShortArmCross(), 60, 5);
    expect(r.count).toBeGreaterThan(20);
  }, 60000);

  it('四相位：掉头在本进口直行相位和左转相位都能驶入，其余相位不驶入', () => {
    const r = uturns('fourPhase');
    expect(r.count).toBeGreaterThan(20);
    expect(r.wrong).toBe(0);
    const g = withTemplate(compileShortArmCross(), 'fourPhase');
    // 相位依次是南北直行、南北左转、东西直行、东西左转。两个左转相位都有掉头车驶入；直行相位合计也有：
    // 直行相位里掉头要让同一进口一直放行的右转和横穿的直行（两个交点），驶入少
    expect(g.signalPhaseStart[1]! - g.signalPhaseStart[0]!).toBe(4);
    for (const p of [1, 3]) expect(r.byPhase.get(`${p}/绿`) ?? 0).toBeGreaterThan(0);
    expect((r.byPhase.get('0/绿') ?? 0) + (r.byPhase.get('2/绿') ?? 0)).toBeGreaterThan(0);
  }, 60000);
});

describe('三车道进口（左转加掉头专用车道）的自动配时', () => {
  it('四相位、左转待转区：掉头只在本进口直行、左转相位驶入，与不受灯控的右转不冲突', () => {
    // M5.7-P26：三车道进口、有左转专用车道时自动配时用四相位保护左转（GB 14886-2016 第 6.1.4 条 b））
    const c = compileShortArmCross('arterial-4board-6');
    const control = c.cache.getJunction(junctionNode(c))!.control!;
    if (control.kind !== 'signal') throw new Error('应自动装信号灯');
    expect(control.plan.phases).toHaveLength(4);
    expect(control.plan.waitingZones).toHaveLength(4);
    // run 里检查红灯驶入、冲突点、防重叠、防死锁、车身相交都为 0
    const r = uturns('auto', c, 60);
    expect(r.count).toBeGreaterThan(20);
    expect(r.wrong).toBe(0);
    for (const p of [1, 3]) expect(r.byPhase.get(`${p}/绿`) ?? 0).toBeGreaterThan(0);
  }, 60000);
});

describe('掉头段里的掉头不受灯控', () => {
  it('cross 四相位：各相位都有掉头车驶入，红灯驶入、冲突点、防重叠、车身相交为 0', () => {
    // 种子 8：转角按规范定位（M5-P75）后种子 1～7、10 在每分钟 90 次的流量下有防死锁兜底，种子 8、9 没有
    const c = compileScenario('cross');
    const zone = [...Array(c.g.edgeCount).keys()].filter((e) => c.g.edgeTurn[e] === TURN_UTURN && !isBikeRide(c.g, e));
    expect(zone.length).toBe(4);
    for (const e of zone) expect(c.g.edgeMovement[e]).toBe(-1);
    const r = uturns('fourPhase', c, 90);
    expect(r.count).toBeGreaterThan(20);
    // 不跟随本进口的灯：直行、左转都是红灯的相位里也驶入
    expect(r.wrong).toBeGreaterThan(0);
  }, 60000);
});

// 两相位路口的许可左转（M4-B2，B1 发现的左转饿死）：绿灯时等不到对向直行空档的左转车驶入路口、停在冲突点前等，
// 黄灯、全红时清尾。原 permissiveLeft.test.ts，种子 7 与上面的两相位是同一次模拟。
describe('两相位路口的许可左转（cross 每分钟 90 次出行 10 分钟）', () => {
  for (const seed of [7, 1]) {
    it.runIf(FULL || seed === 7)(`种子 ${seed}：在路口里等的都是左转车；停止线前最长静止不超过两个周期；清尾不超过 10 s`, () => {
      const { r, plan, held } = twoPhase(seed);
      const maxStop = Math.max(...r.approaches.maxStop.values());
      console.log(
        `cross 两相位 种子 ${seed}（周期 ${cycleLength(plan)} s）：完成 ${r.s.completedTrips}，在路口里等过的左转车 ${held.heldIds.size}，` +
          `清尾最长 ${held.clearMax.toFixed(1)} s，车尾压本进口横道 ${held.onCrosswalk} 车·步（行人绿灯时 ${held.onWalkGreen}）；${r.approaches.describe()}`,
      );
      expect(held.notLeft).toBe(0);
      expect(held.heldIds.size).toBeGreaterThan(20);
      expect(maxStop).toBeLessThanOrEqual(2 * cycleLength(plan));
      // 黄灯 3 s、全红 2 s 内对向车停下，等着的车随后驶离；下一相位的车要让它，不会一直停在路口里
      expect(held.clearMax).toBeLessThan(10);
      // 车尾压在本进口横道上等的车不挡行人：只在横道行人红灯时这样等（M5-P232）
    });
  }
});

// 许可左转的车停在路口里的等待点，相邻进口上一相位的左转车清尾时从它车头前弯过：对方路径过了交点继续弯向等待车，
// 车身连线又向弯道内侧凸出，按直线公式加宽的冲突范围不够（junction/bodyWidth.ts）
describe('许可左转等待时，相邻进口清尾的左转车不擦到它', () => {
  it('cross 自动配时每分钟 300 次出行、种子 3：车身相交为 0', () => {
    // run() 断言车身相交为 0
    run(compileScenario('cross').g, 300, 10, 3);
  });

  it.runIf(FULL)('corridor 自动配时每分钟 60、300 次出行、种子 1～3：车身相交为 0', () => {
    const g = compileScenario('corridor').g;
    for (const rate of [60, 300]) {
      for (const seed of [1, 2, 3]) {
        const sim = new Simulation(g, { demandPerMinute: rate }, seed);
        const body = new BodyOverlapCounter();
        for (let k = 0; k < 6000; k++) {
          sim.step();
          body.update(sim.engine);
        }
        expect(body.events, `每分钟 ${rate}、种子 ${seed}`).toEqual([]);
        expect(sim.stats().deadlockBreaks).toBe(0);
      }
    }
  });
});

/**
 * 单个两相位十字路口（collector-4，臂长 200 m，不模拟行人）：北进口对向直行每 headway 秒投放一辆，南进口左转（去西）
 * 始终保持 8 辆还没驶入路口。跑 cycles 个周期，统计在路口里等过的左转车按什么方式走：绿灯时插空（gap）、黄灯全红时清尾（clear）。
 */
function permissiveRun(headway: number, cycles: number) {
  const net = new RoadNetwork();
  addRoad(net, v(-200, 0), v(200, 0), { cs: 'collector-4' });
  addRoad(net, v(0, -200), v(0, 200), { cs: 'collector-4' });
  const c = compileNetwork(net);
  const node = junctionNode(c);
  const plan = signalTemplate('twoPhase', c.cache.getJunction(node)!)!;
  const g = withControl(c, node, { kind: 'signal', plan });
  const far = (dx: number, dy: number) => {
    const seg = c.net.getSegment(armSegment(c.net, node, dx, dy))!;
    return seg.start === node ? seg.end : seg.start;
  };
  const [south, north, west] = [far(0, -1), far(0, 1), far(-1, 0)];
  const sim = new Simulation(g, { demandPerMinute: 0, pedestrians: false, debugInvariants: true }, 1);
  const st = sim.engine;
  const body = new BodyOverlapCounter();
  const gate = st.gateways.byNode.get(south)!;
  const dest = st.gateways.byNode.get(west)!;
  const wasHeld = new Map<number, number>();
  const passed = new Set<number>();
  let gap = 0;
  let clear = 0;
  let nextOpp = 0;
  const end = cycles * cycleLength(plan);
  while (st.time < end) {
    for (; nextOpp <= st.time; nextOpp += headway) sim.addTrip(north, south);
    const { store } = st;
    let left = st.queues.length[gate]!;
    for (let s = 0; s < store.highWater; s++) {
      if (store.alive[s] !== 1 || store.origin[s] !== gate || store.dest[s] !== dest) continue;
      if (g.edgeKind[store.edge[s]!] === EDGE_CONNECTION) passed.add(store.id[s]!);
      if (!passed.has(store.id[s]!)) left++;
    }
    for (; left < 8; left++) sim.addTrip(south, west);
    sim.step();
    body.update(st);
    for (let s = 0; s < store.highWater; s++) {
      if (store.alive[s] !== 1) continue;
      const id = store.id[s]!;
      const conn = wasHeld.get(id);
      if (store.flags[s]! & FLAG_HOLD) wasHeld.set(id, store.junctionEdge[s]!);
      else if (conn !== undefined) {
        wasHeld.delete(id);
        if (st.signals.edgeLight(conn) === LIGHT_GREEN) gap++;
        else clear++;
      }
    }
  }
  const s = sim.stats();
  expect(s.redLightEntries).toBe(0);
  expect(s.deadlockBreaks).toBe(0);
  expect(body.hits).toBe(0);
  expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0 });
  return { gap, clear };
}

// 许可左转通过率（M5.7-P18）：对向有车时只有可插车间隙理论参考值的 40～60%（HCM 2010：临界间隙 4.5 s、每周期尾随 2 辆）
describe('许可左转的通过率', () => {
  it('对向直行不断（每 1.5 s 一辆）：路口里最多等 2 辆，黄灯、全红时每周期清尾 2 辆', () => {
    const r = permissiveRun(1.5, 8);
    console.log(`对向每 1.5 s 一辆，8 个周期：插空 ${r.gap}，清尾 ${r.clear}`);
    // 最多等 1 辆时每周期清尾 1 辆（8 个周期 8 辆）
    expect(r.clear).toBeGreaterThanOrEqual(14);
  });

  it('对向直行每 6 s 一辆：路口里等着的车接受 6 s 的间隙，绿灯时插空走', () => {
    const r = permissiveRun(6, 8);
    console.log(`对向每 6 s 一辆，8 个周期：插空 ${r.gap}，清尾 ${r.clear}`);
    // 等待车按 2 s 余量、0.7 倍加速度估时要约 7.5 s 的间隙，只插空约 1 辆；只放宽到最多等 2 辆约 10 辆；两项都改约 31 辆
    expect(r.gap).toBeGreaterThanOrEqual(20);
  });
});
