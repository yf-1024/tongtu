# 模块页：地块出行生成

[sim/engine 主页](sim-engine.md)的子页：已规划的地块按时段放出行、按重力模型抽目的地、按用时选方式。玩法见[地块出行](../design/trips.md)。实现：常数和公式在 `src/core/trips/tripModel.ts`，地块转成出行计划在 `src/core/trips/tripParcels.ts`，生成在 `src/sim/engine/trips/parcelTrips.ts` 的 `ParcelTrips`。

## 出行计划（core）

- `tripKinds(标记点, 地块面积)`：一个地块拆成出行类型（`TripKind`）：居住、商业、沿街底商、办公、工业、小学、初中、医院、政务。商住混合拆成居住和商业两项，面积按商业占比分；绿地没有出行。设施地块（`use` 为 `public`）按 `facility.kind` 对应小学、初中、医院、政务，派出所、消防站没有出行；开了沿街底商的地块，底商面积（`floorArea` 的 `shop`）单独算一项沿街底商（出行率按专营店 T021），原性质的面积扣掉它。`tripKinds` 第三个参数是临次干路、支路的红线长度（`ParcelDoors.shopFrontage`）。
- `tripParcels(ParcelDoors[])` 给每个已规划地块出一个 `TripParcel`：标记点 id、类型、建筑面积、位置、车行门 key（`simDoors` 的同一个 key）、断头路节点（`roadNode`，断头成的门）、人行门位置。
- 浏览器经 Worker 消息 `tripParcels` 发给模拟，内容和上次相同时不发（`TrafficSim.lastParcels`）；无界面会话在 `syncGraph` 里经 `syncParcelsToSim` 调 `Simulation.syncTripParcels`；measure、scenario-hash 和测试经 `syncNetworkParcels` 同步（见 [testing](../testing.md#比较和测量脚本)）。

## 出行量

- 小时出行量 `hourlyTrips(类型, 建筑面积)` = 建筑面积 × `PEAK_RATE`（居住按每户、其余按每 100 m²；CJJ/T 141-2010 表 1 只给参考区间、没有推荐值，取区间中值，工业暂定 2.0）。`DEPARTURE_SHARE` 是出发占全部出行的比例，规范没有方向比，暂定 0.33（见决策记录"地块出行的生成"）。
- 居住地块的出发出行按目的分：`RESIDENT_PURPOSE_SHARE`（通勤、上学、购物、就医、办事）× 该目的的时段曲线（`departCurve`）。非居住地块回家：`homeCurve`，按类型。货运 `freightCurve`、过境 `throughCurve`。曲线是分段线性，节点写在 `tripModel.ts`；规范没有时段曲线和高峰小时系数，曲线都是暂定值。
- 每模拟秒的出行率 = 小时出行量 ÷ 3600 × 曲线值 × 出行倍数。出行率表每 60 个时刻秒重算一次（`RATE_REFRESH`），所有项合成一个累计表。到达按非齐次泊松：累计期望出行数超过一个 Exp(1) 随机量就放出一次，再按累计表抽是哪一项。每步最多放出 `MAX_PER_STEP`（200）次；一步里超过的到达留在累计里，下一步继续放出，不丢弃。
- 随机数只用自己的序列 `TRIP_STREAM`；没有地块时一个随机数也不取，结果与没有这个模块时逐位相同。

## 目的地和方式

- 目的地：`DESTINATION_KINDS[目的]` 列出能去的类型，`attraction` 是吸引量（岗位数或建筑面积）。权重 = 吸引量 × `gravityDecay`（按目的的 `GRAVITY_DECAY` 对用时衰减）；用时取[路网用时](#路网用时)里三种方式最短的路上用时，表里没有这两个地块时用直线距离除以 `GRAVITY_SPEED`（`straightGravityTime`），到不了的权重为 0。每个（起点地块，目的）的累计权重表第一次用到时建好缓存，抽一次是二分查找；计划变了、路网用时表换了一张就清掉。
- 方式：`estimateTimes` 把路上用时（路网用时表；表里没有时 `straightRoadTimes` 按直线距离 × `DETOUR` 估）加上门内步行、骑车取放车、开车的停车时间，路上用时为 Infinity 的方式不能用；`modeProbabilities` 按 logit 选（`MODE_SCALE`，各方式另加 `MODE_PENALTY`：步行 0、骑车和开车各 2200 秒；按方式比例目标校准），不能用的方式（没有人行门、没有车行门、没有步行网络）概率为 0。三种都不能用时计入 `noMode`。
- 停车：`parkingSpaces`（居住每户 1 个，GB/T 51149 第 6.0.4 条；其余按类型）和出行量决定 `parkingTime`，只影响用时和选方式，不限制容量。
- 选定后：步行交给 `Walking`，骑车交给 `Biking`，开车放进门的排队（`Doors.push`）；断头路成的门用出入口排队。步行、骑车的起终点按人行门所在位置找最近的人行道、自行车车道，换图后重新找。

## 路网用时

决策理由见[地块之间的路网用时](../../.agents/notes/proposed/feature/2026-12-18-地块之间的路网用时.md)。实现在 `src/sim/engine/trips/networkTimes.ts` 的 `NetworkTimes`，一对多最短用时是同目录 `timeSearch.ts` 的 `TimeSearch`（CSR 图上的 Dijkstra，`run(最多处理的顶点数)` 可分批）。

- 一张表：每对地块（标记点 id）步行、骑车、开车的路上用时（秒，不含门内步行、取放车、停车），`Float32Array` 三张，大小 地块数² × 12 字节；到不了或超过 `TIME_HORIZON`（步行 3600 s、骑车 1800 s、开车 3600 s；步行原 1200 s，网格场景只有约两成地块对能步行，校准为 35% 步行时提高）为 Infinity。
- 三张图：开车用寻路图（`RouteGraph`），弧 u → w 的用时 = `EdgeStats.dsTime[w]`（当前路况）+ `turnExtra` + 转向惩罚（`SimConfig.turnPenalty*`，同寻路），不含信号等待；步行用步行网络，边的用时 = 长度 ÷ `WALK_SPEED` + `Walking.extraCost`（横道等待，不能走为 Infinity）；骑车用 `BikeRoutes.timeGraph(BIKE_SPEED)`（连接边的转向惩罚和路口等待、混行惩罚同自行车寻路）。位置：开车是门（或断头路成的出入口）所在的有向路段和路段内的位置；步行、骑车是 `endpoint` 找到的最近人行道、自行车车道。
- 一轮：每个地块依次做步行、骑车、开车三次搜索，每次读一行填表。每步最多处理 `NETWORK_BUDGET`（4000）个图顶点（算位置、填一行也折成工作量），按顶点数计、不看墙钟，同样输入逐位相同。一轮开始时快照开车用的路况。
- 换表时机：一轮全部算完才换，`NetworkTimes.version` 加一，`ParcelTrips.update` 看到版本变了就清重力累计权重表。一轮没算完时沿用上一张表；表里没有的地块（新放的）按直线距离估。
- 新一轮开始：出行计划变了（`setPlan`，正在算的一轮作废重来）、换图（`EngineState` 变了）、距上一轮开始满 `REFRESH_INTERVAL`（1800 模拟秒，跟上路况）。没有地块、出行倍数为 0 时不算。
- 查询：`Simulation.networkTimesInfo()`（地块数、表字节数、已算完的轮数、最近一轮的步数、顶点数和耗时、进度）、`Simulation.roadTimesBetween(起点地块, 终点地块)`；探针 `src/sim/probes/parcelTrips.ts` 在网格场景里刷用地并输出方式比例、平均出行用时。
- 限制：开车不含信号等待；骑车用固定速度；表随地块数平方增长。

## 城外

- 对外出入口（`Gateways.side >= 0`）当城外：通勤、购物的一部分终点在城外（`OUTSIDE_SHARE`），一部分起点在城外（`INBOUND_SHARE`，按重力模型挑地块）；工业、商业地块有货运（`FREIGHT_RATE`，`FREIGHT_TRUCK_SHARE` 是货车比例），一半出城一半进城；过境车流在两个对外出入口之间，起终点权重按道路等级（`DemandGenerator.pickBorderOrigin`、`pickBorderDest`，高速公路最大）。没有对外出入口时这三类都不生成。
- 有地块时 `DemandGenerator.parcelMode` 打开：不再生成出入口之间的随机出行，内部断头不出车；`Walking.setParcelMode`、`Biking.setParcelMode` 同时关闭随机步行、随机自行车和泊松过街。换图后重新应用（`Simulation.applyParcelMode`）。

## 总量上限和放弃

- 机动车总数（`VehicleStore.motorCount`，不含自行车，随车辆添加、移除维护）达到 `SimConfig.vehicleLimit`（默认 6000）时，门不再放车，出行留在门内（`doorSpawning.ts`）。上限只作用于从门出发的车；从出入口排队放出的车（城外来的通勤、购物，进城货运，过境）不受它限制。
- 门内排在最前面的出行等待超过 `DOOR_WAIT_MAX`（600 模拟秒）时放弃，计入 `Doors.gaveUp`。等待起点记在 `DoorRecord.since`，换图时随门保留。出入口排队的上限仍是 `gatewayQueueLimit`。地块放出的出行不因每步上限被丢弃；放弃（门内等待过久、步行达到行人数上限、自行车等出发过久）都计入统计。

## 统计和界面

- `Simulation.tripStats(walk, bike)` 返回 `ParcelTripStats`：是否在生成（`active`）、倍数、门内等待数 `doorWaiting`、三种方式各自的 出行/完成/不可达/放弃，和 `counts`（按目的的出行数、城外来去、货运、过境、找不到目的地、没有可用方式）。开车的完成数来自车辆到达，包括货运、过境；步行、骑车来自各自的模块。随快照消息发到主线程，`TrafficSim.info().trips`。
- 交通面板（`src/ui/TrafficStats.tsx`）：常显"出行倍数"滑块（0.1～2，默认 1，`useUiStore.tripMultiplier`，记在本机）；有地块出行时显示"地块出行"块：门内等待、各方式出行和完成、不可达、放弃。步行倍数、自行车倍数滑块只在开发者模式显示。倍数没有进存档，也不在 `setRuntime` 里；无界面会话用配置 `tripMultiplier`。按起点地块的完成数见[地块经营数据](parcel-stats.md)。

## 经营数据

给经营玩法的只读统计（可达性、通勤用时、起点出行结果和按起点地块的完成数、门口排队、地块事件），见[地块经营数据](parcel-stats.md)。

## 测试

`src/core/trips/tripModel.test.ts`（出行量、曲线、方式概率、停车）、`src/sim/engine/trips/timeSearch.test.ts`（分批、不可达、horizon）、`src/sim/engine/trips/networkTimes.test.ts`（分批算完、用时量级、地块变了沿用旧表、限速降低后重算、定期重算）、`src/sim/engine/trips/parcelTrips.test.ts`（没有地块时不生成、早高峰居住到办公、晚高峰回家、倍数为 0）。

## 测量

有地块 demo 的验收测试 `src/sim/demoParcelLoad.test.ts`（验收档）：种子 1～3 装灯、种子 1 无信号和默认交通组成跑 10 分钟，机动车防重叠 0（`antiOverlap − antiOverlapBikes`，自行车并排骑行的少量重叠可接受）、不可达 0、没有走失、车身不相交（`bodyOverlaps` 的 `motorOnly`）、路口相关车身相交很少（`OverlapCensus.update` 的 `motorOnly`）。

- 货运（`emitFreight`）选的大货车：门所在车道边限行大货车（路窄）时改用小货车。
- 有地块的场景（如 demo）出行由地块产生，`--demand`（每分钟出行次数）不再起作用（给了会在标准错误打一行警告），调出行量用 `--config tripMultiplier=<倍数>`。`measure.mjs`、`scenario-hash.mjs`、探针都在创建模拟后调 `syncNetworkParcels`；路网没有地块标记点时什么也不做，其余场景逐位不变。直接 `new Simulation` 的测试不同步地块，demo 上跑的是去掉地块的路网（守路网本身的行为）；要测地块出行，在测试里自己调 `syncNetworkParcels`（有地块 demo 的验收测试见下）。
- `measure.mjs` 在有地块出行时多输出 `parcel*` 字段：各方式（Walk、Bike、Car）的 `Generated`（出行数）、`Completed`、`Unreachable`、`GaveUp`，`parcelDoorWaiting`（门内等待数），`parcelNoMode`、`parcelNoDestination`；`--fields` 可取其中几项。
