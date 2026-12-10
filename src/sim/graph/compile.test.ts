import { describe, expect, it } from 'vitest';
import type { ApproachWidening } from '../../core/network/types';
import { isMotorUse, laneInfos } from '../../core/network/crossSections';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { RAMP_SCENARIOS, SCENARIOS, type ScenarioName, addRoad, buildScenario, v } from '../../core/testing/scenarios';
import { scenariosInTier } from '../../core/testing/tier';
import { edgeIndexByKey, predecessors, successors, transferList } from './query';
import { BIKE_TYPES } from '../../core/vehicleTypes';
import { type Compiled, armSegment, compileNetwork, compileScenario, connectionsBetween, junctionNode, zoneLaneCount, zoneSuccessor } from './testing';
import { DIR_BACKWARD, DIR_FORWARD, type LaneGraph, SOLID_ZONE_LENGTH, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT, TURN_UTURN } from './types';

const ALL = Object.keys(SCENARIOS) as ScenarioName[];

/** 只读的检查共用一份编译结果 */
const compiled = new Map<ScenarioName, Compiled>();
function compiledOnce(name: ScenarioName): Compiled {
  let c = compiled.get(name);
  if (!c) compiled.set(name, (c = compileScenario(name)));
  return c;
}

// 连接边 = 非延续路口里机动车道连接的数量（含每条双向臂一条默认掉头、左转的额外落点）
const EXPECTED_CONNECTIONS: Partial<Record<ScenarioName, number>> = {
  continuation: 0,
  // 丘陵上一条路，没有路口
  hills: 0,
  // 水乡平原上隔河相对的两条路，没有路口
  river: 0,
  // 只有跨线和隧道延续节点，没有路口
  underpassSite: 0,
  cross: 20,
  tee: 15,
  wye: 14,
  skew: 20,
  fiveWay: 25,
  curved: 18,
  mixedClass: 20,
  // 变宽点（M5-T12a）：车道零长度直连，没有连接边
  transition: 0,
  // 十字路口下游的变宽点（M5-P8）
  laneDropAfterJunction: 22,
  overpass: 0,
  ramp: 12,
  threeBoard: 24,
  oneway: 8,
  corridor: 100,
  // 分合流节点上的车道直连不算连接边
  rampPair: 0,
  leftRamp: 0,
  weave: 0,
  laneBalance: 0,
  dualExpressway: 30,
  // 环形匝道的段间节点、出口接入口的端头都是延续节点
  rampLoop: 0,
  rampBranch: 0,
  rampDouble: 0,
  // 匝道分岔节点的车道直连不算连接边
  rampFork: 0,
  doubleDeck: 0,
  // T 形路口 10 条（支路禁止左转）+ 开口 6 条（4 条直通、2 条掉头）
  uturnOpening: 16,
  // 路段人行横道（M5-P216）：两个 2 条臂的节点，每个 6 条直通连接（两个方向各 3 条车道）
  midCrossing: 12,
  // 东进口 左|直|直|直右 + 掉头 6 条；西进口 左直|直|直|右 + 掉头 7 条；北进口 左|直|直右 + 左转额外落点 + 掉头 6 条；
  // 南进口 左直|直右 + 左转额外落点 + 掉头 5 条。四条臂的掉头都在掉头段里
  approachWidening: 24,
  // 样例立交只有分合流节点，没有路口
  cloverleafCD: 0,
  turbine: 0,
  directionalY: 0,
  // 紧凑形式（M5-P189）：单点菱形中心一个 4 臂路口；部分苜蓿叶两个丁字端部路口（单行路合幅成组合臂）
  spui: 28,
  parcloA: 36,
  // 主辅路平交（M5-P159）：两个十字路口，合幅点上的车道直连不算连接边；十字默认仅辅路（#347），
  // 平交的车道连接按 #420：主路可左转，横路左右转各有主幅、辅幅两个落点，主辅交叉直行；比 #347 每个路口多 8 条
  combinedCross: 50,
  // 主辅路一条路（#176）：整条主辅路是一条组合路段，两个十字路口；十字默认仅辅路（#347）
  mainSideRoad: 20,
  // 辅路接入口（#296）：北侧支路丁字只接这一侧辅路；这一侧辅路直行 2 条、横路右进 1 条、辅路右出 1 条，
  // 主路和对侧辅路零长度直连、不生成连接边
  sideJoin: 4,
  // 十字辅路接入口（#347）：两侧各一个丁字，每侧辅路直行 2 条、横路右进 1 条、辅路右出 1 条
  sideJoinCross: 8,
  // 4 个进出口：每个 10 条直通加 1 条横移
  sideRoadOpening: 64,
  // 4 个进出口（南北两侧各一个出口、一个入口），都带变速车道和辅路新增车道；两端各一个十字路口
  sideRoadLanes: 60,
  sideRoadMedian45: 60,
  sideRoadMedian20: 60,
  // 快速路平交（#177）：快速路主辅路组合路段被两条横路平交，两个十字路口；十字默认仅辅路（#347）
  expresswayAtGrade: 20,
  // 主路下穿辅路平交（#179、#267）：辅路组合路段与次干路一个十字路口；主幅从下面穿过，合幅点上的车道直连不算连接边；
  // 路口两侧辅路各加 2 条左转专用道和 2 条出口道（#267），比 #179 多 6 条连接边
  mainSideUnderpass: 26,
  // 已有路换成主辅路（#245）：两个十字路口，主路臂是组合横断面；路口按 #420 的主辅路平交规则，与 combinedCross 同规则
  mainSideConvert: 50,
  // 立交模板选址（M5-P192）：只有跨线，没有路口
  interchangeSites: 0,
  // 环岛：4 个 T 形路口。2 车道环道：每个路口环上继续走 2 条、出环 1 条、臂进环 1 条，共 16 条；1 车道环道每个路口 3 条，共 12 条
  roundabout: 16,
  roundabout1: 12,
  // 下穿隧道：地面十字路口同 cross，隧道的延续节点不生成连接边
  underpass: 20,
};

function laneEdge(g: LaneGraph, seg: number, lane: number): number {
  const e = edgeIndexByKey(g).get(`s${seg}:${lane}`);
  if (e === undefined) throw new Error(`没有车道边 s${seg}:${lane}`);
  return e;
}

describe('边与后继', () => {
  // 按场景拆成单独的用例：全部场景合在一条用例里，机器忙时会超过单条超时
  it.each(scenariosInTier(ALL))('%s：各场景的边数', (name) => {
    const { net, g, cache } = compiledOnce(name);
    // 车道边 = 机动车道数之和（横断面里的加上附加车道），从路网独立数出来
    let motor = 0;
    for (const sid of net.segmentIds()) {
      const seg = net.getSegment(sid)!;
      // 进口道展宽每端加新车道和出口道展宽车道
      const added = (w: ApproachWidening | undefined) => (w ? (w.lanes ?? 1) + (w.exitLanes ?? 0) : 0);
      const approaches = added(seg.startApproach) + added(seg.endApproach);
      motor += laneInfos(net.getCrossSection(seg.crossSectionId)!).filter((l) => isMotorUse(l.use)).length + (seg.auxLanes?.length ?? 0) + approaches;
    }
    // 再加上掉头段车道边（有掉头段的进口道每条进口车道一条）
    expect(g.laneEdgeCount).toBe(motor + zoneLaneCount(net, cache));
    // 示例城市的连接边数随布局调整变化，不写死（上面的车道边已验过它整张图编译出来）
    if (name !== 'demo') expect(g.bikeEdgeStart - g.laneEdgeCount).toBe(EXPECTED_CONNECTIONS[name]);
  });

  it('延续节点不生成连接边，前后两条车道直接相连', () => {
    const { net, cache, g } = compileScenario('continuation');
    const node = net.nodeIds().find((id) => cache.getJunction(id)!.kind === 'continuation')!;
    expect(g.bikeEdgeStart).toBe(g.laneEdgeCount);
    const [s1, s2] = net.getNode(node)!.segments.slice().sort((a, b) => a - b);
    // collector-4：车道 1、2 为 backward，3、4 为 forward；路段 1 的 end 接路段 2 的 start
    expect(net.getSegment(s1!)!.end).toBe(node);
    expect(successors(g, laneEdge(g, s1!, 3))).toEqual([laneEdge(g, s2!, 3)]);
    expect(successors(g, laneEdge(g, s1!, 4))).toEqual([laneEdge(g, s2!, 4)]);
    expect(successors(g, laneEdge(g, s2!, 1))).toEqual([laneEdge(g, s1!, 1)]);
    expect(successors(g, laneEdge(g, s2!, 2))).toEqual([laneEdge(g, s1!, 2)]);
    // 驶向断头的车道没有后继
    expect(successors(g, laneEdge(g, s2!, 3))).toEqual([]);

    // 坡道场景：延续节点两侧也是直接相连
    const ramp = compileScenario('ramp');
    for (let e = ramp.g.laneEdgeCount; e < ramp.g.bikeEdgeStart; e++) {
      expect(ramp.cache.getJunction(ramp.g.edgeFromNode[e]!)!.kind).toBe('junction');
    }
  });

  it('十字路口：进口车道的后继就是从它出发的连接边', () => {
    const c = compileScenario('cross');
    const { net, g } = c;
    const node = junctionNode(c);
    const west = armSegment(net, node, -1, 0);
    const north = armSegment(net, node, 0, 1);
    const east = armSegment(net, node, 1, 0);
    const south = armSegment(net, node, 0, -1);
    // 西进口（路段 west 的 forward 车道 3、4，3 在左）：车道 3 左转 + 直行 + 掉头，车道 4 直行 + 右转。
    // 进口道有掉头段：掉头从掉头段前一段的末端出发，其余转向从掉头段车道边出发
    const inner = laneEdge(g, west, 3);
    const outer = laneEdge(g, west, 4);
    const turns = (e: number) =>
      successors(g, e)
        .map((s) => [g.edgeTurn[s], g.edgeSegment[g.edgeOutLane[s]!]])
        .sort((a, b) => a[0]! - b[0]!);
    const innerZone = zoneSuccessor(g, inner);
    const outerZone = zoneSuccessor(g, outer);
    expect(g.keys[innerZone]).toBe(`s${west}:3z`);
    expect(successors(g, inner).filter((s) => s !== innerZone).map((s) => [g.edgeTurn[s], g.edgeSegment[g.edgeOutLane[s]!]])).toEqual([[TURN_UTURN, west]]);
    expect(successors(g, outer)).toEqual([outerZone]);
    expect(turns(innerZone)).toEqual([
      [TURN_LEFT, north],
      [TURN_STRAIGHT, east],
    ]);
    expect(turns(outerZone)).toEqual([
      [TURN_STRAIGHT, east],
      [TURN_RIGHT, south],
    ]);
    // 驶离路口的车道（驶向断头）没有后继
    expect(successors(g, laneEdge(g, west, 1))).toEqual([]);
    expect(zoneSuccessor(g, laneEdge(g, west, 1))).toBe(-1);
  });

  it('非机动车道是自行车边：排在全部机动车边之后，只有自行车能走，与机动车边不互为后继', () => {
    for (const name of ['threeBoard', 'cross', 'tee', 'mixedClass'] as const) {
      const { net, g } = compileScenario(name);
      const index = edgeIndexByKey(g);
      let bikeLanes = 0;
      for (const sid of net.segmentIds()) {
        const cs = net.getCrossSection(net.getSegment(sid)!.crossSectionId)!;
        for (const l of laneInfos(cs)) {
          const e = index.get(`s${sid}:${l.laneIndex}`);
          expect(e).toBeDefined();
          expect(e! >= g.bikeEdgeStart).toBe(!isMotorUse(l.use));
          if (!isMotorUse(l.use)) bikeLanes++;
        }
      }
      expect(bikeLanes).toBeGreaterThan(0);
      for (let e = g.bikeEdgeStart; e < g.edgeCount; e++) {
        expect(g.edgeVehicleTypes[e]).toBe(BIKE_TYPES);
        const seg = net.getSegment(g.edgeSegment[e]!)!;
        expect(isMotorUse(laneInfos(net.getCrossSection(seg.crossSectionId)!)[g.edgeLane[e]!]!.use)).toBe(false);
        for (const s of [...successors(g, e), ...predecessors(g, e)]) expect(s).toBeGreaterThanOrEqual(g.bikeEdgeStart);
      }
      // 这些场景每条路都有非机动车道，没有混行车道
      for (let e = 0; e < g.bikeEdgeStart; e++) expect(g.edgeVehicleTypes[e]! & BIKE_TYPES).toBe(0);
    }
  });

  it('单行道只有一个方向', () => {
    const c = compileScenario('oneway');
    const { net, g } = c;
    const oneway = net.segmentIds().find((id) => net.getSegment(id)!.crossSectionId === 'local-oneway-2')!;
    const edges = [...Array(g.laneEdgeCount).keys()].filter((e) => g.edgeSegment[e] === oneway);
    expect(edges.length).toBe(2);
    for (const e of edges) expect(g.edgeDirection[e]).toBe(DIR_FORWARD);
    // 单行道从路口驶出（路段 start 在路口）：路口里只有驶入单行道的连接，没有从它驶出的
    expect(net.getSegment(oneway)!.start).toBe(junctionNode(c));
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) expect(g.edgeSegment[e]).not.toBe(oneway);
  });

  it('立体交叉的两条路之间没有连接', () => {
    const { g } = compileScenario('overpass');
    expect(g.bikeEdgeStart).toBe(g.laneEdgeCount);
    for (let e = 0; e < g.edgeCount; e++) expect(successors(g, e)).toEqual([]);
  });
});

describe('稳定键', () => {
  it('修改路网后，没受影响的边稳定键不变', () => {
    const net = buildScenario('tee');
    const before = compileNetwork(net).g;
    // 在远处另修一条路：原有的边一条不少，键也不变
    addRoad(net, v(0, 300), v(100, 300), { cs: 'local-2' });
    const after = compileNetwork(net).g;
    const keys = new Set(after.keys);
    for (const k of before.keys) expect(keys.has(k)).toBe(true);
    // 新路的两条机动车道；它的两条非机动车道各切成两列，排在后面
    expect(after.bikeEdgeStart).toBe(before.bikeEdgeStart + 2);
    expect(after.edgeCount).toBe(before.edgeCount + 6);
  });

  it('全部数组都可以转移', () => {
    const { g } = compileScenario('cross');
    const list = transferList(g);
    const typed = Object.values(g).filter((x) => ArrayBuffer.isView(x));
    expect(list.length).toBe(typed.length);
    expect(structuredClone(g)).toEqual(g);
  });
});

describe('相邻车道', () => {
  it('同方向、横断面里紧挨着的车道互为左右相邻', () => {
    const c = compileScenario('cross');
    const { g, net } = c;
    const west = armSegment(net, junctionNode(c), -1, 0);
    // forward（车道 3、4）：3 在左；backward（车道 1、2，行驶方向与路段相反）：2 在左
    expect(g.edgeRight[laneEdge(g, west, 3)]).toBe(laneEdge(g, west, 4));
    expect(g.edgeLeft[laneEdge(g, west, 4)]).toBe(laneEdge(g, west, 3));
    expect(g.edgeLeft[laneEdge(g, west, 3)]).toBe(-1);
    expect(g.edgeRight[laneEdge(g, west, 4)]).toBe(-1);
    expect(g.edgeRight[laneEdge(g, west, 2)]).toBe(laneEdge(g, west, 1));
    expect(g.edgeLeft[laneEdge(g, west, 1)]).toBe(laneEdge(g, west, 2));
    expect(g.edgeLeft[laneEdge(g, west, 2)]).toBe(-1);
    // 连接边没有相邻车道
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
      expect(g.edgeLeft[e]).toBe(-1);
      expect(g.edgeRight[e]).toBe(-1);
    }
  });

  it('相邻关系对称（附加车道、变宽点收掉车道、进口道展宽新车道的单向相邻见 ramp.test.ts、transition.test.ts、approachWidening.test.ts）', () => {
    for (const name of scenariosInTier(ALL).filter((n) => !RAMP_SCENARIOS.has(n) && n !== 'transition' && n !== 'laneDropAfterJunction' && n !== 'approachWidening')) {
      const { g } = compiledOnce(name);
      for (let e = 0; e < g.laneEdgeCount; e++) {
        if (g.edgeLeft[e]! >= 0) expect(g.edgeRight[g.edgeLeft[e]!]).toBe(e);
        if (g.edgeRight[e]! >= 0) expect(g.edgeLeft[g.edgeRight[e]!]).toBe(e);
      }
    }
  });

  it('中间有分隔带不算相邻；对向车道不相邻', () => {
    const net = new RoadNetwork();
    net.registerCrossSection({
      id: 'test-split',
      name: '测试',
      roadClass: 'collector',
      speedLimitKmh: 40,
      elements: [
        { kind: 'sidewalk', width: 2.5 },
        { kind: 'lane', direction: 'backward', use: 'car', width: 3.5 },
        { kind: 'lane', direction: 'forward', use: 'car', width: 3.5 },
        { kind: 'median', style: 'paint', width: 1 },
        { kind: 'lane', direction: 'forward', use: 'car', width: 3.5 },
        { kind: 'median', style: 'green', width: 2 },
      ],
    });
    addRoad(net, v(0, 0), v(100, 0), { cs: 'test-split' });
    const { g } = compileNetwork(net);
    const seg = net.segmentIds()[0]!;
    // 车道 1、2 是 forward，中间隔着路缘带
    expect(g.edgeRight[laneEdge(g, seg, 1)]).toBe(-1);
    expect(g.edgeLeft[laneEdge(g, seg, 2)]).toBe(-1);
    // 车道 0（backward）与车道 1（forward）紧挨着但方向相反
    expect(g.edgeLeft[laneEdge(g, seg, 1)]).toBe(-1);
    expect(g.edgeLeft[laneEdge(g, seg, 0)]).toBe(-1);
    expect(g.edgeRight[laneEdge(g, seg, 0)]).toBe(-1);
  });
});

describe('实线区', () => {
  it('≥ 3 条臂的路口：进口车道末端 30 m；驶向断头的车道没有实线区', () => {
    for (const name of ['cross', 'tee', 'fiveWay', 'oneway'] as const) {
      const { cache, g } = compileScenario(name);
      for (let e = 0; e < g.laneEdgeCount; e++) {
        // 掉头段车道边（约 20 m）整条在实线区里，前一段的实线区是其余的长度
        if (g.edgeUturnZone[e] === 1) {
          expect(g.edgeSolidStart[e]).toBe(0);
          continue;
        }
        const z = zoneSuccessor(g, e);
        const rest = z >= 0 ? SOLID_ZONE_LENGTH - g.edgeLength[z]! : SOLID_ZONE_LENGTH;
        const j = cache.getJunction(g.edgeToNode[e]!)!;
        const expected = j.arms.length >= 3 ? g.edgeLength[e]! - rest : g.edgeLength[e]!;
        expect(g.edgeSolidStart[e]).toBeCloseTo(expected, 9);
      }
    }
  });

  it('2 条臂的折角和断面过渡、延续节点都没有实线区', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    addRoad(net, v(100, 0), v(100, 100));
    const bend = compileNetwork(net);
    const node = bend.net.nodeIds().find((id) => bend.cache.getJunction(id)!.arms.length === 2)!;
    expect(bend.cache.getJunction(node)!.kind).toBe('junction');
    for (const c of [bend, compileScenario('transition'), compileScenario('continuation')]) {
      const { g } = c;
      expect(g.laneEdgeCount).toBeGreaterThan(0);
      for (let e = 0; e < g.laneEdgeCount; e++) expect(g.edgeSolidStart[e]).toBe(g.edgeLength[e]);
    }
    // 变宽点（M5-T12a）的车道零长度直连，没有连接边
    expect(compileScenario('transition').g.bikeEdgeStart).toBe(compileScenario('transition').g.laneEdgeCount);
  });

  it('连接边整条禁止变道', () => {
    const { g } = compileScenario('cross');
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) expect(g.edgeSolidStart[e]).toBe(0);
  });
});

describe('限速', () => {
  it('车道边取横断面限速', () => {
    const { net, g } = compileScenario('mixedClass');
    for (let e = 0; e < g.laneEdgeCount; e++) {
      const cs = net.getCrossSection(net.getSegment(g.edgeSegment[e]!)!.crossSectionId)!;
      expect(g.edgeSpeed[e]).toBeCloseTo(cs.speedLimitKmh / 3.6, 12);
    }
  });

  it('十字路口：直行不降速，右转比左转慢（半径更小）', () => {
    const c = compileScenario('cross');
    const { g, net } = c;
    const node = junctionNode(c);
    const west = armSegment(net, node, -1, 0);
    const [straight] = connectionsBetween(g, west, armSegment(net, node, 1, 0));
    const [left] = connectionsBetween(g, west, armSegment(net, node, 0, 1));
    const [right] = connectionsBetween(g, west, armSegment(net, node, 0, -1));
    expect(g.edgeSpeed[straight!]).toBeCloseTo(40 / 3.6, 9);
    expect(g.edgeSpeed[left!]).toBeLessThan(g.edgeSpeed[straight!]!);
    expect(g.edgeSpeed[right!]).toBeLessThan(g.edgeSpeed[left!]!);
  });
});

describe('方向编码', () => {
  it('backward 车道从路段 end 走到 start', () => {
    const { net, g } = compileScenario('cross');
    for (let e = 0; e < g.laneEdgeCount; e++) {
      // 掉头段车道边只是车道末端的一截
      if (g.edgeDirection[e] !== DIR_BACKWARD || g.edgeUturnZone[e] === 1) continue;
      const seg = net.getSegment(g.edgeSegment[e]!)!;
      const end = net.getNode(seg.end)!.position;
      const p = g.pointStart[e]!;
      const first = { x: g.points[p * 3]!, y: g.points[p * 3 + 1]! };
      const startPos = net.getNode(seg.start)!.position;
      expect(Math.hypot(first.x - end.x, first.y - end.y)).toBeLessThan(Math.hypot(first.x - startPos.x, first.y - startPos.y));
    }
  });
});

describe('洞口前后禁止变道', () => {
  it('有隧道的路段：洞口前后 50 m 的车道边记下禁止变道范围；没有隧道的路网没有这个字段', () => {
    const { net, cache, g } = compileScenario('underpass');
    expect(g.edgeNoChangeFrom).toBeDefined();
    const withZone = new Set<number>();
    for (let e = 0; e < g.laneEdgeCount; e++) {
      if (g.edgeNoChangeFrom![e] === Infinity) continue;
      withZone.add(g.edgeSegment[e]!);
      expect(g.edgeNoChangeTo![e]! - g.edgeNoChangeFrom![e]!).toBeGreaterThan(0);
      expect(g.edgeNoChangeTo![e]!).toBeLessThanOrEqual(g.edgeLength[e]! + 1e-6);
    }
    expect(withZone.size).toBeGreaterThan(0);
    for (const sid of withZone) expect(cache.getSegment(sid)!.portalSolids).toBeDefined();
    expect(net.segmentIds().length).toBeGreaterThan(withZone.size);
    expect(compileScenario('cross').g.edgeNoChangeFrom).toBeUndefined();
  });
});
