# 线上试玩部署

游戏用 Cloudflare Workers 的静态资源托管发布，别人打开链接就能玩。选它的理由见决策记录[用 Cloudflare 部署线上试玩](../../.agents/notes/implemented/process/2026-11-27-用Cloudflare部署线上试玩.md)。

## 怎么发布

Cloudflare 连着 GitHub 仓库，`main` 有新提交就自动构建、发布，不用手动操作。其他分支不构建：免费档每月只有 3000 构建分钟、同时只能跑 1 个构建，worker 分支的推送会占额度并让 `main` 的发布排队。

| 设置项 | 值 |
|---|---|
| 项目名 | `tongtu`，必须与 `wrangler.jsonc` 的 `name` 一致 |
| 构建命令 | `npm run build` |
| 部署命令 | `npx wrangler deploy` |
| 预览命令 | `npx wrangler preview`（后台默认值；不构建其他分支时用不到） |
| 分支构建 | 关闭：Settings → Build → Branch control 里不勾选非生产分支的构建 |
| Node 版本 | 仓库根目录的 `.node-version`，与 CI 一致 |

## 界面上的版本信息

状态栏最右侧显示 `v版本 · 提交短哈希 · 编译时间（北京时间）`，由 `vite.config.ts` 的 `define` 在编译时注入 `__APP_VERSION__`、`__APP_COMMIT__`、`__APP_BUILD_TIME__`（声明在 `src/globals.d.ts`）。哈希优先取 Cloudflare 构建提供的 `WORKERS_CI_COMMIT_SHA`，其次 `git rev-parse --short HEAD`，都没有时显示 `dev`。开发服务器的时间是服务器启动时间。窗口窄于 720 px 时隐藏。

## 相关文件

- `wrangler.jsonc`：项目名和静态资源目录 `dist/`，没有 Worker 脚本。
- `public/_headers`：线上的响应头，包括跨源隔离头和 `assets/` 的长期缓存。改 `vite.config.ts` 里开发服务器的跨源隔离头时，同步改这里。
- 存档在玩家自己浏览器的 localStorage 里，换浏览器或清站点数据后存档就没了。

本机检查配置能否被识别：`npm run build && npx wrangler deploy --dry-run`，输出里应列出 `dist/` 的文件，并且没有绑定（bindings）。

## 大陆访问

默认域名 `*.workers.dev` 在大陆经常被 DNS 污染而打不开。给大陆玩家用，要在 Cloudflare 后台给 Worker 绑一个自己的域名（Settings → Domains & Routes），域名要托管在 Cloudflare。

## 首次接入

在 Cloudflare 后台操作一次：Workers & Pages → 创建 → Continue with GitHub，授权并选择本仓库，按上表填设置后点 Deploy。
