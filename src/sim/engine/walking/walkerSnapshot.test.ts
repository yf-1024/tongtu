import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { addRoad, v } from '../../../core/testing/scenarios';
import { compileNetwork, compileScenario } from '../../graph/testing';
import type { WalkGraph } from '../../graph/walkTypes';
import { SnapshotView } from '../../snapshot';
import { personLook } from '../pedestrians/pedestrians';
import { Simulation } from '../Simulation';
import { nodeAt, segmentBetween } from '../testing';
import { walkLocate } from './walkPlaces';

// 步行出行的人写进快照、单人查询（walkerSnapshot.ts，docs/modules/walk-trips.md"画面"）。

const edgeOf = (w: WalkGraph, key: string): number => {
  const e = w.keys.indexOf(key);
  if (e < 0) throw new Error(`没有边 ${key}`);
  return e;
};

function snapshot(sim: Simulation): SnapshotView {
  const buf = new ArrayBuffer(sim.snapshotBytes());
  expect(sim.writeSnapshot(buf)).toBe(true);
  return new SnapshotView(buf);
}

function run(sim: Simulation, seconds: number): void {
  for (let k = 0; k < Math.round(seconds * 10); k++) sim.step();
}

/** 一条 300 m 的路，一个人在左侧人行道上从弧长 10 m 走到 110 m，速度 1.25 m/s。 */
function oneWalker(): { sim: Simulation; w: WalkGraph; e: number; id: number } {
  const net = new RoadNetwork();
  addRoad(net, v(0, 0), v(300, 0));
  const { g } = compileNetwork(net);
  const sim = new Simulation(g, { demandPerMinute: 0 }, 1);
  const w = g.walk!;
  const e = edgeOf(w, 'ws1:L');
  const id = sim.engine.walking!.addTrip(0, e, 10, e, 110, 1.25, 7);
  return { sim, w, e, id };
}

describe('快照里的步行出行的人', () => {
  it('人行道上的人：位置在人行道有效宽度内，朝向沿走的方向，速度、已走距离、外观编号', () => {
    const { sim, w, e, id } = oneWalker();
    run(sim, 8);
    const s = snapshot(sim);
    expect(s.walkerCount).toBe(1);
    expect(s.walkerId(0)).toBe(id);
    const at = { x: 0, y: 0, z: 0, tx: 1, ty: 0 };
    walkLocate(w, e, 20, at);
    // 横向偏移垂直于走向，不超过有效宽度的一半
    const dx = s.walkerX(0) - at.x;
    const dy = s.walkerY(0) - at.y;
    expect(Math.abs(dx * at.tx + dy * at.ty)).toBeLessThan(1e-3);
    expect(Math.hypot(dx, dy)).toBeLessThanOrEqual(w.edgeWidth[e]! / 2);
    expect(s.walkerZ(0)).toBeCloseTo(at.z, 4);
    expect(s.walkerHeading(0)).toBeCloseTo(Math.atan2(at.ty, at.tx), 4);
    expect(s.walkerSpeed(0)).toBeCloseTo(1.25, 5);
    expect(s.walkerBack(0)).toBeCloseTo(10, 3);
    expect(s.walkerLook(0)).toBe(personLook(id));
  });

  it('视野：范围外和 null 时不写，范围内照常写；不影响模拟', () => {
    const { sim, w, e } = oneWalker();
    run(sim, 8);
    const at = { x: 0, y: 0, z: 0, tx: 1, ty: 0 };
    walkLocate(w, e, 20, at);
    sim.setPeopleView({ minX: at.x + 50, minY: at.y - 50, maxX: at.x + 100, maxY: at.y + 50 });
    expect(snapshot(sim).walkerCount).toBe(0);
    sim.setPeopleView(null);
    expect(snapshot(sim).walkerCount).toBe(0);
    sim.setPeopleView({ minX: at.x - 10, minY: at.y - 10, maxX: at.x + 10, maxY: at.y + 10 });
    expect(snapshot(sim).walkerCount).toBe(1);
    run(sim, 80);
    expect(sim.walkStats()!.completed).toBe(1);
  });

  it('查询：路线从当前位置沿人行道到终点，剩余路程；到达后为 null', () => {
    const { sim, w, e, id } = oneWalker();
    run(sim, 8);
    const info = sim.walkerInfo(id)!;
    expect(info.status).toBe('walking');
    expect(info.speed).toBeCloseTo(1.25, 6);
    expect(info.remaining).toBeCloseTo(90, 3);
    const at = { x: 0, y: 0, z: 0, tx: 1, ty: 0 };
    walkLocate(w, e, 20, at);
    expect(info.path[0]).toBeCloseTo(at.x, 3);
    expect(info.path[1]).toBeCloseTo(at.y, 3);
    walkLocate(w, e, 110, at);
    const n = info.path.length;
    expect(info.path[n - 3]).toBeCloseTo(at.x, 3);
    expect(info.path[n - 2]).toBeCloseTo(at.y, 3);
    expect(info.dest.x).toBeCloseTo(at.x, 3);
    walkLocate(w, e, 10, at);
    expect(info.origin.x).toBeCloseTo(at.x, 3);
    expect(info.nearPoints).toBe(n / 3);
    run(sim, 80);
    expect(sim.walkerInfo(id)).toBeNull();
  });

  it('过街：在横道上的人只写横道记录，带人的编号和同一个外观编号；查询的状态是等灯或过街，路线经过横道到终点', () => {
    const { g, net } = compileScenario('cross');
    const w = g.walk!;
    const sim = new Simulation(g, { demandPerMinute: 0, walkMultiplier: 1 }, 1);
    const seg = segmentBetween(net, nodeAt(net, v(-100, 0)), nodeAt(net, v(0, 0)));
    const id = sim.engine.walking!.addTrip(0, edgeOf(w, `ws${seg}:L`), 60, edgeOf(w, `ws${seg}:R`), 60, 1.3, 1);
    const states = new Set<string>();
    let checked = false;
    let lastCrossing = Infinity;
    for (let k = 0; k < 3000 && sim.walkStats()!.completed === 0; k++) {
      sim.step();
      const info = sim.walkerInfo(id);
      if (!info) break;
      states.add(info.status);
      if (info.status === 'walking') continue;
      // 过横道时剩余路程随走的距离减少
      if (info.status === 'crossing' && lastCrossing < Infinity) expect(info.remaining).toBeLessThan(lastCrossing);
      if (info.status === 'crossing') lastCrossing = info.remaining;
      const s = snapshot(sim);
      expect(s.walkerCount).toBe(0);
      expect(info.remaining).toBeGreaterThan(20);
      // 走完横道的那一步 Pedestrians 已移出、Walking 下一步才接回，这一步两种记录里都没有他
      if (s.personCount === 0) continue;
      expect(s.personId(0)).toBe(id);
      expect(s.personLook(0)).toBe(personLook(id));
      checked = true;
    }
    expect(checked).toBe(true);
    expect(states.has('walking')).toBe(true);
    expect(states.has('waiting') || states.has('crossing')).toBe(true);
    expect(sim.walkStats()!.completed).toBe(1);
  });
});
