import { describe, expect, it } from 'vitest';
import { type Changeset, cloneNode } from '../commands/Changeset';
import { combinedElementLayout, mainPartFlags, parseCombinedSectionId } from '../network/combinedSection';
import { isMotorUse, laneInfos } from '../network/crossSections';
import { RoadNetwork } from '../network/RoadNetwork';
import { endLanes, segmentProfileLenient } from '../network/segmentProfile';
import type { RoadNode, SegmentId } from '../network/types';
import { motorConnections as generatedMotorConnections, planSetLaneLinks } from '../network/laneOperations';
import { validateNetwork } from '../network/validate';
import { planMainSideRoad } from '../testing/combined';
import { addRoad, buildScenario, v } from '../testing/scenarios';
import { GeometryCache } from './GeometryCache';
import { checkGeometryInvariants } from './invariants';
import { computeJunctionLayout } from './junctionLayout';
import { isIntersection, type JunctionGeometry, type LaneConnection, type SegmentEnd } from './types';

// 主辅路路口的默认车道连接（docs/design/lanes.md"路口"）：其他臂不接主幅、横路右进右出、主幅只直行和掉头、
// 辅幅直行和右转。默认连接改了以后玩家仍能在车道连接编辑器里改，编辑器只校验车道存在，见 laneLinks.ts。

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
    const before = cloneNode(net.getNode(id)! as RoadNode);
    const after: RoadNode = { ...cloneNode(before), joinMode: 'full' };
    const cs: Changeset = { nodes: { added: [], removed: [], modified: [{ before, after }] }, segments: { added: [], removed: [], modified: [] } };
    net.applyChangeset(cs, 'forward');
  }
}

describe('主辅路路口默认连接', () => {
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

  it('其他臂不接主幅：横路驶入的车道不连到主幅的驶出车道', () => {
    for (const j of js) {
      const arms = junctionArms(net, j);
      for (const c of motorConnections(net, j)) {
        const from = arms.find((a) => a.segmentId === c.from.segment)!;
        if (isMainSide(from)) continue;
        const to = arms.find((a) => a.segmentId === c.to.segment)!;
        expect(to.main, `节点 ${j.nodeId}：普通臂 ${c.from.segment}:${c.from.laneIndex} 接到了主幅 ${c.to.segment}:${c.to.laneIndex}`).not.toContain(c.to.laneIndex);
      }
    }
  });

  it('横路只接辅路：没有左转，右转进辅幅，直行到对面的横路臂，每条进口车道有去向', () => {
    for (const j of js) {
      const arms = junctionArms(net, j);
      for (const a of arms) {
        if (isMainSide(a)) continue;
        const conns = motorConnections(net, j).filter((c) => c.from.segment === a.segmentId);
        expect(conns.some((c) => c.turn === 'left'), `节点 ${j.nodeId}：横路 ${a.segmentId} 有左转`).toBe(false);
        for (const c of conns) {
          const to = arms.find((x) => x.segmentId === c.to.segment)!;
          if (c.turn === 'right') expect(to.side, `节点 ${j.nodeId}：横路 ${a.segmentId} 的右转没进辅幅`).toContain(c.to.laneIndex);
          if (c.turn === 'straight') expect(isMainSide(to), `节点 ${j.nodeId}：横路的直行去了一条主辅路臂`).toBe(false);
        }
        for (const lane of a.inbound) expect(conns.some((c) => c.from.laneIndex === lane), `节点 ${j.nodeId}：横路 ${a.segmentId} 的进口车道 ${lane} 没有去向`).toBe(true);
      }
    }
  });

  it('主幅只直行到对面主幅和掉头，没有左转出、没有右转', () => {
    for (const j of js) {
      const arms = junctionArms(net, j);
      for (const a of arms) {
        if (a.main.length === 0) continue;
        const inbound = a.inbound.filter((lane) => a.main.includes(lane));
        const conns = motorConnections(net, j).filter((c) => c.from.segment === a.segmentId && inbound.includes(c.from.laneIndex));
        for (const c of conns) {
          expect(['straight', 'uturn'], `节点 ${j.nodeId}：主幅 ${a.segmentId}:${c.from.laneIndex} 有 ${c.turn} 连接`).toContain(c.turn);
          if (c.turn === 'straight') {
            const to = arms.find((x) => x.segmentId === c.to.segment)!;
            expect(to.main, `节点 ${j.nodeId}：主幅直行没接到对面的主幅`).toContain(c.to.laneIndex);
          }
          if (c.turn === 'uturn') {
            // 掉头段里的掉头只回同一幅：主幅越过幅间分隔带掉到辅幅车开不过去（#314）
            expect(c.uturnZone, `节点 ${j.nodeId}：主幅 ${a.segmentId} 的掉头不在掉头段里`).toBe(true);
            expect(a.main, `节点 ${j.nodeId}：主幅 ${a.segmentId}:${c.from.laneIndex} 的掉头落到了辅幅车道 ${c.to.laneIndex}`).toContain(c.to.laneIndex);
          }
        }
        expect(conns.filter((c) => c.turn === 'straight'), `节点 ${j.nodeId}：主幅 ${a.segmentId} 直行条数`).toHaveLength(inbound.length);
        expect(conns.filter((c) => c.turn === 'uturn')).toHaveLength(1);
      }
    }
  });

  it('辅幅直行到对面辅幅、右转到横路，不左转', () => {
    for (const j of js) {
      const arms = junctionArms(net, j);
      for (const a of arms) {
        if (a.side.length === 0) continue;
        const lanes = a.inbound.filter((lane) => a.side.includes(lane));
        const conns = motorConnections(net, j).filter((c) => c.from.segment === a.segmentId && lanes.includes(c.from.laneIndex));
        for (const c of conns) {
          expect(c.turn, `节点 ${j.nodeId}：辅幅 ${a.segmentId}:${c.from.laneIndex} 有 ${c.turn} 连接`).not.toBe('left');
          const to = arms.find((x) => x.segmentId === c.to.segment)!;
          if (c.turn === 'straight') expect(to.side, `节点 ${j.nodeId}：辅幅直行没接到对面的辅幅`).toContain(c.to.laneIndex);
          if (c.turn === 'right') expect(isMainSide(to)).toBe(false);
        }
        expect(conns.some((c) => c.turn === 'straight')).toBe(true);
        expect(conns.some((c) => c.turn === 'right')).toBe(true);
      }
    }
  });

  it('一条臂一条停止线、一套信号：没有左转流向，辅幅右转不受灯控，主幅和辅幅直行在同一批相位里', () => {
    for (const j of js) {
      expect(j.control?.kind).toBe('signal');
      const plan = j.control!.kind === 'signal' ? j.control!.plan : null;
      expect(plan).not.toBeNull();
      // 整条组合臂（主幅、辅幅）都没有左转流向，按有左转流向的进口算车道数时不算它，自动配时选两相位
      expect(plan!.phases).toHaveLength(2);
      const movements = j.movements;
      expect(movements.some((m) => m.turn === 'left')).toBe(false);
      const arms = junctionArms(net, j);
      for (const m of movements.filter((x) => x.turn === 'right')) {
        const lit = plan!.phases.some((p) => p.movements.some((x) => x.from === m.from && x.to === m.to));
        expect(lit, `节点 ${j.nodeId}：右转 ${m.from}>${m.to} 被灯控了`).toBe(false);
      }
      for (const m of movements.filter((x) => x.turn === 'straight')) {
        const from = arms.find((a) => a.segmentId === m.from)!;
        if (!isMainSide(from)) continue;
        // 主幅和辅幅的直行归在同一个流向里（同一批相位）
        expect(m.fromLanes.some((lane) => from.main.includes(lane))).toBe(true);
        expect(m.fromLanes.some((lane) => from.side.includes(lane))).toBe(true);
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
    // 北臂（横路）的第 2 条驶入车道接到东臂主幅的驶出车道（默认规则下这条连接不存在）
    const added = { from: { segment: 5, laneIndex: 2 }, to: { segment: 6, laneIndex: 6 } };
    expect(links.some((l) => l.from.segment === added.from.segment && l.from.laneIndex === added.from.laneIndex && l.to.segment === added.to.segment && l.to.laneIndex === added.to.laneIndex)).toBe(false);
    const r = planSetLaneLinks(net, first.nodeId, [...links, added]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    const j = junctions(net).find((x) => x.nodeId === first.nodeId)!;
    expect(motorConnections(net, j).some((c) => c.from.segment === 5 && c.from.laneIndex === 2 && c.to.segment === 6 && c.to.laneIndex === 6)).toBe(true);
  });
});
