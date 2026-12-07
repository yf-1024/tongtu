import { describe, expect, it } from 'vitest';
import { ACCEPT } from '../../../core/testing/tier';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { planRemoveSegment } from '../../../core/network/operations';
import { addRoad, planRoad, v } from '../../../core/testing/scenarios';
import { compileNetwork, compileScenario } from '../../graph/testing';
import { WALK_CROSSWALK, WALK_SIDEWALK, type WalkGraph } from '../../graph/walkTypes';
import { Random, WALK_STREAM, deriveSeed } from '../random';
import { Simulation } from '../Simulation';
import { gridWithGateways, nodeAt, segmentBetween } from '../testing';
import { WalkPlaces, walkPointAt } from './walkPlaces';
import { WalkSearch } from './walkSearch';

// 步行出行（docs/modules/walk-trips.md）：出行生成、寻路、事件驱动的移动、过街接入、换图。

const edgeOf = (w: WalkGraph, key: string): number => {
  const e = w.keys.indexOf(key);
  if (e < 0) throw new Error(`没有边 ${key}`);
  return e;
};

/** 路线相邻两项在同一个顶点上首尾相接。 */
function expectConnected(w: WalkGraph, route: readonly number[]): void {
  for (let i = 0; i + 1 < route.length; i++) {
    const a = route[i]!;
    const b = route[i + 1]!;
    const aEnd = (a & 1) === 0 ? w.edgeTo[a >> 1] : w.edgeFrom[a >> 1];
    const bStart = (b & 1) === 0 ? w.edgeFrom[b >> 1] : w.edgeTo[b >> 1];
    expect(aEnd).toBe(bStart);
  }
}

function run(sim: Simulation, seconds: number): void {
  for (let k = 0; k < Math.round(seconds * 10); k++) sim.step();
}

describe('步行出行', () => {
  it('倍数为 0：不生成出行、不取步行的随机数，横道上是泊松到达', () => {
    const { g } = compileScenario('cross');
    const sim = new Simulation(g, { demandPerMinute: 30 }, 1);
    run(sim, 60);
    expect(sim.walkStats()!.departed).toBe(0);
    expect(sim.engine.pedestrians!.poissonArrivals).toBe(true);
    expect(sim.engine.walking!.rng.nextU32()).toBe(new Random(deriveSeed(1, WALK_STREAM)).nextU32());
    expect(sim.engine.pedestrians!.crossings).toBeGreaterThan(0);
  });

  it('路网上的行人满了就不再生成新出行，只计入 overflow；人走完后恢复', () => {
    const { g } = compileScenario('cross');
    const sim = new Simulation(g, { demandPerMinute: 30, walkMultiplier: 20 }, 1);
    const walking = sim.engine.walking!;
    walking.maxWalkers = 10;
    run(sim, 60);
    const s = sim.walkStats()!;
    expect(s.walkers).toBeLessThanOrEqual(10);
    expect(s.overflow).toBeGreaterThan(0);
    const departed = s.departed;
    walking.maxWalkers = 1000;
    run(sim, 60);
    expect(sim.walkStats()!.departed).toBeGreaterThan(departed + 10);
  });

  it('起终点：小段都在人行道上，终点中点离起点的直线距离在要求的区间里', () => {
    const { g } = gridWithGateways(4, 200, 50);
    const w = g.walk!;
    const places = new WalkPlaces(g, w);
    expect(places.count).toBeGreaterThan(0);
    for (let i = 0; i < places.count; i++) expect(w.edgeKind[places.edge[i]!]).toBe(WALK_SIDEWALK);
    const rng = new Random(3);
    const at = { x: 0, y: 0 };
    const to = { x: 0, y: 0 };
    let found = 0;
    for (let k = 0; k < 200; k++) {
      const o = places.pickPiece(rng);
      walkPointAt(w, places.edge[o]!, places.s0[o]!, at);
      const d = 100 + k * 3;
      const n = places.pickNear(at.x, at.y, 0.8 * d, 1.2 * d, rng);
      if (n < 0) continue;
      found++;
      walkPointAt(w, places.edge[n]!, (places.s0[n]! + places.s1[n]!) / 2, to);
      const dist = Math.hypot(to.x - at.x, to.y - at.y);
      // 起点取的是小段起端，终点按小段中点判断：误差不超过半个小段
      expect(dist).toBeGreaterThan(0.8 * d - 13);
      expect(dist).toBeLessThan(1.2 * d + 13);
    }
    expect(found).toBeGreaterThan(150);
  });

  it('寻路：到马路对面要经过横道，路线首尾相接；两块不连通的路网之间不可达', () => {
    const { g, net } = compileScenario('cross');
    const w = g.walk!;
    const seg = segmentBetween(net, nodeAt(net, v(-100, 0)), nodeAt(net, v(0, 0)));
    const left = edgeOf(w, `ws${seg}:L`);
    const right = edgeOf(w, `ws${seg}:R`);
    const waits = new Float64Array(w.edgeCount);
    const search = new WalkSearch(w, waits);
    expect(search.search(left, 85, right, 85, 1.3, 1)).toBe(true);
    expect(search.route[0]! >> 1).toBe(left);
    expect(search.route[search.route.length - 1]! >> 1).toBe(right);
    expect(search.route.some((x) => w.edgeKind[x >> 1] === WALK_CROSSWALK)).toBe(true);
    expectConnected(w, search.route);
    // 横道都不能走时绕过断头到对面
    for (let e = 0; e < w.edgeCount; e++) if (w.edgeKind[e] === WALK_CROSSWALK) waits[e] = Infinity;
    const around = new WalkSearch(w, waits);
    expect(around.search(left, 85, right, 85, 1.3, 1)).toBe(true);
    expect(around.route.some((x) => w.edgeKind[x >> 1] === WALK_CROSSWALK)).toBe(false);
    expectConnected(w, around.route);

    const apart = new RoadNetwork();
    addRoad(apart, v(0, 0), v(200, 0));
    addRoad(apart, v(0, 500), v(200, 500));
    const c = compileNetwork(apart);
    const sim = new Simulation(c.g, { demandPerMinute: 0 }, 1);
    const wa = c.g.walk!;
    expect(sim.engine.walking!.addTrip(0, edgeOf(wa, 'ws1:L'), 50, edgeOf(wa, 'ws2:L'), 10, 1.3, 1)).toBe(-1);
    expect(sim.walkStats()!.unreachable).toBe(1);
  });

  it('事件移动：沿一条人行道匀速走，按速度到达，绕行系数为 1', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0));
    const { g } = compileNetwork(net);
    const sim = new Simulation(g, { demandPerMinute: 0 }, 1);
    const e = edgeOf(g.walk!, 'ws1:L');
    sim.engine.walking!.addTrip(0, e, 10, e, 110, 1.25, 7);
    run(sim, 79.8);
    expect(sim.walkStats()!.completed).toBe(0);
    run(sim, 0.3);
    const s = sim.walkStats()!;
    expect(s.completed).toBe(1);
    expect(s.walkers).toBe(0);
    expect(s.averageTripTime).toBeCloseTo(80, 6);
    expect(s.averageDetour).toBeCloseTo(1, 2);
  });

  it('过街：走到横道端排进等的人，起步走完横道后接着走，到达终点', () => {
    const { g, net } = compileScenario('cross');
    const w = g.walk!;
    const sim = new Simulation(g, { demandPerMinute: 0, walkMultiplier: 1 }, 1);
    const st = sim.engine;
    const seg = segmentBetween(net, nodeAt(net, v(-100, 0)), nodeAt(net, v(0, 0)));
    const id = st.walking!.addTrip(0, edgeOf(w, `ws${seg}:L`), 60, edgeOf(w, `ws${seg}:R`), 60, 1.3, 1);
    expect(id).toBe(0);
    let seen = false;
    for (let k = 0; k < 3000 && sim.walkStats()!.completed === 0; k++) {
      sim.step();
      for (const p of st.pedestrians!.people) {
        if (p && [...p.waiting, ...p.walking].some((x) => x.person === id)) seen = true;
      }
    }
    expect(seen).toBe(true);
    const s = sim.walkStats()!;
    expect(s.completed).toBe(1);
    expect(s.averageDetour!).toBeGreaterThan(1.5);
    expect(st.pedestrians!.crossings).toBe(1);
  });

  it('打开步行：生成、完成出行，都可达；横道上的人都是走过来的；倍数改回 0 后不再生成', () => {
    const { g } = compileScenario('cross');
    const sim = new Simulation(g, { demandPerMinute: 20, walkMultiplier: 5 }, 2);
    run(sim, 240);
    const s = sim.walkStats()!;
    // 四条臂各 100 m，很多出行抽到的距离在这里找不到终点
    expect(s.departed + s.noDestination).toBeGreaterThan(300);
    expect(s.departed).toBeGreaterThan(50);
    expect(s.completed).toBeGreaterThan(20);
    expect(s.unreachable).toBe(0);
    expect(s.averageDetour!).toBeGreaterThanOrEqual(1);
    expect(s.walkers).toBe(s.departed - s.completed);
    for (const p of sim.engine.pedestrians!.people) if (p) for (const x of [...p.waiting, ...p.walking]) expect(x.person).toBeGreaterThanOrEqual(0);
    sim.setWalkMultiplier(0);
    expect(sim.engine.pedestrians!.poissonArrivals).toBe(true);
    run(sim, 30);
    expect(sim.walkStats()!.departed).toBe(s.departed);
  });

  it.runIf(ACCEPT)('网格上 10 分钟：都可达，平均绕行系数在 1～1.6 之间', () => {
    const { g } = gridWithGateways(4, 200, 50);
    const sim = new Simulation(g, { demandPerMinute: 60, walkMultiplier: 2 }, 2);
    run(sim, 600);
    const s = sim.walkStats()!;
    expect(s.departed).toBeGreaterThan(1000);
    expect(s.completed).toBeGreaterThan(100);
    expect(s.unreachable).toBe(0);
    expect(s.averageDetour!).toBeGreaterThan(1);
    expect(s.averageDetour!).toBeLessThan(1.6);
  });

  it('换图：同一张图人都留下；删掉一条臂，上面的人移除，其余的人照常走到终点', () => {
    const c = compileScenario('cross');
    const sim = new Simulation(c.g, { demandPerMinute: 20, walkMultiplier: 5 }, 4);
    run(sim, 120);
    const before = sim.walkStats()!;
    sim.setGraph(compileNetwork(c.net).g);
    expect(sim.walkStats()!.walkers).toBe(before.walkers);
    expect(sim.walkStats()!.editRemoved).toBe(0);
    run(sim, 10);

    const net = c.net;
    const rm = planRemoveSegment(net, segmentBetween(net, nodeAt(net, v(-100, 0)), nodeAt(net, v(0, 0))));
    if (!rm.ok) throw new Error('删除失败');
    net.applyChangeset(rm.changeset, 'forward');
    const mid = sim.walkStats()!;
    sim.setGraph(compileNetwork(net).g);
    const after = sim.walkStats()!;
    expect(after.editRemoved).toBeGreaterThan(0);
    expect(after.walkers + after.editRemoved).toBe(mid.walkers);
    run(sim, 300);
    const end = sim.walkStats()!;
    expect(end.completed).toBeGreaterThan(after.completed);
    expect(end.walkers).toBe(end.departed - end.completed - end.editRemoved - (end.unreachable - after.unreachable));
  });

  it('换图：过横道时后面的人行道被切分，连换两次图，走完横道后重新寻路到终点，不再过一遍横道', () => {
    const { g, net } = compileScenario('cross');
    const w = g.walk!;
    const sim = new Simulation(g, { demandPerMinute: 0, walkMultiplier: 1 }, 1);
    const st = sim.engine;
    const centre = nodeAt(net, v(0, 0));
    const west = segmentBetween(net, nodeAt(net, v(-100, 0)), centre);
    const south = segmentBetween(net, nodeAt(net, v(0, -100)), centre);
    // 西臂北侧 → 过西臂的横道 → 南臂西侧
    const id = st.walking!.addTrip(0, edgeOf(w, `ws${west}:L`), 80, edgeOf(w, `ws${south}:L`), 20, 1.3, 1);
    const onCrosswalk = () => st.pedestrians!.people.some((p) => p && [...p.waiting, ...p.walking].some((x) => x.person === id));
    let k = 0;
    while (!onCrosswalk() && k++ < 3000) sim.step();
    expect(onCrosswalk()).toBe(true);
    // 在南臂中间接一条路：南臂被切成两段，终点和剩余路线所在的人行道换了
    const r = planRoad(net, v(0, -50), v(60, -50));
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    sim.setGraph(compileNetwork(net).g, (r.changeset.splits ?? []).map((s) => ({ ...s, merge: false })));
    sim.step();
    sim.setGraph(compileNetwork(net).g);
    expect(sim.walkStats()!.walkers).toBe(1);
    for (k = 0; k < 3000 && sim.walkStats()!.completed === 0; k++) sim.step();
    const s = sim.walkStats()!;
    expect(s.completed).toBe(1);
    expect(s.unreachable).toBe(0);
    // 换图后的横道接着计数：前后只过了一次
    expect(sim.engine.pedestrians!.crossings).toBe(1);
    // 走过的路程（西臂约 20 m、横道、转角、南臂约 70 m）与直线距离（约 110 m）相近；在横道末端就算完成时远小于 1
    expect(s.averageDetour!).toBeGreaterThan(0.9);
    expect(s.averageDetour!).toBeLessThan(1.5);
    expect(s.averageTripTime!).toBeLessThan(150);
  });
});
