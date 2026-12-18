# 模块页：地块经营数据

[地块出行生成](parcel-trips.md)的子页。给以后的经营玩法（投诉、税收、地块发展）用的只读数据，不定奖惩。决策理由见[地块经营数据](../../.agents/notes/proposed/feature/2026-12-19-地块经营数据.md)。实现：类型和地块事件在 `src/sim/engine/trips/parcelStats.ts`，计算在 `ParcelTrips.parcelStats`，入口 `Simulation.parcelStats(marker)`；游戏接口查询 `parcelStats`（可选参数 `marker`），区划面板选中地块后的"经营数据"小节（`src/ui/ParcelStatsSection.tsx`）每秒带 `marker` 取一次。读数据走 Worker 消息 `inspectParcelStats`（带 `marker`），只读，不取随机数，有地块的场景结果逐位不变。可达性和通勤用时按地块缓存，出行计划变了、路网用时表换表、换图或门变了才重算；起点计数、完成数、门口排队和事件每次现取。带 `marker` 时只算、只返回那个地块的可达性和通勤（O(n)）；全城通勤指标（平均用时、超限比例）每次取数最多算一批（`STATS_BATCH_PAIRS` 对居住地块 × 通勤目的地），整批算完前沿用上一次算完的值，算完再换；不带 `marker` 时一次算完全部地块。可达性和通勤只看有没有步行、主自行车路网上的自行车位置和车辆两端，不去找它们的精确位置，避免每次失效后重算全部出入口；其中有没有人行道和主自行车路网位置在计划同步或换图时由 `ParcelTrips.prepareStats` 先算好，面板取数不现算。

- 可达性：从地块出发，三种方式门到门用时（`modeTimes`，同选方式）取最小，在 15、30 分钟（`ACCESS_SECONDS`）内能到的岗位数（`attraction('commute', …)`）和商业建筑面积，含本地块。路网用时表里没有的地块按直线距离估。
- 通勤用时：居住地块按通勤目的地的重力权重 × 选方式概率求门到门用时的期望，并统计超过限值的权重占比；是期望，不是实际完成的出行。全城按居住人口加权。限值 `commuteLimitMinutes(人口)`：人口 ≥ 100 万为 60 分钟，其余 40 分钟（GB/T 51328 第 3.0.5 条）。人口 = 地块居住建筑面积 ÷ `HOUSEHOLD_AREA` × `PERSONS_PER_HOUSEHOLD`（2.8，暂定）。
- 出行结果：按起点地块累计各方式出行数、完成数（`completed`：步行、骑车走到终点，车辆到达终点门或出入口）、不可达（没有可用方式、没有门）、找不到目的地、放弃（步行行人上限，加门内等待过久）。起点地块记在车辆的 `VehicleStore.originParcel`、行人的 `Person.originParcel` 和自行车待出发记录的 `Departure.originParcel` 上，车行门和出入口排队带着它，换图时保留；从城外进城的车辆没有起点地块。全城各方式合计仍在 `Simulation.tripStats`。
- 门口排队：`DoorReading` 增加 `waitSum`（驶出的出行在门内等待的秒数合计）和 `gaveUp`（该门放弃数）；平均等待 = `waitSum` ÷ `departed`。每个地块最多一个车行门。
- 地块事件：`setPlan` 比较新旧出行计划，新出现的地块记 `built`，出行类型变了记 `rezoned`，类型没变、用地面积（`TripParcel.landArea`）减小超过 1% 记 `cut`（被修路切开）。全城日志最多 `EVENT_LOG_MAX` 条，时间是模拟秒。读档后第一次同步时全部地块记为建成。

## 测试

`src/sim/engine/trips/parcelStats.test.ts`（限值、可达性、通勤、起点计数和按起点地块的完成数、事件、计划变了缓存的可达性和通勤用时跟着重算、只取一个地块时只返回它且全城通勤指标分批算完才换值）。
