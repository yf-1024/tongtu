# worker 交付流程

worker 交付前读完本页并照做；开工时不用读。规则总览在 [worker 技能](../../.agents/skills/worker/SKILL.md)。CI 的组成见 [ci.md](ci.md)。

交付 = 开 PR、登记自动合并、等合并、告诉 router。worker 不推送 `main`、不改仓库设置。

1. **合入最新 main**：`git fetch origin main && git merge origin/main`，自己解决冲突。
2. **试玩和审查**：
   - **单任务试玩**（同时满足两条才派：改动含 `src/render/`、`src/tools/`、`src/ui/` 下的文件；按[试玩清单](playtest.md)模板写的"试玩要点"里有标了"只能看图确认"的检查点。小任务不派）：另开一个端口，用 `TONGTU_NO_HMR=1 npx vite --port <端口> --strictPort` 启动关掉热更新的开发服务器给它用，试玩结束后关掉；你自己复核用平常的开发服务器。用 Agent 工具派 `playtester` 类型的子代理（DSH 用 `subagent` 工具），简报是"试玩要点"原文、worktree 路径、端口、报告文件路径（草稿目录里）、约 60 次工具调用，只试本任务。它在后台运行，先派出。
   - **审查**：所有任务都审。自己用 Skill 工具调用 `code-review`，不另派子代理包一层（DSH 没有这个技能时用 `subagent` 工具派一个子代理按下面的范围和限制审）。参数是 `medium main...HEAD plus uncommitted changes`，后面接着写：只审本次修改的文件和读懂它们必须看的调用方、被调用的函数、对应测试，不审脚本生成的文件（`*.snapshot.json`、`docs/generated/` 等）；技能派出的所有子代理只读代码和 diff，不跑测试（`npm test`、`vitest`、`test:*`）和模拟脚本（`measure.mjs`、`scenario-hash.mjs`），不启动开发服务器。审完自己读 issue，逐条对照"期望""参照""关键取舍"，查代码有没有做到、取值和规范条文是否一致。
3. **处理结果**：审查报的问题先对照代码核实再改。只修能说出具体出错场景的问题；为不可能发生的情况加校验、兜底或测试的建议不采纳；没修的条目和理由写进交付说明。试玩范围内的问题当场修，修完自己在浏览器里复核那几条，不再派第二次；能写成断言的先补测试再修；超出范围的写进交付说明的"试玩发现、不在范围"。等试玩报告时留在本轮里等完成通知，不用 `sleep` 或前台 `until` 循环。审查和试玩的问题都处理完并提交后，才进入第 5 步推送；推送前不再合入 `main`。
4. **检查**：`npm run check:quick` 通过（见 [testing.md](../testing.md)）。`scenario-hash` 去掉 `--scenes` 全量跑一次（需要时）。`test:accept`、`test:perf` 只在简报写明时跑。本机不跑完整的 `npm test`，由 CI 跑。
5. **提交并推送**（审查的问题处理完才做）：最后一次提交的说明写交付说明；文档按根 `AGENTS.md` 和 [docs/AGENTS.md](../AGENTS.md) 处理。issue 里得出的结论（原因、项目负责人的决定、数值）要落进 `docs/` 或决策记录。`git push -u origin HEAD`。
6. **开 PR**：`gh pr create --base main`，标题 `#<issue 号> <短标题>`；正文第一行写 `Closes #<issue 号>`，其余是交付说明，能用图说明的配图（根 `AGENTS.md`"配图"）；issue 要求截图的，图必须放进 PR 正文：完成了什么、查到的原因、改了哪些文件和入口函数、偏差及理由、试玩发现了什么、怎么处理的、已知问题和没做完的、没验证过的。合并后它们就是 `main` 上的提交说明。
7. **登记自动合并**：`node scripts/pr-ready.mjs <PR 号> --before-ci` 查 `Closes`、合入 main、截图，失败修好再跑。通过后 `gh pr merge <PR 号> --squash --auto --subject "<PR 标题> (#<PR 号>)" --body-file <PR 正文文件> --author-email 10936195+yf-1024@users.noreply.github.com`；之后改了正文要重新登记。
8. **等合并**：用 `run_in_background` 运行 `node scripts/pr-ready.mjs <PR 号>`，留在本轮等通知，不轮询、不用 `sleep`。
   - 失败：按原因修，推送后再运行。
   - 打印"已合并"：`SendMessage` 给 router 发"#<issue 号> 已合并：<PR 链接>"，结束这一轮，状态"已合并"。
   - 打印"受阻"，或 `gh` 被权限拦下：不换办法绕，状态"受阻"，告诉 router。
9. **合并之后**：同一任务的返工从最新 `main` 开新分支、新 PR，标题仍以 `#<issue 号>` 开头。
10. **删 worktree 前先拆 `node_modules` 联接**：worktree 里的 `node_modules` 是指向主目录的目录联接（junction），Windows 上 `git worktree remove --force` 会顺着它删掉主目录的包。删 worktree 或其中的目录前，先用 `cmd /c rmdir <worktree>\node_modules` 只拆联接本身，不要用 `rm -rf` 或 `Remove-Item -Recurse` 删它；再删 worktree，不加 `--force`。
