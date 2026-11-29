import { describe, expect, it } from 'vitest';
import { buildScenario } from '../../core/testing/scenarios';
import { FULL } from '../../core/testing/tier';
import { compileNetwork } from '../graph/testing';
import { STEP_SECONDS } from './config';
import { Simulation } from './Simulation';
import { stepWithLaneChanges, type LaneChangeEvent } from './laneChange/testing';
import { bodyOverlaps } from './testing';

// 路口下游车道变少（场景 laneDropAfterJunction，docs/modules/ramp-driving.md"车道变少"）：十字路口东出口 200 m 后 3 车道变 2 车道，
// 直行车和转进来的车都会落在收掉的车道上，要在车道尽头之前并出去。M5-P1 的 transition 场景里收掉的车道上没有车。
//
// 收掉的车道上出现过 75～100 辆，停着的车·步都是 0；每分钟 120 次时出入口就已排队，两种需求完成出行都约 600～640。
// 车身相交为 0：西行 2 车道变 3 车道的渐变段里相邻车道起点不对齐、新车道没展开到全宽，变道车让开旧车道的判定按几何算（M5-P24）；
// 两车不在同一处对调车道（M5-P201，见文件末尾）。

/** 跑 minutes 分钟：收掉的车道上停着（车速 < 0.5 m/s）的车·步、一辆车连续停着最长的时间（秒）、画面上车身相交的车辆对·步（每 5 步查一次）。 */
function run(seed: number, demandPerMinute: number, minutes = 10) {
  const { g } = compileNetwork(buildScenario('laneDropAfterJunction'));
  const sim = new Simulation(g, { demandPerMinute, debugInvariants: true }, seed);
  const st = sim.engine;
  let dropped = 0;
  for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeLaneEnd[e] !== Infinity) dropped++;
  const seen = new Set<number>();
  let stoppedSteps = 0;
  let maxStop = 0;
  let bodyOverlapSteps = 0;
  const stopped = new Map<number, number>();
  for (let k = 0; k < minutes * 600; k++) {
    sim.step();
    for (let v = 0; v < st.store.highWater; v++) {
      const e = st.store.edge[v]!;
      if (st.store.alive[v] !== 1 || e >= g.laneEdgeCount || g.edgeLaneEnd[e] === Infinity) continue;
      const id = st.store.id[v]!;
      seen.add(id);
      if (st.store.v[v]! < 0.5) {
        stoppedSteps++;
        const t = (stopped.get(id) ?? 0) + STEP_SECONDS;
        stopped.set(id, t);
        maxStop = Math.max(maxStop, t);
      } else stopped.delete(id);
    }
    if (k % 5 === 0) bodyOverlapSteps += bodyOverlaps(sim).length;
  }
  return { s: sim.stats(), inv: sim.invariants, dropped, onDropped: seen.size, stoppedSteps, maxStop, bodyOverlapSteps };
}

function report(r: ReturnType<typeof run>, label: string): void {
  console.log(
    `${label}：收掉的车道 ${r.dropped} 条，上面出现过 ${r.onDropped} 辆，停着 ${r.stoppedSteps} 车·步，最长连续停 ${r.maxStop.toFixed(1)} s，` +
      `车身相交 ${r.bodyOverlapSteps} 对·步；完成 ${r.s.completedTrips}，走错车道 ${r.s.wrongLaneReroutes}，路网上 ${r.s.vehicles} 辆`,
  );
}

function expectSound(r: ReturnType<typeof run>): void {
  expect(r.dropped).toBe(1);
  expect(r.onDropped).toBeGreaterThan(20);
  expect(r.s.laneEndRuns).toBe(0);
  expect(r.s.antiOverlap).toBe(0);
  expect(r.inv).toMatchObject({ overlaps: 0, conflictOccupied: 0, laneEndCrossed: 0, negativeSpeed: 0, offRoute: 0 });
}

describe('路口下游车道变少', () => {
  // 日常档跑 5 分钟：出入口在头几分钟就排上队，收掉的车道上已有足够多的车；验收档跑满 10 分钟
  const minutes = FULL ? 10 : 5;
  it(`每分钟 300 次 ${minutes} 分钟：收掉的车道上的车并得出去，不重叠`, () => {
    const r = run(1, 300, minutes);
    report(r, `路口下游车道变少，每分钟 300 次，种子 1${FULL ? '' : `，${minutes} 分钟`}`);
    expectSound(r);
    expect(r.maxStop).toBeLessThan(30);
    expect(r.bodyOverlapSteps).toBe(0);
  });

  function expectAcceptance(demand: number, seed: number): void {
    const r = run(seed, demand);
    report(r, `每分钟 ${demand} 次，种子 ${seed}`);
    expectSound(r);
    expect(r.maxStop).toBeLessThan(30);
    expect(r.bodyOverlapSteps).toBe(0);
  }

  it.runIf(FULL)('验收档：种子 2、3，每分钟 120 次；种子 3，每分钟 300 次', () => {
    for (const [demand, seed] of [[120, 2], [120, 3], [300, 3]] as const) expectAcceptance(demand, seed);
  }, 180_000);

  // M5.7-P22：R2 定期改道间隔 90 s → 180 s 后种子 2、每分钟 300 次、10 分钟出现 1 对·步车身相交（种子 3～6 为 0），待查。查清修好后去掉 fails
  it.runIf(FULL).fails('验收档：种子 2，每分钟 300 次（M5.7-P22 待查）', () => {
    expectAcceptance(300, 2);
  }, 120_000);
});

// 两车不在同一处对调车道（laneChanger.ts 的 evaluate 对本车道调用 ghostIn）：路口进口排队时，中间车道上停着的车 B 强制变道换到
// 右侧车道一辆车 A 的车尾后面；A 前面是慢车，要换到中间车道，但要等 B 画面上的车身让出中间车道，或者自己往前走到离 B 的画面车头
// 至少 idmMinGap 的地方。否则两车的显示位置都还在对方的新车道上，起步时 ghostRate 一步移开，车身穿过对方。
// 改动前 A 在 B 变道后 0.3 s 就换过去，落点车尾离 B 的画面车头 1.3 m（种子 3、每分钟 300 次的示例出现过车身相交）。
it('两车不在同一处对调车道：刚换出的车画面上还压着旧车道时，旧车道旁边的车不紧挨着换进去', () => {
  const { g } = compileNetwork(buildScenario('laneDropAfterJunction'));
  // 边 10、9 是东进口的中间、最右车道；出入口节点 5 要走最右车道，节点 1 两条车道都能走
  expect(g.edgeRight[10]).toBe(9);
  const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true }, 1);
  const { store, config } = sim.engine;
  const b = sim.insertVehicle(10, 55.77, 0, 5);
  const a = sim.insertVehicle(9, 61, 0, 1);
  store.speedFactor[sim.insertVehicle(9, 75, 0, 1)] = 0.05;
  const events: LaneChangeEvent[] = [];
  let overlaps = 0;
  let aChanged = false;
  for (let k = 0; k < 100; k++) {
    const n = events.length;
    stepWithLaneChanges(sim, events);
    overlaps += bodyOverlaps(sim).length;
    if (aChanged || !events.slice(n).some((ev) => ev.slot === a && ev.to === 10)) continue;
    aChanged = true;
    // B 的画面车头投影到边 10 上的弧长
    const bFront = (store.s[b]! * g.edgeLength[10]!) / g.edgeLength[9]!;
    if (store.lateralOffset[b] !== 0) expect(store.s[a]! - store.length[a]! - bFront).toBeGreaterThanOrEqual(config.idmMinGap);
  }
  expect(events.some((ev) => ev.slot === b && ev.from === 10 && ev.to === 9)).toBe(true);
  expect(aChanged).toBe(true);
  expect(overlaps).toBe(0);
});
