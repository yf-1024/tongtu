import { describe, expect, it } from 'vitest';
import { ACCEPT } from '../core/testing/tier';
import { compileScenario, newSimulation } from './graph/testing';
import { FLAG_JUNCTION_FORCED } from './engine/vehicles';

// 示例城市上的模拟（按道路等级自动装灯）。放在 sim 下：core 不能依赖 sim。

describe('示例城市的模拟', () => {
  // 出入口在地图边界上（M5-P178），从边界开进城要两三分钟：日常档跑 6 分钟，验收档跑 10 分钟
  const seconds = ACCEPT ? 600 : 360;
  it(`每分钟 120 次出行跑 ${seconds / 60} 分钟：多个出入口进出，高架和匝道上有车，信号路口没有兜底`, () => {
    const compiled = compileScenario('demo');
    const { net, g } = compiled;
    const sim = newSimulation(compiled, { demandPerMinute: 120 }, 1);
    expect(sim.stats().gateways).toBeGreaterThanOrEqual(12);
    const st = sim.engine.store;
    const origins = new Set<number>();
    const dests = new Set<number>();
    let onExpressway = 0;
    let onRamp = 0;
    let breaks = 0;
    let forcedAtSignal = 0;
    const brokenAt = new Set<number>();
    for (let t = 0; t < seconds; t += 5) {
      for (let k = 0; k < 50; k++) {
        sim.step();
        // 兜底只允许在无信号路口（同 demoCityLoad.test.ts）：先到先走、斑马线让行的路口排队回溢时会互相等住
        const j = sim.engine.junctions;
        if (j.deadlockBreaks === breaks) continue;
        breaks = j.deadlockBreaks;
        for (let v = 0; v < st.highWater; v++) {
          if (st.alive[v] !== 1) continue;
          if ((st.flags[v]! & FLAG_JUNCTION_FORCED) === 0 && !j.stuck.released.has(st.id[v]!)) continue;
          const conn = st.junctionEdge[v]!;
          if (sim.engine.signals.atSignal(conn)) forcedAtSignal++;
          brokenAt.add(g.edgeFromNode[conn]!);
        }
      }
      for (let i = 0; i < st.highWater; i++) {
        if (!st.alive[i]) continue;
        origins.add(st.origin[i]!);
        dests.add(st.dest[i]!);
        const seg = net.getSegment(g.edgeSegment[st.edge[i]!]!)!;
        if (seg.crossSectionId === 'ramp-1-8m') onRamp++;
        // 只数高架段（两端都在 8 m）上的车
        if (seg.crossSectionId === 'expressway-1way-3' && net.getNode(seg.start)!.elevation === 8 && net.getNode(seg.end)!.elevation === 8) {
          onExpressway++;
        }
      }
    }
    const s = sim.stats();
    const merges = sim.engine.laneChanger.ramp.merges;
    console.log(
      `示例城市每分钟 120 次 ${seconds / 60} 分钟：完成 ${s.completedTrips}，出发地 ${origins.size}，目的地 ${dests.size}，高架上 ${onExpressway}，匝道上 ${onRamp}，` +
        `加速车道汇入 ${merges}，红灯驶入 ${s.redLightEntries}`,
    );
    // 入口是加速车道上的变道汇入（M5-T4），不是路口
    expect(merges).toBeGreaterThan(0);
    // 种子 1 在 6 分钟时完成 80 次（#118 环线放射式示例城市；10 分钟的数在验收档跑）
    expect(s.completedTrips).toBeGreaterThan(ACCEPT ? 400 : 60);
    expect(origins.size).toBeGreaterThanOrEqual(10);
    expect(dests.size).toBeGreaterThanOrEqual(10);
    expect(onExpressway).toBeGreaterThan(0);
    expect(onRamp).toBeGreaterThan(0);
    expect(s.antiOverlap).toBe(0);
    if (s.deadlockBreaks > 0) console.log(`防死锁兜底 ${s.deadlockBreaks} 次，路口节点 ${[...brokenAt].join('、')}`);
    expect(forcedAtSignal).toBe(0);
    expect(s.unroutable).toBe(0);
    expect(s.redLightEntries).toBe(0);
  });

  // 每分钟 300 次 10 分钟（信号路口不死锁、不闯红灯）在 demoCityLoad.test.ts，与别的示例城市检查共用模拟
});
