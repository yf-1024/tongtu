import { describe, expect, it } from 'vitest';
import { UndoStack } from '../../../core/commands/UndoStack';
import { planSetTurnBan } from '../../../core/network/laneOperations';
import { planMoveNode } from '../../../core/network/moveNode';
import { VEHICLE_CAR, VEHICLE_SPECS, VEHICLE_TRUCK } from '../../../core/vehicleTypes';
import type { ScenarioName } from '../../../core/testing/scenarios';
import { armSegment, compileNetwork, compileScenario } from '../../graph/testing';
import { CONFLICT_CROSSING, type LaneGraph, TURN_LEFT, TURN_STRAIGHT } from '../../graph/types';
import { DEFAULT_CONFIG } from '../config';
import { Simulation } from '../Simulation';
import { type ConflictReach, conflictReach, reachSide } from './bodyWidth';
import { DIVERGE_NEAR, divergeTable } from './diverge';
import { BodyOverlapCounter } from './testing';

// 按车身宽度判断冲突占用、分流时跟随已驶上另一条连接边的前车（docs/modules/junction-yield.md"车身宽度"）。

/** 每个冲突都按启用的信号路口里的冲突算（做车身矩形检查）。 */
function allSignal(g: LaneGraph): Uint8Array {
  return new Uint8Array(g.conflictCount).fill(1);
}

/** 两条直行路径之间的交叉冲突的加宽量（两条路径、冲突点前后）。 */
function straightReach(name: ScenarioName): number[] {
  const { g } = compileScenario(name);
  const reach = conflictReach(g, DEFAULT_CONFIG, allSignal(g));
  const out: number[] = [];
  for (let k = 0; k < g.conflictCount; k++) {
    if (g.conflictKind[k] !== CONFLICT_CROSSING) continue;
    if (g.edgeTurn[g.conflictA[k]!] !== TURN_STRAIGHT || g.edgeTurn[g.conflictB[k]!] !== TURN_STRAIGHT) continue;
    for (const i of [reachSide(k, true), reachSide(k, false)]) out.push(reach.before[i]!, reach.after[i]!);
  }
  return out;
}

describe('不同车型的加宽量 (wo/2 + (ws/2)|cos θ|) / sin θ', () => {
  it('大货车（宽 2.5 m）与小客车（宽 1.8 m）的加宽量按各自车宽取：垂直相交、60° 斜交', () => {
    for (const [name, sin, cos] of [['cross', 1, 0], ['skew', Math.sin(Math.PI / 3), 0.5]] as const) {
      const { g } = compileScenario(name);
      const reach = conflictReach(g, DEFAULT_CONFIG, allSignal(g));
      const k = Array.from({ length: g.conflictCount }, (_, i) => i).find(
        (i) => g.conflictKind[i] === CONFLICT_CROSSING && g.edgeTurn[g.conflictA[i]!] === TURN_STRAIGHT && g.edgeTurn[g.conflictB[i]!] === TURN_STRAIGHT,
      )!;
      const car = VEHICLE_SPECS[VEHICLE_CAR]!.width;
      const truck = VEHICLE_SPECS[VEHICLE_TRUCK]!.width;
      expect(reach.enter(k, true, VEHICLE_TRUCK, VEHICLE_CAR)).toBeCloseTo((car / 2 + (truck / 2) * cos) / sin, 6);
      expect(reach.enter(k, true, VEHICLE_CAR, VEHICLE_TRUCK)).toBeCloseTo((truck / 2 + (car / 2) * cos) / sin, 6);
      expect(reach.leave(k, false, VEHICLE_TRUCK, VEHICLE_TRUCK)).toBeCloseTo((truck / 2) * (1 + cos) / sin, 6);
    }
  });

  // 改前大车转弯按小客车的车宽、车长算：混合车流（四种车各 1/4）在斜交路口 10 分钟内相交 456 次、深度最大 0.91 m
  it('四种车各占 1/4 的车流在斜交路口：路口里车身相交深度不超过 5 cm', () => {
    const { g } = compileScenario('skew');
    const sim = new Simulation(g, { ...DEFAULT_CONFIG, demandPerMinute: 900, autoSignals: true, vehicleMix: [0.25, 0.25, 0.25, 0.25] }, 2);
    const body = new BodyOverlapCounter();
    for (let n = 0; n < 3000; n++) {
      sim.step();
      body.update(sim.engine);
    }
    expect(body.maxDepth).toBeLessThan(0.05);
  });
});

describe('交叉冲突点的加宽量 (w/2)(1 + |cos θ|) / sin θ', () => {
  it('十字路口直行与直行垂直相交：加 0.9 m', () => {
    const r = straightReach('cross');
    expect(r.length).toBeGreaterThan(0);
    for (const x of r) expect(x).toBeCloseTo(0.9, 2);
  });

  it('60° 斜交路口直行与直行：加 0.9 × 1.5 / sin 60° ≈ 1.56 m', () => {
    const r = straightReach('skew');
    expect(r.length).toBeGreaterThan(0);
    for (const x of r) expect(x).toBeCloseTo((0.9 * 1.5) / Math.sin(Math.PI / 3), 2);
  });

  it('sin θ 不小于 0.3：加宽量不超过 0.9 × (1 + cos θ) / 0.3 ≈ 5.86 m；合流冲突不加宽', () => {
    const max = (0.9 * (1 + Math.sqrt(1 - 0.09))) / 0.3;
    for (const name of ['wye', 'curved', 'threeBoard'] as const) {
      const { g } = compileScenario(name);
      const reach = conflictReach(g, DEFAULT_CONFIG, allSignal(g));
      for (let k = 0; k < g.conflictCount; k++) {
        for (const i of [reachSide(k, true), reachSide(k, false)]) {
          for (const r of [reach.before[i]!, reach.after[i]!]) {
            if (g.conflictKind[k] === CONFLICT_CROSSING) expect(r).toBeLessThanOrEqual(max + 1e-9);
            else expect(r).toBe(0);
          }
        }
      }
    }
  });
});

describe('按车身矩形检查（启用的信号路口里的冲突）', () => {
  it('cross 相邻进口的两条左转：对方路径过了交点弯向本车，至少一侧比公式多 0.5 m 以上；不小于公式值', () => {
    const { g } = compileScenario('cross');
    const scanned = conflictReach(g, DEFAULT_CONFIG, allSignal(g));
    const formula = conflictReach(g, DEFAULT_CONFIG, new Uint8Array(g.conflictCount));
    let wider = 0;
    for (let k = 0; k < g.conflictCount; k++) {
      if (g.conflictKind[k] !== CONFLICT_CROSSING) continue;
      for (const i of [reachSide(k, true), reachSide(k, false)]) {
        expect(scanned.before[i]).toBeGreaterThanOrEqual(formula.before[i]! - 1e-9);
        expect(scanned.after[i]).toBeGreaterThanOrEqual(formula.after[i]! - 1e-9);
        const leftLeft = g.edgeTurn[g.conflictA[k]!] === TURN_LEFT && g.edgeTurn[g.conflictB[k]!] === TURN_LEFT;
        if (leftLeft && Math.max(scanned.before[i]! - formula.before[i]!, scanned.after[i]! - formula.after[i]!) > 0.5) wider++;
      }
    }
    expect(wider).toBeGreaterThan(0);
  });
});

describe('冲突点后的加宽量按车身矩形检查（所有路口）', () => {
  it('cross 无信号：左转与直行的冲突里，直行一侧冲突点后比公式长 0.3 m 以上', () => {
    const { g } = compileScenario('cross');
    const reach = conflictReach(g, DEFAULT_CONFIG, new Uint8Array(g.conflictCount));
    expect(leftStraight(g, reach).gain).toBeGreaterThan(0.3);
  });

  it('直行车停在冲突点刚过一点、车身还压着左转路径时，左转车停在冲突区前，车身不相交', () => {
    const { g } = compileScenario('cross');
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0, debugInvariants: true, keepRightBias: 0 }, 1);
    const st = sim.engine;
    const { k, straight, left } = leftStraight(g, st.junctions.reach);
    const isA = g.conflictA[k] === straight;
    const ps = isA ? g.conflictSA[k]! : g.conflictSB[k]!;
    const pl = isA ? g.conflictSB[k]! : g.conflictSA[k]!;
    const formula = st.junctions.reach.before[reachSide(k, isA)]!;
    // 车尾刚过"冲突点 + 公式加宽量"（改前按公式算已离开，左转车驶入时车身相交），还在按车身矩形检查的加宽量以内
    const len = VEHICLE_SPECS[VEHICLE_CAR]!.length;
    const head = ps + formula + 0.1 + len;
    sim.setObstacle(straight, head + 0.3);
    const parked = sim.insertVehicle(straight, head, 0, g.edgeToNode[g.edgeOutLane[straight]!]!);
    expect(parked).toBeGreaterThanOrEqual(0);
    expect(st.store.length[parked]).toBe(len);
    const lane = g.edgeInLane[left]!;
    const turning = sim.insertVehicle(lane, g.edgeLength[lane]! - 40, 8, g.edgeToNode[g.edgeOutLane[left]!]!);
    expect(turning).toBeGreaterThanOrEqual(0);
    const body = new BodyOverlapCounter();
    let maxPos = -Infinity;
    for (let n = 0; n < 300; n++) {
      sim.step();
      body.update(st);
      if (st.store.edge[turning] === left) maxPos = Math.max(maxPos, st.store.s[turning]!);
    }
    expect(st.store.s[parked]).toBeCloseTo(head, 1);
    expect(body.hits).toBe(0);
    expect(maxPos).toBeLessThan(pl - st.junctions.reach.before[reachSide(k, !isA)]!);
  });
});

/** 机动车的左转与直行之间、直行一侧冲突点后的加宽量比公式（冲突点前的值）多得最多的冲突。 */
function leftStraight(g: LaneGraph, reach: ConflictReach): { k: number; straight: number; left: number; gain: number } {
  let best = { k: -1, straight: -1, left: -1, gain: -Infinity };
  for (let k = 0; k < g.conflictCount; k++) {
    if (g.conflictKind[k] !== CONFLICT_CROSSING) continue;
    for (const isA of [true, false]) {
      const e = isA ? g.conflictA[k]! : g.conflictB[k]!;
      const o = isA ? g.conflictB[k]! : g.conflictA[k]!;
      if (e >= g.bikeEdgeStart || o >= g.bikeEdgeStart || g.edgeTurn[e] !== TURN_STRAIGHT || g.edgeTurn[o] !== TURN_LEFT) continue;
      const i = reachSide(k, isA);
      const gain = reach.after[i]! - reach.before[i]!;
      if (gain > best.gain) best = { k, straight: e, left: o, gain };
    }
  }
  return best;
}

describe('分流', () => {
  it('同一进口车道接出的连接边两两成对，分开的位置在路径中间', () => {
    const { g } = compileScenario('cross');
    const d = divergeTable(g, DIVERGE_NEAR);
    expect(d.edge.length).toBeGreaterThan(0);
    for (let e = 0; e < g.edgeCount; e++) {
      for (let i = d.start[e]!; i < d.start[e + 1]!; i++) {
        const o = d.edge[i]!;
        expect(g.edgeInLane[o]).toBe(g.edgeInLane[e]);
        expect(d.apart[i]).toBeGreaterThan(0);
        expect(d.apart[i]).toBeLessThanOrEqual(g.edgeLength[e]!);
        expect(d.apartOther[i]).toBeGreaterThan(0);
        expect(d.apartOther[i]).toBeLessThanOrEqual(g.edgeLength[o]!);
      }
    }
  });
});

describe('换图时沿用', () => {
  // 编辑车道时换图曾每次重算全城的加宽量和分流位置（大城市约 3 s，模拟卡住），改为沿用路径没变的结果（pathMemo.ts）。
  // 守的是沿用的结果与按新图重新计算的逐位相同：改连接（禁左）只换一个路口的连接边，挪节点让两个路口的路径都变。
  it('禁左、挪动路口节点后，加宽量和分流位置与重新计算的相同', () => {
    const c = compileScenario('corridor');
    const sim = new Simulation(c.g, {}, 1);
    const undo = new UndoStack(c.net);
    const node = c.net.nodeIds().find((id) => c.net.getNode(id)!.segments.length === 4)!;
    const apply = (label: string, r: ReturnType<typeof planSetTurnBan> | ReturnType<typeof planMoveNode>) => {
      if (!r.ok) throw new Error(r.errors.join('；'));
      undo.execute(label, r.changeset);
      sim.setGraph(compileNetwork(c.net).g);
      const { g, config, junctions } = sim.engine;
      const reach = conflictReach(g, config, junctions.atSignal);
      const diverge = divergeTable(g, DIVERGE_NEAR);
      expect(Array.from(junctions.reach.before), label).toEqual(Array.from(reach.before));
      expect(Array.from(junctions.reach.after), label).toEqual(Array.from(reach.after));
      expect(Array.from(junctions.diverge.apart), label).toEqual(Array.from(diverge.apart));
      expect(Array.from(junctions.diverge.apartOther), label).toEqual(Array.from(diverge.apartOther));
    };
    apply('禁左', planSetTurnBan(c.net, node, armSegment(c.net, node, -1, 0), 'left', true));
    const p = c.net.getNode(node)!.position;
    apply('挪节点', planMoveNode(c.net, { nodeId: node, position: { x: p.x + 4, y: p.y + 3 } }));
  });
});

describe('路口里车身矩形（4.5 × 1.8 m）不相交', () => {
  for (const name of ['skew', 'threeBoard'] as const) {
    it(`${name} 每分钟 90 次出行 5 分钟`, () => {
      const sim = new Simulation(compileScenario(name).g, { autoSignals: false, pedestrians: false, demandPerMinute: 90, debugInvariants: true }, 7);
      const body = new BodyOverlapCounter();
      for (let k = 0; k < 3000; k++) {
        sim.step();
        body.update(sim.engine);
      }
      const s = sim.stats();
      console.log(`${name}：完成出行 ${s.completedTrips}，车身相交 ${body.hits} 次 ${body.events.join('；')}`);
      expect(s.completedTrips).toBeGreaterThan(200);
      expect(body.hits).toBe(0);
      expect(s.antiOverlap).toBe(0);
      expect(s.deadlockBreaks).toBe(0);
      expect(sim.invariants.conflictOccupied).toBe(0);
    }, 120000);
  }
});
