import { describe, expect, it } from 'vitest';
import { UndoStack } from '../core/commands/UndoStack';
import { GeometryCache } from '../core/geometry/GeometryCache';
import { computeJunctionLayout } from '../core/geometry/junctionLayout';
import { planAddLaneLink, planRemoveLaneLink, toLink } from '../core/network/laneOperations';
import { motorConnections as coreMotorConnections } from '../core/network/laneOperations';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import type { NodeId } from '../core/network/types';
import { buildScenario } from '../core/testing/scenarios';
import { approachShortName } from '../core/geometry/directions';
import { junctionLaneDots, laneEndShape, motorConnections, nearestDot } from './laneLinkEdit';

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

  it('加一条右转车道到另一出口车道的连接，路网接受；同一条再加说明已连着', () => {
    const net = buildScenario('cross');
    const geo = new GeometryCache(net);
    const node = centerNode(net);
    const j = geo.getJunction(node)!;
    const links = coreMotorConnections(net, node).map(toLink);
    const right = motorConnections(net, j).find((c) => !c.alternate && c.turn === 'right')!;
    // 同一出口路段上、还没连着的另一条出口车道
    const dots = junctionLaneDots(net, geo, node);
    const to = dots.outbound.find(
      (d) => d.ref.segment === right.to.segment && d.ref.laneIndex !== right.to.laneIndex,
    )!.ref;
    const r = planAddLaneLink(net, node, right.from, to);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.changeset.nodes.modified[0]!.after.laneLinks).toHaveLength(links.length + 1);
    expect(planAddLaneLink(net, node, right.from, right.to)).toMatchObject({ ok: false, errors: ['这两条车道已经连着'] });
  });

  it('删连接：有多条连接的车道能删，最后一条不能删', () => {
    const net = buildScenario('cross');
    const node = centerNode(net);
    const links = coreMotorConnections(net, node).map(toLink);
    const count = (l: (typeof links)[number]) =>
      links.filter((x) => x.from.segment === l.from.segment && x.from.laneIndex === l.from.laneIndex).length;
    const many = links.find((l) => count(l) > 1)!;
    const same = links.filter((x) => x.from.segment === many.from.segment && x.from.laneIndex === many.from.laneIndex);
    // 一条一条删，删到这条车道只剩一条连接
    const stack = new UndoStack(net);
    for (const l of same.slice(1)) {
      const r = planRemoveLaneLink(net, node, l.from, l.to);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      stack.execute('删连接', r.changeset);
    }
    expect(planRemoveLaneLink(net, node, many.from, many.to)).toMatchObject({ ok: false, errors: ['不能删掉这条车道的最后一条连接：车开到停止线会没有去处'] });
    expect(planRemoveLaneLink(net, node, { segment: 9999, laneIndex: 0 }, many.to)).toMatchObject({ ok: false, errors: ['没有这条连接'] });
  });

  it('选中进口车道时高亮的一段：从停止线往上游取，末点是连接点', () => {
    const net = buildScenario('cross');
    const geo = new GeometryCache(net);
    const node = centerNode(net);
    const dot = junctionLaneDots(net, geo, node).inbound[0]!;
    const shape = laneEndShape(geo, dot.ref, 14)!;
    expect(shape.points.length).toBeGreaterThan(1);
    expect(shape.width).toBeGreaterThan(2);
    const end = shape.points[shape.points.length - 1]!;
    expect(Math.hypot(end.x - dot.point.x, end.y - dot.point.y)).toBeLessThan(0.01);
    let len = 0;
    for (let i = 1; i < shape.points.length; i++) {
      const a = shape.points[i - 1]!;
      const b = shape.points[i]!;
      len += Math.hypot(b.x - a.x, b.y - a.y);
    }
    expect(len).toBeCloseTo(14, 5);
    expect(laneEndShape(geo, { segment: 9999, laneIndex: 0 }, 14)).toBeNull();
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

  it('辅路接入口：主路、对侧辅路的直通车道没有连接点，横路进口有', () => {
    const net = buildScenario('sideJoin');
    const geo = new GeometryCache(net);
    const node = net.nodeIds().find((id) => {
      const p = net.getNode(id)!.position;
      return Math.abs(p.x) < 1e-6 && Math.abs(p.y) < 1e-6;
    })!;
    const j = geo.getJunction(node)!;
    const sj = j.sideJoin!;
    const dots = junctionLaneDots(net, geo, node);
    const dotSet = new Set([...dots.inbound, ...dots.outbound].map((d) => `${d.ref.segment}:${d.ref.laneIndex}`));
    for (const [a, b, c, d] of sj.throughLinks) {
      expect(dotSet.has(`${a}:${b}`)).toBe(false);
      expect(dotSet.has(`${c}:${d}`)).toBe(false);
    }
    // 横路进口在这一侧（不经过主路），有连接点
    const cross = computeJunctionLayout(net, node)!.sideJoin!.sides[0]!.cross;
    const crossSeg = j.arms[cross]!.segmentId;
    expect(dots.inbound.some((d) => d.ref.segment === crossSeg)).toBe(true);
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
