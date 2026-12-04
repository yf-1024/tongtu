# #211 感应信号不再每步扫全图横道

## 背景

模拟每步（0.1 s）推进信号时，`updateActuated` 要为每个感应控制路口判断"有没有自行车在横道上等着沿横道掉头"，现在的写法对每个路口把全图每条横道扫一遍。`?stress=grid`（40×40 网格）有 1600 个感应控制路口、6400 条横道，每步约 1020 万次迭代；router 量得同尺寸微基准 6.67 ms/步，负载 9.5 时整步 profile 里 `updateActuated` 11.50 ms，占每步 36 ms 的 32%。这是 router 做架构分析时量出来的性能问题，项目负责人同意先修。

## 要做的

- 构造时把横道按路口分好组，`updateActuated` 每步只查本路口的横道；每步成本与"路口数 × 横道数"脱钩。顺带把构造时两处"每个信号路口扫全图横道"改成按节点取横道。
- 40×40 网格、1 万辆车时这一步降到 1 ms 以下。
- 模拟结果逐位不变（基线 89e8211，`--demand 60,300`）。
- 加一条能挡住回归的日常测试：以后有人再写成"每个路口扫全图横道"要能红（断言每步检查的横道数不随 路口数 × 横道数 增长）。
- 改动只碰 `src/sim/engine/signals/controller.ts` 和测试文件。感应控制的对外语义不变，模块页 [junction-signals](../modules/junction-signals.md) 预计不用改。

## 文件范围

`src/sim/engine/signals/controller.ts`；`src/sim/engine/signals/actuated.test.ts` 加回归测试。必要时才动模块页。

## 同时在做的任务

#181「组合路段分段换幅」，动 `src/core/network/`，不碰这个文件。依赖：无。

## 验收

- 测试：新增的迭代次数回归测试通过；`npx vitest run src/sim/engine/signals/` 全绿。
- 场景哈希：`node scripts/scenario-hash.mjs /Users/yzf/Code/sky3 /tmp/tongtu-211 --demand 60,300` 全量逐位不变。
- 性能：`node scripts/measure-sim.mjs /Users/yzf/Code/sky3 /tmp/tongtu-211 --profile 8`，记录 `updateActuated` 前后每步耗时和整步中位数；机器和当时的负载写进 PR。
- 浏览器：不需要（模拟结果用哈希验证，性能用测量脚本验证；本 harness 没有浏览器工具）。

### 试玩要点

不需要：纯模拟内部重构，模拟结果逐位不变，没有画面和交互变化。
