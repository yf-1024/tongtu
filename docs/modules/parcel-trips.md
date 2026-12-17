# 模块页：地块出行生成

[sim/engine 主页](sim-engine.md)的子页：已规划的地块按时段放出行、按重力模型抽目的地、按用时选方式。玩法见[地块出行](../design/trips.md)。实现：常数和公式在 `src/core/trips/tripModel.ts`，地块转成出行计划在 `src/core/trips/tripParcels.ts`，生成在 `src/sim/engine/trips/parcelTrips.ts` 的 `ParcelTrips`。

## 出行计划（core）

- `tripKinds(标记点, 地块面积)`：一个地块拆成出行类型（`TripKind`）：居住、商业、办公、工业、小学、初中、医院、政务。商住混合拆成居住和商业两项，面积按商业占比分；绿地没有出行。设施地块（`use` 为 `public`）按 `facility.kind` 对应小学、初中、医院、政务，派出所、消防站没有出行；开了沿街底商的地块，底商面积（`floorArea` 的 `shop`）算一项商业，原性质的面积扣掉它。`tripKinds` 第三个参数是临次干路、支路的红线长度（`ParcelDoors.shopFrontage`）。
- `tripParcels(ParcelDoors[])` 给每个已规划地块出一个 `TripParcel`：标记点 id、类型、建筑面积、位置、车行门 key（`simDoors` 的同一个 key）、断头路节点（`roadNode`，断头成的门）、人行门位置。
- 浏览器经 Worker 消息 `tripParcels` 发给模拟，内容和上次相同时不发（`TrafficSim.lastParcels`）；无界面会话在 `syncGraph` 里调 `Simulation.syncTripParcels`。

## 出行量

- 小时出行量 `hourlyTrips(类型, 建筑面积)` = 建筑面积 × `PEAK_RATE`（居住按每户、其余按每 100 m²，取 CJJ/T 141-2010 摘要的中值，工业暂定）。`DEPARTURE_SHARE` 是出发占全部出行的比例。
- 居住地块的出发出行按目的分：`RESIDENT_PURPOSE_SHARE`（通勤、上学、购物、就医、办事）× 该目的的时段曲线（`departCurve`）。非居住地块回家：`homeCurve`，按类型。货运 `freightCurve`、过境 `throughCurve`。曲线是分段线性，节点写在 `tripModel.ts`，暂定。
- 每模拟秒的出行率 = 小时出行量 ÷ 3600 × 曲线值 × 出行倍数。出行率表每 60 个时刻秒重算一次（`RATE_REFRESH`），所有项合成一个累计表。到达按非齐次泊松：累计期望出行数超过一个 Exp(1) 随机量就放出一次，再按累计表抽是哪一项。
- 随机数只用自己的序列 `TRIP_STREAM`；没有地块时一个随机数也不取，结果与没有这个模块时逐位相同。

## 目的地和方式

- 目的地：`DESTINATION_KINDS[目的]` 列出能去的类型，`attraction` 是吸引量（岗位数或建筑面积）。权重 = 吸引量 × `gravityDecay`（按直线距离和 `GRAVITY_SPEED` 折成用时，再按目的的 `GRAVITY_DECAY` 衰减）。每个（起点地块，目的）的累计权重表第一次用到时建好缓存，抽一次是二分查找；计划变了就清掉。
- 方式：`estimateTimes` 按直线距离 × `DETOUR` 估算步行、骑车、开车的用时，加门内步行、骑车取放车、开车的停车时间；`modeProbabilities` 按 logit 选（`MODE_SCALE`，骑车另加 `BIKE_PENALTY`），不能用的方式（没有人行门、没有车行门、没有步行网络）概率为 0。三种都不能用时计入 `noMode`。
- 停车：`parkingSpaces`（居住每户 1 个，GB/T 51149 第 6.0.4 条；其余按类型）和出行量决定 `parkingTime`，只影响用时和选方式，不限制容量。
- 选定后：步行交给 `Walking`，骑车交给 `Biking`，开车放进门的排队（`Doors.push`）；断头路成的门用出入口排队。步行、骑车的起终点按人行门所在位置找最近的人行道、自行车车道，换图后重新找。

## 城外

- 对外出入口（`Gateways.side >= 0`）当城外：通勤、购物的一部分终点在城外（`OUTSIDE_SHARE`），一部分起点在城外（`INBOUND_SHARE`，按重力模型挑地块）；工业、商业地块有货运（`FREIGHT_RATE`，`FREIGHT_TRUCK_SHARE` 是货车比例），一半出城一半进城；过境车流在两个对外出入口之间，起终点权重按道路等级（`DemandGenerator.pickBorderOrigin`、`pickBorderDest`，高速公路最大）。没有对外出入口时这三类都不生成。
- 有地块时 `DemandGenerator.parcelMode` 打开：不再生成出入口之间的随机出行，内部断头不出车；`Walking.setParcelMode`、`Biking.setParcelMode` 同时关闭随机步行、随机自行车和泊松过街。换图后重新应用（`Simulation.applyParcelMode`）。

## 总量上限和放弃

- 机动车总数达到 `SimConfig.vehicleLimit`（默认 6000）时，门不再放车，出行留在门内（`doorSpawning.ts`）。上限只作用于从门出发的车；从出入口排队放出的车（城外来的通勤、购物，进城货运，过境）不受它限制。
- 门内排在最前面的出行等待超过 `DOOR_WAIT_MAX`（600 模拟秒）时放弃，计入 `Doors.gaveUp`。等待起点记在 `DoorRecord.since`，换图时随门保留。出入口排队的上限仍是 `gatewayQueueLimit`。

## 统计和界面

- `Simulation.tripStats(walk, bike)` 返回 `ParcelTripStats`：是否在生成（`active`）、倍数、门内等待数 `doorWaiting`、三种方式各自的 出行/完成/不可达/放弃，和 `counts`（按目的的出行数、城外来去、货运、过境、找不到目的地、没有可用方式）。开车的完成数来自车辆到达，包括货运、过境；步行、骑车来自各自的模块。随快照消息发到主线程，`TrafficSim.info().trips`。
- 交通面板（`src/ui/TrafficStats.tsx`）：常显"出行倍数"滑块（0.1～2，默认 1，`useUiStore.tripMultiplier`，记在本机）；有地块出行时显示"地块出行"块：门内等待、各方式出行和完成、不可达、放弃。步行倍数、自行车倍数滑块只在开发者模式显示。倍数没有进存档，也不在 `setRuntime` 里；无界面会话用配置 `tripMultiplier`。

## 测试

`src/core/trips/tripModel.test.ts`（出行量、曲线、方式概率、停车）、`src/sim/engine/trips/parcelTrips.test.ts`（没有地块时不生成、早高峰居住到办公、晚高峰回家、倍数为 0）。
