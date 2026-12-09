/**
 * scripts/scenario-hash.mjs、scripts/measure.mjs 共用：用 Vite 把一份代码的 src/ 打包（保留模块划分），
 * 再在新的 Node 子进程里运行，几份代码的模块缓存互不干扰。
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * 这份代码用的 vite：从它的根目录往上找 node_modules（与 Node 解析模块的方式一致）。
 * 执行者的 worktree 在主目录的 .claude/worktrees/ 下，自己没有 node_modules，用的是主目录的。
 */
function viteEntryFor(root) {
  for (let d = root; ; d = dirname(d)) {
    const f = join(d, 'node_modules/vite/dist/node/index.js');
    if (existsSync(f)) return 'file:///' + f.replaceAll('\\', '/');
    if (dirname(d) === d) throw new Error(`${root} 及上级目录里找不到 vite`);
  }
}

/** 子进程入口里 import 这份代码 src/ 下文件用的绝对路径（JSON 字符串）。 */
export function srcPath(root, p) {
  return JSON.stringify(join(root, 'src', p).replaceAll('\\', '/'));
}

/**
 * 打包一份代码，返回子进程入口文件。source 是入口文件内容。
 * withDeps：把 node_modules 里的依赖（three 等）也打进去；临时目录里的产物解析不到仓库的 node_modules。
 */
async function bundle(root, dir, source, withDeps = false, alias = {}) {
  const { build } = await import(viteEntryFor(root));
  mkdirSync(dir, { recursive: true });
  const entry = join(dir, 'entry.ts');
  writeFileSync(entry, source);
  const outDir = join(dir, 'out');
  const result = await build({
    configFile: false,
    root,
    logLevel: 'silent',
    resolve: { alias },
    ...(withDeps ? { ssr: { noExternal: true } } : {}),
    build: {
      ssr: entry,
      outDir,
      emptyOutDir: true,
      minify: false,
      rollupOptions: { output: { format: 'es', preserveModules: true, preserveModulesRoot: root, entryFileNames: '[name].mjs' } },
    },
  });
  const chunk = [result].flat()[0].output.find((c) => c.type === 'chunk' && c.isEntry);
  return join(outDir, chunk.fileName);
}

/**
 * 每份代码打包一次（几份代码同时打包），返回 { files, cleanup }：files 按 roots 的顺序给出子进程入口文件，
 * 用完调 cleanup() 删除临时目录。entrySource(root) 给出入口文件内容。
 */
export async function bundleAll(roots, entrySource, tag, withDeps = false) {
  const work = mkdtempSync(join(tmpdir(), `tongtu-${tag}-`));
  const cleanup = () => rmSync(work, { recursive: true, force: true });
  try {
    const files = await Promise.all(roots.map((root, i) => bundle(root, join(work, String(i)), entrySource(root), withDeps)));
    return { files, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}

/**
 * 每份代码打包一次、运行一次，按 roots 的顺序返回子进程的标准输出。
 * alias(root) 给出这份代码打包时的路径别名（对象）。
 * entrySource(root) 给出入口文件内容；arg 原样作为子进程的第一个参数。
 */
export async function runEach(roots, entrySource, arg, tag, alias = () => ({})) {
  const work = mkdtempSync(join(tmpdir(), `tongtu-${tag}-`));
  try {
    const outputs = [];
    for (const [i, root] of roots.entries()) {
      const file = await bundle(root, join(work, String(i)), entrySource(root), false, alias(root));
      const r = spawnSync(process.execPath, [file, arg], { encoding: 'utf8', maxBuffer: 1 << 30 });
      if (r.status !== 0) throw new Error(`${root} 运行失败：${r.stderr}`);
      // 成功时的标准错误是提示和警告（如 measure 的检查点），照样转给用户
      if (r.stderr) process.stderr.write(r.stderr);
      outputs.push(r.stdout);
    }
    return outputs;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
