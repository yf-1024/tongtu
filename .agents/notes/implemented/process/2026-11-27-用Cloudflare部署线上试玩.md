# 决策：用 Cloudflare 部署线上试玩

状态：已实现

## 问题

项目负责人要给别人一个链接，打开就能玩。游戏构建产物是纯静态文件（约 2.3 MB），没有后端，存档在浏览器 localStorage 里，任何静态托管都能放。约束有三条：GitHub 仓库是私有的；模拟 Worker 以后要用 `SharedArrayBuffer`，页面必须带 COOP/COEP 响应头才能开跨源隔离；试玩的人主要在中国大陆。

## 决定

用 Cloudflare Workers 的静态资源托管加 Git 集成：`main` 有新提交时自动构建发布。`wrangler.jsonc` 只声明静态资源目录 `dist/`，没有 Worker 脚本；响应头写在 `public/_headers`，由 Vite 复制进 `dist/`。Node 版本由 `.node-version` 指定，与 CI 一致。操作步骤见 [线上试玩部署](../../../../docs/process/deploy.md)。

## 曾考虑的替代方案

**GitHub Pages**：个人账号的私有仓库要付费（GitHub Pro）才能用，或者把仓库公开；而且不能自定义响应头，跨源隔离只能靠 service worker 补，首次打开会多刷新一次页面。`github.io` 在大陆的访问也不比 Cloudflare 好。

**国内对象存储加 CDN（阿里云 OSS、腾讯云 COS 等）**：大陆访问最快最稳，但要有备案的域名，备案耗时一到三周。等需要长期对大陆玩家开放时再迁。

**腾讯 EdgeOne Pages**：没有备案的域名只能用境外节点；要用大陆节点同样需要备案。与 Cloudflare 相比没有决定性的优势，Cloudflare 的 `_headers` 和 Git 集成更省事。

**Cloudflare Pages**：同样免费、支持 `_headers`，不需要 `wrangler.jsonc`。但 Cloudflare 后台把它标为旧流程（legacy），新功能只加到 Workers，并且在把 Pages 的能力并入 Workers；直接用 Workers 免得以后再迁。

## 影响

- 只返回静态文件的请求不计入免费档每天 10 万次的 Worker 执行额度，也没有带宽上限；私有仓库可以直接接入，响应头可以自己控制。
- 免费档没有大陆节点，大陆玩家一般走香港、日本或美西节点，首次加载要几秒到十几秒，晚高峰更慢；`*.workers.dev` 默认域名在大陆经常被 DNS 污染而打不开，给大陆玩家用要绑自己的域名。`assets/` 下带哈希的文件设了长期缓存，第二次打开基本不用重新下载。
