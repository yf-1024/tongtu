import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { addRoad, v } from '../../core/testing/scenarios';
import type { JunctionConnection } from './drafts';
import { OPPOSITE_TOLERANCE, decidePriority, rightSide } from './priority';
import { armSegment, compileNetwork, compileScenarioFullJunctions, compileScenario, compileScenarioWithoutSigns, compileShortArmMixed, conflictBetween, conflictWinnerEdge, connectionsBetween, junctionNode, withoutDefaultSigns } from './testing';
import { CONFLICT_MERGE, RULE_FALLBACK, RULE_LEFT_ARC, RULE_RIGHT_SIDE, RULE_ROAD_CLASS, RULE_TURN, RULE_UTURN, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT, TURN_UTURN } from './types';
import { isBikeRide } from './bikeRide';

const deg = (d: number) => (d * Math.PI) / 180;

/** 合成一条连接：从方位角 armDeg 的臂驶入。 */
function conn(edge: number, armDeg: number, opts: Partial<JunctionConnection> = {}): JunctionConnection {
  const a = deg(armDeg);
  const dir = { x: Math.cos(a), y: Math.sin(a) };
  return {
    edge,
    inLane: edge,
    outLane: 100 + edge,
    inGroup: edge,
    outGroup: 100 + edge,
    classRank: 2,
    turn: TURN_STRAIGHT,
    entry: 0,
    armAngle: ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI),
    inDir: { x: -dir.x, y: -dir.y },
    start: { x: dir.x * 20, y: dir.y * 20 },
    length: 20,
    ...opts,
  };
}

describe('优先权规则', () => {
  it('规则 1：主干路 × 支路，主干路上的车优先', () => {
    const c = compileScenarioWithoutSigns('mixedClass');
    const { g, net } = c;
    let checked = 0;
    for (let k = 0; k < g.conflictCount; k++) {
      const a = g.conflictA[k]!;
      const b = g.conflictB[k]!;
      const ca = net.getCrossSection(net.getSegment(g.edgeSegment[a]!)!.crossSectionId)!.roadClass;
      const cb = net.getCrossSection(net.getSegment(g.edgeSegment[b]!)!.crossSectionId)!.roadClass;
      // 掉头先于道路等级判定（见"掉头让所有其他方向"）
      if (ca === cb || g.edgeTurn[a] === TURN_UTURN || g.edgeTurn[b] === TURN_UTURN) continue;
      expect(g.conflictRule[k]).toBe(RULE_ROAD_CLASS);
      const winner = conflictWinnerEdge(g, k);
      expect(net.getCrossSection(net.getSegment(g.edgeSegment[winner]!)!.crossSectionId)!.roadClass).toBe('arterial');
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
    // 主干路左转与支路直行交叉：按第二条规则左转要让直行，但道路等级先起作用，主干路左转优先
    const node = junctionNode(c);
    const southLocal = armSegment(net, node, 0, -1);
    const northLocal = armSegment(net, node, 0, 1);
    const westArterial = armSegment(net, node, -1, 0);
    const [leftFromArterial] = connectionsBetween(g, westArterial, northLocal);
    const [straightLocal] = connectionsBetween(g, southLocal, northLocal);
    const k = conflictBetween(g, leftFromArterial!, straightLocal!);
    expect(k).toBeGreaterThanOrEqual(0);
    expect(g.conflictRule[k]).toBe(RULE_ROAD_CLASS);
    expect(conflictWinnerEdge(g, k)).toBe(leftFromArterial);
  });

  it('规则 1：匝道等级最低，汇入时让行', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-150, 0), v(150, 0));
    addRoad(net, v(0, 120), v(0, 0), { cs: 'ramp-1' });
    const { g } = compileNetwork(net);
    const ramp = net.segmentIds().find((id) => net.getSegment(id)!.crossSectionId === 'ramp-1')!;
    let checked = 0;
    for (let k = 0; k < g.conflictCount; k++) {
      const a = g.conflictA[k]!;
      const b = g.conflictB[k]!;
      if ((g.edgeSegment[a] === ramp) === (g.edgeSegment[b] === ramp)) continue;
      if (g.edgeTurn[a] === TURN_UTURN || g.edgeTurn[b] === TURN_UTURN) continue;
      expect(g.conflictRule[k]).toBe(RULE_ROAD_CLASS);
      expect(g.edgeSegment[conflictWinnerEdge(g, k)]).not.toBe(ramp);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('规则 2：同等级十字路口，直行优先于对向左转', () => {
    const c = compileScenario('cross');
    const { g, net } = c;
    const node = junctionNode(c);
    const west = armSegment(net, node, -1, 0);
    const east = armSegment(net, node, 1, 0);
    const north = armSegment(net, node, 0, 1);
    const [left] = connectionsBetween(g, west, north);
    for (const s of connectionsBetween(g, east, west)) {
      const k = conflictBetween(g, left!, s);
      expect(g.conflictRule[k]).toBe(RULE_TURN);
      expect(conflictWinnerEdge(g, k)).toBe(s);
    }
  });

  it('规则 2：同等级，直行与右转汇入同一条出口车道，直行优先', () => {
    const c = compileScenario('cross');
    const { g, net } = c;
    const node = junctionNode(c);
    const east = armSegment(net, node, 1, 0);
    const south = armSegment(net, node, 0, -1);
    const north = armSegment(net, node, 0, 1);
    // 东进口右转去北，与南进口直行去北的最右车道合流；按右方规则东进口会优先，规则 2 先起作用
    const [right] = connectionsBetween(g, east, north);
    expect(g.edgeTurn[right!]).toBe(TURN_RIGHT);
    const straight = connectionsBetween(g, south, north).find((e) => g.edgeOutLane[e] === g.edgeOutLane[right!])!;
    expect(g.edgeTurn[straight]).toBe(TURN_STRAIGHT);
    const k = conflictBetween(g, right!, straight);
    expect(g.conflictKind[k]).toBe(CONFLICT_MERGE);
    expect(g.conflictRule[k]).toBe(RULE_TURN);
    expect(conflictWinnerEdge(g, k)).toBe(straight);
  });

  it('规则 2：同等级，对向的左转与右转汇入同一条出口车道，左转优先', () => {
    // mixedClass：北面支路只有一条驶离车道，主干路西进口左转与东进口右转都汇入它
    const c = compileScenarioWithoutSigns('mixedClass');
    const { g, net } = c;
    const node = junctionNode(c);
    const west = armSegment(net, node, -1, 0);
    const east = armSegment(net, node, 1, 0);
    const north = armSegment(net, node, 0, 1);
    const [left] = connectionsBetween(g, west, north);
    const [right] = connectionsBetween(g, east, north);
    expect(g.edgeTurn[left!]).toBe(TURN_LEFT);
    expect(g.edgeTurn[right!]).toBe(TURN_RIGHT);
    expect(g.edgeOutLane[left!]).toBe(g.edgeOutLane[right!]);
    const k = conflictBetween(g, left!, right!);
    expect(g.conflictKind[k]).toBe(CONFLICT_MERGE);
    expect(g.conflictRule[k]).toBe(RULE_TURN);
    expect(conflictWinnerEdge(g, k)).toBe(left);
  });

  it('规则 3：同等级、都是直行时，右方来车优先', () => {
    const c = compileScenario('cross');
    const { g, net } = c;
    const node = junctionNode(c);
    const west = armSegment(net, node, -1, 0);
    const east = armSegment(net, node, 1, 0);
    const south = armSegment(net, node, 0, -1);
    const north = armSegment(net, node, 0, 1);
    // 由西向东的车，右方是南；由南向北的车从它的右方来
    const eastbound = connectionsBetween(g, west, east);
    const northbound = connectionsBetween(g, south, north);
    let checked = 0;
    for (const a of eastbound) {
      for (const b of northbound) {
        const k = conflictBetween(g, a, b);
        if (k < 0) continue;
        expect(g.conflictRule[k]).toBe(RULE_RIGHT_SIDE);
        expect(conflictWinnerEdge(g, k)).toBe(b);
        checked++;
      }
    }
    expect(checked).toBe(4);
  });

  it('掉头让所有其他方向，不论道路等级；两条都掉头时按其余规则', () => {
    // 掉头在路口里的主干路 × 支路（臂长放得下掉头段时掉头在掉头段里，不进路口冲突）
    const c = withoutDefaultSigns(compileShortArmMixed());
    const { g, net } = c;
    const node = junctionNode(c);
    const westArterial = armSegment(net, node, -1, 0);
    let checked = 0;
    let higherClass = 0;
    for (let k = 0; k < g.conflictCount; k++) {
      const ua = g.edgeTurn[g.conflictA[k]!] === TURN_UTURN && !isBikeRide(g, g.conflictA[k]!);
      const ub = g.edgeTurn[g.conflictB[k]!] === TURN_UTURN && !isBikeRide(g, g.conflictB[k]!);
      if (isBikeRide(g, g.conflictA[k]!) || isBikeRide(g, g.conflictB[k]!)) continue;
      if (ua === ub) {
        expect(g.conflictRule[k]).not.toBe(RULE_UTURN);
        continue;
      }
      const uturn = ua ? g.conflictA[k]! : g.conflictB[k]!;
      expect(g.conflictRule[k]).toBe(RULE_UTURN);
      expect(conflictWinnerEdge(g, k)).not.toBe(uturn);
      const other = ua ? g.conflictB[k]! : g.conflictA[k]!;
      if (g.edgeClassRank[uturn]! > g.edgeClassRank[other]!) higherClass++;
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
    // 主干路上掉头的车也让支路上的车
    expect(higherClass).toBeGreaterThan(0);
    const [uturn] = connectionsBetween(g, westArterial, westArterial);
    expect(g.edgeTurn[uturn!]).toBe(TURN_UTURN);
    // 合成的两条连接：主干路掉头遇到匝道直行，匝道优先；两条都掉头时按右方规则
    const p = decidePriority(conn(1, 180, { turn: TURN_UTURN, classRank: 3 }), conn(2, 270, { classRank: 0 }));
    expect(p).toEqual({ winner: 1, rule: RULE_UTURN });
    const both = decidePriority(conn(1, 180, { turn: TURN_UTURN }), conn(2, 270, { turn: TURN_UTURN }));
    expect(both).toEqual({ winner: 1, rule: RULE_RIGHT_SIDE });
  });

  it('优先方与参数顺序无关', () => {
    const cases: [JunctionConnection, JunctionConnection][] = [
      [conn(1, 180, { turn: TURN_UTURN, classRank: 4 }), conn(2, 270, { turn: TURN_RIGHT })],
      [conn(1, 180), conn(2, 270)],
      [conn(1, 180, { classRank: 3 }), conn(2, 270)],
      [conn(1, 180, { turn: TURN_LEFT }), conn(2, 0, { turn: TURN_RIGHT })],
      [conn(1, 0), conn(2, 180)],
      [conn(1, 90), conn(2, 90, { start: { x: 3.5, y: 20 } })],
    ];
    for (const [a, b] of cases) {
      const ab = decidePriority(a, b);
      const ba = decidePriority(b, a);
      expect(ab.rule).toBe(ba.rule);
      expect(ab.winner).toBe(1 - ba.winner);
    }
  });
});

describe('右方的判定', () => {
  it('从 a 的臂逆时针转 (0°, 180°) 到达的臂在 a 的右方', () => {
    // 从西臂（180°）驶入、向东行驶：南臂（270°）在右方，北臂（90°）在左方
    expect(rightSide(conn(1, 180), conn(2, 270))).toBe(1);
    expect(rightSide(conn(1, 180), conn(2, 90))).toBe(-1);
    expect(rightSide(conn(1, 270), conn(2, 180))).toBe(-1);
  });

  it('正对面（180° ± 容差）分不出右方，交给兜底规则', () => {
    expect(rightSide(conn(1, 0), conn(2, 180))).toBe(0);
    expect(rightSide(conn(1, 0), conn(2, 180 + 0.9 * (OPPOSITE_TOLERANCE * 180) / Math.PI))).toBe(0);
    expect(rightSide(conn(1, 0), conn(2, 180 - 1.1 * (OPPOSITE_TOLERANCE * 180) / Math.PI))).toBe(1);
    const p = decidePriority(conn(5, 0), conn(3, 180));
    expect(p.rule).toBe(RULE_FALLBACK);
    // 兜底：边编号小的优先
    expect(p.winner).toBe(1);
  });

  it('同一条臂的两条车道，靠右的车道优先', () => {
    // 北臂（90°）驶入、向南行驶：右手边是西（x 更小）
    const leftLane = conn(1, 90, { start: { x: 1.75, y: 20 } });
    const rightLane = conn(2, 90, { start: { x: -1.75, y: 20 } });
    expect(rightSide(leftLane, rightLane)).toBe(1);
    const p = decidePriority(leftLane, rightLane);
    expect(p.rule).toBe(RULE_RIGHT_SIDE);
    expect(p.winner).toBe(1);
  });
});

describe('对向左转交叉（主辅路平交横路左转进主幅、辅幅）', () => {
  it('正对面两个进口的左转：路径长的（进辅幅的大弧线）让路径短的，与边编号无关', () => {
    const short = conn(5, 90, { turn: TURN_LEFT, length: 18 });
    const long = conn(1, 270, { turn: TURN_LEFT, length: 30 });
    const p = decidePriority(long, short);
    expect(p).toEqual({ winner: 1, rule: RULE_LEFT_ARC });
    expect(decidePriority(short, long)).toEqual({ winner: 0, rule: RULE_LEFT_ARC });
  });
});

describe('主辅路平交里对向左转交叉', () => {
  it('横路对向左转同时放行：进辅幅的大弧线让进主幅的，信号和无信号两种优先方都一致', () => {
    const { g } = compileScenarioFullJunctions('combinedCross');
    let arcRules = 0;
    for (let k = 0; k < g.conflictCount; k++) {
      if (g.conflictRule[k] !== RULE_LEFT_ARC) continue;
      arcRules++;
      const a = g.conflictA[k]!;
      const b = g.conflictB[k]!;
      expect(g.edgeTurn[a] === TURN_LEFT && g.edgeTurn[b] === TURN_LEFT).toBe(true);
      const winner = g.conflictWinner[k] === 0 ? a : b;
      const loser = winner === a ? b : a;
      expect(g.edgeLength[winner]!).toBeLessThan(g.edgeLength[loser]!);
      expect(g.conflictSignalWinner[k]).toBe(g.conflictWinner[k]);
    }
    expect(arcRules).toBeGreaterThan(0);
  });
});
