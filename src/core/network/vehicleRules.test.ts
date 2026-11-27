import { describe, expect, it } from 'vitest';
import { UndoStack } from '../commands/UndoStack';
import { addRoad, v } from '../testing/scenarios';
import { TRUCK_TYPES, VEHICLE_BUS, VEHICLE_CAR } from '../vehicleTypes';
import { planSetSegmentTraffic } from './laneOperations';
import { planRemoveSegment } from './operations';
import { RoadNetwork } from './RoadNetwork';
import type { RoadSegment } from './types';
import { validateNetwork } from './validate';

// 路段的限行、分车型限速字段：存档、撤销、接缝合并、合法性（docs/modules/network.md）。

describe('路段的限行、分车型限速', () => {
  it('存档往返保留两个字段；撤销重做逐字相同', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0));
    const sid = net.segmentIds()[0]!;
    const before = JSON.stringify(net.contentJSON());
    const r = planSetSegmentTraffic(net, sid, { otherSpeedLimitKmh: 30, bannedVehicleTypes: TRUCK_TYPES });
    if (!r.ok) throw new Error(r.errors.join('；'));
    const undo = new UndoStack(net);
    undo.execute('限行', r.changeset);
    const seg = net.getSegment(sid)!;
    expect(seg.otherSpeedLimitKmh).toBe(30);
    expect(seg.bannedVehicleTypes).toBe(TRUCK_TYPES);
    const after = JSON.stringify(net.contentJSON());
    const loaded = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    expect(JSON.stringify(loaded.contentJSON())).toBe(after);
    expect(validateNetwork(loaded)).toEqual([]);
    undo.undo();
    expect(JSON.stringify(net.contentJSON())).toBe(before);
    undo.redo();
    expect(JSON.stringify(net.contentJSON())).toBe(after);
  });

  it('掩码 0 存成没有值；含小客车或越界的掩码拒绝', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0));
    const sid = net.segmentIds()[0]!;
    const set = (m: number) => {
      const r = planSetSegmentTraffic(net, sid, { bannedVehicleTypes: m });
      if (r.ok) net.applyChangeset(r.changeset, 'forward');
      return r.ok;
    };
    expect(set(1 << VEHICLE_BUS)).toBe(true);
    expect(set(0)).toBe(true);
    expect(net.getSegment(sid)!.bannedVehicleTypes).toBeUndefined();
    expect(set(1 << VEHICLE_CAR)).toBe(false);
    expect(set(1 << 7)).toBe(false);
  });

  it('删掉支路后接缝两侧限行不同就不合并，相同就合并并保留', () => {
    for (const same of [true, false]) {
      const net = new RoadNetwork();
      addRoad(net, v(0, 0), v(200, 0));
      const stem = addRoad(net, v(100, 0), v(100, 100)).newSegmentIds[0]!;
      const main = net.segmentIds().filter((s) => s !== stem);
      main.forEach((sid, k) => {
        const seg = net.getSegment(sid)! as RoadSegment;
        const mask = same || k === 0 ? TRUCK_TYPES : 1 << VEHICLE_BUS;
        net.applyChangeset(
          { nodes: { added: [], removed: [], modified: [] }, segments: { added: [], removed: [], modified: [{ before: { ...seg }, after: { ...seg, bannedVehicleTypes: mask, otherSpeedLimitKmh: 30 } }] } },
          'forward',
        );
      });
      const r = planRemoveSegment(net, stem);
      if (!r.ok) throw new Error(r.errors.join('；'));
      net.applyChangeset(r.changeset, 'forward');
      expect(net.segmentCount).toBe(same ? 1 : 2);
      if (same) expect(net.getSegment(net.segmentIds()[0]!)!.bannedVehicleTypes).toBe(TRUCK_TYPES);
    }
  });
});
