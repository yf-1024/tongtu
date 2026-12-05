import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../core/geometry/GeometryCache';
import type { JunctionGeometry } from '../core/geometry/types';
import { planSetUturn } from '../core/network/junctionDetail';
import { RoadNetwork } from '../core/network/RoadNetwork';
import type { CrossSection } from '../core/network/types';
import { addRoad, v } from '../core/testing/scenarios';
import { uturnFallbackArms } from './uturnFallback';

// 掉头方式设成路段掉头段、路段放不下掉头段的臂退回路口里掉头（docs/modules/junction-detail.md"界面"）。

/** 中央分隔带 width 米的双向 6 车道主干路（同 junctionMarkings.test.ts）。 */
function arterialWithMedian(net: RoadNetwork, width: number): string {
  const base = net.getCrossSection('arterial-4board-6')!;
  const median = (k: number) => base.elements[k]!.kind === 'median';
  const central = base.elements.reduce((best, e, k) => (e.kind === 'median' && (!median(best) || e.width > base.elements[best]!.width) ? k : best), 0);
  const extra = (base.elements[central]!.width - width) / 2;
  const last = base.elements.length - 1;
  const cs: CrossSection = {
    ...base,
    id: `test-uturn-median-${width}`,
    elements: base.elements.map((e, k) => (k === central ? { ...e, width } : k === 0 || k === last ? { ...e, width: e.width + extra } : e)),
  };
  net.registerCrossSection(cs);
  return cs.id;
}

/** 东西向主干路与南北向次干路的十字路口；east 是东臂的长度（40 m 太短，放不下掉头段）。 */
function setup(east = 40): { net: RoadNetwork; id: number } {
  const net = new RoadNetwork();
  addRoad(net, v(-150, 0), v(east, 0), { cs: arterialWithMedian(net, 8) });
  addRoad(net, v(0, -120), v(0, 120), { cs: 'local-2' });
  const id = net.nodeIds().find((n) => new GeometryCache(net).getJunction(n)?.arms.length === 4)!;
  return { net, id };
}

function junction(net: RoadNetwork, id: number): JunctionGeometry {
  return new GeometryCache(net).getJunction(id)!;
}

describe('退回路口里掉头的臂', () => {
  it('路段掉头段：路段太短的臂退回路口里掉头，放得下的臂有掉头段', () => {
    const { net, id } = setup(40);
    const j = junction(net, id);
    expect(uturnFallbackArms(j, 'zone').map((a) => a.name)).toEqual(['东进口']);
    expect(j.arms.filter((a) => a.uturnZone).length).toBeGreaterThan(0);
  });

  it('路段放得下掉头段时没有退回的臂', () => {
    const { net, id } = setup(150);
    expect(uturnFallbackArms(junction(net, id), 'zone')).toEqual([]);
  });

  it('路口内掉头方式不是退回，不报', () => {
    const { net, id } = setup(40);
    const j = junction(net, id);
    expect(uturnFallbackArms(j, 'inside')).toEqual([]);
    expect(uturnFallbackArms(j, 'none')).toEqual([]);
  });

  it('改成路口内掉头后不再报退回，改回路段掉头段又报', () => {
    const { net, id } = setup(40);
    const inside = planSetUturn(net, id, 'inside');
    if (!inside.ok) throw new Error(inside.errors.join('；'));
    net.applyChangeset(inside.changeset, 'forward');
    expect(uturnFallbackArms(junction(net, id), 'inside')).toEqual([]);
    const back = planSetUturn(net, id, 'zone');
    if (!back.ok) throw new Error(back.errors.join('；'));
    net.applyChangeset(back.changeset, 'forward');
    expect(uturnFallbackArms(junction(net, id), 'zone').map((a) => a.name)).toEqual(['东进口']);
  });

  it('设成路段掉头段时的提示写进口道名字，路口内掉头不提示', () => {
    const { net, id } = setup(40);
    expect(planSetUturn(net, id, 'zone').warnings).toEqual(['东进口放不下这么长的掉头段，在路口里掉头']);
    expect(planSetUturn(net, id, 'inside').warnings).toEqual([]);
  });
});


