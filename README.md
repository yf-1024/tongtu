# 通途（tongtu）

浏览器里的、以交通规划为核心的城市建造游戏（TypeScript + Three.js + React + Vite）。

你修的路、划的标线、调的信号灯，决定每一辆车怎么走。

![主路下穿处的地面路口](https://github.com/yf-1024/tongtu/blob/pr-assets/200/after-junction.png?raw=true)

## 在线试玩

<https://tongtu.yufeng-1024.workers.dev/>

Cloudflare 的免费域名在大陆有时打不开，打不开时用下面的“本地运行”。

## 玩什么

- **修路**：支路、次干路、主干路、快速路、高速、匝道；直线、曲线、平行偏移、高架、隧道；横断面用预设，换路型自动加过渡段。
- **建立交**：双幅快速路、主辅路、进出口、变速车道、环形匝道、匝道分岔、主路下穿。
- **调路口**：信号配时与绿波、让行和主路优先、车道连接、导向线、待转区、掉头开口、人行横道、进口道展宽。
- **看车流**：每辆车都有起终点，跟车、变道、寻路按交通工程模型算；行人和自行车走各自的路网。拥堵是跑出来的，不是画出来的。
- **查原因**：点一辆车看它的路线，信息视图里看流量、拥堵和路口延误。

道路等级与横断面、路口渠化、标志标线、信号控制、立交与匝道都按国内现行国家标准和行业标准设计，这是和同类游戏最大的区别。

## 进展

道路、立交、路口、车道、信号灯和车流模拟已经能玩；用地规划、公交地铁和经济还在[路线图](docs/design/README.md#路线图)上。项目仍在早期开发，问题不少，欢迎[提 issue](https://github.com/yf-1024/tongtu/issues)。

## 本地运行

需要 Node.js 24。

```bash
npm ci
npm run dev     # http://localhost:5173
```

`?scene=<名称>` 直接打开测试场景，场景列表见[生成目录](docs/generated/catalog.md)，参数说明见 [AGENTS.md](AGENTS.md)。

## 文档

- 玩法设计、设计支柱、路线图：[docs/design/](docs/design/README.md)
- 架构、模块划分、坐标与单位：[docs/architecture.md](docs/architecture.md)、[术语表](docs/glossary.md)
- 为什么这么做：[决策记录](.agents/notes/README.md)
- 开发命令、测试、CI：[AGENTS.md](AGENTS.md)、[docs/testing.md](docs/testing.md)、[docs/process/ci.md](docs/process/ci.md)

## 参与

外部贡献先开 issue 讨论，见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可证

[AGPL-3.0-only](LICENSE)。以网页服务形式对外提供时，修改后的版本也要按同样许可公开源码。
