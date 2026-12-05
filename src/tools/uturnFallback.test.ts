import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../core/geometry/GeometryCache';
import type { JunctionGeometry } from '../core/geometry/types';
import { planSetUturn } from '../core/network/junctionDetail';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { buildScenario } from '../core/testing/scenarios';
import { uturnFallbackArms } from './uturnFallback';

// 掉头方式设成路段掉头段、路段放不下掉头段的臂退回路口里掉头（docs/modules/junction-detail.md"界面"）。

function junction(net: RoadNetwork, id: number): JunctionGeometry {
  return new GeometryCache(net).getJunction(id)!;
}

function demoJunctions(): JunctionGeometry[] {
  const net = buildScenario('demo');
  const cache = new GeometryCache(net);
  return net.nodeIds().flatMap((id) => {
    const j = cache.getJunction(id);
    return j ? [j] : [];
  });
}

describe('退回路口里掉头的臂', () => {
  it('路段掉头段：demo 中心路口东西两条短路段退回路口里掉头，南北两条有掉头段', () => {
    const j = demoJunctions().find((x) => x.nodeId === 240)!;
    expect(uturnFallbackArms(j, 'zone').map((a) => a.name)).toEqual(['东进口', '西进口']);
    expect(j.arms.filter((a) => a.uturnZone).length).toBe(2);
  });

  it('路段放得下掉头段时没有退回的臂', () => {
    const net = buildScenario('mainSideUnderpass');
    const cache = new GeometryCache(net);
    for (const id of net.nodeIds()) {
      const j = cache.getJunction(id);
      if (!j) continue;
      expect(uturnFallbackArms(j, 'zone')).toEqual([]);
    }
  });

  it('路口内掉头方式不是退回，不报', () => {
    const j = demoJunctions().find((x) => x.nodeId === 240)!;
    expect(uturnFallbackArms(j, 'inside')).toEqual([]);
    expect(uturnFallbackArms(j, 'none')).toEqual([]);
  });

  it('demo 里退回的臂都有进口道名字', () => {
    const found = demoJunctions().filter((j) => j.connections.some((c) => c.turn === 'uturn' && !c.uturnZone));
    expect(found.length).toBeGreaterThan(0);
    for (const j of found) {
      const arms = uturnFallbackArms(j, 'zone');
      expect(arms.length).toBeGreaterThan(0);
      for (const a of arms) expect(a.name).toMatch(/进口$/);
    }
  });

  it('改成路口内掉头后不再报退回，改回路段掉头段又报', () => {
    const net = buildScenario('demo');
    const r = planSetUturn(net, 240, 'inside');
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expect(uturnFallbackArms(junction(net, 240), 'inside')).toEqual([]);
    const back = planSetUturn(net, 240, 'zone');
    if (!back.ok) throw new Error(back.errors.join('；'));
    net.applyChangeset(back.changeset, 'forward');
    expect(uturnFallbackArms(junction(net, 240), 'zone').map((a) => a.name)).toEqual(['东进口', '西进口']);
  });

  it('设成路段掉头段时的提示写进口道名字，路口内掉头不提示', () => {
    const net = buildScenario('demo');
    const r = planSetUturn(net, 240, 'zone');
    expect(r.warnings).toEqual(['东进口放不下这么长的掉头段，在路口里掉头', '西进口放不下这么长的掉头段，在路口里掉头']);
    const inside = planSetUturn(net, 240, 'inside');
    expect(inside.warnings).toEqual([]);
  });
});
