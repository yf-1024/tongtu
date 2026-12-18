import { describe, expect, it } from 'vitest';
import { BlockCache } from '../blocks/BlockCache';
import type { Changeset } from '../commands/Changeset';
import { UndoStack } from '../commands/UndoStack';
import { GeometryCache } from '../geometry/GeometryCache';
import { RoadNetwork } from '../network/RoadNetwork';
import { buildGrid, v } from '../testing/scenarios';
import { DoorPlanner } from './doors';
import { FACILITIES } from './facilities';
import { planMassing } from './massing';
import { planPlaceFacility } from './facilityPlacement';
import { floorArea, zoningOf } from './landUse';
import { tripKinds, tripParcels } from '../trips/tripParcels';
import { planSetParcelShops, planZoneParcels } from './operations';
import { ParcelCache } from './ParcelCache';

function setup(cs = 'collector-4', spacing = 260) {
  const net = new RoadNetwork();
  buildGrid(net, 2, spacing, cs);
  const geo = new GeometryCache(net);
  const parcels = new ParcelCache(net, new BlockCache(net, geo));
  const undo = new UndoStack(net, (c) => parcels.execute(c));
  const run = (r: { ok: true; changeset: Changeset } | { ok: false; errors: readonly string[] }) => {
    if (!r.ok) throw new Error(r.errors.join('；'));
    undo.execute('测试', r.changeset);
  };
  return { net, geo, parcels, undo, run };
}

describe('放设施', () => {
  it('沿临街边切出符合用地面积的子地块，其余部分保持原性质；撤销逐字还原；进存档', () => {
    const { net, parcels, undo, run } = setup();
    run(planZoneParcels(parcels, [v(0, 0)], zoningOf('residential', 'mid')));
    const before = JSON.stringify(net.contentJSON());
    run(planPlaceFacility(parcels, v(0, -100), { kind: 'primary', scale: '24' }));
    expect(parcels.all()).toHaveLength(2);
    const school = parcels.parcelAt(v(0, -100))!;
    const m = parcels.markersIn(school)[0]!;
    expect(m).toMatchObject({ use: 'public', facility: { kind: 'primary', scale: '24' } });
    expect(Math.abs(school.area - FACILITIES.primary.scales[0]!.landArea)).toBeLessThan(400);
    const rest = parcels.parcelAt(v(0, 60))!;
    expect(parcels.markersIn(rest)[0]).toMatchObject({ use: 'residential' });
    const copy = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())) as unknown);
    expect(copy.parcelData.markers().find((x) => x.facility)?.facility).toEqual({ kind: 'primary', scale: '24' });
    undo.undo();
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('地块比设施用地小得多放不下；刚够时整块变成设施', () => {
    const small = setup('collector-4', 120);
    expect(planPlaceFacility(small.parcels, v(0, 0), { kind: 'hospital', scale: 'general' })).toMatchObject({ ok: false, errors: [expect.stringContaining('不够')] });
    const { parcels, run } = setup();
    const unplanned = () => parcels.all().find((p) => parcels.markersIn(p).length === 0)!;
    run(planPlaceFacility(parcels, v(0, -70), { kind: 'primary', scale: '36' }));
    run(planPlaceFacility(parcels, unplanned().point, { kind: 'middle', scale: '36' }));
    expect(parcels.all()).toHaveLength(3);
    expect(unplanned().area).toBeLessThanOrEqual(FACILITIES.primary.scales[1]!.landArea * 1.15);
    run(planPlaceFacility(parcels, unplanned().point, { kind: 'primary', scale: '36' }));
    expect(parcels.all()).toHaveLength(3);
    expect(parcels.all().every((p) => parcels.markersIn(p)[0]?.use === 'public')).toBe(true);
  });

  it('消防站可以在主干路上开车行门，派出所不行', () => {
    const { parcels, geo, run } = setup('arterial-4board-6');
    run(planPlaceFacility(parcels, v(0, -60), { kind: 'fire', scale: 'level2' }));
    const fire = new DoorPlanner(parcels, geo).of(parcels.parcelAt(v(0, -60))!)!;
    expect(fire.doors.find((d) => d.kind === 'vehicle')?.roadClass).toBe('arterial');
    const rest = parcels.all().find((p) => parcels.markersIn(p).length === 0)!;
    run(planPlaceFacility(parcels, rest.point, { kind: 'police', scale: 'standard' }));
    const policeParcel = parcels.all().find((p) => parcels.markersIn(p)[0]?.facility?.kind === 'police')!;
    const police = new DoorPlanner(parcels, geo).of(policeParcel)!;
    expect(police.doors.map((d) => d.kind)).toEqual(['pedestrian']);
  });
});

describe('沿街底商', () => {
  it('开关后商店面积从住宅划进商业；绿地不能开', () => {
    const { parcels, geo, run } = setup();
    run(planZoneParcels(parcels, [v(0, 0)], zoningOf('residential', 'mid')));
    const parcel = parcels.parcelAt(v(0, 0))!;
    const marker = parcels.markersIn(parcel)[0]!;
    const frontage = new DoorPlanner(parcels, geo).shopFrontage(parcel);
    expect(frontage).toBeGreaterThan(600);
    run(planSetParcelShops(parcels, marker.id, true));
    const on = floorArea(parcels.markersIn(parcel)[0]!, parcel.area, frontage);
    expect(on.shop).toBeGreaterThan(0);
    expect(on.commercial).toBeCloseTo(on.shop);
    expect(on.commercial + on.residential).toBeCloseTo(on.total);
    run(planSetParcelShops(parcels, marker.id, false));
    expect(parcels.markersIn(parcel)[0]!.shops).toBeUndefined();
    run(planZoneParcels(parcels, [v(0, 0)], zoningOf('green', 'low')));
    expect(planSetParcelShops(parcels, marker.id, true)).toMatchObject({ ok: false });
  });
});

describe('设施和底商的出行类型', () => {
  it('小学出小学类型、消防站没有出行；底商面积算一项沿街底商并从居住里扣掉', () => {
    const { parcels, geo, run } = setup();
    run(planPlaceFacility(parcels, v(0, -100), { kind: 'primary', scale: '24' }));
    run(planPlaceFacility(parcels, v(100, 0), { kind: 'fire', scale: 'level2' }));
    run(planZoneParcels(parcels, [parcels.all().find((p) => parcels.markersIn(p).length === 0)!.point], zoningOf('residential', 'mid')));
    const planner = new DoorPlanner(parcels, geo);
    const byKind = (kind: string) => tripParcels(planner.all()).filter((t) => t.kind === kind);
    expect(byKind('primarySchool')).toHaveLength(1);
    expect(planner.all().some((d) => d.marker.facility?.kind === 'fire')).toBe(true);
    expect(tripParcels(planner.all()).map((t) => t.kind).sort()).toEqual(['primarySchool', 'residential']);
    const home = planner.all().find((d) => d.marker.use === 'residential')!;
    run(planSetParcelShops(parcels, home.marker.id, true));
    const kinds = tripKinds(parcels.markersIn(home.parcel)[0]!, home.parcel.area, new DoorPlanner(parcels, geo).of(home.parcel)!.shopFrontage);
    const total = floorArea(parcels.markersIn(home.parcel)[0]!, home.parcel.area).total;
    expect(kinds.map((k) => k.kind)).toEqual(['residential', 'shops']);
    expect(kinds[0]!.area + kinds[1]!.area).toBeCloseTo(total);
    const mixed = setup();
    mixed.run(planZoneParcels(mixed.parcels, [v(0, 0)], zoningOf('mixed', 'mid')));
    const m = mixed.parcels.markersIn(mixed.parcels.all()[0]!)[0]!;
    mixed.run(planSetParcelShops(mixed.parcels, m.id, true));
    const d = new DoorPlanner(mixed.parcels, mixed.geo).all()[0]!;
    const mk = tripKinds(d.marker, d.parcel.area, new DoorPlanner(mixed.parcels, mixed.geo).of(d.parcel)!.shopFrontage);
    expect(mk.map((k) => k.kind)).toEqual(['residential', 'commercial', 'shops']);
    const fa = floorArea(d.marker, d.parcel.area, new DoorPlanner(mixed.parcels, mixed.geo).of(d.parcel)!.shopFrontage);
    expect(mk[1]!.area).toBeCloseTo(fa.commercial - fa.shop);
    expect(mk[0]!.area + mk[1]!.area + mk[2]!.area).toBeCloseTo(fa.total);
  });

  it('设施地块能排出体块', () => {
    const { parcels, geo, run } = setup();
    run(planPlaceFacility(parcels, v(0, -100), { kind: 'primary', scale: '24' }));
    const school = new DoorPlanner(parcels, geo).all().find((d) => d.marker.facility)!;
    const mass = planMassing(school.parcel, school.marker, school.doors);
    expect(mass.buildings.length).toBeGreaterThan(0);
  });

  it('开了沿街底商，临街的主楼标为商店楼；关掉后没有', () => {
    const { parcels, geo, run } = setup();
    run(planZoneParcels(parcels, [v(0, 0)], zoningOf('residential', 'mid')));
    const id = parcels.markersIn(parcels.all()[0]!)[0]!.id;
    const shops = () => {
      const d = new DoorPlanner(parcels, geo).all()[0]!;
      return planMassing(d.parcel, d.marker, d.doors, d.shopEdges).buildings.filter((b) => b.shop).length;
    };
    expect(shops()).toBe(0);
    run(planSetParcelShops(parcels, id, true));
    expect(shops()).toBeGreaterThan(0);
  });
});
