// 改名前（项目名 sky3）的本地存储键以 `sky3.` 开头，改名后以 `tongtu.` 开头。
// 启动时把旧键的值搬到新键，保证玩家的存档、快照和设置不丢。

const OLD_PREFIX = 'sky3.';
const NEW_PREFIX = 'tongtu.';

export type MigratableStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

/**
 * 新键不存在、旧键存在时，把值写到新键并删除旧键；新键已存在时保留新键的值，只删旧键。
 * 无法访问存储或写入失败（存储已满）时保留旧键，下次启动再试。返回搬动的键数。
 */
export function migrateLegacyKeys(storage: MigratableStorage): number {
  let moved = 0;
  try {
    const oldKeys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k !== null && k.startsWith(OLD_PREFIX)) oldKeys.push(k);
    }
    for (const oldKey of oldKeys) {
      const newKey = NEW_PREFIX + oldKey.slice(OLD_PREFIX.length);
      const value = storage.getItem(oldKey);
      if (value === null) continue;
      if (storage.getItem(newKey) === null) {
        storage.setItem(newKey, value);
        moved++;
      }
      storage.removeItem(oldKey);
    }
  } catch {
    /* 本地存储不可用或已满：保留旧键 */
  }
  return moved;
}
