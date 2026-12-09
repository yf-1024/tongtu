import { describe, expect, it } from 'vitest';
import { isMotorUse } from '../../core/network/crossSections';
import { SCENARIOS, type ScenarioName } from '../../core/testing/scenarios';
import { scenariosInTier } from '../../core/testing/tier';
import { MOTOR_TYPES } from '../../core/vehicleTypes';
import { COLUMN_STRIDE } from './bikeColumns';
import { CONNECTION_LATERAL_ACCEL } from './nodePart';
import { predecessors, successors } from './query';
import { type Compiled, compileNetwork, compileScenario, zoneSuccessor } from './testing';
import { DIR_FORWARD, EDGE_CONNECTION, EDGE_LANE, type LaneGraph } from './types';

// 车道图的逐场景检查，从 compile.test.ts 分出来与它并行。示例城市、双层道路只在验收档跑（src/core/testing/tier.ts）。

const ALL = scenariosInTier(Object.keys(SCENARIOS) as ScenarioName[]);

/** 同一场景的只读检查共用一份编译结果，换场景时丢掉上一个；检查"同样的修路过程得到相同车道图"的用例另外重新搭建一次。 */
let compiled: { name: ScenarioName; c: Compiled } | undefined;
function compiledOnce(name: ScenarioName): Compiled {
  if (compiled?.name !== name) compiled = { name, c: compileScenario(name) };
  return compiled.c;
}

/** 测试自己算的最小转弯半径（相邻三点外接圆），与实现独立。 */
function circumMinRadius(pts: readonly { x: number; y: number }[]): number {
  let best = Infinity;
  for (let i = 1; i + 1 < pts.length; i++) {
    const [a, b, c] = [pts[i - 1]!, pts[i]!, pts[i + 1]!];
    const la = Math.hypot(b.x - c.x, b.y - c.y);
    const lb = Math.hypot(a.x - c.x, a.y - c.y);
    const lc = Math.hypot(a.x - b.x, a.y - b.y);
    const area = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
    if (area < 1e-9 * la * lc) continue;
    best = Math.min(best, (la * lb * lc) / (4 * area));
  }
  return best;
}

// 按场景分组：一个场景的用例跑完再编译下一个，内存里只留一个场景的车道图。验收档的场景全部缓存时超过 2 GB 堆上限（CI 机器上的默认值）。
describe.each(ALL)('%s', (name) => {
  describe('边与后继', () => {
    it('车道边与连接边的基本性质', () => {
      const { net, cache, g } = compiledOnce(name);
      for (let e = 0; e < g.edgeCount; e++) {
        // 编号顺序：机动车道边、机动车连接边、非机动车道边、自行车连接边
        const isLane = g.edgeKind[e] === EDGE_LANE;
        const bike = e >= g.bikeEdgeStart;
        if (e < g.laneEdgeCount) expect(isLane).toBe(true);
        else if (!bike) expect(g.edgeKind[e]).toBe(EDGE_CONNECTION);
        else if (isLane) expect(e === g.bikeEdgeStart || g.edgeKind[e - 1] === EDGE_LANE).toBe(true);
        // 自行车边只有自行车能走，机动车边上的机动车车型与路段限行一致
        if (bike) expect(g.edgeVehicleTypes[e]! & MOTOR_TYPES).toBe(0);
        else expect(g.edgeVehicleTypes[e]! & MOTOR_TYPES).not.toBe(0);
        expect(g.edgeLength[e]).toBeGreaterThan(0);
        expect(g.edgeSpeed[e]).toBeGreaterThan(0);
        // 点数组的第一个弧长是 0，最后一个等于边长
        const p0 = g.pointStart[e]!;
        const p1 = g.pointStart[e + 1]!;
        expect(p1 - p0).toBeGreaterThanOrEqual(2);
        expect(g.pointS[p0]).toBe(0);
        expect(g.pointS[p1 - 1]).toBe(g.edgeLength[e]);
        if (isLane) {
          const seg = net.getSegment(g.edgeSegment[e]!)!;
          const lane = cache.getSegment(seg.id)!.lanes[g.edgeLane[e]!]!;
          expect(isMotorUse(lane.use)).toBe(!bike);
          // 边长与几何层的车道路径长度一致（简化只去点，不改弧长）：有掉头段时进口车道的前一段与掉头段车道边合起来是整条车道，
          // 驶出车道不截短
          const forward = g.edgeDirection[e] === DIR_FORWARD;
          const lengths = lane.path.lengths;
          const total = lengths[lengths.length - 1]!;
          const zone = g.edgeUturnZone[e] === 1;
          const z = zone ? e : zoneSuccessor(g, e);
          if (z >= 0) {
            const up = predecessors(g, z);
            expect(up).toHaveLength(1);
            expect(g.edgeLength[up[0]!]! + g.edgeLength[z]!).toBeCloseTo(total, 9);
            expect(g.edgeToNode[up[0]!]).toBe(g.edgeFromNode[z]);
          } else if (isSingle(g, e)) expect(g.edgeLength[e]).toBeCloseTo(total, 9);
          if (!zone) expect(g.edgeFromNode[e]).toBe(forward ? seg.start : seg.end);
          expect(g.edgeToNode[e]).toBe(forward ? seg.end : seg.start);
          // 车道边的后继：连接边（从这条车道出发），本车道的掉头段车道边，或延续节点、分合流节点、变宽点、合幅点处的下一条车道边
          for (const s of successors(g, e)) {
            if (g.edgeKind[s] === EDGE_CONNECTION) expect(g.edgeInLane[s]).toBe(e);
            else if (g.edgeUturnZone[s] === 1) expect([g.edgeSegment[s], g.edgeLane[s]]).toEqual([g.edgeSegment[e], g.edgeLane[e]]);
            else {
              // 辅路接入口零长度直连的车道（主路；丁字还有没有横路那一侧辅路）也是（side-join.md）：后继必须是声明的直通车道对
              const j = cache.getJunction(g.edgeToNode[e]!)!;
              if (j.kind === 'junction') {
                expect(j.sideJoin, g.keys[e]).toBeDefined();
                const pairs = bike ? j.sideJoin!.throughBikeLinks : j.sideJoin!.throughLinks;
                const hit = pairs.some(([a, b, c, d]) => a === g.edgeSegment[e] && b === g.edgeLane[e] && c === g.edgeSegment[s] && d === g.edgeLane[s]);
                expect(hit, g.keys[e]).toBe(true);
              } else expect(['continuation', 'diverge', 'merge', 'ramp-fork', 'transition', 'dual-split']).toContain(j.kind);
            }
          }
        } else if (bike) {
          // 自行车连接边：一端是混行车道（机动车道边）时不记那一端的前驱、后继（pack.ts），自行车按 edgeInLane、edgeOutLane 另建；
          // 合幅点（dual-split）上的连接只有自行车边
          expect(predecessors(g, e)).toEqual(g.edgeInLane[e]! >= g.bikeEdgeStart ? [g.edgeInLane[e]!] : []);
          expect(successors(g, e)).toEqual(g.edgeOutLane[e]! >= g.bikeEdgeStart ? [g.edgeOutLane[e]!] : []);
          expect(['junction', 'dual-split']).toContain(cache.getJunction(g.edgeFromNode[e]!)!.kind);
          expect(g.edgeToNode[g.edgeInLane[e]!]).toBe(g.edgeFromNode[e]);
          expect(g.edgeFromNode[g.edgeOutLane[e]!]).toBe(g.edgeFromNode[e]);
        } else {
          // 连接边恰好一个后继（出口车道）、一个前驱（进口车道）
          expect(successors(g, e)).toEqual([g.edgeOutLane[e]]);
          expect(predecessors(g, e)).toEqual([g.edgeInLane[e]]);
          expect(cache.getJunction(g.edgeFromNode[e]!)!.kind).toBe('junction');
          expect(g.edgeToNode[g.edgeInLane[e]!]).toBe(g.edgeFromNode[e]);
          expect(g.edgeFromNode[g.edgeOutLane[e]!]).toBe(g.edgeFromNode[e]);
        }
      }
      // 前驱与后继互为逆关系
      let pairs = 0;
      for (let e = 0; e < g.edgeCount; e++) {
        for (const s of successors(g, e)) {
          expect(predecessors(g, s)).toContain(e);
          pairs++;
        }
      }
      expect(g.pred.length).toBe(pairs);
    });
  });

  describe('稳定键', () => {
    it('格式', () => {
      const { g } = compiledOnce(name);
      expect(new Set(g.keys).size).toBe(g.edgeCount);
      for (let e = 0; e < g.edgeCount; e++) {
        const k = g.keys[e]!;
        // 非机动车道的列用编码车道号（bikeColumns.ts）
        const code = (x: number) => g.edgeLane[x]! + (x - g.edgeFirstColumn[x]!) * COLUMN_STRIDE;
        if (g.edgeKind[e] === EDGE_LANE) {
          expect(k).toBe(`s${g.edgeSegment[e]}:${code(e)}${g.edgeUturnZone[e] === 1 ? 'z' : ''}`);
        } else {
          const i = g.edgeInLane[e]!;
          const o = g.edgeOutLane[e]!;
          expect(k).toBe(`j${g.edgeFromNode[e]}:${g.edgeSegment[i]}:${code(i)}>${g.edgeSegment[o]}:${code(o)}`);
        }
        expect(k).toMatch(/^(s\d+:\d+z?|j\d+:\d+:\d+>\d+:\d+)$/);
      }
    });

    it('同一路网编译两次，结果逐项相同；同样的修路过程得到相同的车道图', () => {
      const a = compiledOnce(name);
      expect(compileNetwork(a.net).g).toEqual(a.g);
      expect(compileScenario(name).g).toEqual(a.g);
    });
  });

  describe('限速', () => {
    it('连接边 = min(进口限速, 出口限速, √(2.5 m/s² × 最小半径))', () => {
      const { cache, g } = compiledOnce(name);
      const byKey = new Map<string, readonly { x: number; y: number }[]>();
      for (const nid of cache.nodeIds()) {
        for (const c of cache.getJunction(nid)!.connections) {
          byKey.set(`j${nid}:${c.from.segment}:${c.from.laneIndex}>${c.to.segment}:${c.to.laneIndex}`, c.path.points);
        }
      }
      for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
        const r = circumMinRadius(byKey.get(g.keys[e]!)!);
        const expected = Math.min(g.edgeSpeed[g.edgeInLane[e]!]!, g.edgeSpeed[g.edgeOutLane[e]!]!, Math.sqrt(CONNECTION_LATERAL_ACCEL * r));
        expect(g.edgeSpeed[e]).toBeCloseTo(expected, 6);
      }
    });
  });
});

/** 车道边 e 不是切成多列的非机动车道：多列的各列路径从车道中线平移，长度与车道路径不同。 */
function isSingle(g: LaneGraph, e: number): boolean {
  return e < g.bikeEdgeStart || (g.edgeLeft[e] === -1 && g.edgeRight[e] === -1);
}
