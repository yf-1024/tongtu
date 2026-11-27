import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { addRoad, v } from '../../../core/testing/scenarios';
import { compileNetwork, compileScenario } from '../../graph/testing';
import { WALK_CROSSWALK, type WalkGraph } from '../../graph/walkTypes';
import { ROW_INTERVAL, START_RATE_PER_M, WALK_SPEED, type Walker } from '../pedestrians/pedestrians';
import { Simulation } from '../Simulation';
import { nodeAt, segmentBetween } from '../testing';
import { Crowding, crowdSpeedCap, serviceLevel } from './crowding';

// 人行道和横道的通行能力（docs/modules/walk-trips.md"通行能力"）。

const edgeOf = (w: WalkGraph, key: string): number => {
  const e = w.keys.indexOf(key);
  if (e < 0) throw new Error(`没有边 ${key}`);
  return e;
};

function run(sim: Simulation, seconds: number): void {
  for (let k = 0; k < Math.round(seconds * 10); k++) sim.step();
}

describe('人行道拥挤', () => {
  it('人均面积到速度上限和服务水平：按 CJJ 37 表 4.5.2 分级，连续、随人均面积单调', () => {
    expect(crowdSpeedCap(5)).toBe(Infinity);
    expect(crowdSpeedCap(2.0)).toBeCloseTo(1.1, 9);
    expect(crowdSpeedCap(1.2)).toBeCloseTo(1.0, 9);
    expect(crowdSpeedCap(0.5)).toBeCloseTo(0.8, 9);
    expect(crowdSpeedCap(0)).toBeCloseTo(0.3, 9);
    expect(crowdSpeedCap(3.99)).toBeCloseTo(1.5, 2);
    let prev = 0;
    for (let a = 0; a < 4; a += 0.01) {
      const c = crowdSpeedCap(a);
      expect(c).toBeGreaterThanOrEqual(prev);
      prev = c;
    }
    expect([serviceLevel(2.5), serviceLevel(2.0), serviceLevel(1.5), serviceLevel(0.8), serviceLevel(0.3)]).toEqual([1, 1, 2, 3, 4]);
  });

  it('服务水平按近 60 s 的平均人数：人一下子走上来不马上变级，一直待着才变', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    const w = compileNetwork(net).g.walk!;
    const e = edgeOf(w, 'ws1:L');
    const area = w.edgeLength[e]! * w.edgeWidth[e]!;
    const c = new Crowding(w);
    const n = Math.ceil(area / 0.4);
    for (let i = 0; i < n; i++) c.enter(e, 0);
    expect(c.level(e, 0)).toBe(1);
    expect(c.level(e, 600)).toBe(4);
    for (let i = 0; i < n; i++) c.leave(e, 600);
    expect(c.level(e, 1200)).toBe(1);
  });

  it('挤在一条短人行道上的人：先走上的按自由步速，后走上的走得慢；走完后计数清零', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(30, 0));
    const { g } = compileNetwork(net);
    const sim = new Simulation(g, { demandPerMinute: 0 }, 1);
    const walking = sim.engine.walking!;
    const e = edgeOf(g.walk!, 'ws1:L');
    const len = g.walk!.edgeLength[e]!;
    const s0 = 1;
    const s1 = len - 1;
    const n = 80;
    for (let i = 0; i < n; i++) walking.addTrip(0, e, s0, e, s1, 1.3, i);
    const free = (s1 - s0) / 1.3;
    run(sim, free + 0.2);
    // 第一个人走上时人均面积远大于 4 m²，按自由步速走到
    expect(sim.walkStats()!.completed).toBeGreaterThanOrEqual(1);
    expect(sim.walkStats()!.completed).toBeLessThan(n);
    run(sim, (s1 - s0) / 0.3);
    const s = sim.walkStats()!;
    expect(s.completed).toBe(n);
    expect(s.crowdSlowed).toBeGreaterThan(n / 2);
    expect(s.averageTripTime!).toBeGreaterThan(free * 1.1);
  });

  it('换图（同一张图）：路上的人沿用原来的速度，不重新算限速，因拥挤走慢的人次不变', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(30, 0));
    const { g } = compileNetwork(net);
    const sim = new Simulation(g, { demandPerMinute: 0 }, 1);
    const e = edgeOf(g.walk!, 'ws1:L');
    const len = g.walk!.edgeLength[e]!;
    for (let i = 0; i < 80; i++) sim.engine.walking!.addTrip(0, e, 1, e, len - 1, 1.3, i);
    run(sim, 5);
    const speeds = new Map([...sim.engine.walking!.persons].map(([id, p]) => [id, p.speed]));
    const slowed = sim.walkStats()!.crowdSlowed;
    expect(slowed).toBeGreaterThan(0);
    sim.setGraph(compileNetwork(net).g);
    const after = sim.engine.walking!.persons;
    expect(after.size).toBe(speeds.size);
    for (const [id, p] of after) expect(p.speed).toBe(speeds.get(id));
    expect(sim.walkStats()!.crowdSlowed).toBe(slowed);
  });
});

describe('横道起步率', () => {
  it('一群人同时到信号横道：按排起步，一排不超过 ⌊宽 ÷ 0.75⌋ 人、两排相隔不少于 0.75 s，一次行人绿灯不超过 宽 × 0.6 × 绿灯秒数；起步窗口过后行人绿灯期间仍起步；全部过完、到终点', () => {
    const { g, net } = compileScenario('cross');
    const w = g.walk!;
    const sim = new Simulation(g, { demandPerMinute: 0, walkMultiplier: 1 }, 1);
    const st = sim.engine;
    const seg = segmentBetween(net, nodeAt(net, v(-100, 0)), nodeAt(net, v(0, 0)));
    const n = 60;
    for (let i = 0; i < n; i++) st.walking!.addTrip(0, edgeOf(w, `ws${seg}:L`), 60, edgeOf(w, `ws${seg}:R`), 60, 1.3, i);
    const starts = new Map<number, Walker[]>();
    // 每个起步的人：这次行人绿灯的开始时刻和配时时长
    const greenOf = new Map<Walker, [number, number]>();
    const seen = new Set<Walker>();
    let late = 0;
    for (let k = 0; k < 6000 && sim.walkStats()!.completed < n; k++) {
      sim.step();
      st.pedestrians!.people.forEach((p, cw) => {
        if (!p) return;
        for (let i = 0; i < p.walking.length; i++) {
          const x = p.walking[i]!;
          if (seen.has(x)) continue;
          seen.add(x);
          expect(st.signals.walkGreenNow(cw)).toBe(true);
          if (!st.signals.walkOpen(cw, WALK_SPEED, 0.1)) late++;
          greenOf.set(x, [st.signals.walkGreenStart(cw), st.signals.walkGreenTime(cw)]);
          if (!starts.has(cw)) starts.set(cw, []);
          starts.get(cw)!.push(x);
        }
      });
    }
    expect(sim.walkStats()!.completed).toBe(n);
    expect(starts.size).toBeGreaterThan(0);
    expect(late).toBeGreaterThan(0);
    for (const [cw, list] of starts) {
      const e = w.edgeCrosswalk.indexOf(cw);
      expect(w.edgeKind[e]).toBe(WALK_CROSSWALK);
      const width = w.edgeWidth[e]!;
      const row = Math.max(1, Math.floor(width / 0.75));
      const byTime = new Map<number, number>();
      for (const x of list) byTime.set(x.start, (byTime.get(x.start) ?? 0) + 1);
      for (const c of byTime.values()) expect(c).toBeLessThanOrEqual(row);
      const times = [...byTime.keys()].sort((a, b) => a - b);
      for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(ROW_INTERVAL - 1e-6);
      // 绿灯开头排队的人一排排连着起步：第一次绿灯里有满排
      expect(Math.max(...byTime.values())).toBe(row);
      const perGreen = new Map<number, { n: number; green: number; last: number }>();
      for (const x of list) {
        const [from, green] = greenOf.get(x)!;
        const r = perGreen.get(from) ?? { n: 0, green, last: from };
        r.n++;
        r.last = Math.max(r.last, x.start);
        perGreen.set(from, r);
      }
      for (const [from, r] of perGreen) expect(r.n).toBeLessThanOrEqual(width * START_RATE_PER_M * Math.max(r.green, r.last - from + 0.1) + 1e-6);
    }
    // 60 人都走同一条横道；人行道上挤着走得慢，到横道端的时刻分散开，排队仍多于一排
    const max = Math.max(...[...starts.values()].map((l) => l.length));
    expect(max).toBe(n);
    expect(st.pedestrians!.maxQueue).toBeGreaterThan(10);
    const r = st.pedestrians!.readings(nodeAt(net, v(0, 0))).find((x) => x.crossed > 0)!;
    expect(r.maxWait).toBeGreaterThan(r.averageWait!);
  });
});
