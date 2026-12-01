import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../math/types';
import { totalWidth } from './crossSections';
import { planAddRoad } from './operations';
import { planAddMidCrossing } from './midCrossings';
import { planMoveNode } from './moveNode';
import { planAddUturnOpening } from './uturnOpenings';
import { addRoad } from '../testing/scenarios';
import { buildNet, divergeNet, forkNet, mergeNet } from './rampTesting';
import { tangentControlPoint } from './view';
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

  it('双幅成对的路段可以拖，压到另一幅上拒绝', () => {
    const net = new RoadNetwork();
    const WIDTH = totalWidth(net.getCrossSection('expressway-1way-3')!);
    const a = planAddRoad(net, { start: { kind: 'point', position: v(0, 0) }, end: { kind: 'point', position: v(100, 0) }, crossSectionId: 'expressway-1way-3', startElevation: 0, endElevation: 0 });
    if (!a.ok) throw new Error(a.errors.join());
    net.applyChangeset(a.changeset, 'forward');
    const b = planAddRoad(net, { start: { kind: 'point', position: v(100, WIDTH) }, end: { kind: 'point', position: v(0, WIDTH) }, crossSectionId: 'expressway-1way-3', startElevation: 0, endElevation: 0 });
    if (!b.ok) throw new Error(b.errors.join());
    net.applyChangeset(b.changeset, 'forward');
    // 玩家决定怎么拖，游戏只检查：远离另一幅可以，压到另一幅上拒绝
    expect(planMoveNode(net, { nodeId: a.endNodeId, position: v(100, -10) }).ok).toBe(true);
    expect(planMoveNode(net, { nodeId: a.endNodeId, position: v(100, WIDTH - 2) }).ok).toBe(false);
  });
});

describe('拖动分合流点、分岔节点和带变速车道的路段', () => {
  const applyOk = (net: RoadNetwork, nodeId: number, position: Vec2) => {
    const r = planMoveNode(net, { nodeId, position });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    return r;
  };

  it('分流点沿主线往下游拖：落在主线上，匝道跟着动，结果合法', () => {
    const net = divergeNet();
    applyOk(net, 3, v(420, 25));
    expect(net.getNode(3)!.position.x).toBeCloseTo(420, 5);
    expect(net.getNode(3)!.position.y).toBeCloseTo(0, 5);
    expect(net.getSegment(4)!.start).toBe(3);
    expect(validateNetwork(net)).toEqual([]);
  });

  it('合流点沿主线往上游拖，结果合法', () => {
    const net = mergeNet();
    applyOk(net, 2, v(360, -30));
    expect(net.getNode(2)!.position.y).toBeCloseTo(0, 5);
    expect(validateNetwork(net)).toEqual([]);
  });

  it('分流点往上游拖：渐变段占满的变速车道跟着缩短；缩到不足 30 m 拒绝', () => {
    const net = divergeNet();
    const r = applyOk(net, 3, v(350, 0));
    expect(net.getSegment(2)!.auxLanes![0]!.startTaper).toBeCloseTo(50, 3);
    expect(r.warnings.some((w) => w.includes('变速车道偏短'))).toBe(true);
    expect(validateNetwork(net)).toEqual([]);
    expect(planMoveNode(divergeNet(), { nodeId: 3, position: v(320, 0) }).ok).toBe(false);
  });

  it('带变速车道路段另一端的节点能拖（上游 2 号节点）', () => {
    const net = divergeNet();
    const r = planMoveNode(net, { nodeId: 2, position: v(290, 0) });
    expect(r.ok).toBe(true);
  });

  it('匝道分岔节点沿主干拖，结果合法', () => {
    const net = forkNet('diverge');
    applyOk(net, 2, v(-40, 30));
    expect(net.getNode(2)!.position.y).toBeCloseTo(0, 5);
    expect(validateNetwork(net)).toEqual([]);
  });

  it('撤销一次回到原样', () => {
    const net = divergeNet();
    const json = JSON.stringify(net.contentJSON());
    const r = applyOk(net, 3, v(410, 0));
    net.applyChangeset(r.changeset, 'backward');
    expect(JSON.stringify(net.contentJSON())).toBe(json);
  });

  it('分幅点沿主干拖：两幅跟着动，结果合法', () => {
    const N = { x: 300, y: 0 };
    const net = buildNet(
      { 1: { x: 0, y: 0 }, 2: N, 3: { x: 700, y: -8 }, 4: { x: 700, y: 8 } },
      [
        { id: 1, from: 1, to: 2, cs: 'expressway-6' },
        { id: 2, from: 2, to: 3, c1: tangentControlPoint(N, { x: 1, y: 0 }, 8, 100, 'start'), c2: { x: 550, y: -8 }, startShift: 8 },
        { id: 3, from: 4, to: 2, c1: { x: 550, y: 8 }, c2: tangentControlPoint(N, { x: -1, y: 0 }, 8, 100, 'end'), endShift: 8 },
      ],
    );
    applyOk(net, 2, v(340, 20));
    expect(net.getNode(2)!.position.x).toBeCloseTo(340, 5);
    expect(net.getNode(2)!.position.y).toBeCloseTo(0, 5);
    expect(validateNetwork(net)).toEqual([]);
  });

  it('路段人行横道、掉头开口沿路拖，偏离路线的位置落回路线上', () => {
    for (const kind of ['crossing', 'opening'] as const) {
      const net = new RoadNetwork();
      addRoad(net, v(-200, 0), v(200, 0), { cs: 'arterial-3board-6' });
      const plan = kind === 'crossing' ? planAddMidCrossing(net, net.segmentIds()[0]!, 200, 'zebra') : planAddUturnOpening(net, net.segmentIds()[0]!, 200);
      if (!plan.ok) throw new Error(plan.errors.join('；'));
      net.applyChangeset(plan.changeset, 'forward');
      const node = net.nodeIds().find((id) => net.getNode(id)!.midCrossing || net.getNode(id)!.uturnOpening)!;
      applyOk(net, node, v(-20, 30));
      expect(net.getNode(node)!.position.x).toBeCloseTo(-20, 5);
      expect(net.getNode(node)!.position.y).toBeCloseTo(0, 5);
      expect(validateNetwork(net)).toEqual([]);
    }
  });

  it('路段人行横道拖到离路段端点不到 30 m 被拒绝，路网不变', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(200, 0), { cs: 'arterial-3board-6' });
    const plan = planAddMidCrossing(net, net.segmentIds()[0]!, 200, 'zebra');
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    net.applyChangeset(plan.changeset, 'forward');
    const node = net.nodeIds().find((id) => net.getNode(id)!.midCrossing)!;
    const json = JSON.stringify(net.contentJSON());
    const r = planMoveNode(net, { nodeId: node, position: v(180, 0) });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(net.contentJSON())).toBe(json);
  });
});
