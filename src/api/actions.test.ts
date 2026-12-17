import { describe, expect, it } from 'vitest';
import { isCombinedSectionId } from '../core/network/combinedSection';
import { UndoStack } from '../core/commands/UndoStack';
import { GeometryCache } from '../core/geometry/GeometryCache';
import { type ScenarioName, buildScenario } from '../core/testing/scenarios';
import { createGameApi } from './GameApi';
import type { ActionResult } from './executor';
import type { RuntimeSettings } from './types';

function setup(scene: ScenarioName = 'cross') {
  const network = buildScenario(scene);
  const geometry = new GeometryCache(network);
  const undoStack = new UndoStack(network);
  let settings: RuntimeSettings = { demandPerMinute: 60, speed: 1, walkMultiplier: 2, bikeMultiplier: null, vehicleMixPercent: [100, 0, 0, 0], time: 0 };
  const api = createGameApi(
    () => ({ network, geometry }),
    () => ({
      undoStack,
      runtime: {
        get: () => settings,
        setDemandPerMinute: (v) => void (settings = { ...settings, demandPerMinute: v }),
        setSpeed: (v) => void (settings = { ...settings, speed: v }),
        setWalkMultiplier: (v) => void (settings = { ...settings, walkMultiplier: v }),
        setBikeMultiplier: (v) => void (settings = { ...settings, bikeMultiplier: v }),
        setVehicleMix: (v) => void (settings = { ...settings, vehicleMixPercent: v }),
        fastForward: async (s) => {
          if (s === 13) throw new Error('已经在快进');
          settings = { ...settings, time: (settings.time ?? 0) + s };
          return settings.time!;
        },
      },
    }),
  );
  return { api, network, geometry };
}

const value = (r: { ok: boolean }) => (r as unknown as { value: ActionResult }).value;
const centerId = (network: ReturnType<typeof setup>['network']) => network.nodeIds().find((id) => network.getNode(id)!.segments.length === 4)!;
const snapshot = (network: ReturnType<typeof setup>['network']) => JSON.stringify([network.nodeIds().map((i) => network.getNode(i)), network.segmentIds().map((i) => network.getSegment(i))]);

describe('操作目录', () => {
  it('目录列出 27 项操作，带 JSON Schema', () => {
    const { api } = setup();
    const names = api.catalog().actions.map((a) => a.name);
    expect(names).toEqual([
      'addRoad',
      'removeRoad',
      'setSegmentTraffic',
      'setPartTraffic',
      'changeSection',
      'applySection',
      'reverseRoad',
      'setJunctionControl',
      'setSignalPlan',
      'setApproachSign',
      'setTurnBan',
      'resetLaneLinks',
      'addLaneLink',
      'removeLaneLink',
      'setApproachWidening',
      'greenWave',
      'removeGreenWave',
      'addSplitLine',
      'removeSplitLine',
      'zoneParcels',
      'setParcelIndicators',
      'removeParcelMarker',
      'placeFacility',
      'setParcelShops',
      'moveParcelDoor',
      'resetParcelDoors',
      'setParcelLayout',
      'setRuntime',
      'addDoor',
      'removeDoor',
      'addDoorTrips',
    ]);
    expect(api.catalog().actions.every((a) => (a.params as { type: string }).type === 'object')).toBe(true);
  });

  it('限速：预览不改路网，提交后可撤销、重做', async () => {
    const { api, network } = setup();
    const id = network.segmentIds()[0]!;
    const before = snapshot(network);
    const p = await api.preview('setSegmentTraffic', { id, speedLimitKmh: 33 });
    expect(p.ok).toBe(true);
    expect(value(p)).toMatchObject({ kind: 'network', applied: false, empty: false, segments: { modified: [{ id, fields: [{ field: 'speedLimitKmh', after: 33 }] }] } });
    expect(snapshot(network)).toBe(before);

    const a = await api.apply('setSegmentTraffic', { id, speedLimitKmh: 33 });
    expect(value(a)).toMatchObject({ applied: true, undoLabel: '修改路段交通属性' });
    expect(network.getSegment(id)!.speedLimitKmh).toBe(33);
    expect(api.undo()).toMatchObject({ done: true, canRedo: true });
    expect(snapshot(network)).toBe(before);
    expect(api.redo().done).toBe(true);
    expect(network.getSegment(id)!.speedLimitKmh).toBe(33);
  });

  it('整条路范围：限行和恢复默认', async () => {
    const { api, network } = setup();
    const id = network.segmentIds()[0]!;
    const r = await api.apply('setSegmentTraffic', { id, scope: 'road', bannedVehicles: ['truck'], noLaneChange: true });
    expect(r.ok).toBe(true);
    expect(network.getSegment(id)!.bannedVehicleTypes).toBe(1 << 2);
    const back = await api.apply('setSegmentTraffic', { id, scope: 'road', reset: ['bannedVehicles', 'noLaneChange'] });
    expect(back.ok).toBe(true);
    expect(network.getSegment(id)!.bannedVehicleTypes).toBeUndefined();
  });

  it('修路、删路', async () => {
    const { api, network } = setup();
    const before = snapshot(network);
    const cs = network.getSegment(network.segmentIds()[0]!)!.crossSectionId;
    const args = { from: { x: 300, y: 300 }, to: { x: 500, y: 300 }, crossSectionId: cs };
    const p = await api.preview('addRoad', args);
    expect(value(p)).toMatchObject({ applied: false, extra: { newSegmentIds: [expect.any(Number)] } });
    expect(snapshot(network)).toBe(before);
    const a = await api.apply('addRoad', args);
    const newId = (value(a) as unknown as { extra: { newSegmentIds: number[] } }).extra.newSegmentIds[0]!;
    expect(network.getSegment(newId)).toBeDefined();
    const rm = await api.apply('removeRoad', { id: newId });
    expect(value(rm)).toMatchObject({ applied: true });
    expect(network.getSegment(newId)).toBeUndefined();
    api.undo();
    api.undo();
    expect(snapshot(network)).toBe(before);
  });

  it('管制方式、让行标志、禁转、车道连接', async () => {
    const { api, network } = setup();
    const j = centerId(network);
    const approach = network.getNode(j)!.segments[0]!;
    const before = snapshot(network);
    const ban = await api.preview('setTurnBan', { id: j, approach, turn: 'left' });
    expect(ban.ok).toBe(true);
    expect(value(ban)).toMatchObject({ nodes: { modified: [{ id: j, fields: [{ field: 'laneLinks' }] }] } });
    expect(snapshot(network)).toBe(before);
    expect((await api.apply('setTurnBan', { id: j, approach, turn: 'left' })).ok).toBe(true);
    expect((await api.apply('resetLaneLinks', { id: j })).ok).toBe(true);
    expect(snapshot(network)).toBe(before);

    const ctl = await api.preview('setJunctionControl', { id: j, kind: 'unsignalized', signs: [{ approach, sign: 'stop' }] });
    expect(value(ctl)).toMatchObject({ nodes: { modified: [{ id: j, fields: [{ field: 'control' }] }] } });
    expect((await api.apply('setJunctionControl', { id: j, kind: 'unsignalized' })).ok).toBe(true);
    expect((await api.apply('setApproachSign', { id: j, approach, sign: 'yield' })).ok).toBe(true);
    expect((await api.apply('setJunctionControl', { id: j, kind: 'auto' })).ok).toBe(true);
  });

  it('信号灯路口设让行标志，返回规划错误原文', async () => {
    const { api, network } = setup();
    const j = centerId(network);
    const approach = network.getNode(j)!.segments[0]!;
    const r = await api.preview('setApproachSign', { id: j, approach, sign: 'stop' });
    expect(r).toMatchObject({ ok: false, errors: [{ path: '', message: expect.stringContaining('信号灯路口不能设让行标志') }] });
  });

  it('换横断面：路段上已经是目标时为空变更集，不入栈', async () => {
    const { api, network } = setup();
    const id = network.segmentIds()[0]!;
    const cs = network.getSegment(id)!.crossSectionId;
    const r = await api.apply('changeSection', { id, crossSectionId: cs });
    expect(value(r)).toMatchObject({ applied: false, empty: true });
    expect(api.undo().done).toBe(false);
  });

  it('路段参数：id 和 ids 要且只能给一个；ids 是一批路段', async () => {
    const { api, network } = setup();
    const [a, b] = network.segmentIds();
    expect(await api.preview('removeRoad', {})).toMatchObject({ ok: false, errors: [{ message: 'id 和 ids 要且只能给一个' }] });
    expect(await api.preview('removeRoad', { id: a, ids: [b] })).toMatchObject({ ok: false });
    const r = await api.apply('setSegmentTraffic', { ids: [a, b], speedLimitKmh: 33 });
    const v = value(r);
    expect(v.kind === 'network' && v.segments.modified.map((m: { id: number }) => m.id)).toEqual([a, b]);
  });

  it('绿波至少 2 个路口', async () => {
    const { api, network } = setup();
    const j = centerId(network);
    expect(await api.preview('greenWave', { ids: [j] })).toMatchObject({ ok: false, errors: [{ message: '绿波至少要 2 个路口' }] });
  });

  it('绿波结果带 waveId；删除记录不动配时，删除可以撤销', async () => {
    const { api, network } = setup('corridor');
    const ids = network
      .nodeIds()
      .filter((id) => network.getNode(id)!.segments.length >= 3)
      .sort((a, b) => network.getNode(a)!.position.x - network.getNode(b)!.position.x)
      .slice(0, 3);
    const g = await api.apply('greenWave', { ids, speedKmh: 50 });
    expect(value(g)).toMatchObject({ applied: true, extra: { waveId: 1 } });
    expect(network.settings.greenWaves![0]!.nodes).toEqual(ids);

    const plans = ids.map((id) => JSON.stringify(network.getNode(id)!.control));
    const rm = await api.apply('removeGreenWave', { waveId: 1 });
    expect(value(rm)).toMatchObject({ applied: true, extra: { waveId: 1 } });
    expect(network.settings.greenWaves).toBeUndefined();
    expect(ids.map((id) => JSON.stringify(network.getNode(id)!.control))).toEqual(plans);
    api.undo();
    expect(network.settings.greenWaves![0]!.id).toBe(1);

    expect(await api.preview('removeGreenWave', { waveId: 99 })).toMatchObject({ ok: false, errors: [{ message: '这条绿波不存在' }] });
  });

  it('手动配时：预览不改路网，提交后撤销；plan 和 keepControl 二选一，配时不合法时返回原因', async () => {
    const { api, network, geometry } = setup();
    const j = centerId(network);
    const effective = geometry.getJunction(j)!.control!;
    expect(effective.kind).toBe('signal');
    const plan = effective.kind === 'signal' ? effective.plan : null;
    const before = snapshot(network);
    // 把第一个相位的绿灯改成 33 秒
    const edited = { ...plan!, phases: plan!.phases.map((p, i) => (i === 0 ? { ...p, green: 33 } : p)) };
    const p = await api.preview('setSignalPlan', { id: j, plan: edited });
    expect(value(p)).toMatchObject({ applied: false, nodes: { modified: [{ id: j, fields: [{ field: 'control' }] }] } });
    expect(snapshot(network)).toBe(before);
    const a = await api.apply('setSignalPlan', { id: j, plan: edited });
    expect(value(a)).toMatchObject({ applied: true, undoLabel: '设信号配时' });
    const set = network.getNode(j)!.control;
    expect(set?.kind === 'signal' && set.plan?.phases[0]?.green).toBe(33);
    api.undo();
    expect(snapshot(network)).toBe(before);

    // 关掉自动、保留当前控制：存下来的方案就是现在生效的方案
    const keep = await api.apply('setSignalPlan', { id: j, keepControl: true });
    expect(keep.ok).toBe(true);
    expect(network.getNode(j)!.control).toMatchObject({ kind: 'signal', plan });

    expect(await api.preview('setSignalPlan', { id: j })).toMatchObject({ ok: false, errors: [{ message: expect.stringContaining('要且只能给一个') }] });
    expect(await api.preview('setSignalPlan', { id: j, plan: edited, keepControl: true })).toMatchObject({ ok: false });
    expect(await api.preview('setSignalPlan', { id: j, keepControl: true, waveId: 1 })).toMatchObject({ ok: false, errors: [{ message: 'waveId 只和 plan 一起用' }] });
    // 参数错误带路径；只有一个相位的方案被规划拒绝
    expect(await api.preview('setSignalPlan', { id: j, plan: { phases: [{ movements: [], green: 3 }], offset: 0 } })).toMatchObject({
      ok: false,
      errors: [{ path: 'plan.phases[0].green' }],
    });
    expect(await api.preview('setSignalPlan', { id: j, plan: { ...edited, phases: edited.phases.slice(0, 1) } })).toMatchObject({ ok: false, errors: [{ path: '' }] });
  });

  it('分幅限速：普通路段整段设，part 对不上返回带下标的错误', async () => {
    const { api, network } = setup();
    const id = network.segmentIds()[0]!;
    const r = await api.apply('setPartTraffic', { pieces: [{ id }], speedLimitKmh: 33, bannedVehicles: ['bus'] });
    expect(value(r)).toMatchObject({ applied: true, segments: { modified: [{ id }] } });
    expect(network.getSegment(id)).toMatchObject({ speedLimitKmh: 33, bannedVehicleTypes: 1 << 3 });
    api.undo();
    expect(network.getSegment(id)!.speedLimitKmh).toBeUndefined();
    expect(await api.preview('setPartTraffic', { pieces: [{ id, part: 0 }], speedLimitKmh: 33 })).toMatchObject({ ok: false, errors: [{ message: expect.stringContaining('pieces[0]') }] });
    expect(await api.preview('setPartTraffic', { pieces: [{ id }] })).toMatchObject({ ok: false, errors: [{ message: '没有变化' }] });
    expect(await api.preview('setPartTraffic', { pieces: [] })).toMatchObject({ ok: false });
  });

  it('组合路段只改一幅的限速', async () => {
    const { api, network } = setup('mainSideRoad');
    const id = network.segmentIds().find((s) => isCombinedSectionId(network.getSegment(s)!.crossSectionId))!;
    const r = await api.apply('setPartTraffic', { pieces: [{ id, part: 0 }], speedLimitKmh: 33 });
    expect(r.ok).toBe(true);
    expect(network.getSegment(id)!.partSpeedsKmh?.[0]).toBe(33);
    expect(await api.preview('setPartTraffic', { pieces: [{ id, part: 9 }], speedLimitKmh: 33 })).toMatchObject({ ok: false, errors: [{ message: expect.stringContaining('只有') }] });
  });

  it('反转方向：单向路反过来，双向路被跳过；可撤销', async () => {
    const { api, network } = setup('oneway');
    const one = network.segmentIds().find((s) => network.getSegment(s)!.crossSectionId === 'local-oneway-2')!;
    const two = network.segmentIds().find((s) => s !== one)!;
    const before = snapshot(network);
    const seg = network.getSegment(one)!;
    const startBefore = seg.start;
    const p = await api.preview('reverseRoad', { id: one });
    expect(value(p)).toMatchObject({ applied: false, empty: false });
    expect(snapshot(network)).toBe(before);
    const a = await api.apply('reverseRoad', { id: one });
    expect(value(a)).toMatchObject({ applied: true, undoLabel: '反转方向' });
    expect(network.getSegment(one)!.end).toBe(startBefore);
    api.undo();
    expect(snapshot(network)).toBe(before);
    const skip = await api.apply('reverseRoad', { id: two });
    expect(value(skip)).toMatchObject({ applied: false, empty: true, extra: { skipped: [{ segment: two, reason: '不是单向路' }] } });
  });

  it('套用横断面：多条路一次提交、一步撤销；横断面不存在或没有路时报错', async () => {
    const { api, network } = setup();
    const [a, b] = network.segmentIds();
    const target = network.listCrossSections().find((c) => c.id !== network.getSegment(a!)!.crossSectionId && c.id.startsWith('collector'))!.id;
    const before = snapshot(network);
    const p = await api.preview('applySection', { crossSectionId: target, paths: [[a], [b]] });
    expect(value(p)).toMatchObject({ applied: false, extra: { changed: [a, b] } });
    expect(snapshot(network)).toBe(before);
    const r = await api.apply('applySection', { crossSectionId: target, paths: [[a], [b]] });
    expect(value(r)).toMatchObject({ applied: true, undoLabel: '套用横断面' });
    expect(network.getSegment(a!)!.crossSectionId).toBe(target);
    expect(network.getSegment(b!)!.crossSectionId).toBe(target);
    expect(api.undo().done).toBe(true);
    expect(snapshot(network)).toBe(before);
    expect(await api.preview('applySection', { crossSectionId: 'nope', paths: [[a]] })).toMatchObject({ ok: false, errors: [{ message: expect.stringContaining('不存在') }] });
    expect(await api.preview('applySection', { crossSectionId: target, paths: [] })).toMatchObject({ ok: false, errors: [{ message: 'paths 不能为空' }] });
    expect(await api.preview('applySection', { crossSectionId: target, paths: [[99999]] })).toMatchObject({ ok: false, errors: [{ path: 'paths[0][0]' }] });
  });

  it('进口道展宽：设定、撤销、取消；参数错误带路径', async () => {
    const { api, network } = setup();
    const j = centerId(network);
    const id = network.getNode(j)!.segments[0]!;
    const end = network.getSegment(id)!.end === j ? 'end' : 'start';
    const before = snapshot(network);
    const args = { id, end, widening: { turn: 'left', length: 50, taper: 25 } };
    const p = await api.preview('setApproachWidening', args);
    expect(p.ok).toBe(true);
    expect(snapshot(network)).toBe(before);
    const a = await api.apply('setApproachWidening', args);
    expect(value(a)).toMatchObject({ applied: true, undoLabel: '设进口道展宽', extra: { segmentId: id } });
    expect(network.getSegment(id)![end === 'end' ? 'endApproach' : 'startApproach']).toMatchObject({ turn: 'left', length: 50, taper: 25 });
    const cancel = await api.apply('setApproachWidening', { id, end });
    expect(cancel.ok).toBe(true);
    expect(network.getSegment(id)![end === 'end' ? 'endApproach' : 'startApproach']).toBeUndefined();
    expect(await api.preview('setApproachWidening', { id, end: 'middle', widening: { turn: 'up', length: 30 } })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([expect.objectContaining({ path: 'end' }), expect.objectContaining({ path: 'widening.turn' }), expect.objectContaining({ path: 'widening.taper', message: '必填' })]),
    });
  });

  it('车道连接逐条增删：已经连着、最后一条、没有这条连接都返回原因', async () => {
    const { api, network, geometry } = setup();
    const j = centerId(network);
    const links = geometry.getJunction(j)!.connections.filter((c) => !c.alternate);
    const many = links.find((l) => links.filter((x) => x.from.segment === l.from.segment && x.from.laneIndex === l.from.laneIndex).length > 1)!;
    const before = snapshot(network);
    const p = await api.preview('removeLaneLink', { id: j, from: many.from, to: many.to });
    expect(value(p)).toMatchObject({ applied: false, nodes: { modified: [{ id: j, fields: [{ field: 'laneLinks' }] }] } });
    expect(snapshot(network)).toBe(before);
    const rm = await api.apply('removeLaneLink', { id: j, from: many.from, to: many.to });
    expect(value(rm)).toMatchObject({ applied: true, undoLabel: '删除车道连接' });
    expect(await api.preview('removeLaneLink', { id: j, from: many.from, to: many.to })).toMatchObject({ ok: false, errors: [{ message: expect.stringMatching(/没有这条连接|最后一条/) }] });
    const add = await api.apply('addLaneLink', { id: j, from: many.from, to: many.to });
    expect(value(add)).toMatchObject({ applied: true, undoLabel: '增加车道连接' });
    expect(snapshot(network)).toBe(before);
    expect(await api.preview('addLaneLink', { id: j, from: many.from, to: many.to })).toMatchObject({ ok: false, errors: [{ message: '这两条车道已经连着' }] });
    expect(await api.preview('addLaneLink', { id: j, from: { segment: many.from.segment }, to: many.to })).toMatchObject({ ok: false, errors: [{ path: 'from.laneIndex', message: '必填' }] });
  });

  it('参数错误：带路径，不抛错', async () => {
    const { api, network } = setup();
    const id = network.segmentIds()[0]!;
    expect(await api.preview('setSegmentTraffic', { id: 99999, speedLimitKmh: 500, scope: 'x' })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([{ path: 'id', message: '路段 99999 不存在' }, expect.objectContaining({ path: 'speedLimitKmh' }), expect.objectContaining({ path: 'scope' })]),
    });
    expect(await api.preview('setSegmentTraffic', { id })).toMatchObject({ ok: false, errors: [{ message: expect.stringContaining('没有要改的项') }] });
    expect(await api.preview('addRoad', { from: { x: 1 }, to: { x: 1, y: 2 }, crossSectionId: 'nope' })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining([{ path: 'from.y', message: '必填' }]),
    });
    expect(await api.apply('nope')).toMatchObject({ ok: false, errors: [{ path: '' }] });
    expect(await api.call('addRoad', {})).toMatchObject({ ok: false });
  });

  it('运行设置：预览不生效，提交生效，不进撤销栈', async () => {
    const { api } = setup();
    const p = await api.preview('setRuntime', { demandPerMinute: 120, speed: '4' });
    expect(value(p)).toMatchObject({ kind: 'runtime', applied: false, before: { demandPerMinute: 60 }, after: { demandPerMinute: 120, speed: 4 } });
    const a = await api.apply('setRuntime', { demandPerMinute: 120, speed: '4', fastForwardSeconds: 30 });
    expect(value(a)).toMatchObject({ applied: true, after: { demandPerMinute: 120, speed: 4, time: 30 } });
    expect(api.undo().done).toBe(false);
    // 交通组成：四项整数百分比，和为 100
    const mix = await api.apply('setRuntime', { vehicleMixPercent: [70, 10, 10, 10] });
    expect(value(mix)).toMatchObject({ applied: true, after: { vehicleMixPercent: [70, 10, 10, 10] } });
    expect(await api.preview('setRuntime', { vehicleMixPercent: [70, 10, 10] })).toMatchObject({ ok: false, errors: [{ message: expect.stringContaining('4 项') }] });
    expect(await api.preview('setRuntime', { vehicleMixPercent: [70, 10, 10, 20] })).toMatchObject({ ok: false, errors: [{ message: 'vehicleMixPercent 的和要等于 100' }] });
    expect(await api.preview('setRuntime', { vehicleMixPercent: [70.5, 10, 10, 10] })).toMatchObject({ ok: false, errors: [{ path: 'vehicleMixPercent[0]' }] });
    expect(await api.apply('setRuntime', { fastForwardSeconds: 13 })).toMatchObject({ ok: false, errors: [{ message: '已经在快进' }] });
    expect(await api.apply('setRuntime', { bikeMultiplier: 1 })).toMatchObject({ ok: false, errors: [{ message: expect.stringContaining('自行车出行已关闭') }] });
    expect(await api.apply('setRuntime', { speed: '3' })).toMatchObject({ ok: false, errors: [{ path: 'speed' }] });
  });
});
