# router 的验收、换机器和卡住的 worker

router 做下面三件事时读本页。规则总览在 [router 技能](../../.agents/skills/router/SKILL.md)。

## 盯住卡住的 worker

worker 进行中超过约 1 小时没有消息：`gh pr list --head <分支>`、`gh pr checks <PR>` 看它停在哪一步。CI 作业超时（测试分路 30 分钟）会报失败，worker 自己处理。

worker 只在简报要求跑 `test:full` 时才经测试队列 `scripts/test-queue.mjs`（排队者会打印持有者的目录、进程号和已跑时间）。持有者跑了超过 20 分钟：发消息让持有它的 worker 结束测试并排查；不自己结束别的 worker 的进程，不让 worker 绕开队列直接跑 vitest。

## 验收

不是每次合并都做。

1. **回归试玩只由项目负责人发起**。这一波有 2 个以上有画面改动的大任务时，在汇报里提一句"可以做回归试玩"。要求做时用 Agent 工具派 `playtester` 子代理，`model` 填 `opus`，简报写：要试的任务（issue 号、标题、交付提交；没指定就是上次回归以来合并的）、主目录当前提交、报告文件路径（`$TEMP/tongtu-<日期>-playtest.md`）；按 [playtest.md](playtest.md)"回归试玩"做，约 40 次工具调用。
2. **筛结果**：连同各任务交付说明里的"试玩发现、不在范围"一起筛，所有问题都列给项目负责人，由他决定哪些开新任务。
3. **验收档**由 CI 每晚跑（`check:full`），看结果即可；要立刻看：`gh workflow run ci.yml --ref main`。失败时按失败的测试文件和当天合并的提交（`git log --stat`）找到任务，发回原 worker；分不清告诉项目负责人。
4. **性能测试**只在项目负责人觉得游戏卡或任务本身是性能优化时跑：主目录后台 `npm run test:perf > "$TEMP/tongtu-perf.log" 2>&1; echo "exit=$?" >> "$TEMP/tongtu-perf.log"`，只读 `grep -E "exit=|FAIL" <日志> | head`；失败先看机器（i7-8700K 约比 MacBook Pro M4 慢一倍，阈值已按机器速度换算）。
5. **记结果**：数字、机器、失败项写成 #54 的评论；失败项按"某任务的遗留"开新 issue。阶段整体验收通过时关闭里程碑，#54 正文的"当前阶段"改掉。
6. **压缩**：上下文超过约 15 万时，请项目负责人输入 `/compact 只保留未结束的任务和等项目负责人决定的问题`。压缩后先跑 `gh issue view 54` 和 `gh issue list -L 100`，以它们为准。

## 换机器

- **两波之间换**（没有任务在跑，改动都已合进 `origin/main`）：新机器 `git pull`，开新会话输入 `/router`。
- **一波中途换**：
  1. 给每个进行中的 worker 发"准备换机器：提交手上的改动，push 你的分支"；
  2. 都回复后，在各自的 issue 下评论 `中途交接：分支 <分支>`，用 `git ls-remote origin <分支>` 确认已推送；
  3. 新机器的 router 按技能"接手"第 3 步重开 worker。

会话和工作笔记不跟着换机器；跨机器只靠 `main`、任务分支、任务说明文件和 GitHub 的 issue。

## 主目录开发服务器

5173 在主目录上给项目负责人试玩。页面白屏并报 "504 Outdated Optimize Dep" 时重启它。
