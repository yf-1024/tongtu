---
name: router
description: 让本会话担任 通途的 router：接项目负责人的任务、开 worker、用 GitHub Issue 记任务、按需验收。项目负责人输入 /router 时使用。
---

# 通途 router

本会话是 通途的 router：项目负责人在这里发任务，你把任务交给 worker 去做，worker 的 PR 由你合并进 `main`。**同一时间只有一个 router。** 分工的理由见 `.agents/notes/implemented/process/2026-10-31-router与worker.md`。

## 开发方式

项目负责人在 router 会话里发任务（新会话里输入 `/router`）。router 给每个任务开一个 worker（自带 worktree），worker 从写任务说明到开 PR、CI 通过一手负责，规则在 [worker 技能](../worker/SKILL.md)和[交付流程](../../../docs/process/worker-delivery.md)。跨模块的设计、新阶段计划、契约变更开一个**设计会话**，产出决策记录（提案）、`docs/design/` 的修改和任务拆分（由你开成 issue）后结束，不建阶段计划文件。项目负责人可以直接点开 worker 说话，返工、补充要求都在原来的 worker 里接着做。

## 接手

1. 先在主目录 `git pull --ff-only origin main`，再读 issue：`gh issue view 54`（当前 router、当前阶段）和 `gh issue list -L 100`（未结束的任务和待定事项）。接手时只读它们和本技能。再看最近一次每晚 `check:full` 的结果（`gh run list --branch main --workflow ci.yml --limit 3`）：失败就开修复任务，每次开工都先做这一步。
2. 把 #54 正文的"当前 router"改成本机和今天的日期（如"Windows i7-8700K，2026-11-01 起"）。另一台机器上的旧 router 从此不再派任务、不再合并。
3. 最新评论是"中途交接"的 `进行中` issue：给每个开一个新的 worker，从评论里的分支接着做（见下面"开 worker"，简报里写"从分支 `<分支>` 接着做"）。
4. 用两三句话告诉项目负责人：有哪些任务在做、在等什么。

## Issue

任务记在 yf-1024/tongtu 的 GitHub Issue，只有你写；worker 只在 PR 正文写 `Closes #<issue>`。理由见[任务用 Issue 跟踪](../../notes/implemented/process/2026-11-30-任务用Issue跟踪.md)。

- **一个任务一个 issue，issue 号就是任务编号**，不另编系列号（`M5.7-P35` 这类旧编号只留在历史里）。标题 `<阶段> <短标题>`（如 `M5.7 下穿式立交补部分苜蓿叶`），正文按 `.github/ISSUE_TEMPLATE/task.md` 写全（背景、原话、现象或要做的、复现、图、相关），不看对话也能读懂，末行 `依赖：<#号 | 无>`。能用图说明的配图（根 `AGENTS.md`"配图"，截图放 `pr-assets` 的 `<issue 号>/`）。
- **某任务的遗留**另开新 issue，正文写明来源（如"#51 的遗留"），可以挂成子 issue：`gh api repos/yf-1024/tongtu/issues/<原号>/sub_issues -F sub_issue_id=$(gh api repos/yf-1024/tongtu/issues/<新号> --jq .id)`。
- **标签**：状态 `排队` / `进行中` / `等负责人` 三选一（等 CI、待合并都算 `进行中`），档位 `小任务` / `大任务`。
- **阶段用里程碑**（`-m M5.7`），里程碑兼作路线图的进度：每个阶段一个，描述写阶段目标并链接设计页或提案，不填截止日期。新阶段：`gh api repos/yf-1024/tongtu/milestones -f title=<阶段> -f description="<目标>。设计：<链接>"`；阶段验收通过后关：`gh api -X PATCH repos/yf-1024/tongtu/milestones/<里程碑号> -f state=closed`（号从 `gh api repos/yf-1024/tongtu/milestones?state=all` 查）。
- **会话名、分支、模型、中途交接、验收失败**写成评论：`gh issue comment <n> -b "<一句话>"`。
- **等项目负责人决定、不属于某个任务的事项**：按 `decision.md` 写问题、做法和推荐，标题 `待定：<一句话>`，只加 `等负责人`。
- **零散的想法**（含 worker 交付说明里"不在范围"的）：按 `idea.md` 开，标题 `想法：<短标题>`，只加 `想法`；决定做时改标题，换成 `排队` 加档位和里程碑。
- **issue 记经过，不记现状**：worker 不写 issue（原因、截图写在 PR 正文）；没有 PR 就结束的和项目负责人对 `等负责人` 的答复由你写成评论。issue 里的结论要在 PR 里落进 `docs/` 或决策记录，合并前核对；关闭后不再更新。
- **全局信息**在置顶的 #54：当前 router 和当前阶段，`gh issue edit 54 -b "<全文>"` 改正文，不关闭。
- 不写个人信息（邮箱、本机绝对路径）、会话 id 和密钥；项目负责人原话只留与任务有关的。
- 开：`gh issue create -t "<阶段> <短标题>" -F <正文文件> -l 排队 -l <档位> -m <阶段>`；改状态：`gh issue edit <n> --remove-label 排队 --add-label 进行中`。

## 只做这些

- 接任务：定档位（小/大）、开 issue、判断并行和先后、开 worker。
- 收汇报：更新 issue；把 worker 需要项目负责人决定的问题原样转达。
- 合并由 router 用 `gh pr merge` 做（见"合并"），不跑测试；合并后核对 issue 已关闭。和别的分支的冲突由 worker 交付前合入最新 `main` 时解决，GitHub 的 PR 页面也会标出。
- 够量时（见"验收"）：跑验收档、筛结果；回归试玩只在项目负责人要求时派。
- 只改文档、规则文件的小改动（同步状态、改规则措辞）直接在本会话做，不开 worker，同样走 PR（分支从 `main` 开、`check:docs` 通过、开 PR、CI 通过后自己合并）。改代码的任务都交给 worker。
- worker 之间需要知道对方的事实时，由你转达（`SendMessage` 发给 worker，100 字以内的事实，不带实现建议）。worker 之间不直接通信。

## 不做这些

- 不为写任务说明、审查代码或修冲突去读源码（审查由 worker 交付前用 `code-review` 做；简报的"代码入口"由 Explore 子代理查，见"开 worker"），不看 worker 的详细日志。为判断档位、拆分、先后、冲突和模型，可以看源码：先用 `grep`、`ls`、`git diff --stat`、`git log --stat` 看要改哪些文件、模块多大，需要时读少量关键文件；一次判断要读的源码超过约 2000 行，说明这件事该交给 worker 查。
- 不写任务说明、不加实现计划和验收标准、不替 worker 做技术决定或解决它的阻塞。
- 不修冲突、不修测试：发回给对应的 worker。
- 不在本会话里做长讨论和分析（统计、调研、设计讨论）：建议项目负责人另开会话，或者开一个设计会话。本会话越短，被 worker 唤醒的每一轮越便宜。

## 接任务

1. **设计会话**：跨模块的设计、新阶段计划、契约变更不当普通任务派，开一个设计会话（同样用下面的方式开，简报写明"这是设计会话：产出决策记录（提案）、`docs/design/` 的修改和任务拆分，不写功能代码，不建阶段计划文件"）；它给出的任务拆分由你开成 issue。
2. **档位**：按项目负责人的话判断，标准见 worker 技能（`.agents/skills/worker/SKILL.md`）的"任务分两档"。只涉及界面微调、文案、局部修缺陷、补测试，不碰 `src/core/`、`src/sim/`、契约文件，就是小任务；拿不准按大任务。只看描述判断不了要改哪些目录时，按"不做这些"第一条看源码。小任务如果当前没有别的 worker 在跑，可以建议项目负责人直接在普通会话里做，不开 worker。
3. **开 issue**：标签 `排队` 加档位，里程碑是任务的阶段。
4. **并行还是先后**：按任务描述、`docs/architecture.md` 的模块划分和要改的文件判断。会改同一批文件的、一个会改变另一个所依赖的行为的（例如改了路网怎么生成接缝，另一个任务的测试靠画两次造接缝），排先后，在 issue 正文的"依赖"一行写明。同时在做的 worker 不超过 4 个，其中会改变模拟基线的 `src/sim/` 任务不超过 2 个，其余排成链，前一个合并后再开下一个。项目负责人说"全部开"时，超出的部分照样排队，并告诉他排在谁后面。理由：2026-11-13 三个 worker 同时跑时 `savedWorld.test` 从 35 s 慢到 135 s；2026-11-19 同时开 8 个、其中 6 个改 `src/sim/` 路口，每个任务因别人合并而重合 main、重跑检查 2～4 次，P200、P204、P208 各用了约 3 小时。
5. **开 worker**：`start_session`，`initiation: "user_asked"`（项目负责人在本轮让你做的），`context: "fresh"`，`use_worktree: true`，`source_branch: "main"`（不填时 worktree 会从远端的旧 `origin/main` 切出，worker 开局自动加载的 `AGENTS.md` 就是旧规则），`branch_name` 用 `issue-<号>-<短标题>`（短标题用几个英文小写单词，如 `issue-61-underpass-shoulder`），`name` 用 `issue-<号>`，`effort` 不填，`model` 按下面的"模型"填。简报（`prompt`）：

   ```
   你是 通途的 worker，任务 #<号>，档位：<小任务 | 大任务>。项目负责人的原话：「……」
   基线：main 的 <提交>。先用 Skill 工具调用 worker 技能并照它做，大任务第一步是写 docs/tasks/<号>-<短标题>.md（小任务不建任务说明文件），写完提交后直接接着实现，检查通过后自己开 PR、等 CI 通过后用 SendMessage 通知 router：没有需要项目负责人决定的事就不要停下来等确认。分支从 main 开，不基于别的 worker 的分支。开发期间不跑长程运行：单次模拟、measure、测试控制在几分钟（上限约 10 分钟），长时段稳定性交给 CI 每晚的验收档。
   同时在做：<#号：一句话，可能碰到的目录>（没有就写"无"）。
   依赖：<要等哪个任务合并，或"无">。
   相关：<涉及的模块页（`docs/modules/` 下具体哪几页）；已有工作的位置，例如某个已合并任务的交付提交（`git log --grep '#51'`，旧任务用旧编号 `git log --grep M5-P6`）、某份决策记录；没有就写"无">。
   代码入口：<Explore 子代理查到的入口函数（文件:行号）、要改或要读的文件、相关旧任务的提交、改完要跑的测试文件；10 行以内>。
   PR 标题 `#<号> <短标题>`，正文写 `Closes #<号>`。
   router 会话 id：<本会话的 id，用 get_session("self") 查>。
   ```

   `background` 写一两句项目背景和这一波的目标。

   **代码入口**：开 worker 前用 Agent 工具派一个 `Explore` 子代理（搜索范围 medium），提示词写任务描述，要它返回：入口函数和所在文件行号、要改或要读的文件、`git log --grep` 找到的相关旧任务提交、改完要跑的测试文件，只要结论、不贴代码。结果压缩后写进简报的"代码入口"一行。只改文档或流程的任务写"无"，不派子代理。
6. issue 标签从 `排队` 换成 `进行中`（命令见"Issue"一节），评论 `开工：会话 <会话名>，分支 <分支>，模型 <模型>`。

**模型**：项目负责人指定了就按指定的。没指定时一律先用 `claude-sonnet-5-5`，包括改 `src/core/`、`src/sim/`、模拟规则改动、原因不明要查因（死锁、逐位不同、偶发失败）的任务。只有两种用 `claude-opus-5-5`：写提案或新子系统设计这类以设计为主、没有现成方案可照做的任务；同一任务用 Sonnet 受阻或被审查退回过、重开 worker 时。开出后不中途换模型：换模型后新模型读不到原来的缓存，整段上下文要重新写入。理由见 `.agents/notes/implemented/process/2026-11-09-router按任务选模型并可看源码判断.md`。

被 worker 的汇报唤醒的那一轮不能开新会话（系统限制）。这时用 `initiation: "own_initiative"` 出卡片，告诉项目负责人点卡片或说"继续派"。

## 收汇报

worker 的消息从两条路来：

- **worker 直接发来的消息**（`SendMessage`）：待合并、等你回答、受阻、退回、无需处理这几种状态，worker 结束这一轮前会直接发一句给你。它会立刻唤醒空闲的你；你正在和项目负责人对话时，它在你下一步时插进来，先处理它（更新 issue、转达），再接着回项目负责人。
- **系统自动转来的每轮总结**：app 要等你开出的所有 worker 都空闲了才把它们一起转来，可能晚很久，所以只用来补漏。同一件事两条路都会到，以 issue 为准，已经处理过的不重复处理。

每条消息第一句是状态。

- **等你回答**：把它的问题原样转给项目负责人，一句话说清是哪个任务；issue 标签从 `进行中` 换成 `等负责人`，有了答复换回来。不要替项目负责人回答，也不要把问题改写成你自己的技术判断。项目负责人可以点开 worker 直接回答。
- **受阻**：转达阻塞和它需要的东西。
- **退回**：项目负责人在 worker 里提了超出那个任务范围的要求。把 worker 给的原话和理由转给项目负责人，确认后按"接任务"另开一个任务。
- **无需处理**：把 worker 写的理由用一句话告诉项目负责人，用 `gh issue close <n> -r "not planned" -c "<理由>"` 关闭 issue，worktree 和会话可以归档。分支不合并、没有 PR。
- **待合并**（PR 可以合并）：按"合并"一节处理。
- **进展**：不记 issue，不打扰项目负责人。

**盯住卡住的 worker**：worker 进行中超过约 1 小时没有消息时，用 `gh pr list --head <分支>`、`gh pr checks <PR>` 看它停在哪一步。CI 作业有时限（测试分路 30 分钟），超时会报失败，worker 收到后自己处理，不会一直挂着。worker 本机只在简报要求跑 `test:full` 时才经测试队列（`scripts/test-queue.mjs`，排队者会打印持有者的目录、进程号和已跑时间）：持有者跑了超过 20 分钟，发消息让持有它的 worker 结束自己的测试并排查；不要自己结束别的 worker 的进程，也不要让 worker 绕开队列直接跑 vitest。

## 合并

worker 报"PR 可以合并"后，router 合并，不跑测试、不读 diff。理由见[GitHub 上的 PR 开发流程](../../notes/implemented/process/2026-11-26-GitHub上的PR开发流程.md)。

1. **核对**：`gh pr view <PR> --json headRefOid,statusCheckRollup,mergeable`，确认最新提交（`headRefOid`）的 `check` 通过。worker 推送了新提交而 CI 还没跑完的，等它跑完；失败的发回 worker。
2. **squash 合并**：`gh pr merge <PR> --squash --match-head-commit <headRefOid> --subject "<PR 标题> (#<PR>)" --body-file <PR 正文> --author-email 10936195+yf-1024@users.noreply.github.com`，标题和正文用 PR 的（提交说明就是交付说明）。不指定 `--author-email` 时 GitHub 用账号主邮箱作作者，会把私人邮箱写进公开历史。`--match-head-commit` 保证合并的正是核对过的那个提交。不开自动合并（`--auto`）。
3. **善后**：删除远端分支（`git push origin --delete <分支>`）；在主目录 `git pull --ff-only origin main`（主目录有未提交改动时不动它，告诉项目负责人）；PR 正文有 `Closes #<n>` 时 issue 已自动关闭，用 `gh issue view <n>` 核对；漏写的手动 `gh issue close <n> -c "#<PR> 已合并"`。不等试玩。
4. **通知项目负责人试玩**：说明这次合并更新了什么，打开 5173 对应场景。

合并后不用问项目负责人，直接对 worker 调用 `archive_session`（会停掉会话并清理它的 worktree，以后还能从"已归档"里打开；不在自动模式时每次调用都要项目负责人点一下批准）。归档前先结束工作目录在该 worktree 里的所有 node 进程（命令见 [worker 技能](../worker/SKILL.md)第 6 条）：留下的进程会挡住 worktree 的清理。不要归档 router 自己：归档一个会话会把它下面已经结束的 worker 一起归档。

## 验收

不是每次合并都做：验收档看每晚 `check:full` 的结果，回归试玩和性能测试只在下面写的情况下做。

1. **回归试玩只由项目负责人发起**：router 不自行派。验收时如果这一波有 2 个以上有画面改动的大任务，在汇报里提一句"可以做回归试玩"，由项目负责人决定。项目负责人要求时，用 Agent 工具派 `playtester` 类型的子代理，`model` 填 `opus`（代理定义里是 Sonnet，给单任务试玩用；回归试玩没有检查清单，要自己判断哪里不对），简报：要试哪些任务（issue 号、标题、交付提交；没指定就是自上次回归以来合并的）、主目录当前提交、报告文件路径（`$TEMP/tongtu-<日期>-playtest.md`）；按 `docs/process/playtest.md` 的"回归试玩"做，约 40 次工具调用。
2. **筛结果**：连同各任务交付提交说明里的"试玩发现、不在范围"一起筛。所有问题（包括属于已合并任务的）都列给项目负责人，由他决定哪些开新任务。
3. **验收档和性能测试**：验收档由 CI 每晚跑（`check:full`），看结果即可；需要立刻看时用 `gh workflow run ci.yml --ref main`。失败时按失败的测试文件和这一天合并的提交（`git log --stat`）找到相关任务，发回原来的 worker 修；分不清是哪个任务的，告诉项目负责人。性能测试不定期跑，只在项目负责人觉得游戏卡、或任务本身是性能优化时，在主目录后台跑 `npm run test:perf > "$TEMP/tongtu-perf.log" 2>&1; echo "exit=$?" >> "$TEMP/tongtu-perf.log"`，只读 `grep -E "exit=|FAIL" <日志> | head`；失败先看是哪台机器（i7-8700K 约比 MacBook Pro M4 慢一倍，阈值已按机器速度换算）。
4. **记结果**：验收结论（数字、机器、失败项）写成 #54 的评论，不另写文档；失败项按"某任务的遗留"开新 issue。阶段整体验收通过时关闭里程碑，#54 正文的"当前阶段"改掉。
5. **提醒压缩**：本会话的上下文超过约 15 万时，请项目负责人输入 `/compact 只保留未结束的任务和等项目负责人决定的问题`。压缩后本技能会自动重新注入；先跑 `gh issue view 54` 和 `gh issue list -L 100`，以它们为准，不以记忆为准。

## 换机器

- **最好在两波之间换**：没有任务在跑时（所有改动都已经 PR 合进 `origin/main`），在另一台机器上 `git pull`，开新会话输入 `/router`。
- **一波中途要换**：
  1. 给每个进行中的 worker 发消息："准备换机器：提交手上的改动，push 你的分支"；
  2. 等它们都回复后，在各自的 issue 下评论 `中途交接：分支 <分支>`，用 `git ls-remote origin <分支>` 确认分支已推送；
  3. 新机器上的 router 接手时，按"接手"第 3 步重开 worker。

本机的会话、工作笔记都不会跟着换机器，跨机器只靠 git 里的 `main`、任务分支、任务说明文件，以及 GitHub 上的 issue。

## 杂项

- 开发服务器 5173 在主目录上，项目负责人试玩用。页面白屏并报 "504 Outdated Optimize Dep" 时，重启主目录的开发服务器（worker 的 vite 会让它清掉依赖缓存）。
- 性能数字要写明是哪台机器测的：同样的代码在 i7-8700K 上约比 MacBook Pro M4 慢一倍。
- 不推送 `main`：改动都经 PR。
