# 自行车出发上限与堵塞统计

自行车出行的总量限制和定位堵塞的统计。出行生成、出发见 [bikes](bikes.md)"自行车出行"。取值依据见[决策记录](../../.agents/notes/implemented/feature/2026-12-01-自行车总量上限与出发放弃.md)。

## 出发上限

- 路网里的自行车数不超过 自行车能走的车道边（非机动车道、混行车道）总长 ÷ `bikeSpacing`（配置，40 m/辆，示例城市约 4000 辆）。达到时新出行在出发点等（`biking.ts` 的 `update`、`tryDepart`）；在途数每秒重数一次，两次之间放一辆减一。
- 因总量上限连续等出发超过 `DEPART_WAIT_MAX`（60 s）的出行放弃，计入 `BikeTripStats.gaveUp`；因起点车道放不下而等的出行不放弃，也不计时。
- 在途数不到上限时行为不变。
- 有已规划地块时随机自行车出行关闭（`Biking.setParcelMode`），自行车出行由[地块出行生成](parcel-trips.md)按人行门放出，同样受这个上限限制。

## 统计

- `measure.mjs --fields bikeJam`（`measure.ts` 的 `bikeJam`，每个输出行取一次当前状态）：在骑的自行车按位置（路段上、停止线前的转向和路口状态、路口里）分类的"静止数/车数"，排满（静止不少于 10 辆）的车道边数，静止最多的 8 条车道边。
- `--fields bikeFlow`：自行车从车道边驶上连接边的累计次数（按信号 / 无信号和转向）、合计和每秒平均。
- `bikeGaveUp`、`bikeGridlockRemoved`、`bikeWaiting` 总是输出。

## 测试入口

`biking.test.ts`：上限拦住新出行、等满 60 s 放弃。
