import { migrateLegacyKeys } from './storageMigration';

// 副作用模块：main.tsx 第一个导入它，保证在读存档和设置的模块求值之前完成迁移。
try {
  migrateLegacyKeys(localStorage);
} catch {
  /* 无法访问本地存储 */
}
