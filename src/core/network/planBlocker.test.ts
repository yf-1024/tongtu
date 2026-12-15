import { describe, expect, it } from 'vitest';
import { addRoad, buildScenario, planRoad, v } from '../testing/scenarios';
import { RoadNetwork } from './RoadNetwork';
import { planMoveNode } from './moveNode';
import { straightBezier } from '../math/bezier';
import { planAlongRoad } from '../snapping/alongRoad';
import { planCrossingRoad } from './crossingRoad';
import { layoutParallel, planParallelRoads } from './parallelRoad';

function blockerOf(r: ReturnType<typeof planRoad>) {
  expect(r.ok).toBe(false);
  if (r.ok) throw new Error('应被拒绝');
  return r.blocker;
}

describe('拒绝时带冲突对象、差值和方向', () => {
  it('新路离已有路口太近：圈出路口，写差多少、往哪挪', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0));
    addRoad(net, v(0, 0), v(-200, 0));
    addRoad(net, v(0, 0), v(0, -100));
    const b = blockerOf(planRoad(net, v(5, -100), v(5, 100)));
    expect(b).toMatchObject({ object: { kind: 'node' }, amount: 3 });
    expect(b!.direction!.x).toBeGreaterThan(0.99);
    expect(b!.text).toBe('距路口过近');
    expect(b!.detail).toBe('还差 3.0 m：往东挪远 3.0 m 以上');
  });

  it('路口退让放不下：圈出路口，写路段还要加长多少', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(100, 0), { cs: 'arterial-3board-6' });
    addRoad(net, v(0, 0), v(0, 100), { cs: 'arterial-3board-6' });
    const b = blockerOf(planRoad(net, v(30, 0), v(30, -100), { cs: 'arterial-3board-6' }));
    expect(b).toMatchObject({ object: { kind: 'node' } });
    expect(b!.amount!).toBeGreaterThan(0);
    expect(b!.text).toBe('东侧路段长度不足，路口无法布置');
    expect(b!.detail).toMatch(/还差 \d+\.\d m：往.+挪远 \d+\.\d m 以上/);
  });

  it('路口形状无法生成（拖一条臂的端点靠近另一条臂）：圈出路口，写原因，差值算不出为 null', () => {
    const net = buildScenario('cross');
    const end = net.nodeIds().map((i) => net.getNode(i)!).find((n) => Math.abs(n.position.x - 100) < 1 && Math.abs(n.position.y) < 1)!;
    const m = planMoveNode(net, { nodeId: end.id, position: v(40, 40) });
    expect(m.ok).toBe(false);
    if (!m.ok) expect(m.blocker).toMatchObject({ object: { kind: 'node' }, amount: null, text: '路口形状无法生成' });
  });

  it('路面与已有路段重叠：圈出被压的路段，往远离它的方向挪够重叠的距离', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0));
    const b = blockerOf(planRoad(net, v(0, 15), v(200, 15)));
    expect(b).toMatchObject({ object: { kind: 'segment' }, amount: 10 });
    expect(b!.direction!.y).toBeGreaterThan(0.99);
    expect(b!.text).toBe('与南侧道路路面重叠');
    expect(b!.detail).toBe('重叠 10.0 m：往北挪 10.0 m 以上，或改为上跨 / 下穿');
  });

  it('拖动节点被拒时同样带冲突对象', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0));
    const r = addRoad(net, v(0, 60), v(200, 60));
    const m = planMoveNode(net, { nodeId: r.startNodeId, position: v(0, 15) });
    expect(m.ok).toBe(false);
    if (!m.ok) expect(m.blocker).toMatchObject({ object: { kind: 'segment' } });
  });

  it('与已有道路共线重叠：圈出被压的路段', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0));
    const b = blockerOf(planRoad(net, v(-250, 0), v(250, 0)));
    expect(b).toMatchObject({ object: { kind: 'segment' } });
    expect(Math.abs(b!.position.y)).toBeLessThan(1);
    expect(b!.text).toMatch(/重叠/);
  });

  it('沿已有路修路被拒：同样带冲突对象', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0));
    const a = v(-250, 0);
    const e = v(250, 0);
    const r = planAlongRoad(net, {
      start: { kind: 'point', position: a },
      end: { kind: 'point', position: e },
      path: [straightBezier(a, e)],
      crossSectionId: 'collector-4',
      startElevation: 4,
      endElevation: 4,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.blocker).toMatchObject({ object: { kind: 'segment' }, amount: null });
  });

  it('横穿放不下：圈出被交的路段', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0), { cs: 'arterial-3board-6' });
    const a = v(0, -60);
    const e = v(0, 300);
    const r = planCrossingRoad(net, {
      kind: 'under',
      start: { kind: 'point', position: a },
      end: { kind: 'point', position: e },
      path: [straightBezier(a, e)],
      crossSectionId: 'collector-4',
      startElevation: 0,
      endElevation: 0,
    });
    expect(r?.ok).toBe(false);
    if (r && !r.ok) expect(r.blocker).toMatchObject({ object: { kind: 'segment' } });
  });

  it('冲突对象在高架上：圈取它所在的高程', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0), { z0: 8, z1: 8 });
    const b = blockerOf(planRoad(net, v(-250, 0), v(250, 0), { z0: 8, z1: 8 }));
    expect(Math.abs(b!.elevation! - 8)).toBeLessThan(0.5);
  });

  it('平行路被拒时同样带冲突对象', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 10), v(300, 10));
    const ids = ['collector-4', 'collector-4'];
    const roads = layoutParallel(ids.map((id) => net.getCrossSection(id)!), 4).map((l, i) => ({ crossSectionId: ids[i]!, ...l }));
    const r = planParallelRoads(net, { pieces: [straightBezier(v(0, 0), v(300, 0))], roads, startElevation: 0, endElevation: 0 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.blocker).toMatchObject({ object: { kind: 'segment' } });
  });

  it('斜穿高架、净空不足：圈出被交的路段', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, -300), v(0, 300), { z0: 8, z1: 8 });
    const b = blockerOf(planRoad(net, v(0, -100), v(0, 100), { z0: 0, z1: 8 }));
    expect(b).toMatchObject({ object: { kind: 'segment' } });
  });
});
