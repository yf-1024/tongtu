import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { addRoad, v } from '../core/testing/scenarios';
import { type SnapshotJSON, parseSnapshot, snapshotJSON } from './snapshot';
import { STORAGE_FULL_TEXT, addSnapshot, listSnapshots, readSnapshot, removeSnapshot } from './snapshotStore';

function sample(name = '测试'): SnapshotJSON {
  const net = new RoadNetwork();
  addRoad(net, v(0, 0), v(100, 0));
  addRoad(net, v(100, 0), v(100, 100));
  return snapshotJSON({
    name,
    savedAt: '2026-11-16T06:00:00.000Z',
    network: net,
    traffic: { demandPerMinute: 120, vehicleMixPercent: [70, 15, 10, 5], walkMultiplier: 1.5, bikeMultiplier: 0.5 },
    camera: { x: 10, y: -20, distance: 300, yaw: 0.5, pitch: 1 },
  });
}

function memoryStorage(limit = Infinity) {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, val: string) => {
      const used = [...data].reduce((n, [key, x]) => n + (key === k ? 0 : x.length), 0);
      if (used + val.length > limit) throw new Error('QuotaExceededError');
      data.set(k, val);
    },
    removeItem: (k: string) => void data.delete(k),
  };
}

const withData = (patch: (d: Record<string, unknown>) => void): string => {
  const d = JSON.parse(JSON.stringify(sample())) as Record<string, unknown>;
  patch(d);
  return JSON.stringify(d);
};

describe('快照格式', () => {
  it('往返：路网 toJSON 逐字相同，交通设置和镜头相同', () => {
    const data = sample();
    const r = parseSnapshot(JSON.stringify(data));
    if (!r.ok) throw new Error(r.error);
    expect(JSON.stringify(snapshotJSON(r.snapshot))).toBe(JSON.stringify(data));
  });

  it('改名前导出的旧格式名（sky3-snapshot）照常读入', () => {
    const r = parseSnapshot(withData((d) => (d['format'] = 'sky3-snapshot')));
    expect(r.ok).toBe(true);
  });

  it('没有交通设置和镜头也能读', () => {
    const r = parseSnapshot(withData((d) => {
      delete d['traffic'];
      delete d['camera'];
    }));
    expect(r.ok && r.snapshot.traffic === undefined && r.snapshot.camera === undefined).toBe(true);
  });

  it.each<[string, string, string]>([
    ['坏 JSON', '{bad', '不是有效的 JSON'],
    ['不是快照', JSON.stringify({ version: 1 }), '不是通途快照'],
    ['版本不对', withData((d) => (d['version'] = 99)), '不支持的快照版本 99'],
    ['路网结构错', withData((d) => (d['network'] = { version: 1 })), '路网存档格式错误'],
    ['交通组成和不为 100', withData((d) => (d['traffic'] = { demandPerMinute: 60, vehicleMixPercent: [50, 10, 10, 5] })), '交通组成'],
    ['出行率为负', withData((d) => (d['traffic'] = { demandPerMinute: -1, vehicleMixPercent: [70, 15, 10, 5] })), '出行率'],
    ['步行倍数超出 5', withData((d) => (d['traffic'] = { demandPerMinute: 60, vehicleMixPercent: [70, 15, 10, 5], walkMultiplier: 9 })), '步行倍数'],
    ['自行车倍数为负', withData((d) => (d['traffic'] = { demandPerMinute: 60, vehicleMixPercent: [70, 15, 10, 5], bikeMultiplier: -1 })), '自行车倍数'],
    ['镜头缺字段', withData((d) => (d['camera'] = { x: 1 })), '镜头'],
  ])('%s：返回中文错误', (_, text, msg) => {
    const r = parseSnapshot(text);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain(msg);
  });
});

describe('本地快照存储', () => {
  it('存、列、读、删', () => {
    const storage = memoryStorage();
    addSnapshot(storage, sample('一'));
    const list = addSnapshot(storage, sample('二'));
    expect(list.map((e) => [e.name, e.segments])).toEqual([['二', 2], ['一', 2]]);
    expect(listSnapshots(storage)).toEqual(list);
    const r = readSnapshot(storage, list[1]!.id);
    expect(r.ok && r.snapshot.name).toBe('一');
    expect(removeSnapshot(storage, list[0]!.id).map((e) => e.name)).toEqual(['一']);
    expect(storage.data.size).toBe(2);
  });

  it('存满：报中文错误，已有快照和索引不变', () => {
    const one = JSON.stringify(sample()).length;
    const storage = memoryStorage(one * 1.5);
    addSnapshot(storage, sample('一'));
    const before = new Map(storage.data);
    expect(() => addSnapshot(storage, sample('二'))).toThrow(STORAGE_FULL_TEXT);
    expect(storage.data).toEqual(before);
  });
});

describe('本地快照存储：索引损坏', () => {
  it('索引损坏后再存，不覆盖残留的快照内容', () => {
    const storage = memoryStorage();
    const [first] = addSnapshot(storage, sample('一'));
    storage.setItem('tongtu.snapshots', '{bad');
    const [second] = addSnapshot(storage, sample('二'));
    expect(second!.id).not.toBe(first!.id);
    const r = readSnapshot(storage, first!.id);
    expect(r.ok && r.snapshot.name).toBe('一');
  });
});
