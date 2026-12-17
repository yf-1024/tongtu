# 模块页：sim/engine（车辆模拟引擎、Worker 与 SimClient）

## 职责

在车道图（`src/sim/graph/`，编译产物，见 [architecture.md](../architecture.md) §11）上以固定步长推进车辆：生成、跟驰、换道、路口通行、信号、匝道汇入与分流、寻路与重新寻路，并输出渲染用的快照。引擎是不依赖 DOM 的纯类，能在 Node 中直接运行；Worker 与 `SimClient` 只负责线程间搬运；`src/app/TrafficSim.ts` 在主线程接线。

目录分工：

| 位置 | 内容 |
|---|---|
| `src/sim/engine/` 顶层 | 门面、状态、配置、运动、前车查找、车辆数组、生成、统计、换图迁移 |
| `src/sim/engine/demand/` | 出入口识别、排队、泊松到达、换图时出入口映射 |
| `src/sim/engine/junction/` | 路口放行、先到先走、让行、等待点、死锁兜底 |
| `src/sim/engine/signals/` | 定时与感应信号 |
| `src/sim/engine/ramp/` | 加速车道汇入 |
| `src/sim/engine/laneChange/` | 自由变道、强制变道、靠右 |
| `src/sim/engine/routing/` | 路线图、A*、车道适配、路线池、重新寻路 |
| `src/sim/worker/`、`src/sim/SimClient.ts`、`src/sim/snapshot.ts` | 线程边界与快照格式 |

子页：

- [车辆与跟车](vehicles.md)：车辆数组、车型、IDM、找前车、提前减速、防重叠、路段统计、调试不变量。
- [变道](lane-change.md)：强制变道、自由变道、靠右行驶、前瞻、车道尽头、横向偏移与朝向。
- [寻路](routing.md)：路线图、代价、A*、短进口道、路口里选连接、重新寻路、终点不可达。
- [出行生成与出入口](demand.md)：出入口、泊松到达、排队与放车、平均出行时间、换图时的出入口。
- [门](doors.md)：路段上的出发和到达点。
- [地块出行生成](parcel-trips.md)：地块按时段放出行、重力模型选目的地、按用时选方式。
- [换图](graph-change.md)：路网修改后车辆、路线、状态搬到新车道图。
- [路口通行](junction-yield.md)、[信号](junction-signals.md)、[行人过街](pedestrians.md)、[步行出行](walk-trips.md)、[自行车出行](bikes.md#自行车出行)、[匝道](ramp-driving.md)。

## 对外契约

### Simulation（`src/sim/engine/Simulation.ts`）

- 构造 `new Simulation(graph, Partial<SimConfig>, seed)`；步长常量 `STEP_SECONDS`（`src/sim/engine/config.ts`，0.1 s）。
- `step()` 一步的顺序：重置寻路额度 → 需求生成 → 紧急重新寻路 → 出入口放车 → 定期重新寻路 → 时间前进 → `moveVehicles` → 记录出行时间 → 路段统计 → （调试开关打开时）`checkInvariants`。
- `advance(simSeconds, maxSteps)`：不足一步的零头留到下次；超过 `maxSteps` 的部分丢弃（模拟变慢，不积压）。
- `setGraph(graph, splits)`：换图（[换图](graph-change.md)）。换图后 `engine` getter 指向新状态，调用方不得缓存旧的 `EngineState`。
- `addTrip`（参数必须是出入口节点 id，否则抛错）、`insertVehicle`（终点不可达返回 -1）、`setObstacle`：测试与调试用；前两者可带车型，默认小客车。
- `setDemandRate`、`setVehicleMix`、`setWalkMultiplier`、`setBikeMultiplier`、`stats()`（`SimStats`，车辆数和平均车速只算机动车）、`walkStats()`、`bikeStats()`：调参与只读查询。统计里的"每步耗时"是最后一步的实际耗时，确定性比较时除外。
- `vehicleInfo(id)`（`src/sim/engine/vehicleInfo.ts`）：只读，车辆不存在时返回 null。按编号逐个槽位查找，不建编号索引。剩余路线从所在有向路段（在连接边上时是出口车道所属的）到终点；剩余路程 = 所在边剩下的长度（在连接边上时再加出口车道全长）+ 之后每个路口里一条连接边的长度（取这两条有向路段之间最短的，延续节点处为 0，车辆驶进路口时剩余路程不跳高）+ 之后各有向路段的长度（各车道长度的平均）。路线作废时剩余路线为空、剩余路程为 null。自行车另给实际路线折线 `path`（所在列、实际连接边，画选中路线用）。另给停车原因 `wait`（`src/sim/engine/waitReason.ts` 的 `vehicleWait`：等红灯、路口里让行、等行人、等出口、排队、变道，附挡住它的车或横道；按上一步的路口状态和登记表只读重算，只为被查询的车算，重算后恢复统计计数）、限速、期望车速、累计停车时间 `stopSeconds`（低速时在 `integrate` 里累加）和延误 `delaySeconds`（每驶出一条边累加实际用时减边长除以期望速度，再加当前边的部分，不小于 0）。
- 单车追踪（`scripts/measure.mjs --what trace --vehicles 23,1320 --from 300 --to 420`，模拟秒、含两端）：每辆指定车每秒一行 JSON，字段见 `scripts/measure.mjs` 文件头的 `--what trace` 一段，行首带 `scene`、`seed`、`demand`、`signals` 标识；车不在路网上时输出一行 `state: "absent"`，同一辆车连续 absent 只输出第一行。取数只用 `vehicleInfo`、车道图边属性和 `pointAt`，只读，不改变模拟结果；单独给 `trace` 时不输出车流汇总行。
- 快照：`snapshotBytes()` 给出所需字节数；`writeSnapshot(buffer)` 容量不足时不写并返回 false，由调用方换更大的缓冲区。

### 快照（`src/sim/snapshot.ts`）

小端二进制，由 `SNAPSHOT_VERSION` 标识版本，依次为：头部（版本、时间、车数、累计步数、`STAT_FIELDS` 顺序的统计、路口延误与通过次数分段、不生成原因码、信号路口数、过街人数、人行道行人数、时刻和锁定）、车辆记录（`RECORD_FLOATS` 个 4 字节数：id、x、y、z、朝向、速度、车型；记录区补到 8 字节的倍数）、信号记录（节点 id、相位序号、阶段、相位已进行秒数，按节点 id 升序）、过街记录（横道上每个过街的人，见 [pedestrians](pedestrians.md#画面)）、人行道行人记录（人行道和转角上走的步行出行的人，只写 `setPeopleView` 范围内的，见 [walk-trips](walk-trips.md#画面)）。车辆按槽位顺序排列，两次快照之间顺序可能变，渲染层按 id 对应。每次 `advance` 请求完成后写一次，不是每步。渲染层经 `SnapshotView` 读取，在最近两份快照间插值。

### SimClient 与 Worker

- `src/sim/SimClient.ts`（主线程）：不自己创建 Worker，接收一个有 `postMessage` 和 `onmessage` 的对象（浏览器里是 Worker，测试里是同一进程里运行模拟的替身）。`init`、`updateGraph` 会 transfer 车道图，调用后主线程那份不能再用；`tick(realDt)` 每帧调用，上一次推进未返回时不发新请求，时间累计到下次，暂停时不累计，每次请求至多 `MAX_STEPS_PER_REQUEST` 步；`setSpeed` 取 0、1、2、4、6；`inspect(id, cb)`、`inspectWalker(id, cb)`、`inspectCrosswalks(node, cb)`、`inspectWalkLevels(cb)`、`inspectEdgeTraffic(cb)`、`inspectRoadUse(segment, cb)`、`inspectJunction(node, cb)`、`inspectLaneLoad(cb)` 回调按请求顺序触发，出错得 `null`；`lastError` 记最近一次 Worker 错误。
- `latest()`、`previous()` 供插值：`previous()` 的模拟时间早于 `latest()`。新快照与 `latest()` 同一时刻（1× 时多数请求不足一步）时只替换 `latest()`，`previous()` 保留更早的一份；时间不同时才轮换。
- 3 块快照缓冲区在线程间 transfer：一块在 Worker 写，主线程留最近两份；放不下时 Worker 按所需大小的 1.5 倍新分配。暂停或换图后强制取一次快照。
- `src/sim/worker/protocol.ts`：`ToWorker`（init、updateGraph、advance（带人行道行人的地面范围 `view`）、setDemandRate、setClockTime、setClockLocked、setVehicleMix、setWalkMultiplier、setBikeMultiplier、inspect、inspectWalker、inspectCrosswalks、inspectWalkLevels、inspectEdgeTraffic、inspectRoadUse、inspectJunction、inspectLaneLoad）与 `FromWorker`（snapshot、vehicleInfo、walkerInfo、crosswalkStats、walkLevels、edgeTraffic（两个数组的缓冲区转移过来）、roadUse、junctionStats、laneLoad（五个数组的缓冲区转移过来）、error）。出错时 error 消息把 advance 收到的缓冲区送回，客户端可以继续。`simHost.ts` 的 `createSimHost` 分发消息，`simWorker.ts` 只做入口转发。

### 主线程接线（`src/app/TrafficSim.ts`、`src/app/VehicleSelection.ts`）

- 换地图（读档、新建地图、测试场景、压力场景）时终止旧 Worker，新建 Worker、`SimClient` 和增量编译器 `LaneGraphCompiler`，编译后 `init`（带时刻，见 [day-clock](day-clock.md)）。
- 路网的 `change` 事件只做标记（`markDirty`）并累积切分记录；`frame()` 里在道路网格刷新之后、推进模拟之前，有标记就重新编译并 `updateGraph`，同一帧内的多次修改只编译一次。编译出错时状态栏提示，Worker 继续用原来的车道图。
- 每帧 `tick(dt)`，dt 用截断过的帧间隔；页面在后台时不推进，回到前台不补跑。`lastError` 变化时状态栏提示"模拟出错：…"，同一条只提示一次。
- URL 参数：`?seed=N`（默认 1）、`?demand=N`、`?uturn=比例`（掉头出行占小客车出行的比例，0 关闭）、`?checkInvariants=1`、`?junction=priority`、`?signals=off`（`readTrafficParams`）。
- 状态栏帧率旁显示「模拟 X ms · Y×」：Worker 在 `simHost` 里给每次 `advance` 计时、随 `snapshot` 消息的 `advanceMs` 送回；`SimClient.load()`（`src/sim/loadMeter.ts` 的 `LoadMeter`）统计最近约 1 秒的每步平均耗时和实际倍速（模拟时间前进秒数 ÷ 真实秒数），倍速变化时重新统计；和帧率同一时刻推给界面（`App.ts`，约 0.5 s 一次）。暂停显示「暂停」，实际倍速低于设定的 90% 时用提示色，快进期间不比较。引擎内的 `stats().stepMs`（最近一步耗时）只给开发面板。
- 同一处显示寻路耗时和等寻路车数：「模拟 X ms（寻路 Z）· Y×」，等寻路车数大于 0 时追加「· 等寻路 N」（提示色）。寻路耗时在 `RouteSearch.search`／`nearestGoal` 入口计时（`elapsedMs`），`simHost` 取 `advance` 前后的差随 `snapshot` 消息的 `routeMs` 送回，`LoadMeter` 按步平均。等寻路车数是 `Simulation.routeWaiting`：每步处理完改道队列、车辆移动之前，改道队列里仍有效的车数（`Rerouter.waitingVehicles`，去掉已离开的车和同时在两个队列里的重复）加上因额度用完没轮到的出入口数（`spawnFromQueues` 的返回值，每个出入口只算排头一辆），随 `snapshot` 消息的 `routeWaiting` 送回；`scripts/measure.mjs` 的行里也有 `routeWaiting`。
- 分析图层的查询见 [vehicles](vehicles.md)"分析图层"。
- 全城概况查询（整体车速比、延误前 N 名路口，`junctionStats.ts` 的 `trafficOverview`）见 [ui-components](ui-components.md)"信息面板概览页"。`inspectOverview` 的 `limit` 为 null 时返回全部有观测的路口，交通管理清单用；`simHost.ts` 在 Worker 消息入口校验它是 null 或非负整数。
- 路段用车与路口统计（`src/app/RoadAnalysis.ts`）见 [vehicles](vehicles.md)"路段用车与路口统计"。
- 选中车辆（或行人）时每 0.5 s（真实时间）以及每次 `updateGraph` 之后查询一次 `inspect`（行人 `inspectWalker`），更新路线和面板。
- 每帧把镜头看到的地面矩形（`CameraController.groundViewRect`，镜头高于 800 m 时为 null）交给 `SimClient.setPeopleView`，随推进请求四边各放宽 30 m 发出；超出上一次发出的范围时即使暂停也取一次快照。

## 语义

- 单位：米、秒、米/秒；流量为辆/小时。坐标沿用 [architecture.md](../architecture.md) §3。
- 快照中的 x、y、z 是车身中心（车头与车尾中点）并含变道横向偏移；朝向是车尾指向车头的方向角。车尾在上一条边上时，上一条边取连接边的进口车道、刚驶出路口的车的连接边或唯一的前驱，都没有时夹到本边起点。
- 车辆数组、车辆 id、车型见[车辆与跟车](vehicles.md)。
- 确定性：全部随机走 `src/sim/engine/random.ts` 的 `Random`，不用 `Math.random`；同图、同配置、同种子、同推进序列结果逐项相同。两条独立序列：出行序列 `new Random(deriveSeed(seed, DEMAND_STREAM))` 只给 `DemandGenerator` 的到达间隔、起点、终点、车型用；车辆序列 `new Random(seed)`（`EngineState.rng`）给个体参数、重新寻路抖动、换终点（`pickDest` 由调用方传入随机数）用。行人另有 `PEDESTRIAN_STREAM`（横道上随机到达）和 `WALK_STREAM`（步行出行）两条，自行车出行用 `BIKE_STREAM`。出行的时间、入口、目的地只取决于路网和流量设置，与车辆怎么跑无关（`demand/demandDecouple.test.ts`）。新增随机用途：取决于车辆行为的用车辆序列，只取决于路网和流量设置的用出行序列。车辆按槽位顺序处理；所有变道先于路口登记、按槽位顺序即时执行。
- 编号只在一次编译内有效：边、有向路段、出入口靠稳定键跨图对应，路段 id 永不复用。
- 出入口就是断头节点，机动车出行起终点只能是出入口（[出行生成与出入口](demand.md)）或门。
- 配置：全部在 `src/sim/engine/config.ts` 的 `SimConfig` / `DEFAULT_CONFIG`，本页不抄数值。模块私有常数写在各自文件顶部。

### 一步内的运动（`src/sim/engine/movement.ts` 的 `moveVehicles`）

变道（`LaneChanger.update`）→ 信号（`SignalController.update`）→ 路口（`JunctionControl.update`）→ 计算加速度（含 `JunctionGuard.compute`、前车查找、匝道 `softFloor`）→ 积分 → 过边（`crossEdges`）→ 防重叠。所有车用这一步开始时的位置算加速度，再统一积分。

- 跟驰、前车、提前减速、过边、防重叠：[车辆与跟车](vehicles.md)；变道：[变道](lane-change.md)（入口 `LaneChanger.consider`）。
- 每边按弧长排序的双向链表：`edgeLists.ts`；路段平均速度、流量、有向路段通行时间：`edgeStats.ts`（寻路读它）。

## 路口与信号（`junction/`、`signals/`）

入口 `JunctionControl.update(dt)`（`junction/control.ts`），每步登记、判定、兜底，再由 `guard.ts` 在加速度阶段补一道避让；灯色由 `signals/controller.ts` 的 `SignalController` 给出。规则、不变量和决策记录见[路口通行](junction-yield.md)、[信号](junction-signals.md)。

## 匝道（`ramp/`）

`ramp/rampMerge.ts` 的 `RampMerging` 由 `LaneChanger.ramp` 持有；加速车道汇入是强制变道，不是路口连接边。规则见[匝道](ramp-driving.md)。

## 寻路与换图

规则见[寻路](routing.md)、[换图](graph-change.md)。

## 限制

- 车型（小客车、小货车、大货车、大客车；车长、最大加速度、最高车速随车型）；舒适减速度、最小间距、车头时距不分车型；路口冲突判定的车宽、车长按车型。
- 出行起终点只能是出入口；出入口少于 2 个或不连通时不生成车辆，原因码为 `DEMAND_*`（`demand/demand.ts`）；出入口排队满（`gatewayQueueLimit`，每个出入口 500）直接丢弃出行；交通面板主统计在丢弃数大于 0 时显示"丢弃的出行"，开发者数据里一直有。
- 感应控制只看紧接停止线的那条进口车道边，进口车道短于检测距离时上游车不算请求；不用相位差。
- 冲突时间窗口基于运动学估计，靠余量、`guard.ts` 与死锁兜底收尾，兜底偶尔触发。
- 掉头与让行标志冲突按优先权，不按先后。
- 加速车道汇入在条件不成立时仍可能让后车急刹（统计“让行急刹”）。
- 变道、寻路、出行生成的限制见各子页。
- 车辆与模拟状态不进存档，读档后车流从零开始。
- 单步的长停顿来自垃圾回收，耗时与堆里存活对象的多少成正比；未在浏览器里测过。

## 扩展点

- 新配置项：`config.ts` 的 `SimConfig` 与 `DEFAULT_CONFIG`；`EngineState` 构造要用时在 `state.ts` 传入。
- 新车型：按[新增车型](../cookbook/add-vehicle-type.md)。
- 新统计或快照头字段：`Simulation.ts` 的 `SimStats` 与 `stats()`，`snapshot.ts` 的 `STAT_FIELDS`（有类型约束；注意头部 `HEADER_FLOATS` 是否放得下）、`SnapshotView` 读取方法；格式变化升 `SNAPSHOT_VERSION`。
- 新车辆级快照字段：`RECORD_FLOATS`、`recordViews`、`snapshotWriter.ts` 的 `SnapshotWriter.write`、`SnapshotView`、`src/sim/snapshot.test.ts`。
- 新 Worker 消息：`worker/protocol.ts`、`worker/simHost.ts`、`SimClient.ts`。
- 新控制方式：车道图编译（`src/sim/graph/`）加数据 → `SignalController` 加分支 → `signalRules.ts` 的 `conflictControl`、`entryHeld`、`isEntryHeld`、`isRed` → `routeDelays` → `stats.ts` 计数 → 快照字段。
- 新让行规则：`rules.ts` 的 `conflictsClear`、`signalRules.ts` 的 `conflictControl`、`arrival.ts`、`alternate.ts`、`guard.ts`。新等待点：`holds.ts`，并接入 `control.ts` 的 `register` 与 `decide`。
- 新特殊车道行为：`LaneChanger.special` 与 `consider` 的特殊分支。新目标车道规则：`Navigator.targetNeed`、`LaneFit`。新寻路代价项：`routing/` 的 `RouteCosts`。新重新寻路触发：`Rerouter.requestUrgent`、`requestPeriodic`。

## 测试入口

测试分档与写法见 [testing.md](../testing.md)。

- 总体：`engine/determinism.test.ts`（同输入逐项相同，含中途改路网）、`straightRoad.test.ts`（单车道通行能力、不重叠、不超速）、`vehicles.test.ts`（`VehicleStore`、`RoutePool`、`Random`）、`leader.test.ts`、`vehicleInfo.test.ts`、`recentTrips.test.ts`、`vehicleTypes.test.ts`。
- 车道选择：`laneChoice.test.ts`、`shortApproach.test.ts`、`seamLookahead.test.ts`、`laneDropAfterJunction.test.ts`、`transitionMerge.test.ts`、`laneEditing.test.ts`、`laneChange/approachBalance.test.ts`。`wrongLaneProbe.ts` 在模拟外逐步观察、按原因分类走错车道，仅测试与诊断用（进口道末端是路口或分流点，快速路分流点按 `navigator.ts` 的 `findDiverges` 同样的条件认）；`src/sim/demoCityLoad.test.ts`、`src/sim/interchanges.test.ts` 用它。
- 换道：`laneChange/` 下 `overtake`、`keepRight`、`merge`、`bodyOverlap`、`grid`。
- 寻路：`routing/` 下 `routing`（含 A* 与 Dijkstra 对照）、`nearestExit`、`uturn`、`rerouteCommitted`。
- 换图：`graphChange.test.ts`、`graphChangeOverlap.test.ts`、`segmentSplit.test.ts`、`demand/gatewayMoves.test.ts`。
- 需求：`demand/demand.test.ts`、`demand/demandDecouple.test.ts`。
- 路口：`junction/` 下 `firstCome`、`yield`、`stopSign`、`alternate`、`bodyWidth`、`uturnBodyOverlap`。
- 信号：`signals/` 下 `controller`、`actuated`、`crossing`、`greenWave`、`mainMinor`、`routeDelay`、`snapshot`、`waitingZone`、`straightWaitingZone`。
- 匝道：`ramp/` 下 `entry`、`exit`、`exitQueue`、`transition`、`weave`、`edit`。
- 线程与快照：`src/sim/snapshot.test.ts`、`src/sim/SimClient.test.ts`。
- 大规模与性能：`src/sim/demoCity.test.ts`、`src/sim/demoCityLoad.test.ts`（验收档）、`src/sim/perf/perf.test.ts`（40 × 40 网格、1 万辆车，另有加默认倍数行人和自行车的一项，场景 `perf/scenario.ts` 用 Vite 打包后放进 worker_threads 运行，量的是与浏览器 Worker 相同的打包代码；升温阶段每步最大值也有上限；阈值按机器速度换算）、`src/sim/perf/opCounts.test.ts`（操作次数回归）。
- 车身相交：`src/sim/engine/testing.ts` 的 `bodyOverlaps`（只看车身完全在车道边上的车）与 `OverlapCensus`（全部车两两相交按位置分类计数）都按快照里的位置和朝向画车身矩形（车长 × 1.8 m，各边内缩 5 cm），上下两层（高程差 > 2 m）不算。
- 各子目录的 `testing.ts` 是共用测试工具，不是测试。
