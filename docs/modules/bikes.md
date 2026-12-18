# 自行车

自行车走非机动车道和混行车道，过路口时与机动车、行人有冲突。子页：[非机动车道的列](bikes-columns.md)、[出发上限](bikes-demand.md)、[横道掉头与边界出入口](bikes-ride.md)。

## 职责

| 位置 | 内容 |
|---|---|
| `src/core/vehicleTypes.ts` | `VEHICLE_BIKE`、`BIKE_TYPES`、`MOTOR_TYPES`、`MOTOR_TYPE_COUNT`（之前的是机动车，交通组成只含它们） |
| `src/sim/graph/segmentPart.ts` | `CompileOptions`；路段的非机动车道边（`buildBikeLanes`）和混行车道（`mixed`） |
| `src/sim/graph/nodePart.ts`、`pack.ts` | 自行车连接边（含非机动车道与混行车道之间补的连接）、含自行车连接边的冲突，编号接在机动车之后 |
| `src/sim/engine/biking/` | 自行车出行：生成、出发和到达、统计（`biking.ts`），路线图和寻路（`bikeRoutes.ts`），起终点（`bikePlaces.ts`） |
| `src/sim/engine/placeGrid.ts` | 步行和自行车出行共用的起终点抽样（`PlaceGrid`、`classWeight`、`sampleDistance`） |
| `src/app/bikeOverlay.ts`、`src/render/DebugCurveOverlay.ts` | 调试叠加层 |

## 车道图

- 非机动车道（`use: 'bike'`）生成车道边，路口里非机动车道之间的连接（几何层已生成）生成连接边，掩码只有自行车（`BIKE_TYPES`）；非机动车道按宽度切成几列，每列一条车道边（[列](bikes-columns.md)）。
- 混行车道：路段某一侧没有非机动车道时，这一侧最右侧的基本车道（`segmentPart.ts` 的 `mixed`，含掉头段车道边）掩码加上自行车；从混行车道驶入混行车道的机动车连接边同样加上。它们是机动车边，编号不变。
- 混行车道不选附加车道和变宽点处收掉、新增的车道，所以变宽点前后的混行车道相接。
- 非机动车道与混行车道之间补自行车连接边（`nodePart.ts` 的 `mixedBikeConnections`）：路口里按左转、直行、右转，2 条臂的直连节点上按直行。一端是混行车道时，这条连接与那条机动车道边之间不记后继、前驱（`pack.ts`），机动车道边的后继表不变；自行车按连接边的 `edgeInLane`、`edgeOutLane` 另建后继表（`bikeRoutes.ts`）。
- 快速路、高速公路、匝道、主路预设和派生主幅（`isMainSection`）无自行车（按幅）：掩码不含自行车，非机动车道无边。路段限行禁止自行车时同样。
- 自行车边排在全部机动车边之后，含自行车连接边的冲突排在全部机动车冲突之后：机动车边的编号、冲突编号、后继和"相同时取编号小的"一类取舍与不编自行车时逐项相同（`bikes.test.ts`），没有自行车出行时机动车的模拟结果不变。
- 冲突：自行车连接边与机动车连接边、自行车连接边之间的冲突按同一套规则检测和判优先方（`conflicts.ts`、`priority.ts`），让行标志取同一进口的机动车连接边的。没有掉头的一对路径每个交点各记一个冲突（对向两条自行车左转绕路口边缘的大弯会交两次，二次过街路线可能三次）。信号路口里的流向、二次过街见下节"路口规则"。
- 自行车连接边穿过的人行横道与机动车连接边一样记在 `edgeCrossingStart` 等字段里（几何层 `connectionCrossings` 已对全部连接算出）。

## 路口规则

- 跟信号相位（`controlPart.ts` 的 `BikeControl`）：信号路口里每条自行车连接边归入同一对进出路段的机动车流向（`edgeSignal`、`edgeMovement`），右转不受灯控时自行车右转也不受灯控；没有这对进出路段的机动车流向时不受灯控。冲突按信号路口的优先规则（直行 > 左转 > 右转）判优先方，所以右转车让同向直行自行车、许可左转车让对向直行自行车不另写规则。许可左转车在路口里的等待点只按对向直行机动车定（`holds.ts` 的 `permissivePoint`），让对向直行自行车由路口避让在自行车的冲突点前处理，没有自行车时机动车的行为与不编自行车边时相同。
- 二次过街（CJJ 152 第 4.5.8 条及条文说明；`bikeTwoStage.ts`）：信号路口里非机动车道 → 非机动车道的左转连接边（A 进口去 X 出口）改成一条带中途等待点的路线：先沿 A 的方向骑过路口，向右偏到横向进口 B（直行驶向 X 的进口）非机动车道停止线前方、B 的人行横道之外的**待行区**，转向 B 的行驶方向；再沿 B → X 的直行自行车路线骑到 X。待行区从 B 的人行横道远边加 0.5 m 余量起，到离 A 的直行自行车路线 `TWO_STAGE_CLEARANCE`（1.5 m）处止。
  - 车道图：`edgeFirstMovement` 是 A 的直行流向（打开待行区），`edgeMovement` 是 B 的直行流向（驶出），`edgeWaitStop` 是待行区前端，`edgeZoneStart` 是待行区起点；路口里按直行判优先方。限速不按驶入待行区的 1.5 m 半径转弯算。
  - 模拟复用机动车左转待转区的机制（`holds.ts`、`signalRules.ts`）：A 直行绿灯、自己的灯（B 直行）红灯时驶入待行区，放得下才进，放不下在停止线前等；B 直行绿灯时驶出；B 直行绿灯时不能从停止线直接驶入。只因出口满进不了待行区时记等出口（`zoneExitFull`），由等出口兜底管。已获准驶向待行区、按舒适减速度已停不到线前的车不再收回放行（`control.ts` 的 `decide`）。
  - 寻路的路口等待按两次等灯计（`SignalController.routeDelays` 加上 `edgeFirstMovement` 的等待）。
  - 一次左转的自行车在信号路口里：与许可左转同一套（`holds.ts`），绿灯时等不到空档或横道上有人就驶入路口，停在对向直行机动车的第一个冲突点和出口横道里靠前的一个之前；自己的灯不是绿灯后清尾，但先等出口横道上的人走过。
  - 仍一次左转：无信号路口；待行区短于一辆自行车（2.9 m）或进口到转弯起点不足 4 m；B 没有非机动车道或没有到 X 的直行自行车连接；一端是混行车道（这时跟 A → X 的机动车流向）。

## 自行车出行

自行车是 `VehicleStore` 里车型为 `VEHICLE_BIKE` 的车，跟驰、路口登记和让行、横道让行与机动车同一套；`Biking`（`biking.ts`）管生成、出发和到达、寻路和统计。

- 出行率 = 自行车倍数 × 机动车出行率，泊松到达。随机数只用 `BIKE_STREAM` 序列（到达间隔、起终点、距离、个体参数），倍数为 0 时不取。
- 起终点：自行车能骑的车道（每个有向路段第 0 列非机动车道，没有时混行车道）切成不超过 25 m 的小段，权重 = 长度 × 道路等级系数，掉头段不算。先按权重抽起点，再抽直线距离 d（对数正态，中位数 2000 m，截断 300～6000 m），中点距起点 [0.8d,1.2d] 按权重抽终点，否则 [0.5d,2d]，仍没有计"没有合适终点"。人行门取骑车起终点（`Biking.nearestPlace`）只选主自行车路网（`BikeRoutes.mainNetwork`：强连通分量≥2条边）。
- 期望速度每辆在 3.5～5.5 m/s 里均匀抽，车头时距基准 1.0 s；最大加速度见 `src/sim/engine/vehicleTypes.ts` 的 `VEHICLE_DYNAMICS`。
- 寻路（`BikeRoutes.search`，A*）：路线是车道边序列（非机动车道记第 0 列），代价（秒）= 长度 ÷ 期望速度 + 转向惩罚 + 路口等待 + 混行惩罚（混行车道长度 × `MIXED_PENALTY` ÷ 期望速度），启发值 = 直线距离 ÷ 期望速度。转向惩罚取机动车的；路口等待取这条自行车连接边自己的 `routeDelays`（二次过街含两次等灯）。掉头只走沿横道骑行边，见[横道掉头](bikes-ride.md)。
- 出发寻路一次，不可达的出行放弃并计"不可达"，不换终点重抽。之后只在走错车道（路线作废）和换图时从当前位置再寻路（`Biking.reroute`），不按拥堵改路线，也不因等待过久再寻路。
- 路口里选连接：`Navigator.next` 对自行车走 `bikeNext`，按路线取下一条边；路线接不上或已作废时按"直连、直行、右转、左转"取第一条（`BikeRoutes.fallback`）。
- 出发：在起点弧长处从最右一列起找前后有空间的一列放车（车尾不伸到上一条边上），都不够时在出发点等，下一步再试。等待出行每步都查，前车沿上次结果找（`firstBeyondNear`）。到达：车头到终点弧长时移除，计完成。路线作废后骑到没有后继的车道末端时移除，计"迷路"。
- 自行车只在非机动车道列间变道；不进路段车速统计、路口延误和通过次数、`stats()` 的车辆数和平均车速。`Simulation.bikeStats()` 给出 `BikeTripStats`：在骑、等出发、已出发、完成、不可达、没有合适终点、修路时移除、迷路、平均出行时间、混行里程占比。
- 换图（`graphChange.ts`）：自行车按机动车的规则对应到新图的边和弧长；终点按边的稳定键和弧长比例对应，对应不上计"修路时移除"，再从新位置重新寻路，不可达计"不可达"，两种都移除。等出发的出行同样对应起终点后重新寻路。
- 倍数：`SimConfig.bikeMultiplier`（模拟默认 0），`Simulation.setBikeMultiplier`；游戏里交通面板"自行车倍数"滑块（0～5，默认 0.5，`src/ui/store.ts` 的 `DEFAULT_BIKE_MULTIPLIER`），记在本地存储和道路快照的交通设置里；URL `&bike=倍数` 只设本次初始值；`scripts/measure.mjs --bike 倍数`。

## 开关和调试

- `compileLaneGraph` 和 `LaneGraphCompiler` 的 `options.bikes` 为假时不编进自行车边：URL `&bikes=off`，`scenario-hash.mjs`、`measure.mjs` 的 `--bikes off`。关闭时没有自行车边，`bikeEdgeStart` 等于 `edgeCount`。
- 调试叠加层 `&overlay=bikes`：非机动车道边绿、自行车连接边橙、混行车道和混行车道之间的连接边品红；画在车道图转移给 Worker 之前，render 层只收到曲线，不依赖 sim。

路口里的防死锁兜底（[junction-yield](junction-yield.md)"兜底"）选中的车与自行车互相避让时，一直挪到冲突区边上（`junction/guard.ts`）。

## 统计

`measure.mjs --fields bikeBlock`（`src/sim/measure.ts` 的 `BikeBlock`，只读），机动车每步累计，车·秒：

- `carBlockedByBike`：紧挨着的前车是自行车、间距 ≤ 20 m，本车车速低于 6 m/s 且低于限速的 90%。
- `rightTurnWaitBike`：右转车在停止线前等冲突，或在右转连接边上低于 `waitSpeed`，且冲突连接边上有车尾未过冲突点的自行车。上界，不判断真正挡住它的车。

## 限制

- 行人绿灯刚亮时，已承诺驶入的自行车可能刹不住，压到横道上的人（`measure.mjs` 的 `crosswalkOverlapsBikes`，按自行车半宽 0.3 m 算）。
- 非机动车道的通行能力有限：出行量大时路口出口排满，排队沿非机动车道往回蔓延。

## 测试入口

`src/sim/graph/bikes.test.ts`（关闭时机动车部分逐项相同、自行车连接和冲突、骑行边、混行车道、禁行）；`src/sim/engine/biking/sideBySide.test.ts`（验收档：只开自行车，红灯驶入 0、路口里车身相交只剩少数几对）；`twoStage.test.ts`（二次过街的流向、等待点、不闯红灯）；`biking.test.ts`（出行生成、寻路、起终点、出发和到达、不可达、换图、边界出入口、横道掉头；验收档：30 分钟里没有自行车长时间停住）。
