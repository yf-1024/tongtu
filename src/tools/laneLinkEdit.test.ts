import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../core/geometry/GeometryCache';
import { planSetLaneLinks } from '../core/network/laneOperations';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import type { NodeId } from '../core/network/types';
import { buildScenario } from '../core/testing/scenarios';
import { approachShortName } from '../core/geometry/directions';
import { junctionLaneDots, junctionLaneTurns, motorConnections, nearestDot, nextTurns, setLaneTurns } from './laneLinkEdit';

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

  it('十字路口：每个进口最左车道有左转和掉头候选，转向组合依次切换，改完路网接受', () => {
    const net = buildScenario('cross');
    const geo = new GeometryCache(net);
    const node = centerNode(net);
    const j = geo.getJunction(node)!;
    const lanes = junctionLaneTurns(net, geo, j);
    expect(lanes).toHaveLength(8);
    for (const lane of lanes) {
      expect(lane.current.length).toBeGreaterThan(0);
      expect(lane.options.length).toBeGreaterThan(0);
    }
    // 掉头只给每个进口最左的一条车道
    const withUturn = lanes.filter((l) => l.options.some((o) => o.includes('uturn')));
    expect(withUturn).toHaveLength(4);
    // 一路切换回到起点，每个组合都能设成连接
    const lane = lanes[0]!;
    let cur = lane;
    const seen = new Set<string>();
    for (let i = 0; i < lane.options.length; i++) {
      const next = nextTurns(cur)!;
      const links = setLaneTurns(net, geo, j, lane, next);
      const r = planSetLaneLinks(net, node, links);
      expect(r.ok, next.join()).toBe(true);
      cur = { ...lane, current: next };
      seen.add(next.join());
    }
    expect(seen.size).toBe(lane.options.length);
  });

  it('设成只直行：这条车道只剩直行连接，其他车道不变', () => {
    const net = buildScenario('cross');
    const geo = new GeometryCache(net);
    const node = centerNode(net);
    const j = geo.getJunction(node)!;
    const lane = junctionLaneTurns(net, geo, j).find((l) => l.options.some((o) => o.includes('left')))!;
    const before = motorConnections(net, j).filter((c) => !c.alternate);
    const links = setLaneTurns(net, geo, j, lane, ['straight']);
    const mine = links.filter((l) => l.from.segment === lane.ref.segment && l.from.laneIndex === lane.ref.laneIndex);
    expect(mine).toHaveLength(1);
    const others = before.filter((c) => !(c.from.segment === lane.ref.segment && c.from.laneIndex === lane.ref.laneIndex));
    expect(links).toHaveLength(others.length + 1);
  });

  it('最近的端点', () => {
    const dots = [
      { ref: { segment: 1, laneIndex: 0 }, point: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 1 } },
      { ref: { segment: 1, laneIndex: 1 }, point: { x: 3.5, y: 0, z: 0 }, dir: { x: 0, y: 1 } },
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
