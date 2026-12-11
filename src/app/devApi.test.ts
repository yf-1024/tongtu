import { PerspectiveCamera } from 'three';
import { describe, expect, it } from 'vitest';
import { FLAT_GROUND } from '../core/ground';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { addRoad, v } from '../core/testing/scenarios';
import { planStraightRoad as planDevRoad } from '../api/addRoad';
import { findNodes as findNodesIn, findSegments as findSegmentsIn } from '../api/find';
import { GeometryCache } from '../core/geometry/GeometryCache';
import { projectToCanvas } from './devApi';

const findNodes = (net: RoadNetwork, q?: Parameters<typeof findNodesIn>[1]) => findNodesIn({ network: net, geometry: new GeometryCache(net) }, q);
const findSegments = (net: RoadNetwork, q?: Parameters<typeof findSegmentsIn>[1]) => findSegmentsIn({ network: net, geometry: new GeometryCache(net) }, q);

/** 十字：东西向 local-2（-100→0→100，两段）和南北向 collector-4（-100→0→100，两段），中心 (0,0) 是 4 度路口。 */
function cross() {
  const net = new RoadNetwork();
  addRoad(net, v(-100, 0), v(0, 0), { cs: 'local-2' });
  addRoad(net, v(0, 0), v(100, 0), { cs: 'local-2' });
  addRoad(net, v(0, -100), v(0, 0), { cs: 'collector-4' });
  addRoad(net, v(0, 0), v(0, 100), { cs: 'collector-4' });
  return net;
}

describe('find.nodes', () => {
  it('按相连路段数过滤，返回坐标和相连路段', () => {
    const found = findNodes(cross(), { degree: 4 });
    expect(found).toHaveLength(1);
    expect(found[0]!.x).toBeCloseTo(0);
    expect(found[0]!.y).toBeCloseTo(0);
    expect(found[0]!.degree).toBe(4);
    expect(found[0]!.segments).toHaveLength(4);
    expect(findNodes(cross(), { degree: 1 })).toHaveLength(4);
  });

  it('near 只留半径内的，按距离从近到远', () => {
    const found = findNodes(cross(), { near: [90, 5, 135] });
    expect(found.map((n) => [Math.round(n.x) + 0, Math.round(n.y) + 0])).toEqual([[100, 0], [0, 0], [0, 100]]);
    expect(found[0]!.distance).toBeCloseTo(Math.hypot(10, 5));
  });
});

describe('find.segments', () => {
  it('给出起止点、中点、横断面、道路等级和相连路段数', () => {
    const net = cross();
    const found = findSegments(net, { roadClass: 'collector' });
    expect(found).toHaveLength(2);
    const south = found.find((s) => s.start.y < -50)!;
    expect(south.start.x).toBeCloseTo(0);
    expect(south.start.y).toBeCloseTo(-100);
    expect(south.mid.x).toBeCloseTo(0);
    expect(south.mid.y).toBeCloseTo(-50);
    expect(south.end.y).toBeCloseTo(0);
    expect(south.crossSection).toBe('collector-4');
    expect(south.neighbors).toBe(3);
  });

  it('按横断面过滤', () => {
    expect(findSegments(cross(), { crossSection: 'local-2' })).toHaveLength(2);
    expect(findSegments(cross(), { crossSection: 'local-2', roadClass: 'collector' })).toHaveLength(0);
  });

  it('near 按中心线到圆心的最短距离排序，不是按端点', () => {
    const found = findSegments(cross(), { near: [50, 3, 10] });
    expect(found).toHaveLength(1);
    expect(found[0]!.start.x).toBeCloseTo(0);
    expect(found[0]!.end.x).toBeCloseTo(100);
    expect(found[0]!.distance).toBeCloseTo(3);
  });
});

describe('projectToCanvas', () => {
  const size = { width: 800, height: 600 };
  const camera = new PerspectiveCamera(50, size.width / size.height, 1, 10000);
  // 在 (0, 0) 正上方 100 m 俯视，画面上方是北
  camera.position.set(0, 100, 0);
  camera.up.set(0, 0, -1);
  camera.lookAt(0, 0, 0);

  it('目标点在画布中心，向北偏的点在中心上方、向东偏的点在中心右侧', () => {
    const c = projectToCanvas(camera, size, FLAT_GROUND, 0, 0);
    expect(c.x).toBeCloseTo(400);
    expect(c.y).toBeCloseTo(300);
    expect(c.visible).toBe(true);
    expect(projectToCanvas(camera, size, FLAT_GROUND, 0, 20).y).toBeLessThan(300);
    expect(projectToCanvas(camera, size, FLAT_GROUND, 20, 0).x).toBeGreaterThan(400);
  });

  it('画面外和相机背后不可见；z 缺省取地面高程', () => {
    expect(projectToCanvas(camera, size, FLAT_GROUND, 5000, 0).visible).toBe(false);
    expect(projectToCanvas(camera, size, FLAT_GROUND, 0, 0, 200).visible).toBe(false);
    const hill = { heightAt: () => 50 };
    const onHill = projectToCanvas(camera, size, hill, 20, 0);
    expect(onHill.x).toBeGreaterThan(projectToCanvas(camera, size, FLAT_GROUND, 20, 0).x);
    expect(onHill).toEqual(projectToCanvas(camera, size, hill, 20, 0, 50));
  });
});

describe('planDevRoad', () => {
  it('生成变更集：新增一条路段，应用后查得到，撤销后消失', () => {
    const net = new RoadNetwork();
    const plan = planDevRoad(net, [0, 0], [100, 0], 'local-2');
    expect(plan.newSegmentIds).toHaveLength(1);
    net.applyChangeset(plan.changeset, 'forward');
    expect(net.getSegment(plan.newSegmentIds[0]!)?.crossSectionId).toBe('local-2');
    net.applyChangeset(plan.changeset, 'backward');
    expect(net.segmentIds()).toHaveLength(0);
  });

  it('elevation 是离地高度，加在地面高程上', () => {
    const net = new RoadNetwork();
    const plan = planDevRoad(net, [0, 0], [200, 0], 'local-2', { elevation: 6 });
    net.applyChangeset(plan.changeset, 'forward');
    expect(net.getNode(net.nodeIds()[0]!)!.elevation).toBe(6);
  });

  it('横断面不存在时抛错并带规划的错误原文', () => {
    expect(() => planDevRoad(new RoadNetwork(), [0, 0], [100, 0], 'no-such')).toThrow('no-such');
  });
});
