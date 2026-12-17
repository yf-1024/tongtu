import { describe, expect, it } from 'vitest';
import { BlockCache } from '../blocks/BlockCache';
import type { Changeset } from '../commands/Changeset';
import { UndoStack } from '../commands/UndoStack';
import { GeometryCache } from '../geometry/GeometryCache';
import { RoadNetwork } from '../network/RoadNetwork';
import { addRoad, buildGrid, v } from '../testing/scenarios';
import { planMoveDoor, planResetDoors } from './doorPlans';
import { DoorPlanner, doorWarnings, failedChecks } from './doors';
import { zoningOf } from './landUse';
import { planZoneParcels } from './operations';
import { ParcelCache } from './ParcelCache';

function setup(build: (net: RoadNetwork) => void) {
  const net = new RoadNetwork();
  build(net);
  const geo = new GeometryCache(net);
  const blocks = new BlockCache(net, geo);
  const parcels = new ParcelCache(net, blocks);
  const undo = new UndoStack(net, (cs) => parcels.execute(cs));
  const run = (r: { ok: true; changeset: Changeset } | { ok: false; errors: readonly string[] }) => {
    if (!r.ok) throw new Error(r.errors.join('；'));
    undo.execute('测试', r.changeset);
  };
  const doorsAt = (x: number, y: number) => new DoorPlanner(parcels, geo).of(parcels.parcelAt(v(x, y))!)!.doors;
  return { net, geo, parcels, undo, run, doorsAt };
}

describe('自动开门', () => {
  it('支路和次干路围成的街坊：车行门开在支路上，满足离路口距离；人行门开在另一条路上', () => {
    const { run, parcels, doorsAt } = setup((net) => {
      buildGrid(net, 2, 200);
      addRoad(net, v(-100, 0), v(100, 0), { cs: 'local-2' });
    });
    run(planZoneParcels(parcels, [v(0, 50)], zoningOf('residential', 'mid')));
    const doors = doorsAt(0, 50);
    const car = doors.find((d) => d.kind === 'vehicle')!;
    expect(car.roadClass).toBe('local');
    expect(failedChecks(car)).toEqual([]);
    const ped = doors.find((d) => d.kind === 'pedestrian')!;
    expect(ped.segment).not.toBe(car.segment);
  });

  it('主干路围成的街坊、绿地都不开车行门，只开人行门', () => {
    const { run, parcels, doorsAt } = setup((net) => buildGrid(net, 2, 200, 'arterial-4board-6'));
    run(planZoneParcels(parcels, [v(0, 0)], zoningOf('residential', 'mid')));
    expect(doorsAt(0, 0).map((d) => d.kind)).toEqual(['pedestrian']);
    const green = setup((net) => buildGrid(net, 2, 200));
    green.run(planZoneParcels(green.parcels, [v(0, 0)], zoningOf('green', 'mid')));
    expect(green.doorsAt(0, 0).map((d) => d.kind)).toEqual(['pedestrian']);
  });

  it('支路小街坊：车行门离路口不够 30 m 时照样开，带提示', () => {
    const { run, parcels, doorsAt } = setup((net) => buildGrid(net, 2, 60, 'local-2', 30));
    run(planZoneParcels(parcels, [v(0, 0)], zoningOf('residential', 'mid')));
    const car = doorsAt(0, 0).find((d) => d.kind === 'vehicle')!;
    expect(car.checks.map((c) => c.required)).toEqual([30, 30]);
    expect(doorWarnings(car)[0]).toMatch(/支路上距支路口要 ≥ 30 m/);
  });

  it('断头路伸进地块：断头成为车行门，不再自动开路段上的车行门', () => {
    const { run, parcels, doorsAt, net } = setup((net) => {
      buildGrid(net, 2, 200);
      addRoad(net, v(0, -100), v(0, -40), { cs: 'local-2' });
    });
    run(planZoneParcels(parcels, [v(50, 50)], zoningOf('residential', 'mid')));
    const doors = doorsAt(50, 50);
    expect(doors.map((d) => d.kind).sort()).toEqual(['pedestrian', 'road']);
    const road = doors.find((d) => d.kind === 'road')!;
    expect(net.getNode(road.node!)!.position).toEqual(v(0, -40));
  });
});

describe('拖门', () => {
  it('车行门拖到另一条路上，门存进标记点；撤销回到自动；恢复自动去掉存的门；读存档后相同', () => {
    const { run, parcels, geo, undo, net, doorsAt } = setup((net) => {
      buildGrid(net, 2, 200);
      addRoad(net, v(-100, 0), v(100, 0), { cs: 'local-2' });
    });
    run(planZoneParcels(parcels, [v(0, 50)], zoningOf('residential', 'mid')));
    const id = net.parcelData.markers()[0]!.id;
    const index = doorsAt(0, 50).findIndex((d) => d.kind === 'vehicle');
    // 拖到西边次干路的红线附近
    const r = planMoveDoor(parcels, geo, id, index, v(-90, 40));
    expect(r.ok).toBe(true);
    run(r);
    const car = doorsAt(0, 50)[index]!;
    expect(car).toMatchObject({ kind: 'vehicle', auto: false, roadClass: 'collector' });
    expect(car.point.x).toBeCloseTo(-88, 0);
    expect(net.parcelData.getMarker(id)!.doors!.length).toBe(2);

    const copy = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())) as unknown);
    expect(copy.parcelData.markers()).toEqual(net.parcelData.markers());

    undo.undo();
    expect(net.parcelData.getMarker(id)!.doors).toBeUndefined();
    undo.redo();
    run(planResetDoors(parcels, id));
    expect(net.parcelData.getMarker(id)!.doors).toBeUndefined();
    expect(planResetDoors(parcels, id)).toEqual({ ok: false, errors: ['这个地块的门已经是自动开的'] });
  });

  it('车行门不能拖到主干路边上，离红线太远的点落不上', () => {
    const { run, parcels, geo, net, doorsAt } = setup((net) => {
      buildGrid(net, 2, 200, 'arterial-4board-6');
      addRoad(net, v(-100, 0), v(100, 0), { cs: 'local-2' });
    });
    run(planZoneParcels(parcels, [v(0, 50)], zoningOf('residential', 'mid')));
    const id = net.parcelData.markers()[0]!.id;
    const index = doorsAt(0, 50).findIndex((d) => d.kind === 'vehicle');
    expect(planMoveDoor(parcels, geo, id, index, v(-90, 40))).toMatchObject({ ok: false, errors: [expect.stringContaining('主干路不开车行门')] });
    expect(planMoveDoor(parcels, geo, id, index, v(0, 50)).ok).toBe(false);
  });
});
