# 测试

测试分几档、各档怎么跑、写测试的规则放在哪。规则的理由在各决策记录里，本页只链接。命令见根 [AGENTS.md](../AGENTS.md)。

## 分档

| 档 | 命令 | 内容 | 谁跑 |
|---|---|---|---|
| 日常 | `npm test`（`vitest run`，排队） | 单元测试、不变量检查、确定性模拟；不含验收档和性能测试 | CI：PR 上跑受改动影响的测试，每晚随验收档跑；worker 本机不跑 |
| 验收 | `npm run test:full`（`vitest run --mode full`，排队） | 与日常是同一批文件，测试里按 `FULL` 多跑日常档跑不起的大规模模拟 | CI 每晚跑（过去约 24 小时 `main` 有新提交才跑），也可手动触发 |
| 性能 | `npm run test:perf`（`vitest run --mode perf`，排队） | 文件名以 `perf.test.ts` 结尾的计时断言，逐个文件串行、单独加载 | 不进 CI 和日常检查；项目负责人觉得卡或任务是性能优化时，router 在本机跑；worker 只在简报写明时跑 |

- `npm run check` = 类型检查 + 重复代码检查 + `npm test` + 决策记录检查 + 链接检查 + 字数上限检查 + 目录新鲜度检查 + 模块页引用检查。`npm run check:docs` 只跑后五项。`npm run check:full` 把 `npm test` 换成 `test:full` 并加 `test:perf`。
- **`npm run check:quick`**（[scripts/check-quick.mjs](../scripts/check-quick.mjs)）：worker 每次提交前跑，做类型检查和重复代码检查，改了文档范围内的文件时加 `check:docs`，只改文档时只跑 `check:docs`；不跑测试。CI 见 [ci.md](process/ci.md)。
- 各档的配置（工作进程数、单条超时 30 s）在 [vite.config.ts](../vite.config.ts)。
- **排队**：`npm test`、`test:full`、`test:perf` 经 [scripts/test-queue.mjs](../scripts/test-queue.mjs) 全机排队，打印"等待别的检查结束"时等着，不杀掉重跑、不绕开队列；`npx vitest run <文件>` 不排队。vitest 超过时限（日常 15、验收档 60、性能档 30 分钟）被结束，打印未跑完的文件、退出码 124：单独跑它找死循环，不放宽时限。机制见[检查排队与限制工作进程数](../.agents/notes/implemented/testing/2026-11-05-检查排队与限制工作进程数.md)。
- 分档理由见[测试分日常和验收两档](../.agents/notes/implemented/testing/2026-10-29-测试分日常和验收两档.md)；性能测试单独串行的理由见[性能测试单独串行运行](../.agents/notes/implemented/process/2026-10-29-性能测试单独串行运行.md)。

## 分档工具：`src/core/testing/tier.ts`

- `FULL`：当前是否验收档（`import.meta.env.MODE === 'full'`）。
  - 整条跳过用 `it.runIf(FULL)` / `describe.runIf(FULL)`，日常输出里显示为跳过。
  - 模糊测试按 `FULL` 选随机种子：日常取每个文件里最快的一个，验收档只多加抓到过具体问题的种子（注释写明）。
- `scenarioInTier(name)` / `scenariosInTier(all)`：逐场景检查选场景。日常档去掉搭建很慢的场景（定义在该文件的 `HEAVY_SCENARIOS`），验收档全跑。
- 验收档只收有具体要守的问题、但日常档跑不起的测试（单条超过约 3 s），并在注释写明守什么；换种子、换场景重复验证同一机制不进验收档。

## 测试用的辅助代码（`src/core/testing/`）

- `scenarios.ts`：测试场景和搭路辅助（`addRoad`、`addDualRoad`、`addRampAt` 等）。`demo` 读快照文件，过时见[存档页](modules/save.md#示例城市文件)。
- `fuzz.ts`：带种子的随机修路请求（`mulberry32`、`randomRequest`），结果可复现。
- `machineSpeed.ts`：性能测试阈值的机器速度换算（`measureMachineSpeed()`）。阈值按 MacBook Pro M4 定，慢机器上按系数放大，见[性能阈值按机器速度换算](../.agents/notes/implemented/testing/2026-10-30-性能阈值按机器速度换算.md)。
- `perfGuard.ts`：`cpuNow()`（线程 CPU 时间）和 `skipIfBusy(ctx)`。
- `grounds.ts`、`junctions.ts`：测试用地面和路口搭建辅助。

模拟层的辅助在各目录的 `testing.ts`：
- `src/sim/graph/`：编译车道图（`compileNetwork`、`compileScenario`），查臂、连接和冲突（`armSegment`、`connectionsBetween`、`conflictBetween`）。
- `src/sim/engine/`：搭路（`straightRoad`、`gridWithGateways`），不变量和车身相交（`checkInvariants`、`bodyOverlaps`、`OverlapCensus`）。
- `junction/`：`BodyOverlapCounter`、`StopLineWait`、`ApproachStats`；`signals/`：`withControl`、`HardBrakes`、`EntryLog`；`ramp/`：`mainline`、`addRamp`、`Arrivals`；`laneChange/`：`onewayTwoLanes`、`stepWithLaneChanges`。

## 写测试的规则

规则在 [.claude/rules/testing.md](../.claude/rules/testing.md)（写、改 `*.test.ts` 时自动加载）。理由见[测试精简与写测试的规则](../.agents/notes/implemented/testing/2026-10-31-测试精简与写测试的规则.md)。以下是只与分档和用法有关的补充：

- 逐场景检查用 `scenariosInTier` 和 `it.each`（每场景一条，合在一条里机器忙时超时），只读结果在文件里缓存，例子见 `src/sim/graph/conflicts.test.ts`。示例城市每分钟 300 次的验收档检查都在 `src/sim/demoCityLoad.test.ts`。
- 只为打日志的对照模拟不进日常档；测试文件里的缓存只放只读结果，不依赖模块级可变状态。
- 线宽、颜色、透明度、着色器源码这类样式不进单元测试，交给浏览器验证和试玩。
- 随机输入必须带种子（见 [architecture.md](architecture.md) 的代码约定）。
- 渲染、工具、界面的改动在浏览器里截图；只能看图确认的按[试玩清单](process/playtest.md)试玩。

## 性能回归保护

理由见[操作计数器与 CPU 计时](../.agents/notes/implemented/testing/2026-11-03-性能回归保护：操作计数器与CPU计时.md)。

- **操作次数（日常档）**：`src/sim/perf/opCounts.test.ts` 固定场景和种子，断言寻路次数、A* 弹出和入堆次数、`shortfall` 与 `conflictsClear` 调用次数不超过上限（`Simulation.opCounts()`）。超限怎么处理、上限的依据见该文件头注释。
- **计时（性能档）**：用 `cpuNow()`，第一行 `skipIfBusy(ctx)`：1 分钟平均负载超过核数一半时跳过并打印"机器忙，结果不可信"，退出码仍为 0，不算通过，等机器空闲后重跑。

## 比较和测量脚本

可同时比较几份代码，选项见文件头。

- `scripts/scenario-hash.mjs`：几何、车道图、模拟状态哈希，每行标"相同 / 不同"，"结果逐位不变"类验收用它。无未提交改动的一份（通常是主目录）按 HEAD 和选项缓存，输出标"来自缓存"，`--no-cache` 关闭。
  - 多进程并行：默认核数减 2 个子进程（`--jobs N`），输出与串行逐位一致。全量（`--demand 60,300`）一份约 12 s（M4 空闲）；`--scenes` 只算相关的。
  - 只算几何和车道图（`--no-sim`，约 2 s）：改动文件全部在 `src/render/`、`src/ui/`、`src/app/`、`src/tools/` 下，或只改文档、脚本、测试，并且验收条件不涉及车流。
  - 必须跑完整模拟：改动碰了 `src/sim/` 或 `src/core/` 下任何文件（含只改注释以外的重构），或验收条件要求车流、统计、路口行为逐位不变。拿不准时跑完整的。
- `scripts/measure.mjs`：每行一个 JSON：`stats()` 加不变量、车身相交、急刹；`--what arms,connections` 是臂、连接的几何量；`--fields bikeBlock` 见 [bikes](modules/bikes.md#统计)；`--checkpoint-*` 从检查点续跑（逐位相同）。
- `scripts/measure-load.mjs`、`measure-sim.mjs`：载入、编辑的分步耗时；1 万辆车每步耗时；`--profile N`、`--total N` 按自身、含子调用耗时采样；[基线](../.agents/notes/proposed/architecture/2026-11-17-性能基线与优化方向.md)。
- `scripts/compare-modes.mjs`：示例城市关闭、只步行、只自行车、全开的完成数、延误、兜底对比。

```bash
node scripts/scenario-hash.mjs <主目录> <worktree> --demand 60,300
node scripts/measure.mjs --scene demo --demand 300 --sum --fields completedTrips,wrongLaneReroutes
```

## 谁在什么时候跑什么

- worker 本机只跑 `check:quick`；CI 各时机跑什么见 [ci.md](process/ci.md)。
- PR 上 `vitest related` 看不到不经 import 的依赖（测试用 `fs` 读的数据文件）：`src/` 下非 `.ts`/`.tsx` 文件和配置文件有改动时 CI 改跑完整日常档，判断在 [scripts/lib/test-scope.mjs](../scripts/lib/test-scope.mjs)。
- worker 跑哪些见[交付流程](process/worker-delivery.md)。
- 机器忙时测试可能超时：单独重跑确认，如实说明，不放宽阈值。
