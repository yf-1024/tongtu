import { describe, expect, it } from 'vitest';
import { planRoad, v } from '../testing/scenarios';
import { planDualCarriageway } from './parallelRoad';
import { rampCodeOf } from './rampCode';
import { planRamp } from './rampPlan';
import { findRampSite } from './rampSite';
import type { SnapTarget } from './operations';
import { RoadNetwork } from './RoadNetwork';

// 匝道指标用哪本规范（M5-P186）：连到的道路都是公路用 JTG/T D21，有城市道路就用 CJJ 152。

function dual(crossSectionId: string): RoadNetwork {
  const net = new RoadNetwork();
  const r = planDualCarriageway(net, { start: v(0, 0), end: v(1200, 0), crossSectionId, startElevation: 0, endElevation: 0, control: null });
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return net;
}

/** 右幅 x = 300 处修出口，远端 far、高程 farElevation（匝道 40 km/h，约 300 m 长）。 */
function exitTo(net: RoadNetwork, far: SnapTarget, farElevation: number) {
  const site = findRampSite(net, v(300, -8), 3)!;
  return planRamp(net, { kind: 'exit', segmentId: site.segmentId, s: site.s, far, farElevation, crossSectionId: 'ramp-1-8m' });
}

describe('匝道指标用哪本规范', () => {
  it('高速公路出口、远端是空地：JTG/T D21，爬 20 m 的纵坡超过出口上坡 5%', () => {
    const net = dual('highway-1way-3');
    const r = exitTo(net, { kind: 'point', position: v(560, -150) }, 20);
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.shape.code).toBe('highway');
    expect(r.warnings.some((w) => w.includes('超过出口上坡的 5%'))).toBe(true);
    net.applyChangeset(r.changeset, 'forward');
    const ramp = net.segmentIds().filter((id) => net.getSegment(id)!.crossSectionId === 'ramp-1-8m');
    expect(rampCodeOf(net, ramp)).toBe('highway');
  });

  it('城市快速路出口：CJJ 152，同样的匝道不超过最大纵坡 8%', () => {
    const net = dual('expressway-1way-3');
    const r = exitTo(net, { kind: 'point', position: v(560, -150) }, 20);
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.shape.code).toBe('city');
    expect(r.shape.grade).toBeGreaterThan(5);
    expect(r.warnings.filter((w) => w.startsWith('纵坡'))).toEqual([]);
  });

  it('高速公路出口接到城市道路上：CJJ 152；修好后从匝道路段判定也是 CJJ 152', () => {
    const net = dual('highway-1way-3');
    const road = planRoad(net, v(560, -150), v(560, -400), { cs: 'collector-4' });
    if (!road.ok) throw new Error(road.errors.join('；'));
    net.applyChangeset(road.changeset, 'forward');
    const end = net.nodeIds().find((id) => net.getNode(id)!.position.y === -150)!;
    const r = exitTo(net, { kind: 'node', nodeId: end }, 0);
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.shape.code).toBe('city');
    net.applyChangeset(r.changeset, 'forward');
    const ramp = net.segmentIds().filter((id) => net.getSegment(id)!.crossSectionId === 'ramp-1-8m');
    expect(rampCodeOf(net, ramp)).toBe('city');
  });
});
