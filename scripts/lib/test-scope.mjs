/** 改了这些文件，影响面无法从 import 关系判断，测试改跑完整日常档（测试队列脚本决定 CI 完整档怎么跑 vitest） */
export const CONFIG_FILE = /^(package\.json|package-lock\.json|vite\.config\.ts|tsconfig[^/]*\.json|scripts\/test-queue[^/]*\.mjs|scripts\/lib\/queue-lock\.mjs)$/;

/**
 * 判断改动文件是否让测试范围退回完整日常档：
 * 配置文件，以及 src/ 下的非 .ts/.tsx 文件（json 快照、fixtures 等数据，测试可能用 fs 读取，vitest related 看不到）。
 */
export function needsDailyTests(file) {
  if (CONFIG_FILE.test(file)) return true;
  return file.startsWith('src/') && !/\.tsx?$/.test(file);
}

/** 受 vitest related 影响的源码：src/ 下的 .ts/.tsx 文件 */
export function isSourceCode(file) {
  return file.startsWith('src/') && /\.tsx?$/.test(file);
}
