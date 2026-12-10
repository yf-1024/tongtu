import { configDefaults, defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { availableParallelism } from 'node:os';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

// 跨源隔离头：以后模拟 Worker 要用 SharedArrayBuffer
const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

// 性能测试（计时断言）和其他测试同时运行会抢 CPU、计时不准，所以日常测试不跑，
// 由 `vitest run --mode perf`（npm run test:perf）单独、逐个文件串行运行。
// `--mode accept`（npm run test:accept）与日常测试是同一批文件，测试里按 src/core/testing/tier.ts 多跑验收档
const PERF_TESTS = 'src/**/*perf.test.ts';

// 只忽略本项目自己的 .claude 目录：执行者在 .claude/worktrees/ 里改代码时，正在试玩的页面不跟着整页刷新。
// 不能写成 **/.claude/**：在 worktree 里启动的开发服务器，路径本身含 .claude，会把自己的源码也忽略掉
const OWN_CLAUDE_DIR = decodeURIComponent(new URL('./.claude/', import.meta.url).pathname);

// 界面角落显示的版本信息，编译时注入。哈希：Cloudflare 自动构建提供 WORKERS_CI_COMMIT_SHA；
// 其他环境用 git；都拿不到（没有 .git 的源码包）时写 'dev'，是这里唯一的兜底。时间是北京时间
function buildInfo() {
  const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };
  let commit = process.env.WORKERS_CI_COMMIT_SHA?.slice(0, 7) ?? '';
  if (!commit) {
    try {
      commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      commit = 'dev';
    }
  }
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  const time = `${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
  return { version, commit, time };
}

// 开发服务器上 /__shot-receiver 返回 scripts/shot-receiver.mjs 写下的端口，tongtu.saveShot 用它找到接收器；没开接收器时 404
function shotReceiverPort(): Plugin {
  const portFile = new URL('./.shot-receiver.json', import.meta.url);
  return {
    name: 'tongtu-shot-receiver-port',
    configureServer(server) {
      server.middlewares.use('/__shot-receiver', (_req, res) => {
        if (!existsSync(portFile)) return void res.writeHead(404).end();
        res.setHeader('Content-Type', 'application/json');
        res.end(readFileSync(portFile, 'utf8'));
      });
    },
  };
}

const info = buildInfo();
const buildDefine = {
  __APP_VERSION__: JSON.stringify(info.version),
  __APP_COMMIT__: JSON.stringify(info.commit),
  __APP_BUILD_TIME__: JSON.stringify(info.time),
};

export default defineConfig(({ mode }) => {
  const perf = mode === 'perf';
  return {
    plugins: [react(), shotReceiverPort()],
    define: buildDefine,
    server: {
      port: 5173,
      strictPort: true,
      headers: isolationHeaders,
      watch: { ignored: [`${OWN_CLAUDE_DIR}**`] },
      // 试玩子代理用的服务器关掉热更新：worker 在试玩期间还会改代码，热更新会让页面整页重载、场景重置
      hmr: process.env.TONGTU_NO_HMR ? false : undefined,
    },
    preview: { headers: isolationHeaders },
    test: {
      environment: 'node',
      include: perf ? [PERF_TESTS] : ['src/**/*.test.ts', 'scripts/**/*.test.mjs'],
      exclude: perf ? configDefaults.exclude : [...configDefaults.exclude, PERF_TESTS],
      fileParallelism: !perf,
      // 日常、验收档只开逻辑核数一半的工作进程（MacBook Pro M4 上 5、i7-8700K 上 6）。默认的"核数 − 1"在 M4 上
      // 实测不比 5 个快（都约 18 s），CPU 时间却多约五分之一；机器上还有游戏、浏览器和别的 worker 时，进程多于核数
      // 只会让慢测试互相拖到超时。npm test 等命令另外在整台机器上排队，见 scripts/test-queue.mjs。
      // CI 机器（环境变量 CI）只跑测试，用满全部核数
      maxWorkers: perf ? undefined : process.env.CI ? availableParallelism() : Math.max(2, Math.ceil(availableParallelism() / 2)),
      // 日常、验收档的测试文件复用工作进程，不为每个文件重新加载模块：省掉每个文件约 0.3～1.3 s 的启动，
      // 已加载的代码也不用每个文件重新预热，日常检查快约三分之一。测试没有 vi.mock、全局替身，源码的模块级状态
      // 只有按对象作键的缓存，文件之间不互相影响（打乱文件顺序跑过）。性能测试仍然每个文件单独加载，计时不受前面的文件影响
      isolate: perf,
      // 性能测试计时前调用 gc()，见 src/sim/graph/perf.test.ts
      execArgv: perf ? ['--expose-gc'] : [],
      // 模糊测试、确定性测试一条要跑几秒；机器同时在跑别的重任务时，默认的 5 s 会误报超时。
      // 验收档"全部场景各跑一遍"的用例含示例城市、双层道路、样例立交（tier.ts 的 HEAVY_SCENARIOS），并行负载下一条约 40～45 s
      testTimeout: mode === 'accept' ? 120_000 : 30_000,
    },
  };
});
