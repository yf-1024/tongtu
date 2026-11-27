# 自行车横道掉头与边界出入口

[自行车](bikes.md)的子页。自行车不能在路口里像机动车那样掉头，改为骑车慢速过横道：从进口的非机动车道，沿本进口的人行横道骑到同一路段对向的非机动车道。断头节点上的非机动车道是自行车出入口。取舍理由见[决策记录](../../.agents/notes/implemented/feature/2026-11-24-自行车横道掉头与边界出入口.md)。

## 骑行边（车道图）

- **生成**（`sim/graph/nodePart.ts` 的 `crosswalkRideConnections`）：只在路口节点（`isIntersection`，不含路段中间的横道），每个进口的每条非机动车道列各一条：进口端是该臂的进口非机动车道、出口端是同一臂的出口非机动车道（两端都得是非机动车道）。路径 = 停止线处的点 → 沿横道朝路口内退 `d1` → 沿横道到对向 → 退回出口端，两个拐角倒角（`RIDE_CORNER`，半径取 `RIDE_RADIUS` = 骑行速度² ÷ 连接横向加速度）。转向标 `TURN_UTURN`，车型只有自行车。
- **识别**：`sim/graph/bikeRide.ts` 的 `isBikeRide(g, e)`：自行车边、转向是掉头、进出车道在同一路段。机动车掉头的代码要排除它（`edgeTurn === TURN_UTURN` 不再等于机动车掉头）。
- **横道记录**：`core/geometry/crossingBands.ts` 的 `rideCrossing` 给出连接边穿过的那条横道（沿横道骑，所以占着整条横道带的长度）。骑行边只记这一条横道。
- **优先方**：骑行边和别的连接边冲突时骑行边优先（`nodePart.ts` 的 `rideWinner`）：它和行人一样受横道的灯控，起步后车辆让它；两条骑行边之间不分先后。信号路口的流向：骑行边没有流向（`movement = -1`）。
- 骑行速度固定 `BIKE_RIDE_SPEED` = 3 m/s。

## 灯控和让行

- **起步条件**（`junction/signalRules.ts` 的 `rideHeld`，并入 `entryHeld`）：行人开着（`config.pedestrians`）时，骑行边穿过的第一条横道必须行人绿灯，且剩余绿灯够按 3 m/s 骑过去（`SignalController.rideOpen`，同行人的 `walkOpen` 窗口，按骑行速度算）；斑马线恒放行。行人关闭时不等灯。不闯行人红灯。感应控制的路口里，停止线前 `DETECT_RANGE` 内下一步是骑行边的自行车，和行人一样呼叫放行这条横道的相位（`ActuatedJunction` 的 `bikeWaiting`）：放行横道的相位只在有请求时才来，没有行人的横道否则一直不放行。
- **不等横道上的人走空**（`junction/crosswalkYield.ts`）：骑行边不查 `Pedestrians.occupied`。骑行沿横道长度方向走，横道上行人不断时窗口永远不空：示例城市实测，查行人时自行车完成数从 2578 降到 426，不查时 3053。骑行和行人同横道同时存在，按 `junctions.rideEncounters` 计（每次骑行最多一次），不计入 `crosswalkOverlapsBikes`。
- 机动车在冲突点按优先方让骑行边，车头已经压过冲突点的不受影响。

## 寻路和统计

- `BikeRoutes`：骑行边的 `meters = 0`（出行距离不计），`seconds` = 转向惩罚（掉头为 0）+ `routeDelays[e]` + 横道长度 ÷ 3 + `RIDE_PENALTY`（5 s）。`SignalController.routeDelays` 里骑行边的等待是它的横道行人灯的平均等待（`crosswalkRouteWaits`）；行人开着、横道既不是斑马线也没有信号时为无穷大，寻路跳过。其他掉头连接边（非骑行边）寻路仍不走。
- 统计：`BikeTripStats.rides`（驶入骑行边的次数）；`stats()` 的掉头次数不含自行车（`measure.ts`、`movement.ts`）。

## 边界出入口（`engine/biking/bikePlaces.ts`）

- 断头节点（只连一条路段，`Gateways.byNode`）上，没有前驱、有后继的非机动车道是**进入口**：只当起点，起点小段取车道起端 25 m；没有后继、有前驱的是**驶出口**：只当终点，终点取车道末端。这两种车道不再按全长抽起终点。
- 出入口小段权重 = `4 × PIECE_LENGTH` × 道路等级系数（相当于 4 个普通小段）；起点候选和终点候选各一张抽样表，`pickPiece` 没有起点时返回 -1，`Biking.newTrip` 放弃这次出行。
- 自行车出入口不走机动车的出入口表（`demand/gateways.ts`），出行率仍按自行车倍数，不受出入口排队限制。

## 限制

- 骑行和行人同在一条横道时不互相让，示例城市 300/分、行人倍数 2、40 分钟里约 85% 的骑行和行人同时在横道上（`rideEncounters`）。
- 骑行边前方的自行车在行人灯不绿时停在停止线，会挡住同一列后面直行的自行车（非机动车道每列单车道，不超车）。
