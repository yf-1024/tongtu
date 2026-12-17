# 一天的时钟（core、sim、app）

模拟里一天的时刻：时段表、引擎里怎么走、怎么传给界面、怎么存。规则见 [sim-time](../design/sim-time.md)。

## 时段表和换算（`src/core/dayClock.ts`）

- `DAY_PERIODS`：时段名、开始钟点、1 倍速下每游戏小时的真实分钟；试玩调数值只改这里。0 点到第一个时段之间沿用最后一个时段（夜间）。`DAY_SIM_SECONDS` 是 1 倍速下一天的模拟秒数。
- `advanceClock(time, simSeconds)`：时刻往后走若干模拟秒，跨时段分段算，过 24 点回到 0 点。
- `periodAt`（所在时段序号）、`clockText`（"07:32"）、`parseClockText`（URL 参数"7:30"）、`isClockTime`（存档入口校验）。
- `DEFAULT_CLOCK`：第一次打开游戏（没有存过时刻）、测试场景和压力场景的开局时刻；换地图时钟接着走。

## 引擎（`src/sim/engine/Simulation.ts`）

- 时刻和锁定状态是 `Simulation` 的字段，不在 `EngineState` 里，换图不重置。`step()` 在模拟秒前进后调 `advanceClock(…, STEP_SECONDS)`，锁定时不走。
- `clock` 读，`setClockTime`、`setClockLocked` 改；只改时刻，不改模拟秒和车辆。按钟点变化的规则（出行生成等）读 `clock.time`。
- 时刻不进 `scripts/scenario-hash.mjs` 的哈希，也不影响车辆，没有地块时模拟结果与加时钟前逐位相同。

## 传给界面

- 快照头部带时刻和是否锁定（`SnapshotView.clock`）；`init` 消息带开局时刻，`setClockTime`、`setClockLocked` 消息改时刻，`SimClient` 发出后即使暂停也取一次快照。
- `SimClient.clock`：改过之后、改动之后发出的推进请求的快照回来之前，给改后的值（改动之前已在途的请求回来的快照还是旧值）；否则给最近一份快照的。
- `TrafficSim.clock()` 取 `SimClient.clock`，模拟还没创建时取要发的；换地图沿用当前时刻。
- 界面：工具条最左边的 `src/ui/ClockButton.tsx`（钟点、时段名或"锁定"，点开锁定开关和跳到各时段开始）；交通面板有"时刻"一行。锁定、跳转走 `AppActions.setClockLocked`、`setClockTime`，立即写存档、改界面。

## 开局和存档

- `src/app/worldSource.ts` 的 `startClock`：URL 参数 `?clock=7:30` 优先（不锁定），其次普通存档里的（`savedWorld.ts` 的 `loadClock`，本地存储键 `tongtu.clock`），测试场景、压力场景用 `DEFAULT_CLOCK`。
- `AutoSave.saveClock` 在关闭页面时、玩家锁定或跳转时写 `tongtu.clock`。道路快照不带时刻。详见 [save](save.md)。

## 测试入口

`src/core/dayClock.test.ts`（走速、跨 24 点、写法）、`src/sim/snapshot.test.ts`（锁定、跳转、快照字段）、`src/sim/SimClient.test.ts`（在途快照不覆盖新状态）、`src/app/savedWorld.test.ts`（读存档）、`src/app/trafficParams.test.ts`（URL 参数）。
