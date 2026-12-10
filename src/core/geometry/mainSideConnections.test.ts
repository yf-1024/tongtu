import { describe, expect, it } from 'vitest';
import { combinedElementLayout, mainPartFlags, parseCombinedSectionId } from '../network/combinedSection';
import { isMotorUse, laneInfos } from '../network/crossSections';
import { planSetJoinMode } from '../network/joinMode';
import { RoadNetwork } from '../network/RoadNetwork';
import { endLanes, segmentProfileLenient } from '../network/segmentProfile';
import type { SegmentId } from '../network/types';
import { motorConnections as generatedMotorConnections, planSetLaneLinks } from '../network/laneOperations';
import { validateNetwork } from '../network/validate';
import { planMainSideRoad } from '../testing/combined';
import { addRoad, buildScenario, v } from '../testing/scenarios';
import { GeometryCache } from './GeometryCache';
import { checkGeometryInvariants } from './invariants';
import { computeJunctionLayout } from './junctionLayout';
import { isIntersection, type JunctionGeometry, type LaneConnection, type SegmentEnd } from './types';

// 主辅路平交的默认车道连接（docs/design/lanes.md"路口"）：主幅可左转、直行，辅幅可右转、直行，横路左右转进主幅或辅幅，
// 主辅交叉直行。默认连接改了以后玩家仍能在车道连接编辑器里改，编辑器只校验车道存在，见 laneLinks.ts。

/** 组合横断面第 i 幅是不是单向辅路（全部机动车道同向）。 */
function oneWayPart(net: RoadNetwork, parsed: NonNullable<ReturnType<typeof parseCombinedSectionId>>, i: number): boolean {
  const lanes = laneInfos(net.getCrossSection(parsed.parts[i]!.crossSectionId)!).filter((l) => isMotorUse(l.use));
  return lanes.length > 0 && new Set(lanes.map((l) => l.direction)).size === 1;
}

/** 路段横断面上每条机动车道的幅（按 laneIndex）；不是组合横断面时为空表。 */
function armParts(net: RoadNetwork, segmentId: SegmentId): Map<number, number> {
  const cs = net.getCrossSection(net.getSegment(segmentId)!.crossSectionId)!;
  const parsed = parseCombinedSectionId(cs.id);
  if (!parsed) return new Map();
  const layout = combinedElementLayout((id) => net.getCrossSection(id), parsed.parts, parsed.gaps);
  if (!layout) return new Map();
  const out = new Map<number, number>();
  for (const l of laneInfos(cs)) {
    const owner = layout.owners[l.elementIndex];
    if (owner !== null && owner !== undefined) out.set(l.laneIndex, owner);
  }
  return out;
}

/** 这端驶入路口的机动车道号。 */
function inboundMotor(net: RoadNetwork, segmentId: SegmentId, end: SegmentEnd): number[] {
  const seg = net.getSegment(segmentId)!;
  const inDir = end === 'end' ? 'forward' : 'backward';
  return endLanes(segmentProfileLenient(net, seg), seg, end)
    .filter((l) => isMotorUse(l.use) && l.direction === inDir)
    .map((l) => l.laneIndex);
}

/** 一条臂的主幅、辅幅车道号；普通路段为空。 */
function sideLanes(net: RoadNetwork, segmentId: SegmentId): { main: number[]; side: number[] } {
  const cs = net.getCrossSection(net.getSegment(segmentId)!.crossSectionId)!;
  const parsed = parseCombinedSectionId(cs.id);
  const lanes = armParts(net, segmentId);
  if (!parsed) return { main: [], side: [] };
  const flags = mainPartFlags((id) => net.getCrossSection(id), cs.id);
  const main: number[] = [];
  const side: number[] = [];
  for (const [lane, part] of lanes) {
    if (flags[part]) main.push(lane);
    else if (oneWayPart(net, parsed, part)) side.push(lane);
  }
  return { main, side };
}

interface TestArm {
  readonly segmentId: SegmentId;
  readonly end: SegmentEnd;
  readonly inbound: readonly number[];
  readonly main: readonly number[];
  readonly side: readonly number[];
}

function junctionArms(net: RoadNetwork, j: JunctionGeometry): TestArm[] {
  const seen = new Set<SegmentId>();
  const out: TestArm[] = [];
  for (const arm of j.arms) {
    if (seen.has(arm.segmentId)) continue;
    seen.add(arm.segmentId);
    const lanes = sideLanes(net, arm.segmentId);
    out.push({ segmentId: arm.segmentId, end: arm.end, inbound: inboundMotor(net, arm.segmentId, arm.end), ...lanes });
  }
  return out;
}

/** 机动车道连接（不含非机动车道的连接）。 */
function motorConnections(net: RoadNetwork, j: JunctionGeometry): LaneConnection[] {
  const motor = new Map<SegmentId, Set<number>>();
  const setOf = (segmentId: SegmentId) => {
    let x = motor.get(segmentId);
    if (!x) motor.set(segmentId, (x = new Set(laneInfos(net.getCrossSection(net.getSegment(segmentId)!.crossSectionId)!).filter((l) => isMotorUse(l.use)).map((l) => l.laneIndex))));
    return x;
  };
  return j.connections.filter((c) => setOf(c.from.segment).has(c.from.laneIndex));
}

function junctions(net: RoadNetwork): JunctionGeometry[] {
  const cache = new GeometryCache(net);
  return net
    .nodeIds()
    .map((id) => cache.getJunction(id))
    .filter((j): j is JunctionGeometry => !!j && isIntersection(j));
}

const isMainSide = (a: TestArm) => a.main.length > 0 || a.side.length > 0;

/** 这段测试锁定完整路口的默认车道连接；主辅路十字默认是仅辅路（#347），先把有接入口的节点设成平交。 */
function forceFull(net: RoadNetwork): void {
  for (const id of net.nodeIds()) {
    if (!computeJunctionLayout(net, id)?.sideJoin) continue;
    const r = planSetJoinMode(net, id, 'full');
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
  }
}

describe('主辅路平交默认连接', () => {
  const net = buildScenario('mainSideRoad');
  forceFull(net);
  const js = junctions(net);

  it('四臂路口：两个路口都按主辅路限制，校验和几何不变量通过', () => {
    expect(js).toHaveLength(2);
    expect(validateNetwork(net)).toEqual([]);
    expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
    for (const j of js) {
      const arms = junctionArms(net, j);
      expect(arms.filter(isMainSide)).toHaveLength(2);
      expect(arms.filter((a) => a.side.length > 0)).toHaveLength(2);
    }
  });

  /** 车道离路中线的距离（组合横断面关于中线对称，越小越靠内）。 */
  const inner = (segmentId: SegmentId, laneIndex: number): number => {
    const seg = net.getSegment(segmentId)!;
    const lane = endLanes(segmentProfileLenient(net, seg), seg, 'end').find((l) => l.laneIndex === laneIndex)!;
    return Math.abs(lane.offset);
  };
  const motorLane = (segmentId: SegmentId, laneIndex: number): boolean =>
    laneInfos(net.getCrossSection(net.getSegment(segmentId)!.crossSectionId)!).some((l) => l.laneIndex === laneIndex && isMotorUse(l.use));
  const extreme = (segmentId: SegmentId, lanes: readonly number[], pick: 'inner' | 'outer'): number => {
    const sorted = [...lanes].sort((p, q) => inner(segmentId, p) - inner(segmentId, q));
    return pick === 'inner' ? sorted[0]! : sorted[sorted.length - 1]!;
  };

  it('横路：只有最左一条车道左转，落点是主幅、辅幅各最内侧一条；右转落点是主幅、辅幅各最外侧一条', () => {
    for (const j of js) {
      const arms = junctionArms(net, j);
      for (const a of arms) {
        if (isMainSide(a)) continue;
        const conns = motorConnections(net, j).filter((c) => c.from.segment === a.segmentId && c.turn !== 'uturn');
        const lefts = conns.filter((c) => c.turn === 'left');
        expect(new Set(lefts.map((c) => c.from.laneIndex)).size, `节点 ${j.nodeId}：横路 ${a.segmentId} 左转车道数`).toBe(1);
        const rights = conns.filter((c) => c.turn === 'right');
        for (const [turn, list, pick] of [['left', lefts, 'inner'], ['right', rights, 'outer']] as const) {
          for (const target of new Set(list.map((c) => c.to.segment))) {
            const to = arms.find((x) => x.segmentId === target)!;
            const landed = list.filter((c) => c.to.segment === target).map((c) => c.to.laneIndex).sort();
            const out = (lanes: readonly number[]) => lanes.filter((l) => !to.inbound.includes(l) && motorLane(target, l));
            const want = [extreme(target, out(to.main), pick), extreme(target, out(to.side), pick)].sort();
            expect(landed, `节点 ${j.nodeId}：横路 ${a.segmentId} ${turn} 转进 ${target} 的落点`).toEqual(want);
          }
        }
        for (const c of conns.filter((x) => x.turn === 'straight')) expect(isMainSide(arms.find((x) => x.segmentId === c.to.segment)!), `节点 ${j.nodeId}：横路直行进了主辅路臂`).toBe(false);
        for (const lane of a.inbound) expect(conns.some((c) => c.from.laneIndex === lane), `节点 ${j.nodeId}：横路 ${a.segmentId} 的进口车道 ${lane} 没有去向`).toBe(true);
      }
    }
  });

  it('主幅：最内侧一条车道左转进横路并兼掉头，没有右转；直行进对面主幅，最外侧一条另进对面辅幅', () => {
    for (const j of js) {
      const arms = junctionArms(net, j);
      for (const a of arms) {
        if (a.main.length === 0) continue;
        const inbound = a.inbound.filter((lane) => a.main.includes(lane));
        const conns = motorConnections(net, j).filter((c) => c.from.segment === a.segmentId && inbound.includes(c.from.laneIndex));
        expect(conns.some((c) => c.turn === 'right'), `节点 ${j.nodeId}：主幅 ${a.segmentId} 有右转`).toBe(false);
        const innerLane = extreme(a.segmentId, inbound, 'inner');
        const outerLane = extreme(a.segmentId, inbound, 'outer');
        expect(conns.filter((c) => c.turn === 'left').every((c) => c.from.laneIndex === innerLane)).toBe(true);
        expect(conns.filter((c) => c.turn === 'left')).not.toHaveLength(0);
        const uturns = conns.filter((c) => c.turn === 'uturn');
        expect(uturns).toHaveLength(1);
        // 掉头段里的掉头只回同一幅：主幅越过幅间分隔带掉到辅幅车开不过去（#314）
        expect(uturns[0]!.uturnZone, `节点 ${j.nodeId}：主幅 ${a.segmentId} 的掉头不在掉头段里`).toBe(true);
        expect(a.main, `节点 ${j.nodeId}：主幅 ${a.segmentId} 的掉头落到了辅幅车道`).toContain(uturns[0]!.to.laneIndex);
        expect(uturns[0]!.from.laneIndex).toBe(innerLane);
        const straights = conns.filter((c) => c.turn === 'straight');
        expect(straights.some((c) => c.from.laneIndex === innerLane), `节点 ${j.nodeId}：主幅最内侧车道还在直行`).toBe(false);
        for (const c of straights) {
          const to = arms.find((x) => x.segmentId === c.to.segment)!;
          if (a.main.length > 0 && to.main.length > 0 && to.side.includes(c.to.laneIndex)) {
            expect(c.from.laneIndex, `节点 ${j.nodeId}：主幅进对面辅幅的不是最外侧直行车道`).toBe(outerLane);
            expect(c.to.laneIndex).toBe(extreme(c.to.segment, to.side.filter((l) => !to.inbound.includes(l) && motorLane(c.to.segment, l)), 'inner'));
          } else {
            expect(to.main, `节点 ${j.nodeId}：主幅直行没接到对面的主幅`).toContain(c.to.laneIndex);
          }
        }
        expect(straights.some((c) => c.from.laneIndex === outerLane && arms.find((x) => x.segmentId === c.to.segment)!.side.includes(c.to.laneIndex))).toBe(true);
      }
    }
  });

  it('辅幅：不左转，右转进横路，直行进对面辅幅，最内侧直行车道另进对面主幅（主辅交叉）', () => {
    for (const j of js) {
      const arms = junctionArms(net, j);
      for (const a of arms) {
        if (a.side.length === 0) continue;
        const lanes = a.inbound.filter((lane) => a.side.includes(lane));
        const conns = motorConnections(net, j).filter((c) => c.from.segment === a.segmentId && lanes.includes(c.from.laneIndex));
        expect(conns.some((c) => c.turn === 'left'), `节点 ${j.nodeId}：辅幅 ${a.segmentId} 有左转`).toBe(false);
        expect(conns.some((c) => c.turn === 'right')).toBe(true);
        for (const c of conns.filter((x) => x.turn === 'right')) expect(isMainSide(arms.find((x) => x.segmentId === c.to.segment)!)).toBe(false);
        const intoMain = conns.filter((c) => c.turn === 'straight' && arms.find((x) => x.segmentId === c.to.segment)!.main.includes(c.to.laneIndex));
        expect(intoMain.map((c) => c.from.laneIndex), `节点 ${j.nodeId}：辅幅 ${a.segmentId} 进对面主幅的车道`).toEqual([extreme(a.segmentId, lanes, 'inner')]);
        for (const c of conns.filter((x) => x.turn === 'straight' && !intoMain.includes(x))) {
          expect(arms.find((x) => x.segmentId === c.to.segment)!.side, `节点 ${j.nodeId}：辅幅直行没接到对面的辅幅`).toContain(c.to.laneIndex);
        }
      }
    }
  });

  it('信号：主幅有左转流向；辅幅车道不计入进口车道数，主幅 3 条车道选两相位；右转不受灯控', () => {
    for (const j of js) {
      expect(j.control?.kind).toBe('signal');
      const plan = j.control!.kind === 'signal' ? j.control!.plan : null;
      expect(plan).not.toBeNull();
      expect(plan!.phases).toHaveLength(2);
      const arms = junctionArms(net, j);
      for (const a of arms.filter(isMainSide)) expect(j.movements.some((m) => m.from === a.segmentId && m.turn === 'left')).toBe(true);
      for (const m of j.movements.filter((x) => x.turn === 'right')) {
        const lit = plan!.phases.some((p) => p.movements.some((x) => x.from === m.from && x.to === m.to));
        expect(lit, `节点 ${j.nodeId}：右转 ${m.from}>${m.to} 被灯控了`).toBe(false);
      }
    }
  });
});

describe('T 形主辅路路口', () => {
  /** 东西向主辅路（主路 4 车道）在 (0, 0) 接一条南北向支路，从南边进、只到路口（T 形）。 */
  function teeNet(): RoadNetwork {
    const n = new RoadNetwork();
    const p = planMainSideRoad(n, v(-300, 0), v(300, 0), ['local-oneway-2', 'collector-main-4', 'local-oneway-2'], 0);
    if (!p.ok) throw new Error(p.errors.join('；'));
    n.applyChangeset(p.changeset, 'forward');
    addRoad(n, v(0, -150), v(0, 0), { cs: 'local-2' });
    return n;
  }

  it('横路只剩右转：所有进口车道都右转进辅幅，没有左转和直行', () => {
    const net = teeNet();
    expect(validateNetwork(net)).toEqual([]);
    const j = junctions(net)[0]!;
    expect(j.arms).toHaveLength(3);
    const arms = junctionArms(net, j);
    const stem = arms.find((a) => !isMainSide(a))!;
    const conns = motorConnections(net, j).filter((c) => c.from.segment === stem.segmentId);
    // 掉头是每条双向臂的默认，不算这里的转向
    const turns = conns.filter((c) => c.turn !== 'uturn');
    expect(turns.length).toBeGreaterThan(0);
    expect(turns.every((c) => c.turn === 'right')).toBe(true);
    for (const lane of stem.inbound) expect(turns.some((c) => c.from.laneIndex === lane && c.turn === 'right')).toBe(true);
    for (const c of turns) {
      const target = arms.find((a) => a.segmentId === c.to.segment)!;
      expect(target.side).toContain(c.to.laneIndex);
    }
    for (const a of arms.filter(isMainSide)) {
      const from = motorConnections(net, j).filter((c) => c.from.segment === a.segmentId);
      const mainIn = a.inbound.filter((lane) => a.main.includes(lane));
      const sideIn = a.inbound.filter((lane) => a.side.includes(lane));
      for (const c of from.filter((x) => mainIn.includes(x.from.laneIndex))) expect(['straight', 'uturn']).toContain(c.turn);
      for (const c of from.filter((x) => sideIn.includes(x.from.laneIndex))) expect(['straight', 'right']).toContain(c.turn);
      // 支路接进来的是辅路接入口（docs/modules/side-join.md）：主路从节点直通，没有默认掉头
      expect(from.some((c) => mainIn.includes(c.from.laneIndex) && c.turn === 'uturn')).toBe(false);
    }
    // 支路在一条主辅路臂的右侧：这条臂的辅幅右转进支路（另一条臂看支路是左转，没有）
    const rightIntoStem = motorConnections(net, j).filter((c) => c.to.segment === stem.segmentId && c.turn === 'right');
    expect(rightIntoStem.length).toBeGreaterThan(0);
    expect(rightIntoStem.every((c) => arms.find((a) => a.segmentId === c.from.segment)!.side.includes(c.from.laneIndex))).toBe(true);
  });
});

describe('普通路口的默认连接不变', () => {
  it('十字路口四条臂都还有左转、直行、右转', () => {
    const net = buildScenario('cross');
    const j = junctions(net)[0]!;
    for (const arm of j.arms) {
      expect(j.movements.some((m) => m.from === arm.segmentId && m.turn === 'left')).toBe(true);
    }
    // 每条驶入机动车道左、直、右各一条（最左一条左直、最右一条直右），加每条臂一条默认掉头：
    // 4 臂 × (4 条 + 掉头) = 20 条机动车连接
    expect(motorConnections(net, j)).toHaveLength(20);
  });
});

describe('玩家改默认连接', () => {
  it('横路接到主幅的手动连接能存下、生成出来，校验通过', () => {
    const net = buildScenario('mainSideRoad');
    forceFull(net);
    const first = junctions(net)[0]!;
    const links = generatedMotorConnections(net, first.nodeId).filter((c) => !c.alternate).map((c) => ({ from: c.from, to: c.to }));
    // 北臂（横路）的第 1 条驶入车道（默认只右转和直行）接到东臂主幅中间的驶出车道（默认规则下这条连接不存在）
    const added = { from: { segment: 5, laneIndex: 1 }, to: { segment: 6, laneIndex: 7 } };
    expect(links.some((l) => l.from.segment === added.from.segment && l.from.laneIndex === added.from.laneIndex && l.to.segment === added.to.segment && l.to.laneIndex === added.to.laneIndex)).toBe(false);
    const r = planSetLaneLinks(net, first.nodeId, [...links, added]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    const j = junctions(net).find((x) => x.nodeId === first.nodeId)!;
    expect(motorConnections(net, j).some((c) => c.from.segment === 5 && c.from.laneIndex === 1 && c.to.segment === 6 && c.to.laneIndex === 7)).toBe(true);
  });
});
