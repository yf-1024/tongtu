# worker 交付流程

worker 交付前读完本页并照做；开工时不用读。规则总览在 [worker 技能](../../.agents/skills/worker/SKILL.md)，理由见决策记录[GitHub 上的 PR 开发流程](../../.agents/notes/implemented/process/2026-11-26-GitHub上的PR开发流程.md)和[交付前审查、试玩和检查同时进行](../../.agents/notes/implemented/process/2026-11-09-交付前审查试玩和检查同时进行.md)。CI 的组成见 [ci.md](ci.md)。

交付 = 开 PR、等 CI 通过、告诉 router。合并由 router 做，worker 不合并、不推送 `main`、不改仓库设置。

1. **合入最新 main**：`git fetch origin main && git merge origin/main`，自己解决冲突。
2. **试玩和审查**：
   - **单任务试玩**（同时满足两条才派：改动含 `src/render/`、`src/tools/`、`src/ui/` 下的文件；任务说明"试玩要点"里有标了"只能看图确认"的检查点。小任务不派）：另开一个端口，用 `TONGTU_NO_HMR=1 npx vite --port <端口> --strictPort` 启动关掉热更新的开发服务器给它用（你在试玩期间还会改代码，热更新会让它的页面整页重载、场景重置），试玩结束后关掉；你自己复核用平常的开发服务器。用 Agent 工具派 `playtester` 类型的子代理，简报是"试玩要点"原文、worktree 路径、端口、报告文件路径（草稿目录里）、约 60 次工具调用，只试本任务。它在后台运行，先派出。
   - **审查**：用 Agent 工具派 `general-purpose` 子代理，`model: sonnet`，提示词：用 Skill 工具调用 `code-review`，参数 `high main...HEAD plus uncommitted changes`；审完在最终回复里用文字逐条列出每个问题的文件、行号、问题和出错场景（`ReportFindings` 的结果不一定传回 worker，所以要用文字再列一遍）。所有任务都审。子代理没看过你写代码时的推理，审查更独立；读 diff 和调用方的内容留在子代理里，你后续步骤的上下文更小。
3. **处理结果**：审查报的问题先对照代码核实再改。只修能说出具体出错场景的问题；为不可能发生的情况加校验、兜底或测试的建议不采纳（根 `AGENTS.md` 和 [.claude/rules/testing.md](../../.claude/rules/testing.md) 已有同类规则）；没修的条目和理由写进交付说明。试玩范围内的问题当场修，修完自己在浏览器里复核那几条，不再派第二次；能写成断言的先补成测试再修；超出范围的写进交付说明的"试玩发现、不在范围"。等试玩报告时留在本轮里等完成通知，不用 `sleep` 或前台 `until` 循环。
4. **检查**：`npm run check:quick` 通过（类型检查和重复代码检查，规则见 [testing.md](../testing.md)）。`scenario-hash` 去掉 `--scenes` 全量跑一次（需要时）。`test:full`、`test:perf` 只在简报写明时跑。测试由 CI 跑：PR 上跑受改动影响的测试，本机不跑完整的 `check`。
5. **提交并推送**：最后一次提交的说明写交付说明；文档按根 `AGENTS.md` 和 [docs/AGENTS.md](../AGENTS.md) 处理。issue 里得出的结论（原因、项目负责人的决定、数值）要落进 `docs/` 或决策记录，issue 不作为现状的依据。`git push -u origin HEAD`。
6. **开 PR**：`gh pr create --base main`，标题 `#<issue 号> <短标题>`；正文第一行写 `Closes #<issue 号>`（合并时 GitHub 自动关闭它），其余是交付说明，能用图说明的配图（根 `AGENTS.md`"配图"）：完成了什么、查到的原因、改了哪些文件和入口函数（以后碰同一块代码的 worker 拿它当指针）、偏差及理由、试玩发现了什么、怎么处理的、已知问题和没做完的、没验证过的。合并后标题和正文就是 `main` 上的提交说明（`git log --grep '#<issue 号>'` 能找到）。
7. **等 CI**：用 `run_in_background` 运行一次 `gh pr checks <PR> --watch`，留在本轮等它结束的通知，不轮询、不用 `sleep`。
   - 失败：读失败作业的日志（`gh run view <运行 id> --log-failed`），修复、`check:quick`、推送，再等。
   - 通过：用 `SendMessage` 给 router 发"#<issue 号> PR 可以合并：<链接>"，结束这一轮，状态"待合并"。
   - `gh pr checks --watch` 被权限拦下，或 CI 一直不出结果：不要换别的办法绕，状态"受阻"，把情况告诉 router。
8. **合并之后**：router 合并后，同一任务的返工从最新 `main` 开新分支、新 PR，标题仍以 `#<issue 号>` 开头。
9. **删 worktree 前先拆 `node_modules` 联接**：worktree 里的 `node_modules` 是指向主目录 `node_modules` 的目录联接（junction），所有 worker 共用。Windows 上 `git worktree remove --force` 会顺着联接删掉主目录里的包（2026-11-29 P21 收尾时就这样删掉了共享依赖，其他 worker 因此报错，靠 `npm install` 才恢复）。所以删 worktree、或删 worktree 里的目录之前，先用 `cmd /c rmdir <worktree>\node_modules` 只拆联接本身，不要用 `rm -rf` 或 `Remove-Item -Recurse` 删它；再删 worktree，不加 `--force`。
