import { describe, expect, it } from 'vitest';
import { cumulativeLengths, polylineIntersections } from '../../core/math/polyline';
import type { Vec2 } from '../../core/math/types';
import { SCENARIOS, type ScenarioName } from '../../core/testing/scenarios';
import { scenariosInTier } from '../../core/testing/tier';
import { BIKE_MERGE_CONFLICT_DISTANCE, MERGE_CONFLICT_DISTANCE, NEAR_PASS_DISTANCE } from './conflicts';
import { pointAt } from './query';
import { armSegment, compileScenario, compileShortArmCross, conflictBetween, connectionsBetween, junctionNode } from './testing';
import { isBikeRide } from './bikeRide';
import { CONFLICT_CROSSING, CONFLICT_MERGE, EDGE_CONNECTION, type LaneGraph, RULE_SIGN, RULE_TURN, RULE_UTURN, TURN_STRAIGHT, TURN_UTURN } from './types';

// 示例城市、双层道路只在验收档跑（src/core/testing/tier.ts）
const ALL = scenariosInTier(Object.keys(SCENARIOS) as ScenarioName[]);

/** 两条逐场景检查都只读，共用一份编译结果。 */
const compiled = new Map<ScenarioName, LaneGraph>();
function graphOf(name: ScenarioName): LaneGraph {
  let g = compiled.get(name);
  if (!g) compiled.set(name, (g = compileScenario(name).g));
  return g;
}

/** 同一车道出发的路径横穿、掉头与另一条路径相交两次、掉头不相交但靠近的次数 */
interface UturnCounts {
  sameLaneCrossings: number;
  uturnTwice: number;
  uturnNear: number;
}

/** 检查一张车道图的冲突与独立求交结果一致，返回掉头相关的计数。 */
function checkConflicts(g: LaneGraph): UturnCounts {
  const counts = { sameLaneCrossings: 0, uturnTwice: 0, uturnNear: 0 };
  let expectedCount = 0;
  for (const [a, b] of connectionPairs(g)) {
    const k = conflictBetween(g, a, b);
    if (g.edgeInLane[a] === g.edgeInLane[b]) {
      if (g.edgeTurn[a] !== TURN_UTURN && g.edgeTurn[b] !== TURN_UTURN) {
        expect(k).toBe(-1);
        continue;
      }
      // 共同的起点不算；离开起点 1 m 以后的交点是掉头路径横穿回来
      const pa = edgePoints(g, a);
      const pb = edgePoints(g, b);
      const hits = polylineIntersections(pa, cumulativeLengths(pa), pb, cumulativeLengths(pb)).crossings.filter((h) => h.sa > 1 && h.sb > 1);
      if (hits.length > 0) {
        expect(g.conflictKind[k]).toBe(CONFLICT_CROSSING);
        // 独立求交按折线长度算弧长，车道图沿用几何层的弧长（比折线略长），只比到 5 cm
        expect(g.conflictSA[k]).toBeCloseTo(hits[0]!.sa, 1);
        expect(g.conflictSB[k]).toBeCloseTo(hits[0]!.sb, 1);
        expectedCount++;
        counts.sameLaneCrossings++;
      } else {
        expect(k).toBe(-1);
      }
      continue;
    }
    if (g.edgeFirstColumn[g.edgeInLane[a]!] === g.edgeFirstColumn[g.edgeInLane[b]!] && g.edgeOutLane[a] !== g.edgeOutLane[b] && conflictTurn(g, a) === conflictTurn(g, b)) {
      // 同一条进口非机动车道的不同列、同一转向驶向不同出口列：路径相交的记交叉冲突；不相交的可以靠近到 BIKE_MERGE_CONFLICT_DISTANCE
      // 记冲突，没有冲突的一定不相交（一直并排的互不避让）
      const pa = edgePoints(g, a);
      const pb = edgePoints(g, b);
      const crosses = polylineIntersections(pa, cumulativeLengths(pa), pb, cumulativeLengths(pb)).crossings.length > 0;
      if (crosses) expect(k).not.toBe(-1);
      // 没有冲突的一定一直相距 BIKE_MERGE_CONFLICT_DISTANCE 以上（用折线顶点到另一条折线的距离，只会高估，留 0.05 m 余量）
      if (k === -1) {
        const near = Math.min(...pa.map((p) => distToPolyline(p, pb)), ...pb.map((p) => distToPolyline(p, pa)));
        expect(near).toBeGreaterThanOrEqual(BIKE_MERGE_CONFLICT_DISTANCE - 0.05);
      }
      expectedCount += conflictsBetween(g, a, b).length;
      continue;
    }
    if (g.edgeEntryS[a]! > 0 || g.edgeEntryS[b]! > 0) {
      // 掉头段里的掉头在路口外汇入驶出车道，路口里没有合流冲突
      expect(k).toBe(-1);
      continue;
    }
    if (g.edgeOutLane[a] === g.edgeOutLane[b]) {
      expect(g.conflictKind[k]).toBe(CONFLICT_MERGE);
      expectedCount++;
      continue;
    }
    const pa = edgePoints(g, a);
    const pb = edgePoints(g, b);
    const hits = polylineIntersections(pa, cumulativeLengths(pa), pb, cumulativeLengths(pb)).crossings;
    const all = conflictsBetween(g, a, b);
    if (hits.length > 0) {
      for (const c of all) expect(g.conflictKind[c]).toBe(CONFLICT_CROSSING);
      // 掉头、或含自行车连接的对与另一条路径进出各交一次时，两个交点各一个冲突
      const twice = g.edgeTurn[a] === TURN_UTURN || g.edgeTurn[b] === TURN_UTURN || b >= g.bikeEdgeStart;
      const onA = [...new Set(hits.map((h) => Math.round(h.sa)))];
      // 含自行车连接、没有掉头的对每个交点都记
      const bikeOnly = b >= g.bikeEdgeStart && g.edgeTurn[a] !== TURN_UTURN && g.edgeTurn[b] !== TURN_UTURN;
      const expected = bikeOnly ? spacedCount(hits.map((h) => h.sa)) : twice && onA.length >= 2 ? 2 : 1;
      expect(all).toHaveLength(expected);
      if (expected >= 2) {
        counts.uturnTwice++;
        for (const c of all) expect(hits.some((h) => Math.abs(g.conflictSA[c]! - h.sa) < 0.1 && Math.abs(g.conflictSB[c]! - h.sb) < 0.1)).toBe(true);
      }
      expectedCount += expected;
    } else if (sameBikeLane(g, a, b)) {
      // 同一条非机动车道不同列的路径并排，靠近不算冲突
      expect(k).toBe(-1);
    } else if (b >= g.bikeEdgeStart && distToPolyline(pa[0]!, pb) < NEAR_PASS_DISTANCE && distToPolyline(pb[0]!, pa) < NEAR_PASS_DISTANCE) {
      // 自行车连接与旁边车道的连接从停止线起就并排，不算冲突
      expect(k).toBe(-1);
    } else if (minDistance(pa, pb) < NEAR_PASS_DISTANCE) {
      // 不相交但靠近到不足一个车宽（掉头向右摆出或转回时最常见）：交叉冲突；掉头一方让（有让行标志的路口按标志；两条都是掉头时按其他规则）
      expect(all).toHaveLength(1);
      expect(g.conflictKind[k]).toBe(CONFLICT_CROSSING);
      if (hasUturn(g, a, b) && g.edgeTurn[a] !== g.edgeTurn[b]) {
        expect([RULE_UTURN, RULE_SIGN]).toContain(g.conflictRule[k]);
        if (g.conflictRule[k] === RULE_UTURN) expect(g.conflictWinner[k]).toBe(g.edgeTurn[a] === TURN_UTURN ? 1 : 0);
      }
      if (hasUturn(g, a, b)) counts.uturnNear++;
      expectedCount++;
    } else {
      expect(k).toBe(-1);
    }
  }
  let rideConflicts = 0;
  for (let c = 0; c < g.conflictCount; c++) if (isBikeRide(g, g.conflictA[c]!) || isBikeRide(g, g.conflictB[c]!)) rideConflicts++;
  expect(g.conflictCount - rideConflicts).toBe(expectedCount);
  for (let c = 0; c < g.conflictCount; c++) {
    expect(g.conflictA[c]).toBeLessThan(g.conflictB[c]!);
    expect(g.conflictA[c]).toBeGreaterThanOrEqual(g.laneEdgeCount);
  }
  return counts;
}

/** 两条连接边的进口或出口是同一条非机动车道（不同列）。 */
/** 冲突判定用的转向：二次过街路线两段都随直行相位走，按直行算。 */
function conflictTurn(g: LaneGraph, e: number): number {
  return g.edgeFirstMovement[e]! >= 0 ? TURN_STRAIGHT : g.edgeTurn[e]!;
}

function sameBikeLane(g: LaneGraph, a: number, b: number): boolean {
  const same = (x: number, y: number) => g.edgeFirstColumn[x] === g.edgeFirstColumn[y];
  return same(g.edgeInLane[a]!, g.edgeInLane[b]!) || same(g.edgeOutLane[a]!, g.edgeOutLane[b]!);
}

/** 同一条进口非机动车道不同列、同一转向驶向不同出口列：并排骑，靠近到 BIKE_MERGE_CONFLICT_DISTANCE 才算冲突（conflicts.ts 的 sideBySide）。 */
function sideBySideBike(g: LaneGraph, a: number, b: number): boolean {
  if (Math.max(a, b) < g.bikeEdgeStart) return false;
  const la = g.edgeInLane[a]!;
  const lb = g.edgeInLane[b]!;
  return (
    la !== lb &&
    g.edgeFirstColumn[la] === g.edgeFirstColumn[lb] &&
    g.edgeOutLane[a] !== g.edgeOutLane[b] &&
    conflictTurn(g, a) === conflictTurn(g, b)
  );
}

function edgePoints(g: LaneGraph, e: number): Vec2[] {
  const out: Vec2[] = [];
  for (let k = g.pointStart[e]!; k < g.pointStart[e + 1]!; k++) out.push({ x: g.points[k * 3]!, y: g.points[k * 3 + 1]! });
  return out;
}

function distToPolyline(p: Vec2, pts: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const u = l2 > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(p.x - a.x - dx * u, p.y - a.y - dy * u));
  }
  return best;
}

/** 两条边之间的全部冲突编号。 */
function conflictsBetween(g: LaneGraph, a: number, b: number): number[] {
  const out: number[] = [];
  for (let c = 0; c < g.conflictCount; c++) {
    if ((g.conflictA[c] === a && g.conflictB[c] === b) || (g.conflictA[c] === b && g.conflictB[c] === a)) out.push(c);
  }
  return out;
}

/** 两条折线之间的最小距离（两条折线的采样点到对方的距离，取小的）。 */
function minDistance(pa: readonly Vec2[], pb: readonly Vec2[]): number {
  let best = Infinity;
  for (const p of pa) best = Math.min(best, distToPolyline(p, pb));
  for (const p of pb) best = Math.min(best, distToPolyline(p, pa));
  return best;
}

/** 至少一条是掉头。 */
function hasUturn(g: LaneGraph, a: number, b: number): boolean {
  return g.edgeTurn[a] === TURN_UTURN || g.edgeTurn[b] === TURN_UTURN;
}

/** 同一路口的两条连接边（含自行车连接边，不含沿横道掉头的自行车连接边：它的冲突规则不同，单独测）。 */
function connectionPairs(g: LaneGraph): [number, number][] {
  const out: [number, number][] = [];
  for (let a = g.laneEdgeCount; a < g.edgeCount; a++) {
    if (g.edgeKind[a] !== EDGE_CONNECTION || isBikeRide(g, a)) continue;
    for (let b = a + 1; b < g.edgeCount; b++) {
      if (g.edgeKind[b] === EDGE_CONNECTION && !isBikeRide(g, b) && g.edgeFromNode[a] === g.edgeFromNode[b]) out.push([a, b]);
    }
  }
  return out;
}

describe('冲突', () => {
  it('十字路口：左转与对向直行是交叉冲突', () => {
    const c = compileScenario('cross');
    const { g, net } = c;
    const node = junctionNode(c);
    const west = armSegment(net, node, -1, 0);
    const east = armSegment(net, node, 1, 0);
    const north = armSegment(net, node, 0, 1);
    const [left] = connectionsBetween(g, west, north);
    const straights = connectionsBetween(g, east, west);
    expect(straights.length).toBe(2);
    for (const s of straights) {
      const k = conflictBetween(g, left!, s);
      expect(k).toBeGreaterThanOrEqual(0);
      expect(g.conflictKind[k]).toBe(CONFLICT_CROSSING);
    }
  });

  it('两条连接汇入同一条出口车道是合流冲突', () => {
    const c = compileScenario('cross');
    const { g, net } = c;
    const node = junctionNode(c);
    const west = armSegment(net, node, -1, 0);
    const east = armSegment(net, node, 1, 0);
    const south = armSegment(net, node, 0, -1);
    const north = armSegment(net, node, 0, 1);
    // 西进口右转（去南）与东进口左转（去南）
    const [right] = connectionsBetween(g, west, south);
    const [left] = connectionsBetween(g, east, south);
    expect(g.edgeOutLane[right!]).not.toBe(g.edgeOutLane[left!]);
    // 南进口直行（去北）的最右车道 与 西进口左转（去北）、东进口右转（去北）
    const toNorth = [...connectionsBetween(g, west, north), ...connectionsBetween(g, east, north), ...connectionsBetween(g, south, north)];
    let merges = 0;
    for (const a of toNorth) {
      for (const b of toNorth) {
        if (a >= b || g.edgeOutLane[a] !== g.edgeOutLane[b]) continue;
        const k = conflictBetween(g, a, b);
        expect(g.conflictKind[k]).toBe(CONFLICT_MERGE);
        merges++;
      }
    }
    expect(merges).toBe(2);
  });

  // 按场景拆成单独的用例：全部场景合在一条用例里，机器忙时会超过单条超时。
  // 测试场景的臂都放得下掉头段；短臂十字路口放不下，掉头退回路口里，覆盖路口内掉头的冲突
  const uturnCounts = new Map<string, UturnCounts>();
  const cases: [string, () => LaneGraph][] = [...ALL.map((n): [string, () => LaneGraph] => [n, () => graphOf(n)]), ['短臂十字路口', () => compileShortArmCross().g]];
  it.each(cases)('%s：分流不算冲突（掉头分开后再横穿的除外），同出口车道必有合流冲突，其余冲突与独立求交结果一致', (name, graph) => {
    uturnCounts.set(name, checkConflicts(graph()));
  });

  it('所有场景合计：掉头横穿同车道路径、与路径相交两次、靠近不相交的情况都出现过', () => {
    const total = { sameLaneCrossings: 0, uturnTwice: 0, uturnNear: 0 };
    for (const [name, graph] of cases) {
      // 只跑这一条用例时，上面的逐场景用例没有跑过，补算
      const c = uturnCounts.get(name) ?? checkConflicts(graph());
      total.sameLaneCrossings += c.sameLaneCrossings;
      total.uturnTwice += c.uturnTwice;
      total.uturnNear += c.uturnNear;
    }
    // 路口内的默认掉头先向右摆再左转，会横穿同一车道出发的直行、左转路径
    expect(total.sameLaneCrossings).toBeGreaterThan(0);
    // 灯泡形掉头与横穿路口的路径相交两次；与右转、相邻车道的直行等路径不相交但靠得比车宽近（cross 每个进口各有）
    expect(total.uturnTwice).toBeGreaterThan(0);
    expect(total.uturnNear).toBeGreaterThan(0);
  });

  it('冲突点在两条边上的弧长与几何一致', () => {
    for (const name of ALL) {
      const g = graphOf(name);
      for (let c = 0; c < g.conflictCount; c++) {
        const a = g.conflictA[c]!;
        const b = g.conflictB[c]!;
        const sa = g.conflictSA[c]!;
        const sb = g.conflictSB[c]!;
        expect(sa).toBeGreaterThanOrEqual(0);
        expect(sa).toBeLessThanOrEqual(g.edgeLength[a]!);
        expect(sb).toBeGreaterThanOrEqual(0);
        expect(sb).toBeLessThanOrEqual(g.edgeLength[b]!);
        // 骑行边沿横道走，冲突位置按它和对方的相交区间定，不走这里的靠近/合流距离判断
        if (isBikeRide(g, a) || isBikeRide(g, b)) continue;
        const pa = pointAt(g, a, sa);
        const pb = pointAt(g, b, sb);
        if (g.conflictKind[c] === CONFLICT_CROSSING && Math.hypot(pa.x - pb.x, pa.y - pb.y) > 1e-6) {
          // 与别的路径靠近而不相交：冲突点是各自第一次离对方路径不到阈值的位置；起点就已靠近时在起点。
          // 并排的自行车按 BIKE_MERGE_CONFLICT_DISTANCE 记，其余按 NEAR_PASS_DISTANCE。
          const near = sideBySideBike(g, a, b) ? BIKE_MERGE_CONFLICT_DISTANCE : NEAR_PASS_DISTANCE;
          const nearAt = (p: Vec2, s: number, other: number) => {
            const d = distToPolyline(p, edgePoints(g, other));
            if (s === 0) expect(d).toBeLessThanOrEqual(near + 0.05);
            else expect(d).toBeCloseTo(near, 1);
          };
          nearAt(pa, sa, b);
          nearAt(pb, sb, a);
        } else if (g.conflictKind[c] === CONFLICT_CROSSING) {
          // 交叉冲突：两条边上的冲突点是同一个点
          expect(Math.hypot(pa.x - pb.x, pa.y - pb.y)).toBeLessThan(1e-6);
        } else {
          // 合流冲突：冲突点是各自第一次离对方路径不到合流距离的位置（两条都是自行车连接时按车宽取 BIKE_MERGE_CONFLICT_DISTANCE）；
          // 起点就已靠近时在起点
          const dist = Math.min(a, b) >= g.bikeEdgeStart ? BIKE_MERGE_CONFLICT_DISTANCE : MERGE_CONFLICT_DISTANCE;
          const mergeAt = (p: Vec2, s: number, other: number) => {
            const d = distToPolyline(p, edgePoints(g, other));
            if (s === 0) expect(d).toBeLessThanOrEqual(dist + 0.05);
            else expect(d).toBeCloseTo(dist, 1);
          };
          mergeAt(pa, sa, b);
          mergeAt(pb, sb, a);
          // 冲突点之前的采样点都离对方更远
          for (let k = g.pointStart[a]!; k < g.pointStart[a + 1]! && g.pointS[k]! < sa - 1e-9; k++) {
            expect(distToPolyline({ x: g.points[k * 3]!, y: g.points[k * 3 + 1]! }, edgePoints(g, b))).toBeGreaterThanOrEqual(dist);
          }
        }
      }
    }
  });

  it('每条边的冲突索引覆盖且只覆盖它参与的冲突', () => {
    const { g } = compileScenario('fiveWay');
    for (let e = 0; e < g.edgeCount; e++) {
      const listed = Array.from(g.edgeConflicts.subarray(g.edgeConflictStart[e]!, g.edgeConflictStart[e + 1]!));
      const expected: number[] = [];
      for (let c = 0; c < g.conflictCount; c++) if (g.conflictA[c] === e || g.conflictB[c] === e) expected.push(c);
      expect(listed).toEqual(expected);
    }
    // 左转与对向直行的冲突由"转弯让直行"决定
    expect(Array.from(g.conflictRule).includes(RULE_TURN)).toBe(true);
  });
});

/** 沿 A 相隔至少 1 m 的交点个数（conflicts.ts 记下一个交点后，从 1 m 之后找下一个）。 */
function spacedCount(sa: readonly number[]): number {
  let n = 0;
  let last = -Infinity;
  for (const s of [...sa].sort((x, y) => x - y)) {
    if (s >= last + 1) {
      n++;
      last = s;
    }
  }
  return n;
}
