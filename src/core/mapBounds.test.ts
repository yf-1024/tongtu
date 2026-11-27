import { describe, expect, it } from 'vitest';
import { straightBezier } from './math/bezier';
import { MAP_HALF_SIZE, mapSideAt } from './mapBounds';
import { BUILTIN_CROSS_SECTIONS } from './network/crossSections';
import { planMoveNode } from './network/moveNode';
import { layoutParallel, planParallelRoads } from './network/parallelRoad';
import { RoadNetwork } from './network/RoadNetwork';
import { validateNetwork } from './network/validate';
import { addRoad, planRoad, v } from './testing/scenarios';

const H = MAP_HALF_SIZE;

describe('路截在地图边界上', () => {
  it('直线画出北边界：终点截在 y = 4000，起点不动', () => {
    const net = new RoadNetwork();
    const r = addRoad(net, v(10, H - 200), v(10, H + 300));
    expect(net.getNode(r.startNodeId)!.position).toEqual(v(10, H - 200));
    const end = net.getNode(r.endNodeId)!.position;
    expect(end.y).toBe(H);
    expect(end.x).toBeCloseTo(10, 6);
    expect(mapSideAt(end)).toBe('north');
    expect(validateNetwork(net)).toEqual([]);
  });

  it('曲线从西边界外画进来：起点截在边界上，终点不动，截下的一段形状不变', () => {
    const net = new RoadNetwork();
    const r = addRoad(net, v(-H - 200, 0), v(-H + 300, 200), { control: v(-H + 100, 0) });
    const start = net.getNode(r.startNodeId)!.position;
    expect(start.x).toBe(-H);
    expect(mapSideAt(start)).toBe('west');
    expect(net.getNode(r.endNodeId)!.position).toEqual(v(-H + 300, 200));
    // 原二次曲线 x = −4200 + 600t − 100t²、y = 200t²：x = −4000 时 t = 3 − √7
    expect(start.y).toBeCloseTo(200 * (3 - Math.sqrt(7)) ** 2, 6);
  });

  it('两端都在地图外：拒绝', () => {
    const net = new RoadNetwork();
    const r = planRoad(net, v(H + 100, 0), v(H + 300, 0));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join()).toMatch(/地图边界/);
  });

  it('双幅高速斜着画出边界：两幅的端点都截在边界上', () => {
    const net = new RoadNetwork();
    const ids = ['highway-1way-3', 'highway-1way-3'];
    const list = ids.map((id) => BUILTIN_CROSS_SECTIONS.find((c) => c.id === id)!);
    const roads = layoutParallel(list, 0).map((l, i) => ({ crossSectionId: ids[i]!, ...l }));
    const plan = planParallelRoads(net, { pieces: [straightBezier(v(0, H - 400), v(300, H + 200))], roads, startElevation: 0, endElevation: 0 });
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    net.applyChangeset(plan.changeset, 'forward');
    const ends = plan.roads.map((road) => net.getNode(road.endNodeId)!.position);
    for (const p of ends) expect(p.y).toBe(H);
  });

  it('拖节点到地图外：拒绝', () => {
    const net = new RoadNetwork();
    const r = addRoad(net, v(0, H - 200), v(0, H - 50));
    const plan = planMoveNode(net, { nodeId: r.endNodeId, position: v(0, H + 100) });
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.errors.join()).toMatch(/地图边界/);
  });
});
