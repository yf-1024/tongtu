import { describe, expect, it } from 'vitest';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { planMainSideRoad } from '../testing/combined';
import { addRoad, planRoad, v } from '../testing/scenarios';
import { planSetJoinMode } from './joinMode';
import { planMainCross, withMainCrossings } from './mainCross';
import { planAddUturnOpening } from './uturnOpenings';
import { RoadNetwork } from './RoadNetwork';
import { SIDE_JOIN_CROSSING_WARNING, sideJoinSpacingWarnings } from './sideJoinRules';
import type { NodeId } from './types';

// 仅辅路节点两侧 1000 m 内没有能过主辅路的节点时的建议（docs/modules/side-join.md）。

/** 东西向主辅路（主干路 + 两侧单行辅路）从 (-1200, 0) 到 (1200, 0)。 */
function mainRoad(): RoadNetwork {
  const net = new RoadNetwork();
  const r = planMainSideRoad(net, v(-1200, 0), v(1200, 0), ['local-oneway-2', 'collector-4', 'local-oneway-2'], 0);
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return net;
}

/** 位置 (x, y) 上指定臂数的节点。 */
function nodeAt(net: RoadNetwork, x: number, y: number, arms: number): NodeId {
  return net.nodeIds().find((id) => {
    const n = net.getNode(id)!;
    return n.segments.length === arms && Math.abs(n.position.x - x) < 1e-6 && Math.abs(n.position.y - y) < 1e-6;
  })!;
}

/** 在 (x, 0) 北侧接一条支路成丁字（默认仅辅路），返回节点。 */
function sideRoad(net: RoadNetwork, x: number): NodeId {
  addRoad(net, v(x, 120), v(x, 0), { cs: 'local-2' });
  return nodeAt(net, x, 0, 3);
}

/** 照圆盘的切换把节点改成平交。 */
function makeFull(net: RoadNetwork, node: NodeId): void {
  const r = planSetJoinMode(net, node, 'full');
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
}

describe('辅路接入口：两侧之间过不去', () => {
  it('两端都是仅辅路、长 2 km 的主辅路给建议', () => {
    const net = mainRoad();
    const west = sideRoad(net, -1000);
    const east = addRoad(net, v(1000, 120), v(1000, 0), { cs: 'local-2' });
    expect(computeJunctionLayout(net, west)!.sideJoin).not.toBeNull();
    const eastNode = nodeAt(net, 1000, 0, 3);
    expect(computeJunctionLayout(net, eastNode)!.sideJoin).not.toBeNull();
    // 第二个接入口建好时评估：另一个方向 2 km 内都没有能过主辅路的节点
    expect(east.warnings).toContain(SIDE_JOIN_CROSSING_WARNING);
    expect(sideJoinSpacingWarnings(net, west)).toContain(SIDE_JOIN_CROSSING_WARNING);
    expect(sideJoinSpacingWarnings(net, eastNode)).toContain(SIDE_JOIN_CROSSING_WARNING);
  });

  it('两侧有生效的掉头开口时能掉头，不建议', () => {
    const net = mainRoad();
    const seg = net.segmentIds().find((id) => {
      const s = net.getSegment(id)!;
      return Math.abs(net.getNode(s.start)!.position.y) < 1e-6 && Math.abs(net.getNode(s.end)!.position.y) < 1e-6;
    })!;
    const r = planAddUturnOpening(net, seg, 1700);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const side = sideRoad(net, 0);
    expect(computeJunctionLayout(net, side)!.sideJoin).not.toBeNull();
    // 向东 500 m 是掉头开口
    expect(sideJoinSpacingWarnings(net, side)).not.toContain(SIDE_JOIN_CROSSING_WARNING);
  });

  it('两侧有主路下穿路口时能过主辅路，不建议', () => {
    const net = mainRoad();
    addRoad(net, v(500, -120), v(500, 120), { cs: 'local-2' });
    const junction = nodeAt(net, 500, 0, 4);
    const r = planMainCross(net, junction, 'under');
    if (!r.ok) throw new Error(r.error);
    net.applyChangeset(r.changeset, 'forward');
    // 沿主辅路先经过合幅点，换到辅路组合路段才到路口
    const side = sideRoad(net, 0);
    expect(computeJunctionLayout(net, side)!.sideJoin).not.toBeNull();
    expect(sideJoinSpacingWarnings(net, side)).not.toContain(SIDE_JOIN_CROSSING_WARNING);
  });

  it('修路选主路下穿时，中间平交状态的建议不带进结果', () => {
    const net = mainRoad();
    const plan = planRoad(net, v(0, -120), v(0, 120), { cs: 'local-2' });
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    // 按平交规划时新路口是仅辅路，两侧到路尽头都没有能过的路口
    expect(plan.warnings).toContain(SIDE_JOIN_CROSSING_WARNING);
    const under = withMainCrossings(net, plan, 'under');
    if (!under.ok) throw new Error(under.errors.join('；'));
    expect(under.warnings).not.toContain(SIDE_JOIN_CROSSING_WARNING);
  });

  it('主辅路中途主路变宽（组合横断面变了）也继续量到平交', () => {
    const net = new RoadNetwork();
    // 主路从双向 4 车道变 6 车道，(0, 0) 是主路的变宽点
    for (const [a, b, main] of [
      [v(-1200, 0), v(0, 0), 'collector-4'],
      [v(0, 0), v(1200, 0), 'arterial-4board-6'],
    ] as const) {
      const r = planMainSideRoad(net, a, b, ['local-oneway-2', main, 'local-oneway-2'], 0);
      if (!r.ok) throw new Error(r.errors.join('；'));
      net.applyChangeset(r.changeset, 'forward');
    }
    const side = sideRoad(net, -600);
    addRoad(net, v(300, -120), v(300, 120), { cs: 'local-2' });
    makeFull(net, nodeAt(net, 300, 0, 4));
    expect(computeJunctionLayout(net, side)!.sideJoin).not.toBeNull();
    // 从 -600 向东经过 (0, 0) 的变宽点，900 m 到平交
    expect(sideJoinSpacingWarnings(net, side)).not.toContain(SIDE_JOIN_CROSSING_WARNING);
  });

  it('中间有一个平交路口时不建议，隔着另一个仅辅路节点也一样', () => {
    const net = mainRoad();
    sideRoad(net, -800);
    sideRoad(net, -400);
    sideRoad(net, 800);
    addRoad(net, v(0, -120), v(0, 120), { cs: 'local-2' });
    makeFull(net, nodeAt(net, 0, 0, 4));
    // -800 向东经 -400 的接入口（主路在这里直通）继续走，到平交 800 m
    for (const x of [-800, -400, 800]) {
      expect(sideJoinSpacingWarnings(net, nodeAt(net, x, 0, 3))).not.toContain(SIDE_JOIN_CROSSING_WARNING);
    }
  });
});
