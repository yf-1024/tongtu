import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../core/geometry/GeometryCache';
import { buildScenario } from '../core/testing/scenarios';
import { createGameApi } from './GameApi';

function cross() {
  const network = buildScenario('cross');
  const geometry = new GeometryCache(network);
  return { api: createGameApi(() => ({ network, geometry })), network };
}

describe('游戏接口：结构查询', () => {
  it('find 找到中心路口，junction 读出各臂和信号配时', async () => {
    const { api } = cross();
    const found = await api.call('find', { kind: 'node', degree: 4 });
    expect(found).toMatchObject({ ok: true, value: { total: 1 } });
    const id = (found as { value: { items: { id: number }[] } }).value.items[0]!.id;
    const r = await api.call('junction', { id });
    expect(r.ok).toBe(true);
    const j = (r as { value: { arms: { inLanes: number; bearing: number }[]; control: { kind: string }; signal?: { cycle: number; phases: unknown[] } } }).value;
    expect(j.arms).toHaveLength(4);
    expect(j.arms.map((a) => a.bearing).sort((a, b) => a - b)).toEqual([0, 90, 180, 270]);
    expect(j.control.kind).toBe('signal');
    expect(j.signal!.phases.length).toBeGreaterThanOrEqual(2);
    expect(j.signal!.cycle).toBeGreaterThan(0);
  });

  it('segment 读出结构', async () => {
    const { api, network } = cross();
    const id = network.segmentIds()[0]!;
    const r = await api.call('segment', { id });
    expect(r).toMatchObject({ ok: true, value: { id, lanes: { forward: expect.any(Number) } } });
  });

  it('错误参数返回带路径的错误，不抛错', async () => {
    const { api } = cross();
    expect(await api.call('junction', { id: 999 })).toMatchObject({ ok: false, errors: [{ path: 'id', message: '节点 999 不存在' }] });
    // 度数为 1 的端点节点不是平面路口
    const end = (await api.call('find', { kind: 'node', degree: 1 })) as { value: { items: { id: number }[] } };
    expect(await api.call('junction', { id: end.value.items[0]!.id })).toMatchObject({ ok: false, errors: [{ path: 'id' }] });
    expect(await api.call('find', { kind: 'road' })).toMatchObject({ ok: false, errors: [{ path: 'kind' }] });
    expect(await api.call('nope')).toMatchObject({ ok: false, errors: [{ path: '' }] });
  });

  it('catalog 列出每项的 JSON Schema', async () => {
    const { api } = cross();
    expect(api.catalog().queries.map((q) => q.name)).toEqual(['find', 'junction', 'segment', 'overview', 'junctions', 'lanes', 'vehicle', 'vehicles', 'blocks', 'parcels', 'parcelStats', 'parcelDoors', 'parcelMassing', 'doors', 'catalog']);
    expect(await api.call('catalog')).toMatchObject({ ok: true, value: { actions: expect.arrayContaining([expect.objectContaining({ name: 'addRoad' })]) } });
  });
});
