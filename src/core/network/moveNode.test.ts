import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../math/types';
import { totalWidth } from './crossSections';
import { planAddRoad } from './operations';
import { planMoveNode } from './moveNode';
import { curvedRoad } from './redrawTesting';
import { RoadNetwork } from './RoadNetwork';
import { validateNetwork } from './validate';

const v = (x: number, y: number): Vec2 => ({ x, y });

describe('拖动节点', () => {
  it('改位置：节点、路段 id 不变，另一端和切向保持，结果合法', () => {
    const net = curvedRoad();
    const node = net.getSegment(1)!.end;
    const beforeIds = [...net.getNode(node)!.segments];
    const r = planMoveNode(net, { nodeId: node, position: v(net.getNode(node)!.position.x, net.getNode(node)!.position.y + 4) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    expect(net.getNode(node)!.segments).toEqual(beforeIds);
    expect(validateNetwork(net)).toEqual([]);
  });

  it('改离地高度；低于 −20 m 拒绝', () => {
    const net = curvedRoad();
    const node = net.getSegment(1)!.end;
    const up = planMoveNode(net, { nodeId: node, elevation: 1 });
    expect(up.ok).toBe(true);
    const down = planMoveNode(net, { nodeId: node, elevation: -21 });
    expect(down.ok).toBe(false);
  });

  it('撤销一次回到原样', () => {
    const net = curvedRoad();
    const json = JSON.stringify(net.contentJSON());
    const node = net.getSegment(1)!.end;
    const r = planMoveNode(net, { nodeId: node, position: v(80, 6), elevation: 1 });
    if (!r.ok) throw new Error(r.errors.join());
    net.applyChangeset(r.changeset, 'forward');
    net.applyChangeset(r.changeset, 'backward');
    expect(JSON.stringify(net.contentJSON())).toBe(json);
  });

  it('拖到另一条同高度的路上拒绝', () => {
    const net = curvedRoad();
    const cross = planAddRoad(net, { start: { kind: 'point', position: v(60, 40) }, end: { kind: 'point', position: v(140, 40) }, crossSectionId: 'local-2', startElevation: 0, endElevation: 0 });
    if (!cross.ok) throw new Error(cross.errors.join());
    net.applyChangeset(cross.changeset, 'forward');
    const node = net.getSegment(1)!.end;
    const r = planMoveNode(net, { nodeId: node, position: v(100, 40) });
    expect(r.ok).toBe(false);
  });

  it('双幅成对的路段不支持', () => {
    const net = new RoadNetwork();
    const WIDTH = totalWidth(net.getCrossSection('expressway-1way-3')!);
    const a = planAddRoad(net, { start: { kind: 'point', position: v(0, 0) }, end: { kind: 'point', position: v(100, 0) }, crossSectionId: 'expressway-1way-3', startElevation: 0, endElevation: 0 });
    if (!a.ok) throw new Error(a.errors.join());
    net.applyChangeset(a.changeset, 'forward');
    const b = planAddRoad(net, { start: { kind: 'point', position: v(100, WIDTH) }, end: { kind: 'point', position: v(0, WIDTH) }, crossSectionId: 'expressway-1way-3', startElevation: 0, endElevation: 0 });
    if (!b.ok) throw new Error(b.errors.join());
    net.applyChangeset(b.changeset, 'forward');
    const r = planMoveNode(net, { nodeId: a.endNodeId, position: v(100, -10) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toMatch(/双幅/);
  });
});
