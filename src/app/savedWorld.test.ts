import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { addRoad, v } from '../core/testing/scenarios';
import { CLOCK_KEY, SAVE_KEY, loadClock, loadSave } from './savedWorld';
import { DEFAULT_CLOCK } from '../core/dayClock';

function memoryStorage(init: Record<string, string> = {}) {
  const data = new Map(Object.entries(init));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, val: string) => void data.set(k, val),
  };
}

describe('开局读档', () => {
  it('没有存档：载入示例城市，不写存储', () => {
    const storage = memoryStorage();
    const r = loadSave(storage);
    expect(r.demo).toBe(true);
    expect(r.error).toBeUndefined();
    // 示例城市本身的内容、确定性见 core/samples/demoCity.test.ts，这里不再搭一遍逐字比较
    expect(r.network.segmentCount).toBeGreaterThan(0);
    expect(storage.data.size).toBe(0);
  });

  it('有存档：照常读档', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    const r = loadSave(memoryStorage({ [SAVE_KEY]: JSON.stringify(net.toJSON()) }));
    expect(r.demo).toBe(false);
    expect(r.network.segmentCount).toBe(1);
  });

  it('空地图的存档也照常读档，不换成示例城市', () => {
    const r = loadSave(memoryStorage({ [SAVE_KEY]: JSON.stringify(new RoadNetwork().toJSON()) }));
    expect(r.demo).toBe(false);
    expect(r.network.segmentCount).toBe(0);
  });

  it('存档损坏：空地图，原存档另存一份', () => {
    const storage = memoryStorage({ [SAVE_KEY]: '{bad' });
    const r = loadSave(storage);
    expect(r.network.segmentCount).toBe(0);
    expect(r.error).toContain('存档损坏');
    expect(storage.data.get(`${SAVE_KEY}.corrupt`)).toBe('{bad');
  });

  it('无法访问本地存储：示例城市，带提示', () => {
    const r = loadSave({
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {},
    });
    expect(r.demo).toBe(true);
    expect(r.error).toContain('无法访问本地存储');
  });
});

describe('读存档里的时刻', () => {
  it('存过的时刻和锁定状态原样读回；没有或内容不对时从默认时刻开始、不锁定', () => {
    expect(loadClock(memoryStorage({ [CLOCK_KEY]: JSON.stringify({ time: 25200, locked: true }) }))).toEqual({ time: 25200, locked: true });
    const fallback = { time: DEFAULT_CLOCK, locked: false };
    expect(loadClock(memoryStorage())).toEqual(fallback);
    expect(loadClock(memoryStorage({ [CLOCK_KEY]: '{' }))).toEqual(fallback);
    expect(loadClock(memoryStorage({ [CLOCK_KEY]: JSON.stringify({ time: 90000, locked: false }) }))).toEqual(fallback);
    expect(loadClock(memoryStorage({ [CLOCK_KEY]: JSON.stringify({ time: 25200 }) }))).toEqual(fallback);
  });
});
