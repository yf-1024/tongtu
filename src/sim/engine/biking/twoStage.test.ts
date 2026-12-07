import { describe, expect, it } from 'vitest';
import { signalTemplate } from '../../../core/geometry/junctionControl';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { addRoad, v } from '../../../core/testing/scenarios';
import { ACCEPT } from '../../../core/testing/tier';
import { VEHICLE_BIKE } from '../../../core/vehicleTypes';
import { compileNetwork, junctionNode } from '../../graph/testing';
import { EDGE_CONNECTION, EDGE_LANE, type LaneGraph, TURN_LEFT, TURN_STRAIGHT } from '../../graph/types';
import { Simulation } from '../Simulation';
import { LIGHT_GREEN } from '../signals/controller';
import { withControl } from '../signals/testing';
import { zoneBodyOverlaps } from '../junction/testing';
import { J_WAIT_CONTROL, J_WAIT_EXIT } from '../junction/rules';
import { nodeAt } from '../testing';
import { FLAG_HOLD, FLAG_ZONE } from '../vehicles';
import { staggerOffsetFor, staggerRelief } from './zoneStagger';

// 自行车跟信号相位和二次过街（docs/modules/bikes.md"路口规则"）：两条有非机动车道的主干路十字。

function cross(signal: boolean) {
  const net = new RoadNetwork();
  addRoad(net, v(-200, 0), v(200, 0), { cs: 'arterial-4board-6' });
  addRoad(net, v(0, -200), v(0, 200), { cs: 'arterial-4board-6' });
  const c = compileNetwork(net);
  const node = junctionNode(c);
  if (!signal) return withControl(c, node, { kind: 'unsignalized', signs: [] });
  const plan = signalTemplate('fourPhase', c.cache.getJunction(node)!)!;
  return withControl(c, node, { kind: 'signal', plan });
}

function bikeConnections(g: LaneGraph): number[] {
  const out: number[] = [];
  for (let e = g.bikeEdgeStart; e < g.edgeCount; e++) if (g.edgeKind[e] === EDGE_CONNECTION) out.push(e);
  return out;
}

/** 同一对进出路段、同一转向的机动车连接边。 */
function motorTwin(g: LaneGraph, e: number): number {
  for (let m = g.laneEdgeCount; m < g.bikeEdgeStart; m++) {
    if (g.edgeKind[m] !== EDGE_CONNECTION) continue;
    if (g.edgeSegment[g.edgeInLane[m]!] === g.edgeSegment[g.edgeInLane[e]!] && g.edgeSegment[g.edgeOutLane[m]!] === g.edgeSegment[g.edgeOutLane[e]!]) return m;
  }
  return -1;
}

describe('自行车路口规则：车道图', () => {
  it('信号路口：直行、右转跟同进口机动车流向；左转二次过街，由本进口直行打开、跟横向进口直行驶出', () => {
    const g = cross(true);
    const lefts = bikeConnections(g).filter((e) => g.edgeTurn[e] === TURN_LEFT);
    // 非机动车道宽 3.5 m，切成三列，每列一条
    expect(lefts.length).toBe(12);
    for (const e of bikeConnections(g)) {
      expect(g.edgeSignal[e]).toBe(0);
      if (g.edgeTurn[e] !== TURN_LEFT) {
        expect(g.edgeMovement[e]).toBe(g.edgeMovement[motorTwin(g, e)]);
        expect(g.edgeFirstMovement[e]).toBe(-1);
        continue;
      }
      const from = g.edgeSegment[g.edgeInLane[e]!]!;
      const to = g.edgeSegment[g.edgeOutLane[e]!]!;
      const first = g.edgeFirstMovement[e]!;
      const own = g.edgeMovement[e]!;
      expect(g.movementFrom[first]).toBe(from);
      expect(g.movementTurn[first]).toBe(TURN_STRAIGHT);
      expect(g.movementTo[own]).toBe(to);
      expect(g.movementTurn[own]).toBe(TURN_STRAIGHT);
      expect(g.edgeZoneStart[e]).toBeGreaterThan(0);
      expect(g.edgeWaitStop[e]).toBeGreaterThan(g.edgeZoneStart[e]!);
      expect(g.edgeWaitStop[e]).toBeLessThan(g.edgeLength[e]!);
    }
  });

  it('无信号路口：自行车连接不属于流向，左转一次过街', () => {
    const g = cross(false);
    for (const e of bikeConnections(g)) {
      expect(g.edgeMovement[e]).toBe(-1);
      expect(g.edgeFirstMovement[e]).toBe(-1);
      expect(g.edgeWaitStop[e]).toBe(-1);
    }
  });
});

describe('自行车路口规则：模拟', () => {
  it('不闯红灯；左转自行车在待行区停下，横向直行绿灯时驶出，不从停止线直接驶入', () => {
    const g = cross(true);
    const sim = new Simulation(g, { demandPerMinute: 60, bikeMultiplier: 3, debugInvariants: true }, 3);
    const { store, signals } = sim.engine;
    const lastEdge = new Map<number, number>();
    let zoneStops = 0;
    let leftZone = 0;
    let directEntries = 0;
    let maxBeyond = -Infinity;
    for (let i = 0; i < 9000; i++) {
      sim.step();
      for (let k = 0; k < store.highWater; k++) {
        if (store.alive[k] !== 1 || store.type[k] !== VEHICLE_BIKE) continue;
        const id = store.id[k]!;
        const e = store.edge[k]!;
        const before = lastEdge.get(id);
        lastEdge.set(id, e);
        if (before !== undefined && before !== e && g.edgeFirstMovement[before]! >= 0) leftZone++;
        if (g.edgeFirstMovement[e]! < 0) continue;
        const own = signals.edgeLight(e) === LIGHT_GREEN;
        if (before !== e && own) directEntries++;
        if ((store.flags[k]! & FLAG_ZONE) === 0 || own) continue;
        maxBeyond = Math.max(maxBeyond, store.s[k]! - g.edgeWaitStop[e]!);
        if (store.v[k]! < 0.1) zoneStops++;
      }
    }
    const s = sim.stats();
    expect(s.redLightEntries).toBe(0);
    expect(s.invariantViolations).toBe(0);
    expect(zoneStops).toBeGreaterThan(0);
    expect(leftZone).toBeGreaterThan(0);
    expect(directEntries).toBe(0);
    expect(maxBeyond).toBeLessThanOrEqual(0);
  });

  it('已获准驶向待行区的车不在停止线前换列：换列清掉获准后停车点前移，车停不住而闯红灯（M5.7-P21）', () => {
    // 只放二次左转的自行车，四个进口随机到达（每步概率 8/600，即平均每分钟 8 辆）。
    // 修之前第 5596 步一辆获准驶向待行区的车在停止线前 0.08 m 换到右边一列，新列上判红灯等待，停不住驶入路口
    const g = cross(true);
    const sim = new Simulation(g, { demandPerMinute: 0, pedestrians: false, debugInvariants: true }, 1);
    const { biking, store } = sim.engine;
    const lefts = bikeConnections(g).filter((e) => g.edgeFirstMovement[e]! >= 0);
    // 换列直接数：上一步带 FLAG_HOLD、在进口车道边上的车，这一步到了另一条车道边上（不是驶入连接边）。修之前这次运行里有 8 次，
    // 闯红灯只是其中紧挨停止线的那一次
    const heldOn = new Map<number, number>();
    let heldChanges = 0;
    let seed = 5 * 7919;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let k = 0; k < 5700; k++) {
      if (rnd() < 8 / 600) {
        const e = lefts[Math.floor(rnd() * lefts.length)]!;
        const out = g.edgeOutLane[e]!;
        biking.addTrip(g.edgeInLane[e]!, 10, out, g.edgeLength[out]! * 0.8, 3 + rnd() * 3, 1);
      }
      sim.step();
      for (const [x, e] of heldOn) if (store.alive[x] === 1 && store.edge[x] !== e && g.edgeKind[store.edge[x]!] === EDGE_LANE) heldChanges++;
      heldOn.clear();
      for (let x = 0; x < store.highWater; x++) {
        if (store.alive[x] === 1 && (store.flags[x]! & FLAG_HOLD) !== 0 && g.edgeKind[store.edge[x]!] === EDGE_LANE) heldOn.set(x, store.edge[x]!);
      }
    }
    expect(heldChanges).toBe(0);
    expect(sim.stats().redLightEntries).toBe(0);
    expect(sim.stats().invariantViolations).toBe(0);
  });

  it.runIf(ACCEPT)('待行区放不下时左转自行车换到别的列的待行区，至少两列待行区同时有车停着；待行区里相邻的车左右错开、车身不相交、车头间距约 1 m', () => {
    const g = cross(true);
    // 总量上限（bikeSpacing 默认 40 m/辆）会先拦住自行车，待行区填不满；这里只测待行区换列，关掉上限
    const sim = new Simulation(g, { demandPerMinute: 2000, bikeMultiplier: 6, debugInvariants: true, bikeSpacing: 0.1 }, 5);
    const { store } = sim.engine;
    let columnsWithQueue = 0;
    let maxAtApproach = 0;
    let overlaps = 0;
    let closestPitch = Infinity;
    for (let i = 0; i < 9000; i++) {
      sim.step();
      if (i % 5 !== 0) continue;
      overlaps += zoneBodyOverlaps(sim.engine);
      // 同一进口方向（连接边的进口路段）上，有停着的车的待行区数
      const stopped = new Map<number, Set<number>>();
      const perEdge = new Map<number, number>();
      for (let k = 0; k < store.highWater; k++) {
        if (store.alive[k] !== 1 || store.type[k] !== VEHICLE_BIKE) continue;
        const e = store.edge[k]!;
        if (g.edgeKind[e] !== EDGE_CONNECTION || g.edgeFirstMovement[e]! < 0 || (store.flags[k]! & FLAG_ZONE) === 0 || store.v[k]! >= 0.1) continue;
        const from = g.edgeSegment[g.edgeInLane[e]!]!;
        if (!stopped.has(from)) stopped.set(from, new Set());
        stopped.get(from)!.add(e);
        perEdge.set(e, (perEdge.get(e) ?? 0) + 1);
        const behind = store.behind[k]!;
        if (behind !== -1 && store.v[behind]! < 0.1 && Math.abs(store.zoneOffset[k]!) > 0.2 && Math.abs(store.zoneOffset[behind]!) > 0.2) {
          const pitch = store.s[k]! - store.s[behind]!;
          // 同侧的两车只有中间那辆已驶出时才相邻，此时车头相距大于车长加静止间距
          if (pitch < 2) expect(Math.sign(store.zoneOffset[behind]!)).toBe(-Math.sign(store.zoneOffset[k]!));
          closestPitch = Math.min(closestPitch, pitch);
        }
      }
      for (const set of stopped.values()) columnsWithQueue = Math.max(columnsWithQueue, set.size);
      const perApproach = new Map<number, number>();
      for (const [e, n] of perEdge) {
        const from = g.edgeSegment[g.edgeInLane[e]!]!;
        perApproach.set(from, (perApproach.get(from) ?? 0) + n);
      }
      for (const n of perApproach.values()) maxAtApproach = Math.max(maxAtApproach, n);
    }
    expect(sim.stats().invariantViolations).toBe(0);
    expect(columnsWithQueue).toBeGreaterThanOrEqual(2);
    expect(maxAtApproach).toBeGreaterThanOrEqual(4);
    expect(overlaps).toBe(0);
    expect(closestPitch).toBeGreaterThanOrEqual(0.95);
    expect(closestPitch).toBeLessThan(1.5);
  });
});

describe('二次过街左转的出口一直满（M5.7-P10）', () => {
  it('停止线前进不了待行区时记等出口，超过 gridlockWait 被移除，不一直等灯', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(200, 0), { cs: 'arterial-4board-6' });
    addRoad(net, v(0, -200), v(0, 200), { cs: 'arterial-4board-6' });
    const c = compileNetwork(net);
    const node = junctionNode(c);
    const g = withControl(c, node, { kind: 'signal', plan: signalTemplate('fourPhase', c.cache.getJunction(node)!)! });
    const sim = new Simulation(g, { demandPerMinute: 10, bikeMultiplier: 6, walkMultiplier: 0 }, 1);
    const { store } = sim.engine;
    // 车流起来以后，北臂北向的非机动车道在起点处堵死：西进口左转（二次过街）和南进口直行的自行车都出不去
    for (let i = 0; i < 600; i++) sim.step();
    const north = nodeAt(net, v(0, 200));
    const blocked = new Set<number>();
    for (let e = g.bikeEdgeStart; e < g.edgeCount; e++) {
      if (g.edgeKind[e] !== EDGE_LANE || g.edgeToNode[e] !== north) continue;
      blocked.add(e);
      sim.setObstacle(e, 0.5);
    }
    // 停在停止线前、要左转驶入被堵出口的车：车号 → 连续停在线前的秒数
    const atLine = new Map<number, number>();
    let exitWaits = 0;
    let longest = 0;
    for (let i = 0; i < 9000; i++) {
      sim.step();
      const seen = new Set<number>();
      for (let k = 0; k < store.highWater; k++) {
        if (store.alive[k] !== 1 || store.type[k] !== VEHICLE_BIKE) continue;
        const conn = store.junctionEdge[k]!;
        if (conn < 0 || store.edge[k] === conn || g.edgeFirstMovement[conn]! < 0 || !blocked.has(g.edgeOutLane[conn]!)) continue;
        const js = store.junctionState[k]!;
        if (js !== J_WAIT_EXIT && js !== J_WAIT_CONTROL) continue;
        if (js === J_WAIT_EXIT) exitWaits++;
        const id = store.id[k]!;
        seen.add(id);
        const t = (atLine.get(id) ?? 0) + 0.1;
        atLine.set(id, t);
        longest = Math.max(longest, t);
      }
      for (const id of atLine.keys()) if (!seen.has(id)) atLine.delete(id);
    }
    expect(exitWaits).toBeGreaterThan(0);
    expect(sim.engine.junctions.gridlockRemovals).toBeGreaterThan(0);
    // 改前一直等灯（15 分钟里没有移除）；绿灯约占一半，等出口累计 120 s 约需 4～5 分钟
    expect(longest).toBeLessThan(600);
  });
});

describe('待行区错开停放：几何判断和跟车间距', () => {
  it('列宽够就错开：偏移取列宽放得下的值，最多 0.3 m，列宽 1.1 m 以下不错开', () => {
    expect(staggerOffsetFor(1.25)).toBe(0.3);
    expect(staggerOffsetFor(2)).toBe(0.3);
    expect(staggerOffsetFor(1.167)).toBeCloseTo(0.2835, 3);
    expect(staggerOffsetFor(1.1)).toBeCloseTo(0.25, 6);
    expect(staggerOffsetFor(1.05)).toBe(0);
    expect(staggerOffsetFor(1)).toBe(0);
  });

  it('前车少算的车长：两车在两侧时车头间距 1 m（前车只算 0.8 m），没错开或偏移差不够时按整车长', () => {
    const off = Float64Array.from([0.283, -0.283, 0, 0.2]);
    const len = Float64Array.from([1.9, 1.9, 1.9, 1.9]);
    expect(staggerRelief(off, len, 0, 1)).toBeCloseTo(1.1, 6);
    expect(staggerRelief(off, len, 0, 2)).toBe(0);
    expect(staggerRelief(off, len, 0, 0)).toBe(0);
    expect(staggerRelief(off, len, 1, 3)).toBeGreaterThan(0);
    expect(staggerRelief(off, len, 1, 3)).toBeLessThan(1.1);
  });
});
