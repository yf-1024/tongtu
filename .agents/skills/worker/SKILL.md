---
name: worker
description: 通途的 worker 规则：任务分档、开工、写任务说明、该问什么、写代码和测试、浏览器验证、提交、交付和汇报。router 简报让你担任 worker 时，或普通会话直接写代码、改文档时使用。
---

# 通途 worker 规则

router 派任务，worker 会话各自完成；不经过 router 直接做小任务的普通会话也照本技能做。router 的规则见 [router 技能](../router/SKILL.md)。**一轮**：从收到一条输入到停下来等下一条输入。

**上下文压缩后**：`git log --oneline origin/main..HEAD` 看已提交的内容，大任务再读 `docs/tasks/<号>-*.md`；router 会话 id 在摘要里找，找不到时 `send_message` 发给 `parent`。

## 任务分两档

router 在简报里写明，不确定按大任务。

- **小任务**：不改 `src/core/`、`src/sim/`、契约文件，没有设计取舍，一般不超过 5 个文件。不写任务说明文件，不派试玩子代理；要做的和验收写在第一次提交的说明里，交付说明写在最后一次提交的说明里。
- **大任务**：其余。任务说明 `docs/tasks/<issue 号>-<短标题>.md` 由 worker 写，只在任务分支里存在，交付时删除。

返工和补充要求在原来的 worker 里接着做。

## 规则

1. **开工**：读 issue（`gh issue view <号> --comments`）、简报"相关"指向的内容、涉及的模块页（`docs/modules/`）、[testing.md](../../../docs/testing.md) 的测试辅助、决策记录和规范条文。靠搜源码才找到的入口，交付时补进模块页。
2. **大任务先写任务说明**并提交一次，然后直接实现，不等 router。内容：背景（两三句）；要做的（逐条，含项目负责人原话）；文件范围；同时在做的任务（照抄简报）；验收（测试、场景哈希、浏览器各看什么）；验收下面的"试玩要点"，按[试玩清单](../../../docs/process/playtest.md)的模板写，数值、几何、模拟结果、测试、文档、流程和哈希逐位不变的重构写"不需要"。
3. **该问的才问**，问完结束这一轮（状态"等你回答"）：
   - 设计文档没定的玩法、画面、交互取舍；
   - 国标条文有多种读法，或规范要求在游戏里做不到需要变通；
   - 要改契约文件里已有的含义；
   - 要超出简报范围，或改"同时在做"任务的文件。

   其他技术选择自己定。文件多、测试失败多不是停下的理由。要打破已有调用方的预期、改变模块职责、几个独立模块一起重新设计，或几种办法都试过仍无进展时，状态"受阻"：已做的部分照常提交，提交说明写卡在哪个接口、影响哪些调用方、缺什么。

   **范围外的要求**退回：回一句为什么超出范围，状态"退回"。**无需处理**（复现不了、已被修好、不是缺陷）：提交说明写查了什么，提交到自己的分支，不开 PR，状态"无需处理"。
4. **契约文件**：`docs/architecture.md`、`docs/design/`、`src/core/math/types.ts`、`src/core/network/types.ts`、`src/core/units.ts`、`src/core/snapping/types.ts`、`src/tools/Tool.ts`、`package.json`、`.agents/notes/` 下的 `README.md` 和 `AGENTS.md`、`scripts/verify-notes.mjs`。只新增、不改已有含义的最小改动可直接做，交付说明逐条写明。新依赖先问。
5. **写代码和测试**：
   - 读代码：15k 字符以内的文件整份读一次，更大的只读相关段落。扫多个文件的探索派 Explore 子代理。一次调用读多处（几个 `grep`、`sed -n` 用 `;` 拼进一条命令，或同一条消息并行发出）；同一文件的多处修改合并成一次；改完用 `git diff <文件>` 确认。
   - 测试：分档和 `tier.ts` 见 [testing.md](../../../docs/testing.md)，写测试的规则在 [.claude/rules/testing.md](../../../.claude/rules/testing.md)。开发中只跑相关的测试文件（`npx vitest run <文件>`），每完成一块跑 `npm run typecheck`；提交前跑 `npm run check:quick`；全部测试由 CI 跑。预计超过 30 s 的命令用 `run_in_background`。
   - `test:full`、性能测试只在简报写明时跑，性能测试最多一次，数字写明机器，有噪声如实说明，不放宽阈值。会改变所有模拟基线的改动（车长、加速度、随机数序列）：日常档修完后按简报跑一次 `npm run test:full`，从同一份日志读出所有失败、一批修完。读失败日志用一条命令输出测试名、文件行号、期望值和实际值。
   - **开发期间不跑长程运行**：单次模拟、`measure.mjs`、测试控制在几分钟，上限约 10 分钟；用小场景，或 `--checkpoint-save` / `--checkpoint-load`。长时段稳定性交给 CI 每晚的验收档；确需长跑先报 router。
   - "结果逐位不变"用 `scripts/scenario-hash.mjs`，开发中加 `--scenes <场景>`，交付前全量跑一次；读车流统计和路口几何量用 `scripts/measure.mjs`，不写临时测试。用法见 testing.md。
6. **浏览器验证**（数值、几何、模拟结果不靠浏览器看）：用自己的端口（`npx vite --port <端口> --strictPort`，5196 起）和自己的工作区，不碰 5173 和别人的。Claude 用 `tabs_create` 开标签页、截图用 `scale: 0.5`、看细节用 `zoom`、读数据用 `read_page`；DSH 用 `mcp__playwright-mcp__browser_navigate`、`browser_take_screenshot`、`browser_evaluate`。只看任务说明要求看的，改动前后各截几张图，一般不超过 10 次操作（要派试玩子代理的任务只确认页面能加载、改动可见）。存成文件用 `tongtu.screenshot()`（见 [playtest.md](../../../docs/process/playtest.md)）。不测帧率。结束时在 worktree 根目录结束工作目录在 worktree 里的 node 进程（macOS）：`lsof -a -c node -d cwd -Fpn | awk -v w="n$PWD" '/^p/{p=substr($0,2)} /^n/ && ($0==w || index($0,w"/")==1) {print p}' | xargs kill`；Windows 用 `Get-NetTCPConnection -LocalPort <端口> -State Listen` 找到 vite，连同父进程（`npm exec`）一起结束。
7. **提交**：每完成一块，`npm run check:quick` 通过后在自己的分支提交：中文说明，末尾加提交署名行（见会话的署名提示）。分支从最新 `main` 开，依赖别的任务的等它合并。可推送自己的分支、开 PR；不推送 `main`、不合并 PR、不改仓库设置、不动别人的分支。新词在同一次提交里加进 [glossary.md](../../../docs/glossary.md)。
8. **交付**：读 [worker 交付流程](../../../docs/process/worker-delivery.md)并照做；PR 正文写 `Closes #<issue>`，空间类改动配示意图、数值对比用表格（根 `AGENTS.md`"配图"），CI 通过后通知 router。
9. **汇报**：每轮总结第一句写状态（进展 / 等你回答 / 受阻 / 退回 / 无需处理 / 待合并），后面一两句写结果或问题，待合并的附 PR 链接。状态是待合并、等你回答、受阻、退回、无需处理时，结束前先用 `SendMessage` 给 router 发同样的话。router 发来的失败或返工：PR 未合并就在原分支修；已合并就从最新 `main` 开新分支，修完按交付流程再交。
