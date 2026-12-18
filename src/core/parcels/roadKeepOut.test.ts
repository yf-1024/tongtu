import { describe, expect, it } from 'vitest';
import { BlockCache } from '../blocks/BlockCache';
import { GeometryCache } from '../geometry/GeometryCache';
import { polygonsOverlap } from '../math/polygon';
import type { Vec2 } from '../math/types';
import { RoadNetwork } from '../network/RoadNetwork';
import type { RoadClass } from '../network/types';
import { addRoad, v } from '../testing/scenarios';
import { DoorPlanner } from './doors';
import { type MassBuilding, planMassing, roadKeepOutMargin } from './massing';
import { planZoneParcels } from './operations';
import { ParcelCache } from './ParcelCache';
import { KeepOutChecker, roadKeepOuts } from './roadKeepOut';
import { zoningOf } from './landUse';

function corners(b: MassBuilding): Vec2[] {
  const c = Math.cos(b.angle);
  const s = Math.sin(b.angle);
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([u, w]) => ({ x: b.center.x + (u! * b.width * c) / 2 - (w! * b.depth * s) / 2, y: b.center.y + (u! * b.width * s) / 2 + (w! * b.depth * c) / 2 }));
}

// 守的玩家看到的问题：地块里有高架、坡道、下穿路、隧道洞口时，排出的楼、内部路、花园和门不能压在道路投影上（Issue #627）。
describe('不参与围合的道路投影作为禁排区', () => {
  it('高架、坡道、下穿路和隧道洞口穿过地块：排法和门都避开投影', () => {
    const net = new RoadNetwork();
    // 400×400 街坊，四边支路
    addRoad(net, v(-80, 0), v(480, 0), { cs: 'local-2' });
    addRoad(net, v(-80, 400), v(480, 400), { cs: 'local-2' });
    addRoad(net, v(0, -80), v(0, 480), { cs: 'local-2' });
    addRoad(net, v(400, -80), v(400, 480), { cs: 'local-2' });
    // 高架横穿地块
    addRoad(net, v(-80, 140), v(480, 140), { cs: 'expressway-6', z0: 8, z1: 8 });
    // 坡道从南边支路伸进地块
    addRoad(net, v(100, 0), v(100, 90), { cs: 'ramp-1', z0: 0, z1: 8 });
    // 下穿路从地块南半部底下穿过，隧道洞口在 x≈200 附近
    addRoad(net, v(-300, 260), v(-50, 260), { z0: 0, z1: -7 });
    addRoad(net, v(-50, 260), v(200, 260), { z0: -7 });
    addRoad(net, v(200, 260), v(320, 260), { z0: -7, z1: 0 });
    const geo = new GeometryCache(net);
    expect([...net.segmentIds()].some((id) => geo.getSegment(id)?.tunnel !== undefined)).toBe(true);
    const parcels = new ParcelCache(net, new BlockCache(net, geo));
    const r = planZoneParcels(parcels, [v(200, 200)], zoningOf('residential', 'mid'));
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const parcel = parcels.parcelAt(v(200, 200))!;
    const planner = new DoorPlanner(parcels, geo);
    const planned = planner.all();
    expect(planned).toHaveLength(1);
    const { marker, doors: placedDoors, shopEdges, frontage } = planned[0]!;
    const keep = roadKeepOuts(net, geo, parcel.bounds);
    const checker = new KeepOutChecker(keep);
    const marginOf = (cls: RoadClass) => roadKeepOutMargin(marker.use, marker.height, cls);
    const doors = placedDoors.map((d) => ({ kind: d.kind, point: d.point, outward: d.outward }));

    const before = planMassing(parcel, marker, doors, shopEdges);
    expect(before.buildings.some((b) => keep.some((k) => polygonsOverlap(k, corners(b))))).toBe(true);
    const after = planMassing(parcel, marker, doors, shopEdges, keep, frontage);
    expect(after.buildings.length).toBeGreaterThan(0);
    for (const b of after.buildings) for (const k of keep) expect(polygonsOverlap(k, corners(b))).toBe(false);

    const clearOf = (q: Vec2, width: number) => checker.clear(q, width / 2 + 0.01);
    for (const rd of after.roads) {
      const len = Math.hypot(rd.b.x - rd.a.x, rd.b.y - rd.a.y);
      for (let d = 0; d <= len; d += 2) {
        const q = { x: rd.a.x + ((rd.b.x - rd.a.x) * d) / Math.max(len, 1e-9), y: rd.a.y + ((rd.b.y - rd.a.y) * d) / Math.max(len, 1e-9) };
        expect(clearOf(q, rd.width)).toBe(true);
      }
    }
    for (const g of after.gardens) {
      const cx = g.reduce((s, q) => s + q.x, 0) / g.length;
      const cy = g.reduce((s, q) => s + q.y, 0) / g.length;
      for (const q of [...g, { x: cx, y: cy }]) expect(checker.clear(q, 0.01)).toBe(true);
    }

    for (const d of placedDoors) expect(checker.clear(d.point, marginOf(d.roadClass))).toBe(true);
    // 坡道从南侧红线伸进地块：拖到被投影挡住的位置附近时，门落到旁边不在投影里的红线点
    expect(checker.clear(v(100, 8), marginOf('local'))).toBe(false);
    const dragged = planner.place(parcel, 'vehicle', v(100, 8), 15);
    expect(dragged).not.toBeNull();
    expect(checker.clear(dragged!.point, marginOf(dragged!.roadClass))).toBe(true);
  });
});
