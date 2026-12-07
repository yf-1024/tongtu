# worker 交付流程

worker 交付前读完本页并照做；开工时不用读。规则总览在 [worker 技能](../../.agents/skills/worker/SKILL.md)。CI 的组成见 [ci.md](ci.md)。

交付 = 开 PR、等 CI 通过、告诉 router。合并由 router 做，worker 不合并、不推送 `main`、不改仓库设置。

1. **合入最新 main**：`git fetch origin main && git merge origin/main`，自己解决冲突。
2. **试玩和审查**：
   - **单任务试玩**（同时满足两条才派：改动含 `src/render/`、`src/tools/`、`src/ui/` 下的文件；任务说明"试玩要点"里有标了"只能看图确认"的检查点。小任务不派）：另开一个端口，用 `TONGTU_NO_HMR=1 npx vite --port <端口> --strictPort` 启动关掉热更新的开发服务器给它用，试玩结束后关掉；你自己复核用平常的开发服务器。用 Agent 工具派 `playtester` 类型的子代理（DSH 用 `subagent` 工具），简报是"试玩要点"原文、worktree 路径、端口、报告文件路径（草稿目录里）、约 60 次工具调用，只试本任务。它在后台运行，先派出。
   - **审查**：用 Agent 工具派 `general-purpose` 子代理、`model: sonnet`（DSH 用 `subagent` 工具、默认模型），提示词写明以下几条。所有任务都审。
     - 用 Skill 工具调用 `code-review`，参数 `high main...HEAD plus uncommitted changes`；再用 `gh issue view <号>` 读 issue，逐条对照"期望""参照""关键取舍"，查代码有没有做到、取值和规范条文是否一致。
     - 范围：只审本次修改的文件，以及读懂它们必须看的调用方、被调用的函数和对应测试。不审脚本生成的文件（`*.snapshot.json`、`docs/generated/` 等）。
     - 全程只读代码和 diff：审查子代理和它派出的所有子代理都不跑测试（`npm test`、`vitest`、`test:*`）和模拟脚本（`measure.mjs`、`scenario-hash.mjs`），不启动开发服务器、不试玩；派子代理时把这一条写进它的提示词。
     - 最终回复用文字逐条列出问题的文件、行号、问题和出错场景（`ReportFindings` 的结果不一定传回 worker）。
3. **处理结果**：审查报的问题先对照代码核实再改。只修能说出具体出错场景的问题；为不可能发生的情况加校验、兜底或测试的建议不采纳；没修的条目和理由写进交付说明。试玩范围内的问题当场修，修完自己在浏览器里复核那几条，不再派第二次；能写成断言的先补成测试再修；超出范围的写进交付说明的"试玩发现、不在范围"。等试玩报告时留在本轮里等完成通知，不用 `sleep` 或前台 `until` 循环。审查和试玩的问题都处理完并提交后，才进入第 5 步推送；推送前不再合入 `main`。
4. **检查**：`npm run check:quick` 通过（见 [testing.md](../testing.md)）。`scenario-hash` 去掉 `--scenes` 全量跑一次（需要时）。`test:accept`、`test:perf` 只在简报写明时跑。本机不跑完整的 `npm test`，由 CI 跑。
5. **提交并推送**（审查的问题处理完才做）：最后一次提交的说明写交付说明；文档按根 `AGENTS.md` 和 [docs/AGENTS.md](../AGENTS.md) 处理。issue 里得出的结论（原因、项目负责人的决定、数值）要落进 `docs/` 或决策记录。`git push -u origin HEAD`。
6. **开 PR**：`gh pr create --base main`，标题 `#<issue 号> <短标题>`；正文第一行写 `Closes #<issue 号>`，其余是交付说明，能用图说明的配图（根 `AGENTS.md`"配图"）：完成了什么、查到的原因、改了哪些文件和入口函数、偏差及理由、试玩发现了什么、怎么处理的、已知问题和没做完的、没验证过的。合并后它们就是 `main` 上的提交说明。
7. **等 CI**：用 `run_in_background` 运行一次 `gh pr checks <PR> --watch`，留在本轮等它结束的通知，不轮询、不用 `sleep`。
   - 失败：读失败作业的日志（`gh run view <运行 id> --log-failed`），修复、`check:quick`、推送，再等。
   - 通过：用 `SendMessage` 给 router 发"#<issue 号> PR 可以合并：<链接>"，结束这一轮，状态"待合并"。
   - `gh pr checks --watch` 被权限拦下，或 CI 一直不出结果：不要换别的办法绕，状态"受阻"，把情况告诉 router。
8. **合并之后**：router 合并后，同一任务的返工从最新 `main` 开新分支、新 PR，标题仍以 `#<issue 号>` 开头。
9. **删 worktree 前先拆 `node_modules` 联接**：worktree 里的 `node_modules` 是指向主目录的目录联接（junction），Windows 上 `git worktree remove --force` 会顺着它删掉主目录的包。删 worktree 或其中的目录前，先用 `cmd /c rmdir <worktree>\node_modules` 只拆联接本身，不要用 `rm -rf` 或 `Remove-Item -Recurse` 删它；再删 worktree，不加 `--force`。
