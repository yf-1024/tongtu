# CI（GitHub Actions）

配置在 `.github/workflows/ci.yml`，运行环境 `ubuntu-24.04-arm`（4 个物理核、16 GB，公开仓库免费），Node 24，开启 npm 缓存。所有改动经 PR 进 `main`，交付和合并的步骤见[worker 交付流程](worker-delivery.md)和 [router 技能](../../.agents/skills/router/SKILL.md)的"合并之后"一节。

## check

只在 PR（打开、推送、重新打开）上运行，合并进 `main` 后不再跑，由下面几个作业组成：

| 作业 | 内容 |
|---|---|
| `changes` | PR 上用 [scripts/ci-changes.mjs](../../scripts/ci-changes.mjs) 算出两个值：是否只改了文档范围内的文件（[scripts/lib/docs-files.mjs](../../scripts/lib/docs-files.mjs)）；测试范围 `daily`（改了配置文件或 `src/` 下的数据文件，见 [scripts/lib/test-scope.mjs](../../scripts/lib/test-scope.mjs)）、`related`（改了 `src/` 下的 `.ts/.tsx` 文件）、`none`（其余，例如只改文档、`.gitignore`、issue 模板；两路测试作业都不启动） |
| `typecheck-build-docs` | `npm run typecheck`、`npx vite build` 和 `npm run duplication`（只改文档的 PR 都跳过）加 `npm run check:docs` |
| `test daily (1/3)`～`test daily (3/3)` | 测试范围是 `daily` 时运行：`npm test -- --shard=<n>/3`，三路并行。`--shard` 经 [scripts/test-queue.mjs](../../scripts/test-queue.mjs) 原样传给 vitest |
| `test (related 1/3)`～`test (related 3/3)` | 测试范围是 `related` 时运行：对相对 PR 基准提交改动的 `src/**/*.ts(x)` 文件跑 `vitest related --run --shard=<n>/3`，三路并行；没有受影响的测试时算通过 |
| `check` | 汇总，分支保护只认它。`changes`、`typecheck-build-docs` 必须成功；测试范围对应的那一路必须成功，另一路必须是跳过。分路方式改动时不用改保护规则 |

测试在不同时机的范围：

| 时机 | 跑什么 |
|---|---|
| worker 本机 | 类型检查和重复代码检查（`check:quick`） |
| PR | 受本次改动影响的日常档测试；改了配置文件或 `src/` 下的数据文件时跑完整日常档；没改 `src/` 代码也没改配置时不跑测试 |
| 每晚 | `check`（类型检查、重复代码检查、文档检查）加日常档加验收档（`nightly` 作业） |
| 性能测试 | 不在 CI，也不在 `npm test` 里；项目负责人觉得卡或任务是性能优化时，router 在本机跑 |

`vitest related` 靠 import 关系找受影响的测试，所以 PR 上测不到两类问题：两个各自通过的 PR 合在一起出错，由每晚的 `nightly` 或后续 PR 的测试发现；不经 import 的依赖（测试用 `fs` 读的数据文件、配置），由上表的"退回完整日常档"覆盖。

PR 上的检查跑在合并前的 `main` 上。

## nightly

`nightly` 作业：每晚 18:00 UTC（北京时间 02:00）定时触发，或手动触发。跑 `npm run check` 和 `npm run test:accept`（日常档加验收档），不跑性能测试。设 `NODE_OPTIONS=--max-old-space-size=4096`。约 20 分钟。

定时触发时先由 `nightly-gate` 作业判断：过去 25 小时 `origin/main` 没有新提交就跳过整个 `nightly`。手动触发一律运行。

手动触发：Actions 页面选 CI，或 `gh workflow run ci.yml --ref <分支>`；`gh run watch` 看进度。手动触发只跑 `nightly`，不跑 `check`。

## 其他

- **重复代码检查** `npm run duplication`（jscpd，配置 [.jscpd.json](../../.jscpd.json)）：只查 `src/` 下的非测试文件，连续 6 行、60 个词法单元以上相同算一处重复；重复行占比超过 `threshold` 就失败。`npx jscpd` 列出每处重复的两个位置。失败时把新加的重复提成共用函数，不抬 `threshold`；占比降下来后把 `threshold` 调低，留约 5% 余量。
- 同一个 PR 的新提交取消正在跑的旧运行。
- `scripts/test-queue.mjs` 的锁在 CI 上照常工作（每个作业独占一台机器，不会排队）。
- 失败只发邮件：router 每次开工先看 `main` 上最近几次每晚 `nightly` 的结果。
- 个人配置放 `.claude/settings.local.json`（不提交）；`.claude/settings.json` 只放项目共用的部分。

线上试玩站点不归 CI 管，由 Cloudflare Workers 在 `main` 有新提交时自己构建发布，见[线上试玩部署](deploy.md)。
