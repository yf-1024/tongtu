import { describe, expect, it } from 'vitest';
import type { Changeset } from '../core/commands/Changeset';
import { buildJunctionGeometry } from '../core/geometry/junction';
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

  it('车道连接逐条增删、反转、套用横断面、展宽：用调用方给的撤销记录名，结果带界面状态栏要的字段', () => {
    const { network, actions, done } = setup();
    const node = network.nodeIds().find((id) => network.getNode(id)!.segments.length === 4)!;
    const links = buildJunctionGeometry(network, node)!.connections.filter((c) => !c.alternate);
    const many = links.find((l) => links.filter((x) => x.from.segment === l.from.segment && x.from.laneIndex === l.from.laneIndex).length > 1)!;
    expect(actions.removeLaneLink(node, many.from, many.to, '删除车道连接')).toMatchObject({ ok: true, empty: false });
    expect(actions.addLaneLink(node, many.from, many.to, '增加车道连接')).toMatchObject({ ok: true });
    expect(actions.addLaneLink(node, many.from, many.to, '增加车道连接')).toMatchObject({ ok: false, errors: ['这两条车道已经连着'] });

    const [a, b] = network.segmentIds();
    const target = network.listCrossSections().find((c) => c.id !== network.getSegment(a!)!.crossSectionId && c.id.startsWith('collector'))!.id;
    const preview = actions.applySection([[a!], [b!]], target, '改横断面', true);
    expect(preview).toMatchObject({ ok: true, empty: false, changed: [a, b], unchanged: [] });
    expect(done).toEqual(['删除车道连接', '增加车道连接']);
    expect(actions.applySection([[a!], [b!]], target, '改横断面')).toMatchObject({ ok: true, segmentIds: [a, b] });
    expect(done.at(-1)).toBe('改横断面');

    // 双向路不能反转：全部跳过，结果为空、不提交
    const count = done.length;
    expect(actions.reverseRoads([a!], '反转方向')).toMatchObject({ ok: true, empty: true, skipped: [{ segment: a }] });
    expect(done).toHaveLength(count);

    const id = network.getNode(node)!.segments[0]!;
    const end = network.getSegment(id)!.end === node ? 'end' : 'start';
    expect(actions.setApproachWidening(id, end, { turn: 'left', length: 50, taper: 25 }, '加左转专用车道')).toMatchObject({ ok: true, segmentId: id });
    expect(done.at(-1)).toBe('加左转专用车道');
  });

  it('配时：手动配时和关掉自动保留当前控制用调用方给的名字', () => {
    const { network, actions, done } = setup();
    const node = network.nodeIds().find((id) => network.getNode(id)!.segments.length === 4)!;
    expect(actions.keepControl(node, '关掉自动，保留当前控制')).toMatchObject({ ok: true, empty: false });
    expect(done).toEqual(['关掉自动，保留当前控制']);
    const control = network.getNode(node)!.control;
    expect(control?.kind === 'signal' && control.plan).toBeTruthy();
    const plan = control?.kind === 'signal' ? control.plan! : null;
    const edited = { ...plan!, offset: 0, phases: plan!.phases.map((p, i) => (i === 0 ? { ...p, green: p.green + 5 } : p)) };
    expect(actions.setSignalPlan(node, edited, '改相位的绿灯时长')).toMatchObject({ ok: true });
    expect(done.at(-1)).toBe('改相位的绿灯时长');
  });
});
