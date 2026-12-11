import { describe, expect, it } from 'vitest';
import type { Changeset } from '../core/commands/Changeset';
import { GeometryCache } from '../core/geometry/GeometryCache';
import { buildScenario } from '../core/testing/scenarios';
import { VEHICLE_TRUCK } from '../core/vehicleTypes';
import { createEditorActions } from './editorActions';

// 界面的路网修改走操作目录：撤销记录名由调用方给，界面的交通属性修改（null 恢复默认、限行掩码）要换成目录参数。
function setup() {
  const network = buildScenario('cross');
  const done: string[] = [];
  const actions = createEditorActions(
    () => ({ network, geometry: new GeometryCache(network) }),
    (label: string, cs: Changeset) => {
      network.applyChangeset(cs, 'forward');
      done.push(label);
    },
  );
  return { network, actions, done };
}

describe('createEditorActions', () => {
  it('交通属性：限速和限行掩码换成目录参数，用调用方给的撤销记录名；再设 null 恢复默认', () => {
    const { network, actions, done } = setup();
    const ids = network.segmentIds().slice(0, 2);
    const r = actions.setSegmentTraffic(ids, { speedLimitKmh: 33, bannedVehicleTypes: 1 << VEHICLE_TRUCK }, '改限速');
    expect(r).toMatchObject({ ok: true, empty: false });
    expect(done).toEqual(['改限速']);
    for (const id of ids) expect(network.getSegment(id)).toMatchObject({ speedLimitKmh: 33, bannedVehicleTypes: 1 << VEHICLE_TRUCK });
    actions.setSegmentTraffic(ids, { speedLimitKmh: null, bannedVehicleTypes: null }, '恢复');
    for (const id of ids) expect(network.getSegment(id)!.speedLimitKmh).toBeUndefined();
  });

  it('没有变化时 empty 为 true，不提交', () => {
    const { network, actions, done } = setup();
    const id = network.segmentIds()[0]!;
    expect(actions.setSegmentTraffic([id], { noLaneChange: false }, '改')).toMatchObject({ ok: true, empty: true });
    expect(done).toEqual([]);
  });

  it('删除一批路段：一次提交，路段没了', () => {
    const { network, actions, done } = setup();
    const ids = network.segmentIds().slice(0, 2);
    expect(actions.removeRoads(ids, '删除道路')).toMatchObject({ ok: true });
    expect(done).toEqual(['删除道路']);
    for (const id of ids) expect(network.getSegment(id)).toBeUndefined();
  });
});
