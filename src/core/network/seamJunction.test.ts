import { describe, expect, it } from 'vitest';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { nextAcrossNode } from '../geometry/approachChain';
import { addRoad, planRoad, v } from '../testing/scenarios';
import { isIntersectionNode } from './laneLinks';
import { RoadNetwork } from './RoadNetwork';

// 接缝紧挨路口：退让仍落在紧邻的一段，规划时先合接缝，合不成报错写明位置（docs/modules/road-planning.md"接缝和断头附近"）。

const CS = 'arterial-3board-6';

/** 东西向一条路在 x = -d 处有接缝；speed 不为空时东半段限速不同，接缝合不成。 */
function roadWithSeam(d: number, speed?: number): RoadNetwork {
  const net = new RoadNetwork();
  addRoad(net, v(-150, 0), v(-d, 0), { cs: CS });
  const r = addRoad(net, v(-d, 0), v(150, 0), { cs: CS, mergeSeams: false });
  if (speed !== undefined) {
    const before = net.getSegment(r.newSegmentIds[0]!)!;
    const cs = { nodes: { added: [], removed: [], modified: [] }, segments: { added: [], removed: [], modified: [{ before, after: { ...before, speedLimitKmh: speed } }] }, splits: [], tempSegments: [] };
    net.applyChangeset(cs, 'forward');
  }
  return net;
}

describe('接缝紧挨路口', () => {
  it('接缝离路口不到退让、能合成一段时规划合掉接缝，路口的退让不被截断', () => {
    const net = roadWithSeam(8);
    const r = planRoad(net, v(0, -150), v(0, 150), { cs: CS });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    const nid = net.nodeIds().find((id) => isIntersectionNode(net, id))!;
    const layout = computeJunctionLayout(net, nid)!;
    expect(layout.cuts.every((c) => !c.capped)).toBe(true);
    // 东西向两臂各是一整条路段：没有接缝节点
    expect(net.nodeIds().filter((id) => net.getNode(id)!.segments.length === 2)).toEqual([]);
  });

  it('接缝合不成一段时报错，写明需要的退让和接缝离路口的距离', () => {
    const net = roadWithSeam(20, 33);
    const r = planRoad(net, v(0, -150), v(0, 150), { cs: CS });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual(['接缝无法合并，路口空间不足']);
    expect(r.blocker?.detail ?? '').toMatch(/路口需要退让 31\.0 m.*离路口 20\.0 m 处的接缝/);
  });

  it('接缝离路口够远时合不成的接缝不挡路', () => {
    const net = roadWithSeam(35, 33);
    expect(planRoad(net, v(0, -150), v(0, 150), { cs: CS }).ok).toBe(true);
  });

  it('nextAcrossNode：接缝上给出另一条路段和它在接缝上的一端；路的尽头为 null', () => {
    const net = roadWithSeam(30, 33);
    const seam = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
    const [a, b] = net.getNode(seam)!.segments;
    const endOfA = net.getSegment(a!)!.start === seam ? 'start' : 'end';
    const next = nextAcrossNode(net, a!, endOfA)!;
    expect(next.segmentId).toBe(b);
    expect(net.getSegment(b!)![next.end]).toBe(seam);
    const far = endOfA === 'start' ? 'end' : 'start';
    expect(nextAcrossNode(net, a!, far)).toBeNull();
  });
});
