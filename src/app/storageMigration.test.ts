import { describe, expect, it } from 'vitest';
import { migrateLegacyKeys } from './storageMigration';

function fakeStorage(init: Record<string, string>) {
  const map = new Map(Object.entries(init));
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe('旧本地存储键迁移', () => {
  it('旧键的值搬到新键并删掉旧键，其他键不动', () => {
    const s = fakeStorage({
      'sky3.save': 'A',
      'sky3.snapshots': 'B',
      'sky3.snapshot.1': 'C',
      'sky3.scrollMode': 'mouse',
      other: 'X',
    });
    expect(migrateLegacyKeys(s)).toBe(4);
    expect(Object.fromEntries(s.map)).toEqual({
      'tongtu.save': 'A',
      'tongtu.snapshots': 'B',
      'tongtu.snapshot.1': 'C',
      'tongtu.scrollMode': 'mouse',
      other: 'X',
    });
  });

  it('新键已存在时保留新键的值，只删旧键', () => {
    const s = fakeStorage({ 'sky3.save': 'OLD', 'tongtu.save': 'NEW' });
    expect(migrateLegacyKeys(s)).toBe(0);
    expect(Object.fromEntries(s.map)).toEqual({ 'tongtu.save': 'NEW' });
  });

  it('写入失败时保留旧键', () => {
    const s = fakeStorage({ 'sky3.save': 'A' });
    s.setItem = () => {
      throw new Error('quota');
    };
    expect(migrateLegacyKeys(s)).toBe(0);
    expect(s.map.get('sky3.save')).toBe('A');
  });
});
