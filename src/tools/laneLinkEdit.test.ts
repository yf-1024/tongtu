import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../core/geometry/GeometryCache';
import { planSetLaneLinks } from '../core/network/laneOperations';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import type { LaneLink, NodeId } from '../core/network/types';
import { buildScenario } from '../core/testing/scenarios';
import { approachShortName } from '../core/geometry/directions';
import { junctionLaneDots, motorConnections, nearestDot, toggleLaneLink } from './laneLinkEdit';

function centerNode(net: RoadNetwork): NodeId {
  return net.nodeIds().find((id) => net.getNode(id)!.segments.length >= 3)!;
}

describe('车道连接器的纯函数', () => {
  it('十字路口：每条臂的驶入端点在停止线处、驶出端点在路口边上，都离节点不远', () => {
    const net = buildScenario('cross');
    const geo = new GeometryCache(net);
    const node = centerNode(net);
    const dots = junctionLaneDots(net, geo, node);
    // 次干路双向四车道：4 条臂 × 每个方向 2 条机动车道
    expect(dots.inbound).toHaveLength(8);
    expect(dots.outbound).toHaveLength(8);
    const j = geo.getJunction(node)!;
    for (const d of [...dots.inbound, ...dots.outbound]) {
      const dist = Math.hypot(d.point.x - j.position.x, d.point.y - j.position.y);
      expect(dist).toBeGreaterThan(5);
      expect(dist).toBeLessThan(40);
    }
    // 驶入端点正是连接的起点；掉头段里的掉头连接从掉头段上游端出发，不在停止线处
    const conns = motorConnections(net, j).filter((c) => !c.uturnZone);
    for (const c of conns) {
      const d = dots.inbound.find((x) => x.ref.segment === c.from.segment && x.ref.laneIndex === c.from.laneIndex)!;
      const p = c.path.points[0]!;
      expect(Math.hypot(d.point.x - p.x, d.point.y - p.y)).toBeLessThan(0.01);
    }
  });

  it('增删一条连接，删不掉最后一条', () => {
    const net = buildScenario('cross');
    const geo = new GeometryCache(net);
    const node = centerNode(net);
    const links: LaneLink[] = motorConnections(net, geo.getJunction(node)!).map((c) => ({ from: c.from, to: c.to }));
    const from = links[0]!.from;
    const own = links.filter((l) => l.from.segment === from.segment && l.from.laneIndex === from.laneIndex);
    // 先删到只剩一条
    let cur = links;
    for (const l of own.slice(1)) {
      const r = toggleLaneLink(cur, l.from, l.to);
      expect(r.ok && !r.added).toBe(true);
      if (r.ok) cur = r.links;
    }
    const last = toggleLaneLink(cur, own[0]!.from, own[0]!.to);
    expect(last.ok).toBe(false);
    // 再加回来，路网接受
    const back = toggleLaneLink(cur, own[1]!.from, own[1]!.to);
    expect(back.ok && back.added).toBe(true);
    if (back.ok) expect(planSetLaneLinks(net, node, back.links).ok).toBe(true);
  });

  it('最近的端点', () => {
    const dots = [
      { ref: { segment: 1, laneIndex: 0 }, point: { x: 0, y: 0, z: 0 } },
      { ref: { segment: 1, laneIndex: 1 }, point: { x: 3.5, y: 0, z: 0 } },
    ];
    expect(nearestDot(dots, { x: 2, y: 0 }, 2)!.ref.laneIndex).toBe(1);
    expect(nearestDot(dots, { x: 1, y: 0 }, 2)!.ref.laneIndex).toBe(0);
    expect(nearestDot(dots, { x: 10, y: 0 }, 2)).toBeNull();
  });

  it('进口道按驶来的方向命名（core 的 directions.ts）', () => {
    expect(approachShortName(0)).toBe('东进口');
    expect(approachShortName(Math.PI / 2)).toBe('北进口');
    expect(approachShortName(Math.PI)).toBe('西进口');
    expect(approachShortName((3 * Math.PI) / 2)).toBe('南进口');
    expect(approachShortName((Math.PI * 2) - 0.1)).toBe('东进口');
    expect(approachShortName((30 * Math.PI) / 180)).toBe('东北进口');
  });
});
