# 通途（tongtu）

浏览器里的、以交通规划为核心的城市建造游戏（TypeScript + Three.js + React + Vite）。

- 玩法设计：[docs/design/](docs/design/README.md)
- 架构与硬性规则：[docs/architecture.md](docs/architecture.md)
- 文档标准（文档放哪、怎么写）：[docs/AGENTS.md](docs/AGENTS.md)；术语表：[docs/glossary.md](docs/glossary.md)
- 大致方向：[docs/design/](docs/design/README.md) 的"路线图"；任务记在 router 维护的 GitHub Issue，issue 号就是任务编号（`gh issue list`）
- 国内规范原文（设计依据，以最新现行版为准）：[docs/standards/](docs/standards/README.md)。涉及道路、标线、信号、立交、用地的规格和设计，先查对应条文

## 命令

```bash
npm run dev           # 开发服务器 http://localhost:5173（浏览器面板用 .claude/launch.json 里的 tongtu-dev）
                      # URL 参数：?scene=<名称> 测试场景；?stress=grid、?stress=traffic 压力场景（都不读写存档）；
                      # &signals=off 自动装的信号灯不生效；&pedestrians=off 不模拟行人过街；&junction=priority 无信号路口改为主干路优先；
                      # &bikes=off 车道图不生成自行车边；&overlay=bikes 画出自行车能走的边；
                      # &look=off 关闭色调映射和调色（旧画面）；&trees=off 不画树木；&shadows=off 不投射太阳阴影；&curbshadow=on 路缘等墙面投太阳阴影；&carshadow=on 车辆投太阳阴影（后两个是试验，默认关）
npm run check:quick   # worker 提交前：类型检查和重复代码检查（改了文档时加 check:docs，只改文档时只跑 check:docs）；测试交给 CI
npm run check         # 类型检查 + 重复代码检查 + 文档检查，不跑测试（test* 只跑测试，check* 只做检查）
npm run check:docs    # 只跑文档检查，几秒
npm test              # 日常测试（不含验收档和性能测试）；PR 的 CI 跑受影响的部分；分档见 docs/testing.md
npm run test:accept   # 日常测试 + 验收档，不含性能测试；CI 每晚（main 有新提交时）跑它和 check:docs
npm run test:perf     # 只跑性能测试（文件名以 perf.test.ts 结尾），不在 CI，worker 只在简报写明时跑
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

项目负责人在 router 会话（`/router`）发任务，router 给每个任务开一个 worker。所有改动经 PR 进 `main`，由 router 合并，CI 见 [docs/process/ci.md](docs/process/ci.md)。写代码、改文档的会话（worker，以及不经过 router 直接做小任务的普通会话），开工前用 Skill 工具调用 `worker` 技能（[.agents/skills/worker/SKILL.md](.agents/skills/worker/SKILL.md)）并照做；router 的规则是 `router` 技能（[.agents/skills/router/SKILL.md](.agents/skills/router/SKILL.md)）。

## 配图

**空间问题配图，比较用表格**：车道、标线、相位、路线、几何、布局、界面这类"要看位置和形状"的事，写 issue、PR、试玩要点和对话时默认画图，不画要写一句为什么；代码、性能、数据、改前改后的数值对比用表格（或 Mermaid 流程图），不画示意图。

三类图：现象截图（标出问题位置）；示意图（车道、标线、相位、路线、几何）手写 SVG 渲染成 PNG；逻辑流程图用 Mermaid。对话里直接发图（Claude 会话用 `SendUserFile`）；issue 和 PR 正文里，截图和示意图用 `gh` 的 `--attach` 上传（`gh issue create`、`gh issue comment`、`gh pr create` 等都支持），截图不提交进任务分支。做图和上传的命令见 [docs/process/images.md](docs/process/images.md)。
