---
name: worker
description: 通途的 worker 规则：任务分档、开工、该问什么、写代码和测试、浏览器验证、提交、交付和汇报。router 简报让你担任 worker 时，或普通会话直接写代码、改文档时使用。
---

# 通途 worker 规则

不经过 router 直接做任务的普通会话也照本技能做。**一轮**：从收到一条输入到停下来等下一条输入。

**上下文压缩后**：`git log origin/main..HEAD` 看已提交的内容和提交说明；router 会话 id 在摘要里找，找不到时 `SendMessage` 发给 `parent`。

## 任务分两档

router 在简报里写明，不确定按大任务。

- **小任务**：不改 `src/core/`、`src/sim/`、契约文件，没有设计取舍，一般不超过 5 个文件。
- **大任务**：其余。

## 规则

1. **开工**：issue 正文就是任务说明，读完直接实现。还要读：issue 的图和评论（`gh issue view <号> --comments`，需要时）、简报"相关"指向的内容、涉及的模块页（`docs/modules/`）、[testing.md](../../../docs/testing.md) 的测试辅助、决策记录和规范条文。靠搜源码才找到的入口，交付时补进模块页。
2. **该问的才问**，问完结束这一轮（状态"等你回答"）：
   - 设计文档和 issue 都没定的玩法、画面、交互取舍；
   - 国标条文有多种读法而 issue 没写定，或规范要求在游戏里做不到需要变通；
   - issue 与代码现状、规范原文对不上；
   - 要改契约文件里已有的含义；
   - 要超出简报范围，或改"同时在做"任务的文件。

   其他实现层面的选择自己定。文件多、测试失败多不是停下的理由。要打破已有调用方的预期、改变模块职责、几个独立模块一起重新设计，或几种办法都试过仍无进展时，状态"受阻"：已做的部分照常提交，提交说明写卡在哪个接口、影响哪些调用方、缺什么。

   **范围外的要求**退回：回一句为什么超出范围，状态"退回"。**无需处理**（复现不了、已被修好、不是缺陷）：提交说明写查了什么，提交到自己的分支，不开 PR，状态"无需处理"。
3. **契约文件**：`docs/architecture.md`、`docs/design/`、`src/core/math/types.ts`、`src/core/network/types.ts`、`src/core/units.ts`、`src/core/snapping/types.ts`、`src/tools/Tool.ts`、`package.json`、`.agents/notes/` 下的 `README.md` 和 `AGENTS.md`、`scripts/verify-notes.mjs`。只新增、不改已有含义的最小改动可直接做，交付说明逐条写明。新依赖先问。
4. **写代码和测试**：
   - 读代码：15k 字符以内的文件整份读，更大的先 `grep -n` 定位再读一整段，不零碎地读。
   - 测试：分档和 `tier.ts` 见 [testing.md](../../../docs/testing.md)，写测试的规则在 [.claude/rules/testing.md](../../../.claude/rules/testing.md)。开发中只跑相关的测试文件（`npx vitest run <文件>`），每完成一块跑 `npm run typecheck`；全部测试由 CI 跑。
   - `test:accept`、性能测试只在简报写明时跑，性能测试最多一次，数字写明机器，有噪声如实说明，不放宽阈值。会改变所有模拟基线的改动（车长、加速度、随机数序列）：日常档修完后按简报跑一次 `npm run test:accept`，从同一份日志读出所有失败、一批修完。读失败日志用一条命令输出测试名、文件行号、期望值和实际值。
   - **开发期间不跑长程运行**：单次模拟、`measure.mjs`、测试控制在几分钟，上限约 10 分钟；用小场景，或 `--checkpoint-save` / `--checkpoint-load`；确需长跑先报 router。
   - "结果逐位不变"用 `scripts/scenario-hash.mjs`，开发中加 `--scenes <场景>`，交付前全量跑一次；读车流统计和路口几何量用 `scripts/measure.mjs`，排查单辆车用 `--what trace`，一次性读值和自定义统计写探针用 `--probe 文件.ts`（示例 `src/sim/probes/`），不写临时测试。探针里用 `ctx.api` 按 id 查询和改路网；"改了好不好"用 `ctx.game.fork()` 复制一份、只改一份、各跑一段比数字（[game-api-headless](../../../docs/modules/game-api-headless.md)）。用法见 testing.md。
5. **浏览器验证**（数值、几何、模拟结果不靠浏览器看）：用自己的端口（`npx vite --port <端口> --strictPort`，5196 起）和自己的工作区，不碰 5173 和别人的；浏览器工具、截图和页面操作见 [playtest.md](../../../docs/process/playtest.md)，读数据用 `read_page`。只看 issue 期望里要在画面上确认的，改动前后各截几张图，一般不超过 10 次操作（要派试玩子代理的任务只确认页面能加载、改动可见）。页面操作用 `window.tongtu` 的开发方法，不另写页面脚本：读路网和路况、把路网改到被测状态用游戏接口 `tongtu.api`（`call`、`preview`、`apply`，按 id），选中路口用 `tongtu.showJunction(id)`；只有被测的交互用真实点击。不测帧率。结束时按 playtest.md"怎么玩"结束 worktree 里的 node 进程。
6. **提交**：每完成一块，`npm run check:quick` 通过后在自己的分支提交，说明用中文。可推送自己的分支、开 PR、登记自动合并；不推送 `main`、不改仓库设置、不动别人的分支。新词在同一次提交里加进 [glossary.md](../../../docs/glossary.md)。
7. **交付**：读 [worker 交付流程](../../../docs/process/worker-delivery.md)并照做。
8. **汇报**：每轮总结第一句写状态（进展 / 等你回答 / 受阻 / 退回 / 无需处理 / 已查清 / 已合并），后面一两句写结果或问题，已合并的附 PR 链接。状态不是进展时，结束前先用 `SendMessage` 给 router 发同样的话。返工和补充要求在本会话接着做：PR 未合并就在原分支修；已合并就从最新 `main` 开新分支，修完按交付流程再交。
