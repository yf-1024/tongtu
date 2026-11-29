# 模块页：sim/engine 车辆与跟车

[sim/engine 主页](sim-engine.md)的子页：车辆状态、车型、跟车、找前车、积分与防重叠、路段统计、调试不变量。理由见[车辆模拟架构](../../.agents/notes/implemented/architecture/2026-10-29-车辆模拟架构.md)。

## 车辆状态

- 每个属性一个 TypedArray（`src/sim/engine/vehicles.ts` 的 `VehicleStore`）。槽位编号就是数组下标；删除的槽位进空闲表，下次添加时复用；容量不够时按两倍增长。热循环只读写这些数组，不分配对象。
- 车辆编号（`store.id`）从 1 递增、永不复用，换图后不变；渲染层按编号对应两份快照里的同一辆车。
- 位置：`store.s` 是车头在所在边上的弧长。新车车尾放在车道起点；到达终点指车头到达终点车道末端。
- 路线是有向路段的序列，存在共享路线池里（见[寻路](routing.md)"路线与路线池"）。车道级的走法不存，每次按路线算出。
- 个体参数在生成时定（`spawning.ts` 的 `initVehicle`）：车型，期望速度系数（`speedFactorMin`～`speedFactorMax`），车头时距（`idmHeadway` × (1 ± `headwaySpread`)），寻路种子，第一次定期重新寻路的时刻。这些参数取车辆随机序列（主页"确定性"）。

## 车型

- 车型编号和尺寸在 `src/core/vehicleTypes.ts`（`VEHICLE_SPECS`），最大加速度和最高车速在 `src/sim/engine/vehicleTypes.ts`（`VEHICLE_DYNAMICS`）。数值以代码为准。
- 期望速度 = min(所在边限速 × 个体系数, 本车型最高车速)（`VehicleStore.desiredSpeedOn`）；小客车取 `edgeSpeed`，其余车型取分车型限速 `edgeSpeedOther`（路段的"除小客车外"限速，没有时等于 `edgeSpeed`）。寻路的通行时间不分车型。IDM、前方弯道限速、路口到达时间估计、感应信号、变道和并线的运动学判断都用本车的期望速度、加速度和车长。
- 自行车（`VEHICLE_BIKE`）排在机动车之后，`MOTOR_TYPE_COUNT` 之前的是机动车；只在自行车边和混行车道上走（[sim/graph](sim-graph.md#语义)的"自行车边"），交通组成不含它，出行生成不产生自行车。
- 最小掉头半径 `minUturnRadius`（小客车 3、小货车 7、大型车 12 m）：掉头连接半径不够的车型不走，寻路和路口选连接都跳过（[寻路](routing.md)）。
- 限行：路段的 `bannedVehicleTypes` 进车道图的车型掩码 `edgeVehicleTypes`（[sim/graph](sim-graph.md)），寻路和路口选连接跳过；起点路段禁止本车型的出行不放车，计入 `unroutable`（`spawning.ts`）。路网修改后路线经过新被禁转向的车，换图时路线作废（`routeRemap.ts` 检查转向的车型掩码）。已在被禁路段上的车照常驶离；路线作废时沿本车道的默认去向不看车型。
- 货车（`isTruck`：小货车、大货车）自由变道用更大的靠右偏好 `truckKeepRightBias`（[变道](lane-change.md)"靠右行驶"）。
- 最大加速度按真实车辆标定（小客车 0→100 km/h 约 12.6 s；依据、各车型数值和加速车道所需长度见[决策记录](../../.agents/notes/implemented/feature/2026-11-24-车辆加速度按真实车辆标定.md)）。IDM 的加速度随车速按 (v/期望速度)⁴ 下降，期望速度低于车型最高车速时（限速低的路段）加速度下降得更早。
- 舒适减速度（2.0 m/s²）、最小间距、车头时距不分车型；路口冲突判定的车宽用全局的 `junctionBodyWidth`。
- 交通组成 `vehicleMix`（只含机动车，长度 `MOTOR_TYPE_COUNT`）按比例在出行生成时抽车型（见[出行生成与出入口](demand.md)）。模拟默认只有小客车；游戏里由 app 传入玩家设置的组成（初始值 `DEFAULT_VEHICLE_MIX`）。

## 跟车

- IDM（`idm.ts` 的 `idmAcceleration`，纯函数）：参数 `idmDecel`、`idmMinGap`、`idmDelta`、车头时距，最大加速度按车型；期望速度见上。
- 积分：弹道式（`movement.ts`）；速度降到 0 的那一步只走到停下的位置，速度不为负。一步内所有车用这一步开始时的位置算加速度，再统一积分。
- 加速度取 IDM 与以下上限中的最小值：前方限速更低的边、不从右侧超车（[变道](lane-change.md)"靠右行驶"）、强制变道让到目标车道车后（`mergeGap`/`mergeSpeed`）、路口避让的虚拟前车、匝道汇入的让行（[匝道](ramp-driving.md)）。

### 找前车（`leader.ts` 的 `LeaderFinder`）

- 先在本边上找；本边没有时沿车辆自己的路线向下游找，查找距离 max(`leaderRangeMin`, 车速 × `leaderRangeTime`)，连接边上的车也算。向下游走的边由 `Navigator.next` 给出，与车辆实际驶入的边一致。
- 分流处：除了路线上的下一条边，同一分流点其他后继边上车尾还没离开分流点的车也算前车。没有这一条时，跟在刚拐向另一条连接的车后面会追尾。
- 停车点（边上的障碍、车道尽头、车辆自己的停车点，例如路口等待）当作车尾在该弧长处的一辆静止前车。路口的停车点在停止线之后，找到的停车点不比边终点近时继续向下游找。
- 车道尽头在车头之后（换图使车道变短）时间距为负，车按最大程度制动停住，不驶过车道尽头。
- 掉头段里的掉头汇入、横穿的车道上，另有汇入让行和让出横穿区的停车点，见[路口掉头段](uturn-zone.md#引擎)。

### 前方限速更低的边（`movement.ts`）

IDM 的期望速度只取所在边的限速，转弯的连接边限速低得多。所以路线前方限速更低的边对加速度另设上限：

- 车速高于该边期望速度、距离进入 v²/b 以内时，按"匀减速到该边期望速度"所需的减速度减速，开始时不超过 b/2，到该边起点时恰好降到期望速度。
- 车速还没超过（例如在停止线前停车后起步）时，加速度不超过"下一步之后仍能按 b 减到期望速度"的值。

### 舒适车速

实现在 `movement.ts` 的 `comfortHere`、`comfortAhead`。车道边上弯道、陡坡处的车速低于限速（[sim/graph](sim-graph.md)"舒适车速"，`LaneGraph.comfortSpeed`，按弧长均分的采样点）。引擎按位置取值，不封顶：

- IDM 的期望速度取 min(边的期望速度, 当前位置前后两个采样点的舒适车速)；
- `slowEdgeLimit` 另往前看本边和后继边的采样点，车速高于采样点舒适车速时，按"匀减速到该点"所需的减速度减速（不分车型）。

### 驶过边终点与防重叠

- 车头驶过边终点的车进入 `Navigator.next` 给出的下一条边；路线走完时到达终点并移除。所在车道接不上路线的下一条有向路段时沿本车道通过路口，再紧急重新寻路（`wrongLaneReroutes`）；路线作废的车开到没有后继的车道末端时移除（`lostVehicles`）。
- 在有车道尽头的边上驶过尽头不算完成出行，计入 `laneEndRuns` 并移除。
- 防重叠：数值上车头越过前车车尾时，把车夹到前车车尾，速度不超过前车，并计数。正常场景下计数为 0，测试断言。

## 路段统计（`edgeStats.ts` 的 `EdgeStats`）

- 平均车速：车辆驶出一条边时，把"边长 / 在边上的时间"按 0.25 的权重计入指数滑动平均；没有观测时等于限速。
- 每 `edgeStatsInterval` 秒另做两件事：没有车的边按时间常数 `edgeStatsTau` 回到限速；在边上已停留 t 秒还没驶出的车，把平均车速限制在"边长 / t"以内。没有前者，曾经拥堵、之后没人走的路一直被当作拥堵；没有后者，堵死的路在有车驶出之前看不出拥堵。
- 流量：每秒驶出数的滑动平均（时间常数 `edgeStatsTau`）。
- 有向路段通行时间 `dsTime`：路段长度 / 各车道平均车速的平均值，车速夹在 [`routeMinSpeed` = 0.2 m/s, 限速]，供寻路使用。下限原来是 2 m/s，排队 5 分钟和 30 分钟在寻路眼里一样，过饱和时车持续涌向堵着的路（[寻路考虑拥堵](../../.agents/notes/implemented/feature/2026-11-29-寻路考虑拥堵.md)）。
- 转向的额外代价 `turnExtra`：同时更新，见[寻路](routing.md)"代价与 A*"。

## 调试不变量（`invariants.ts` 的 `checkInvariants`）

- 检查：同一条边上不重叠、两辆车不同时占用同一个交叉冲突点（车身 [车头 − 车长, 车头] 覆盖冲突点）、车速合法、所在边与路线一致、不越过车道尽头。只计数不抛错，结果在 `Simulation.invariants` 和统计的 `invariantViolations` 里，测试断言为 0。
- `debugInvariants` 打开时 `step()` 每步检查，计入每步耗时；所以性能测试不打开它，而是在 `step()` 之外每 10 步调用同一个检查函数。游戏里默认关闭，URL 参数 `?checkInvariants=1` 打开。
