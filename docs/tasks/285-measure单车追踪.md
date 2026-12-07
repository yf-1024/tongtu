# #285 measure.mjs 加单车追踪

## 背景

排查"车停住""走错车道"时，要知道某辆车在某段时间里每秒在哪、在等什么、被谁挡住、打算怎么走。`scripts/measure.mjs` 现在只有整体车流统计和路口几何，不能追踪单辆车。#275 排查时 worker 写了 21 个临时诊断脚本、用了约 70 分钟，每次都要重写取数代码。本任务把单辆车追踪做成 measure.mjs 的固定输出。

## 要做的

项目负责人的原话：「三条都做」（拆分规则、issue 复现写清模拟条件、给 measure.mjs 加单车追踪工具）；本任务只做第三条。

1. 新参数 `--what trace --vehicles 23,1320 --from 300 --to 420`：`--from`、`--to` 是模拟秒、含两端；不写 `--from` 从 0 开始，不写 `--to` 到 `--minutes` 结束。`--what trace` 可以和 `sim` 组合；单独用 `trace` 时不输出车流汇总行。
2. 每辆车每秒一行 JSON：`t`、`id`、`type`（机动车 / 自行车）、`x`、`y`（游戏坐标，m，1 位小数）、`speed`（m/s，2 位小数）、所在边 `edgeKind`（车道 / 连接）、`segment`、`direction`、`lane`、`s`（沿边弧长，m）；连接边上另给 `node`、`turn`、`inLane`、`outLane`；`wait` 给 `kind`、`blocker`（车辆编号和类型，或 null）、`crosswalk`（节点、路段、端，或 null）；`route` 是剩余的有向路段列表；`remaining` 是剩余路程（m）。车不在路网上时输出 `{"t","id","state":"absent"}`，同一辆车连续 absent 只输出第一行。
3. 同场景、同种子、同参数跑两次输出逐行相同；`--what sim` 与 `--what sim,trace` 的汇总行逐字段相同（加一条测试）。
4. 补 `scripts/measure.mjs` 文件头、`docs/testing.md` 里 measure.mjs 的说明、`docs/modules/sim-engine.md` 相关一节；worker 技能第 5 条补"排查单辆车用 `--what trace`"。
5. 用 demo 场景跑一次，把命令和前几行输出写进 PR。

## 参照和取舍

- 取数复用 `Simulation.vehicleInfo(id)`（速度、等待原因、挡路对象、剩余路线、剩余路程）、`vehicleWait`、车道图的边属性、`pointAt`；不另写一套等待原因的判断，不改 `waitReason.ts`。
- 每秒一行、不每步一行：每步 0.1 s，30 秒就有 300 行一辆车，太多；需要更细的另开任务。
- 坐标用车道图上的 `pointAt` 近似，不追求和画面上的车身中点完全一致；误差来源写进 PR。
- `trace` 只读，不改变模拟结果；同种子同配置结果逐项相同的约定见 [sim-engine](../modules/sim-engine.md)。
- 不做浏览器里的追踪界面，不追踪行人。

## 文件范围

- `scripts/measure.mjs`（文件头）
- `src/sim/measure.ts`（参数、`runSim` 里的按秒输出）
- `src/sim/measure.test.ts`
- `docs/testing.md`、`docs/modules/sim-engine.md`、`.agents/skills/worker/SKILL.md`

## 同时在做的任务

- #283：示例城市外环主路下穿，改 `src/core/network/`（`mainCross`、`mainCrossTrench`、`crossSections`）、`src/core/geometry/`、`src/render/roads/` 和示例城市快照；和本任务的文件不重叠。

## 验收

- `src/sim/measure.test.ts`：同参数跑两次 trace 输出逐行相同；`--what sim` 与 `--what sim,trace` 的汇总行逐字段相同。
- `npm run check:quick` 通过。
- 用 demo 场景跑一次 `--what trace`，命令和前几行输出写进 PR（车号和时间取 main 上任意一辆会在路口等待的车）。
- 本改动不改模拟结果，`scenario-hash` 全量跑一次确认逐位不变。

## 试玩要点

不需要：输出是文本行，不改画面和模拟结果。
