import { describe, expect, it } from 'vitest';
import { addRoad, v } from '../testing/scenarios';
import { planTrafficBatch } from './editSelection';
import { RoadNetwork } from './RoadNetwork';

function twoSegments() {
  const net = new RoadNetwork();
  addRoad(net, v(0, 0), v(300, 0));
  addRoad(net, v(300, 0), v(600, 0));
  return { net, ids: net.segmentIds() };
}

describe('planTrafficBatch', () => {
  it('把限行和禁止变道一次设到所有选中的路段，只有一个变更集', () => {
    const { net, ids } = twoSegments();
    const r = planTrafficBatch(net, ids, { bannedVehicleTypes: 0b100, noLaneChange: true });
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.changed).toBe(ids.length);
    net.applyChangeset(r.changeset, 'forward');
    for (const id of ids) {
      expect(net.getSegment(id)!.bannedVehicleTypes).toBe(0b100);
      expect(net.getSegment(id)!.noLaneChange).toBe(true);
    }
  });

  it('等于默认值的限速存成没有值', () => {
    const { net, ids } = twoSegments();
    const def = net.getCrossSection(net.getSegment(ids[0]!)!.crossSectionId)!.speedLimitKmh;
    const r = planTrafficBatch(net, ids, { speedLimitKmh: def });
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.changed).toBe(0);
  });
});
