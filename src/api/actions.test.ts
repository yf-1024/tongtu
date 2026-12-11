import { describe, expect, it } from 'vitest';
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
  let settings: RuntimeSettings = { demandPerMinute: 60, speed: 1, walkMultiplier: 2, bikeMultiplier: null, time: 0 };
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
        fastForward: async (s) => {
          if (s === 13) throw new Error('已经在快进');
          settings = { ...settings, time: (settings.time ?? 0) + s };
          return settings.time!;
        },
      },
    }),
  );
  return { api, network };
}

const value = (r: { ok: boolean }) => (r as unknown as { value: ActionResult }).value;
const centerId = (network: ReturnType<typeof setup>['network']) => network.nodeIds().find((id) => network.getNode(id)!.segments.length === 4)!;
const snapshot = (network: ReturnType<typeof setup>['network']) => JSON.stringify([network.nodeIds().map((i) => network.getNode(i)), network.segmentIds().map((i) => network.getSegment(i))]);

describe('操作目录', () => {
  it('目录列出 11 项操作，带 JSON Schema', () => {
    const { api } = setup();
    const names = api.catalog().actions.map((a) => a.name);
    expect(names).toEqual([
      'addRoad',
      'removeRoad',
      'setSegmentTraffic',
      'changeSection',
      'setJunctionControl',
      'setApproachSign',
      'setTurnBan',
      'resetLaneLinks',
      'greenWave',
      'removeGreenWave',
      'setRuntime',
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
    expect(await api.apply('setRuntime', { fastForwardSeconds: 13 })).toMatchObject({ ok: false, errors: [{ message: '已经在快进' }] });
    expect(await api.apply('setRuntime', { bikeMultiplier: 1 })).toMatchObject({ ok: false, errors: [{ message: expect.stringContaining('自行车出行已关闭') }] });
    expect(await api.apply('setRuntime', { speed: '3' })).toMatchObject({ ok: false, errors: [{ path: 'speed' }] });
  });
});
