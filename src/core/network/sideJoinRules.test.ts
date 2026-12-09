import { describe, expect, it } from 'vitest';
import { cloneNode } from '../commands/Changeset';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { planMainSideRoad } from '../testing/combined';
import { addRoad, v } from '../testing/scenarios';
import { RoadNetwork } from './RoadNetwork';
import { SIDE_JOIN_CROSSING_WARNING, sideJoinSpacingWarnings } from './sideJoinRules';
import type { NodeId, RoadNode } from './types';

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

/** 直接改节点的 joinMode（造平交用）。 */
function setJoinMode(net: RoadNetwork, node: NodeId, joinMode: RoadNode['joinMode']): void {
  const before = cloneNode(net.getNode(node)! as RoadNode);
  const after: RoadNode = { ...cloneNode(before), joinMode };
  if (joinMode === undefined) delete after.joinMode;
  net.applyChangeset(
    {
      nodes: { added: [], removed: [], modified: [{ before, after }] },
      segments: { added: [], removed: [], modified: [] },
    },
    'forward',
  );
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

  it('中间有一个平交路口时不建议，隔着另一个仅辅路节点也一样', () => {
    const net = mainRoad();
    sideRoad(net, -800);
    sideRoad(net, -400);
    sideRoad(net, 800);
    addRoad(net, v(0, -120), v(0, 120), { cs: 'local-2' });
    setJoinMode(net, nodeAt(net, 0, 0, 4), 'full');
    // -800 向东经 -400 的接入口（主路在这里直通）继续走，到平交 800 m
    for (const x of [-800, -400, 800]) {
      expect(sideJoinSpacingWarnings(net, nodeAt(net, x, 0, 3))).not.toContain(SIDE_JOIN_CROSSING_WARNING);
    }
  });
});
