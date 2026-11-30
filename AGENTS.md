# 通途（tongtu）

浏览器里的、以交通规划为核心的城市建造游戏（TypeScript + Three.js + React + Vite）。

- 玩法设计：[docs/design/](docs/design/README.md)
- 架构与硬性规则：[docs/architecture.md](docs/architecture.md)
- 文档标准（文档放哪、怎么写）：[docs/AGENTS.md](docs/AGENTS.md)；术语表：[docs/glossary.md](docs/glossary.md)
- 各阶段：[docs/design/](docs/design/README.md) 的"路线图"，进度看 GitHub 里程碑；任务记在 router 维护的 GitHub Issue，issue 号就是任务编号（`gh issue list`；置顶的 #54 写当前 router 和当前阶段）
- 国内规范原文（设计依据，以最新现行版为准）：[docs/standards/](docs/standards/README.md)。涉及道路、标线、信号、立交、用地的规格和设计，先查对应条文

## 命令

```bash
npm run dev           # 开发服务器 http://localhost:5173（浏览器面板用 .claude/launch.json 里的 tongtu-dev）
                      # URL 参数：?scene=<名称> 测试场景；?stress=grid、?stress=traffic 压力场景（都不读写存档）；
                      # &signals=off 自动装的信号灯不生效；&pedestrians=off 不模拟行人过街；&junction=priority 无信号路口改为主干路优先；
                      # &bikes=off 车道图不生成自行车边；&overlay=bikes 画出自行车能走的边；
                      # &look=off 关闭色调映射和调色（旧画面）
npm run check:quick   # worker 提交前：类型检查和重复代码检查（改了文档时加 check:docs，只改文档时只跑 check:docs）；测试交给 CI
npm run check         # 日常检查：类型检查 + 日常测试 + 文档检查；CI 在每个 PR 上跑
npm run check:docs    # 只跑文档检查，几秒
npm run check:full    # 验收检查：再加验收档和性能测试；CI 每晚（main 有新提交时）跑日常档、验收档和文档检查，性能测试不在 CI，worker 不跑
npm test              # 日常测试（不含验收档和性能测试）；分档见 docs/testing.md
npm run test:full     # 日常测试 + 验收档，不含性能测试
npm run test:perf     # 只跑性能测试（文件名以 perf.test.ts 结尾）
npm run build
node scripts/scenario-hash.mjs <主目录> <worktree> --demand 60,300   # "逐位不变"类验收用它，用法见 docs/testing.md
```

## 决策记录

代码、测试和现有文档解释不了、并且有长期价值的决策理由，在同一次提交中新增或更新一份决策记录，放在 `.agents/notes/{生命周期}/{类别}/`；机械性或局部编辑（含局部界面调整）豁免；更新已有记录即可满足规则，不要写重复记录。规则见 [.agents/notes/README.md](.agents/notes/README.md)。`archived/` 下的记录永久冻结，不得编辑，也不得当作当前权威。

## 最容易出错的约定（详见 architecture.md）

- `src/core/` 不得 import three、react 或 DOM API。
- core 坐标：x 向东、y 向北、z 为高程。转换到 Three.js 是 `(x, z, -y)`，只能写在 `src/render/coords.ts`。
- 地面高度只能通过 `Ground`（`src/core/ground.ts`）取，不得写死 0；与地面比较用离地高度，路与路比较直接用高程。
- 中国右侧通行；横断面元素从左到右（面向 start → end）；laneIndex 只数车道元素。
- 对路网的一切修改都通过变更集（Changeset），id 永不复用。
- 同进程内的调用以类型为准，不加类型已保证的运行时校验、`?? 默认值` 兜底和针对它们的测试；只在存档、URL 参数、存储、Worker 消息这类入口处校验（architecture.md 第 14 节）。
- 注释用中文，只写"为什么"；界面文字用中文。

## 开发方式

项目负责人在 router 会话（`/router`）发任务，router 给每个任务开一个 worker。所有改动经 PR 进 `main`，由 router 合并，CI 见 [docs/process/ci.md](docs/process/ci.md)。写代码、改文档的会话（worker，以及不经过 router 直接做小任务的普通会话），开工前用 Skill 工具调用 `worker` 技能（[.agents/skills/worker/SKILL.md](.agents/skills/worker/SKILL.md)）并照做；router 的规则是 `router` 技能（[.agents/skills/router/SKILL.md](.agents/skills/router/SKILL.md)）。两份规则写成技能，是因为上下文压缩后技能正文会自动重新注入，普通文件不会。

## 配图

和项目负责人对话、写 issue 和 PR 时，能用图说明的就配图：浏览器截图（标出问题位置），或按场景生成的示意图（车道、标线、相位、路线等）。对话里用 `SendUserFile` 发图片；issue 和 PR 正文的示意图优先用 Mermaid（GitHub 直接渲染），截图推到孤立分支 `pr-assets` 的 `<issue 或 PR 号>/` 目录（两者共用一套号，不会重名），正文用 `https://github.com/yf-1024/tongtu/blob/pr-assets/<号>/<文件>?raw=true` 引用。游戏画面存成文件用 `tongtu.screenshot()`（见 playtest.md"页面脚本速查"）。截图不提交进任务分支：squash 合并会把图片带进 `main`。
