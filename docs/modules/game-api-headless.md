# api：Node 无界面游戏

位置：`src/api/headless.ts`，接口总览见 [game-api](game-api.md)。

`headless.ts`：不开界面、不用 Worker，路网、模拟和同一套 `GameApi` 在一个 Node 进程里。给"改一下、跑几分钟、和不改的对照组比数字"用。

| 入口 | 作用 |
| --- | --- |
| `createHeadlessGame({ network, seed?, config?, bikes? })` | 用现成路网新建（几何、车道图、模拟自动创建）；`config` 同 `SimConfig`（出行率、`autoSignals` 等） |
| `game.api` | 同浏览器的 `GameApi`：查询、`preview`、`apply`、`undo`；运行设置里 `speed` 只记值不起作用，`fastForwardSeconds` 等于 `run` |
| `game.run(秒)` | 同步推进，每步 0.1 秒（四舍五入取整步数），返回模拟时间。推进前先把 `api.apply` 造成的路网修改同步进模拟（`sim/graphSync.ts`，与浏览器同一套增量编译和切分记录） |
| `game.fork()` | 复制一份：路网（存档 JSON 往返）、几何、车道图重建，模拟状态用检查点（`sim/checkpoint.ts`）在内存里复制。两份之后独立；撤销栈不复制。复制时刻两份的 `stateHash()` 相同，各自不改直接跑，结果与不复制相同（有测试） |
| `game.stateHash()` | 模拟完整状态的哈希，比较两份是否逐位相同 |
| `game.blocks` | 街坊缓存（`src/core/blocks/`，见 [blocks](blocks.md)），路网修改后增量更新；`api.call('blocks')` 读同一份 |
| `game.parcels` | 地块缓存（`src/core/parcels/`，见 [parcels](parcels.md)），也是撤销栈的执行函数（修路切开地块、拆路合并街坊时补标记点和切分线）；`api.call('parcels')` 读同一份 |

运行数据查询直接读 `Simulation`，快照按当前步数现写，不像浏览器里隔几步才有；所以 `time` 总是当前模拟时间。`pedestrianSetting.enabled` 是进程级开关，要在新建游戏前设好（`measure.mjs` 的探针已按 `--pedestrians` 设置）。

`measure.mjs --probe` 的探针里用 `ctx.game`、`ctx.api`（包住探针上下文里的路网和模拟），探针函数可以是 async；示例 `src/sim/probes/signalCompare.ts`。


## 测试

`src/api/headless.test.ts`：同脚本两次逐位相同、复制不改变结果、复制后只改一份、改路网后的复制与原件逐位相同。
