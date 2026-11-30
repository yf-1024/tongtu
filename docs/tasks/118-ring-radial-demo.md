# #118 环线放射式示例城市

## 背景

示例城市（`src/core/samples/demoCity.ts`，快照 `demoCity.snapshot.json`）是开局画面，也是验收档、性能测试和多份文档的基准路网。现在是方格网加一条东西向高架快速路。游戏已经有高架、下穿隧道、立交模板、各级横断面预设和行道树，示例城市要把它们展示出来。

项目负责人原话：「更新一下示例城市吧，做成环线放射的设计，用上高架、下穿、立交、城市各级道路等」

## 要做的

- 路网格局改成环线 + 放射线：三圈环线（内环主干路、中间次干路环、中环主干路，圆角方形），放射线（南北向主干路、四条斜向放射线、东西向高架快速路）。环线之间、放射线之间用支路补成街区。
- 高架：东西向双幅快速路高 8 m 穿过全城（保留）。
- 下穿：北向放射线在中环北侧挖隧道，从中环路口下面穿过。
- 立交：城中心快速路与南北向主干路用立交模板放单点菱形；快速路与中环两侧用模板放菱形、部分苜蓿叶；城外快速路与南北向高速公路的苜蓿叶保留。
- 平面路口有信号或让行控制；原示例城市里展示的路口情况（掉头开口、右进右出、禁左、减速让行、支路十字、路段人行横道、进口道展宽、限行、禁止变道、手动配时、行人档位）尽量搬到新路网上。
- 路网合法、几何不变量成立，车流跑得起来，不明显拖慢加载。
- 引用示例城市的测试、门槛、文档跟着改，变化在 PR 里说明。

## 文件范围

`src/core/samples/demoCity.ts`、`demoCity.snapshot.json`（脚本生成）；`demoCity.test.ts`、`interchangeFootprint.test.ts`、`interchangeTemplate.test.ts`、`src/sim/demoCity*.test.ts`；文档 `save.md`、`junction-signals.md`、`interchange-template.md`、`road-planning.md`、`generated/catalog.md`；一份决策记录。

## 同时在做的任务

无。

## 验收

- `npm run check:quick`；`npx vitest run` 受影响的几个测试文件。
- 日常档 `src/sim/demoCity.test.ts` 跑得通；验收档门槛（`COMPLETED_BASELINE` 等）按新路网实测更新，改动写进 PR。
- 浏览器：`?scene=demo` 能加载、俯瞰全城有环线放射格局，车流在跑。

### 试玩要点

不需要（改动是数据和测试，不含 `src/render/`、`src/tools/`、`src/ui/`）。
