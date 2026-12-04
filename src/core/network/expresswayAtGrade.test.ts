import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { isIntersectionNode } from './laneLinks';
import { addRoad, buildScenario, planRoad, v } from '../testing/scenarios';
import { defaultControlKindBy } from '../geometry/junctionControl';
import { planDualCarriageway } from './parallelRoad';
import { RoadNetwork } from './RoadNetwork';
import { EXPRESSWAY_AT_GRADE_ADVICE } from './rules';
import { validateNetwork } from './validate';

// 快速路平交（#177）：给建议、自动装灯；没有辅路的双幅快速路被横路穿过仍按路口放不下拒绝。

describe('快速路平交', () => {
  it('双幅快速路（两幅贴合、没有辅路）被横路穿过：拒绝，原因是路口放不下', () => {
    const net = new RoadNetwork();
    const r = planDualCarriageway(net, { start: v(0, 0), end: v(1200, 0), crossSectionId: 'expressway-1way-3', startElevation: 0, endElevation: 0, control: null });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const x = planRoad(net, v(600, -200), v(600, 200), { cs: 'arterial-4board-6' });
    expect(x.ok).toBe(false);
    if (!x.ok) expect(x.errors).toEqual(['路口离得太近或夹角太小，路口放不下（路面会重叠）']);
  });

  it('单幅快速路被横路穿过：修得出、建议、几何合法', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(1200, 0), { cs: 'expressway-1way-3' });
    const r = planRoad(net, v(600, -200), v(600, 200), { cs: 'arterial-4board-6' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.warnings).toContain(EXPRESSWAY_AT_GRADE_ADVICE);
    net.applyChangeset(r.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
  });

  it('场景 expresswayAtGrade：快速路主辅路组合路段被两条横路平交，两个路口，规划按建议放行', () => {
    const net = buildScenario('expresswayAtGrade');
    expect(validateNetwork(net)).toEqual([]);
    expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
    const junctions = net.nodeIds().filter((id) => isIntersectionNode(net, id));
    expect(junctions).toHaveLength(2);
  });

  it('默认控制：臂 ≥ 3 条且有快速路臂装灯（含支路横穿快速路）；快速路与匝道、高速公路的连接点不装灯', () => {
    const arm = (segmentId: number) => ({ segmentId });
    const cls: Record<number, 'expressway' | 'local' | 'ramp' | 'highway'> = { 1: 'expressway', 2: 'expressway', 3: 'local', 4: 'local', 5: 'ramp', 6: 'highway' };
    const of = (ids: number[], opposite: [number, number][]) =>
      defaultControlKindBy({ arms: ids.map(arm) as never, oppositePairs: opposite as never }, (s) => cls[s]);
    expect(of([1, 2, 3, 4], [[1, 2], [3, 4]])).toBe('signal');
    expect(of([1, 2, 3], [[1, 2]])).toBe('signal');
    expect(of([1, 2, 5], [[1, 2]])).toBe('unsignalized');
    expect(of([6, 3, 3], [[3, 3]])).toBe('unsignalized');
    expect(of([1, 2, 6], [[1, 2]])).toBe('unsignalized');
    expect(of([1, 2], [[1, 2]])).toBe('unsignalized');
    expect(of([1, 2], [])).toBe('unsignalized');
    expect(of([1, 1, 2], [])).toBe('signal');
  });

  it('只留给旧存档的 expressway-6 接匝道不给平交建议；普通道路与它平交给建议', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0), { cs: 'expressway-6' });
    const ramp = planRoad(net, v(150, 0), v(150, 100), { cs: 'ramp-1' });
    expect(ramp.ok).toBe(true);
    expect(ramp.warnings).not.toContain(EXPRESSWAY_AT_GRADE_ADVICE);
    const cross = planRoad(net, v(150, -100), v(150, 100));
    expect(cross.ok).toBe(true);
    expect(cross.warnings).toContain(EXPRESSWAY_AT_GRADE_ADVICE);
  });
});
