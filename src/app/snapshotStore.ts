import { type ParsedSnapshot, type SnapshotJSON, parseSnapshot } from './snapshot';

// 本地存储里的多份快照：索引一个键（列表只读它），每份内容一个键。传入存储对象，可以在 Node 里测试。

const INDEX_KEY = 'tongtu.snapshots';
const ENTRY_PREFIX = 'tongtu.snapshot.';

/** 快照列表的一行。 */
export interface SnapshotEntry {
  readonly id: number;
  readonly name: string;
  readonly savedAt: string;
  readonly segments: number;
}

export type SnapshotStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const STORAGE_FULL_TEXT = '本地存储已满，删掉几份快照或导出成文件后再存';

/** 读索引；索引不存在或损坏时为空列表（损坏的索引不影响自动存档，下次存快照时重写）。 */
export function listSnapshots(storage: SnapshotStorage): SnapshotEntry[] {
  const raw = storage.getItem(INDEX_KEY);
  if (raw === null) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter(
      (e): e is SnapshotEntry =>
        typeof e === 'object' &&
        e !== null &&
        Number.isInteger(e.id) &&
        typeof e.name === 'string' &&
        typeof e.savedAt === 'string' &&
        Number.isInteger(e.segments),
    );
  } catch {
    return [];
  }
}

/** 存一份快照，返回新的列表；存满时抛出带中文提示的错误，已有的快照和索引不变。 */
export function addSnapshot(storage: SnapshotStorage, data: SnapshotJSON): SnapshotEntry[] {
  const list = listSnapshots(storage);
  // 用时间作 id、避开已有的内容键：索引损坏时不覆盖残留的快照，两个标签页先后存也不会复用对方刚删掉的 id
  let id = Date.now();
  while (storage.getItem(ENTRY_PREFIX + id) !== null || list.some((e) => e.id === id)) id++;
  const entry: SnapshotEntry = { id, name: data.name, savedAt: data.savedAt, segments: data.network.segments.length };
  const next = [entry, ...list];
  try {
    storage.setItem(ENTRY_PREFIX + id, JSON.stringify(data));
    storage.setItem(INDEX_KEY, JSON.stringify(next));
  } catch {
    storage.removeItem(ENTRY_PREFIX + id);
    throw new Error(STORAGE_FULL_TEXT);
  }
  return next;
}

export function readSnapshot(storage: SnapshotStorage, id: number): ParsedSnapshot {
  const raw = storage.getItem(ENTRY_PREFIX + id);
  if (raw === null) return { ok: false, error: '这份快照的内容不在本地存储里了' };
  return parseSnapshot(raw);
}

/** 原样取出存着的文本（导出用）；没有时为 null。 */
export function snapshotText(storage: SnapshotStorage, id: number): string | null {
  return storage.getItem(ENTRY_PREFIX + id);
}

export function removeSnapshot(storage: SnapshotStorage, id: number): SnapshotEntry[] {
  const next = listSnapshots(storage).filter((e) => e.id !== id);
  storage.setItem(INDEX_KEY, JSON.stringify(next));
  storage.removeItem(ENTRY_PREFIX + id);
  return next;
}
