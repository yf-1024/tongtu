# 决策：skills 真源放 `.agents/skills`

状态：已实现

## 问题

router 技能原先只在 `.claude/skills/router/SKILL.md`。这个目录是 Claude Code 的固定位置，其他 agent 工具不扫它：DSH 的扫描根是 `<项目根>/.dsh/skills`、`<项目根>/.agents/skills`、`Config.customSkillDirs`、`~/.dsh/skills`、`~/.agents/skills`，且只认扫描根下的直接条目（`<name>/SKILL.md` 或 `<name>.md`），不递归找嵌套的 `SKILL.md`。Claude Code 侧同样没有可配置的额外 skill 目录，settings.json 里只有 `syncClaudeAiSkills` 这类开关。

结果是同一份技能在一个工具里可用、在另一个工具里不存在。这也和[规则文件改用 AGENTS.md](2026-11-02-规则文件改用AGENTS.md.md)的方向不一致：规则文件名已经与产品解耦，技能路径却仍绑在某一款产品上。

## 决定

1. **真源是 `.agents/skills/router/SKILL.md`**。`.agents` 是工具中立的路径，DSH 原生扫描。
2. **`.claude/skills/router` 是指向 `../../.agents/skills/router` 的目录符号链接**，让 Claude Code 按它固定的位置找到同一份内容。Claude Code 文档明确支持这种用法：enterprise、personal 或 project 位置中的 `<skill-name>` 条目可以是指向磁盘上其他位置的目录的符号链接，从目标读 `SKILL.md`，多个位置指向同一目标时只加载一次。
3. **方向是不对称的**：真源放在后来者要扫描的位置，链接放在产品的固定位置。这样链接在检出时坏掉，坏掉的只是 Claude Code 一侧；反过来则会让工具中立的路径先坏。
4. **文档里的路径一律写 `.agents/skills/router/SKILL.md`**。指向它的相对链接因为链接存在而仍然有效，`npm run verify-links` 照常通过。

`SKILL.md` 的 frontmatter 只保留 `name` 和 `description`：两个工具都认的字段名不一致（Claude Code 用 `when_to_use`，DSH 用 `whenToUse`），只有 Agent Skills 规范里的 `name`、`description`、`license`、`compatibility`、`metadata`、`allowed-tools` 是共同子集。要加"何时使用"的提示时，写进 `description` 或两边各写一个键。

## 曾考虑的替代方案

**两份文件加一个一致性校验脚本。** 两边都原生生效、零机制依赖，漂移由 `scripts/verify-*` 兜底。否决理由：漂移是必然的，校验只是把"改错"变成"改错后报错"，而单一真源从结构上排除了这种错。

**`.claude/skills/router/SKILL.md` 只放一句"完整规则见 `../../.agents/skills/router/SKILL.md`"。** 不依赖符号链接，跨平台稳定。否决理由：多一次读取，而且依赖模型照着读；技能内容会在 Claude Code 的 `/router` 菜单里显示为空壳。

**只在 DSH 侧配 `customSkillDirs: [".claude/skills"]`。** 立刻生效，但只对配过的那台机器那一个 profile 有效，别人 clone 下来仍是原样。

**什么都不做。** 否决理由：两个工具要维护两份逻辑相同的技能文件，或者其中一个工具干脆没有 router。

## 影响

代价是符号链接的跨平台风险。Git for Windows 的系统级 `C:/Program Files/Git/etc/gitconfig` 写死 `core.symlinks=false`，直接 clone 会把链接检出成内容为路径字符串的普通文件，`.claude/skills/router` 不再是目录，Claude Code 的 `/router` 消失。

解决靠 git 的配置优先级（系统 < 全局 < 仓库 < 命令行）：`git clone -c core.symlinks=true <仓库地址>` 是命令行级，且会写进新仓库的本地配置，能盖掉系统级那份。这是[规则文件改用 AGENTS.md](2026-11-02-规则文件改用AGENTS.md.md) 里那次回滚没有试过的路径——那次用的是仓库级配置且没有重新检出。

Windows 上接入的验证方法：在新目录用上面带 `-c` 的命令 clone，确认 `Test-Path .claude/skills/router/SKILL.md` 为真。**这一步尚未在 Windows 上实测**（改动的机器是 macOS），采用本次决定的已知前提是它成立。若失败，退路是把 `.claude/skills/router` 换成一份只有 frontmatter 和一句"完整规则见 `.agents/skills/router/SKILL.md`"的说明文件，Windows 上照那份指引读真源。

收益是技能只有一份：改一处，两个工具同时生效，也不会出现两份内容说法不一致。
