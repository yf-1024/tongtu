import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { buildGrid, buildScenario } from '../core/testing/scenarios';
import { nodeAt, straightRoad } from '../sim/engine/testing';
import { v } from '../core/testing/scenarios';
import { createHeadlessGame } from './headless';

// Node 无界面游戏：同一个脚本两次逐位相同；复制出来的两份互相独立；复制不改变结果。

const make = () => createHeadlessGame({ network: buildScenario('corridor'), config: { demandPerMinute: 300 } });

describe('无界面游戏', () => {
  it('同样的脚本跑两遍，状态逐位相同', () => {
    const a = make();
    const b = make();
    a.run(40);
    b.run(40);
    expect(a.stateHash()).toBe(b.stateHash());
  });

  it('不改任何东西复制一份，各自接着跑，结果与不复制的相同', () => {
    const whole = make();
    whole.run(60);
    const a = make();
    a.run(30);
    const b = a.fork();
    expect(b.stateHash()).toBe(a.stateHash());
    a.run(30);
    b.run(30);
    expect(a.stateHash()).toBe(whole.stateHash());
    expect(b.stateHash()).toBe(whole.stateHash());
  });

  it('只在复制出来的一份里改信号：原来的不变，两份的路网和结果不同', async () => {
    const a = make();
    a.run(30);
    const b = a.fork();
    const before = JSON.stringify(a.network.toJSON());
    const r = await b.api.apply('greenWave', { ids: [4, 7], speedKmh: 30 });
    expect(r.ok).toBe(true);
    expect(JSON.stringify(a.network.toJSON())).toBe(before);
    expect(JSON.stringify(b.network.toJSON())).not.toBe(before);
    a.run(60);
    b.run(60);
    expect(a.stateHash()).not.toBe(b.stateHash());
    // 修改之后的运行数据查询仍然可用（车道表随车道图换新）
    const lanes = await b.api.call('lanes', { id: b.network.segmentIds()[0]! });
    expect(lanes).toMatchObject({ ok: true });
  });

  it('改路网之后的复制，与对应的原件逐位相同', async () => {
    const a = make();
    a.run(20);
    const r = await a.api.apply('setJunctionControl', { id: 4, kind: 'unsignalized' });
    expect(r.ok).toBe(true);
    a.run(10);
    const b = a.fork();
    expect(b.stateHash()).toBe(a.stateHash());
    a.run(20);
    b.run(20);
    expect(b.stateHash()).toBe(a.stateHash());
  });

  it('交通组成：setRuntime 设置后能读回，模拟收到新比例', async () => {
    const a = make();
    const r = await a.api.apply('setRuntime', { vehicleMixPercent: [50, 20, 20, 10] });
    expect(r).toMatchObject({ ok: true, value: { after: { vehicleMixPercent: [50, 20, 20, 10] } } });
    a.run(60);
    const v = (await a.api.call('vehicles', { limit: 500 })) as { ok: true; value: { items: { type: number | string }[] } };
    const types = new Set(v.value.items.map((x) => x.type));
    expect(types.size).toBeGreaterThan(1);
  });

  it('blocks 查询读街坊缓存：拆掉中间一段路两个街坊合成一个，撤销后恢复', async () => {
    const network = new RoadNetwork();
    buildGrid(network, 3, 100);
    const game = createHeadlessGame({ network });
    const count = async () => ((await game.api.call('blocks')) as { value: { count: number } }).value.count;
    expect(await count()).toBe(4);
    const found = (await game.api.call('find', { kind: 'segment', near: { x: 0, y: 50, radius: 5 } })) as { value: { items: { id: number }[] } };
    expect((await game.api.apply('removeRoad', { id: found.value.items[0]!.id })).ok).toBe(true);
    expect(await count()).toBe(3);
    // 拆路的撤销记录里带上了补的切分线：合并后的街坊仍是两块地
    const parcels = async () => ((await game.api.call('parcels')) as { value: { count: number; splitLines: unknown[] } }).value;
    expect(await parcels()).toMatchObject({ count: 4, splitLines: [{ id: 1 }] });
    game.api.undo();
    expect(await count()).toBe(4);
    expect(await parcels()).toMatchObject({ count: 4, splitLines: [] });
  });

  it('门的测试操作：放门、从门出发和到门的出行都完成，参数对不上时返回原因', async () => {
    const { net } = straightRoad(600, 'collector-4');
    const game = createHeadlessGame({ network: net, config: { demandPerMinute: 0, autoSignals: false } });
    const segment = net.segmentIds()[0]!;
    const west = nodeAt(net, v(0, 0));
    const east = nodeAt(net, v(600, 0));
    const added = await game.api.apply('addDoor', { segment, direction: 'forward', distance: 300 });
    expect(added).toMatchObject({ ok: true, value: { kind: 'door', applied: true, id: 1 } });
    expect(await game.api.apply('addDoorTrips', { from: { door: 1 }, to: { node: east }, count: 4 })).toMatchObject({ ok: true, value: { doors: [{ queued: 4 }] } });
    expect(await game.api.apply('addDoorTrips', { from: { node: west }, to: { door: 1 }, count: 3 })).toMatchObject({ ok: true });
    game.run(120);
    expect(await game.api.call('doors')).toMatchObject({ ok: true, value: { doors: [{ id: 1, segment, direction: 'forward', placed: true, queued: 0, departed: 4, arrived: 3 }] } });

    const err = async (name: string, args: unknown) => ((await game.api.apply(name, args)) as { readonly errors: readonly { message: string }[] }).errors[0]!.message;
    expect(await err('addDoor', { segment, direction: 'forward', distance: 900 })).toContain('超出路段长度');
    expect(await err('addDoorTrips', { from: { node: west }, to: { node: east } })).toContain('至少一端是门');
    expect(await err('addDoorTrips', { from: { node: west, door: 1 }, to: { door: 1 } })).toContain('给且只给一个');
    expect(await err('removeDoor', { door: 9 })).toContain('不存在');
  });

  it('地块的门接进模拟：标记地块后车行门出现在 doors 查询里，能放车；拖门后同一个门挪到新位置', async () => {
    const network = new RoadNetwork();
    buildGrid(network, 2, 200, 'collector-4', 60);
    const game = createHeadlessGame({ network, config: { demandPerMinute: 0, autoSignals: false } });
    expect((await game.api.apply('zoneParcels', { points: [{ x: 0, y: 0 }], use: 'residential' })).ok).toBe(true);
    const marker = network.parcelData.markers()[0]!.id;
    const list = (await game.api.call('parcelDoors')) as { value: { parcels: { doors: { kind: string; segment: number }[] }[] } };
    const doors = list.value.parcels[0]!.doors;
    const index = doors.findIndex((d) => d.kind === 'vehicle');
    const read = async () => ((await game.api.call('doors')) as { value: { doors: { id: number; key: string; segment: number; placed: boolean; departed: number }[] } }).value.doors;
    expect(await read()).toMatchObject([{ id: 1, key: `${marker}:vehicle`, segment: doors[index]!.segment, placed: true }]);

    const gateway = network.nodeIds().find((id) => network.getNode(id)!.segments.length === 1)!;
    expect((await game.api.apply('addDoorTrips', { from: { door: 1 }, to: { node: gateway }, count: 2 })).ok).toBe(true);
    game.run(30);
    expect((await read())[0]!.departed).toBe(2);

    // 拖到对面的路上
    const moved = await game.api.apply('moveParcelDoor', { marker, door: index, x: 0, y: -95 });
    expect(moved.ok).toBe(true);
    const after = (await read())[0]!;
    expect(after.id).toBe(1);
    expect(after.segment).not.toBe(doors[index]!.segment);
  });
  it('体块建筑：刷用地后 parcelMassing 排出楼，容积率不超；改排法后排法变化并可撤销', async () => {
    const network = new RoadNetwork();
    buildGrid(network, 2, 200, 'collector-4', 60);
    const game = createHeadlessGame({ network, config: { demandPerMinute: 0, autoSignals: false } });
    await game.api.apply('zoneParcels', { points: [{ x: 0, y: 0 }], use: 'residential', intensity: 'low' });
    const marker = network.parcelData.markers()[0]!.id;
    type Row = { layout: string; far: number; targetFloorArea: number; floorArea: number; buildings: unknown[] };
    const read = async () => ((await game.api.call('parcelMassing')) as { value: { parcels: Row[] } }).value.parcels[0]!;
    const before = await read();
    expect(before.layout).toBe('rows');
    expect(before.buildings.length).toBeGreaterThan(0);
    expect(before.floorArea).toBeLessThanOrEqual(before.targetFloorArea * 1.08);
    expect((await game.api.apply('setParcelLayout', { id: marker, layout: 'points' })).ok).toBe(true);
    expect((await read()).layout).toBe('points');
    game.api.undo();
    expect((await read()).layout).toBe('rows');
  });
});
