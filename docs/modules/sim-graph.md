# sim/graph：车道图

目录 `src/sim/graph`。

## 职责

把路网（`RoadNetwork`）和几何缓存（`GeometryCache`）编译成不可变的车道图 `LaneGraph`：模拟引擎只读它，不读路网。车道图包含车道边、连接边、后继与前驱、连接边之间的冲突点、信号路口的相位表。

子页：[冲突点与优先方](junction-conflicts.md)、[步行网络](walk-network.md)。

## 对外契约

- 数据类型和常量：`src/sim/graph/types.ts`（`LaneGraph`，`EDGE_*`、`DIR_*`、`TURN_*`、`CONFLICT_*`、`RULE_*`、`SIGN_*`、`ROAD_CLASS_RANK`、`SOLID_ZONE_LENGTH`）。每个字段的含义以该文件的注释为准，本页不抄。
- 地图边界：`borderNodes`、`borderSide` 是落在地图边界上的节点和所在的边（`border.ts` 的 `findBorderNodes`，按节点位置算，每次打包整体重算），出入口识别据此标出对外出入口。
- 编译入口（`src/sim/graph/compile.ts`）：
  - `compileLaneGraph(network, cache, options?)`：全量编译；`options` 见 [bikes](bikes.md#开关和调试)。
  - `LaneGraphCompiler`：增量编译（同样可传 `options`），`compile()` 返回当前路网的车道图，`dispose()` 取消订阅。主线程的 `src/app/TrafficSim.ts` 持有一个实例，把结果转移给模拟 Worker。
- 查询（`src/sim/graph/query.ts`）：`edgeIndexByKey`、`successors`、`predecessors`、`pointAt`、`transferList`。热循环要用的版本由引擎自己写，不在这里。
- 稳定键（`src/sim/graph/stableKey.ts`）：车道 `s<路段>:<车道号>`，连接 `j<节点>:<进口路段>:<进口车道号>><出口路段>:<出口车道号>`。路网修改后按它把车辆映射回新图，所以键只由 id 和车道号组成，不含边编号。
- 不变量：
  - 同一份路网和几何，编译结果逐字段相同；增量编译与同一时刻的全量编译逐字段相同（`src/sim/graph/compile.fuzz.test.ts` 检查）。
  - 车道图编译后不再修改，除计数和 `keys` 外全部是 TypedArray，可整体转移给 Worker，转移后主线程那份不能再用。

## 语义

- **边编号**：先是全部机动车道边（路段 id 升序、车道号升序），再是全部机动车连接边（节点 id 升序），最后是[自行车边](bikes.md#车道图)（`bikeEdgeStart` 起）。`laneEdgeCount` 只数机动车道边，判断车道边用 `edgeKind`。
- **车道边**：一条路段的一条机动车道或非机动车道，沿行驶方向排列。路径取几何层的车道路径，去掉共线点后存入（`simplify.ts`；容差 1 cm，掉头连接 3 cm）；弧长沿用几何层算出的值，所以边长等于几何层路径长度。
- **左转的额外落点**（`edgeAlternate`）：几何层 `LaneConnection.alternate` 的连接边为 1。车辆选连接时与默认落点一样用，左转待转区里与同一条车道的主连接停在同一个等待点，寻路的短进口道惩罚不计它（[寻路](routing.md)"车道适配与短进口道"）。
- **掉头段车道边**（`edgeUturnZone`）、驶出车道上的汇入点（`edgeEntryS`）：有掉头段的进口道每条车道切成两条车道边，掉头连接汇入驶出车道中间，见[掉头段](uturn-zone.md#车道图)。
- **限速**：车道边取路段的 `speedLimitKmh`，没有则取横断面预设的限速（`segmentPart.ts`）。`edgeSpeedOther` 是小客车以外车型的限速：路段 `otherSpeedLimitKmh` 与上值的较小者。
- **舒适车速**（`comfortSpeed`、`edgeComfortStart`，算法 `comfortSpeed.ts`）：车道边上间距不超过 10 m 的采样点，取弯道和上坡（最大纵坡见 `climbGrade.ts`）所允许的车速；全不低于限速的边不存。用法见[车辆与跟车](vehicles.md#舒适车速)。
- **连接边**：路口内从进口车道到出口车道的一条路径，对应几何层的一个车道连接。连接边限速取进口、出口车道限速与按最小转弯半径换算的侧向加速度限速（`CONNECTION_LATERAL_ACCEL`）三者的最小值，`edgeSpeedOther` 同样取三者最小。
- **后继与前驱**：进口车道边 → 连接边 → 出口车道边。延续节点、分合流节点、分幅点、变宽点（`nodePart.ts` 的 `DIRECT_KINDS`）不生成连接边，前后车道边直接互为后继；这些节点上没有冲突、转向和控制方式。
- **相邻车道**（`edgeLeft`、`edgeRight`）：同一路段内紧挨着、同方向的两条机动车道，或非机动车道相邻两列（[列](bikes-columns.md)）。关系可单向：加速车道只能并入主线，减速车道只能从主线换入，辅助车道双向都行；变宽点收掉的车道只能并入它朝向一侧的相邻车道。进口道展宽的新车道只能从右侧相邻车道换入（[approach-widening](approach-widening.md#车道图)）。整段禁止变道（`noLaneChange`）的路段上基本车道之间没有相邻关系，附加车道和变宽点的车道不受影响。来源：[双幅快速路与匝道](../../.agents/notes/implemented/architecture/2026-10-30-双幅快速路与匝道.md)、[变宽相接](../../.agents/notes/implemented/architecture/2026-10-30-变宽相接.md)。
- **附加车道**（`edgeAux`）：路段上的附加车道（`RoadSegment.auxLanes` 的车道）为 1。主线车道数增减时附加车道与变宽点较宽一条的基本车道零长度直连，只按"从匝道沿零长度直连能走到"认不出哪些是附加车道，要用它（见 [ramp-driving](ramp-driving.md#车道分类)）。
- **变道窗口**：`edgeSolidStart` 起禁止变道；进口道实线区长度取路段的 `approachSolidLength`，没有则用 `SOLID_ZONE_LENGTH`。只有路口节点（不含 2 条臂的折角、断面过渡、分合流）前才有实线区；终点经延续节点通向路口时，实线区取自几何层 `approachLinks`，跨过接缝。附加车道与变宽点的车道用 `changeFrom`、`changeTo`、`endStop`。
- **冲突点与优先方**（`conflicts.ts`、`priority.ts`）：只在同一路口的两条连接边之间。出口车道相同是合流冲突，进口、出口车道都不同且路径相交是交叉冲突，进口车道相同（分流）只在涉及掉头时有冲突；进口、出口车道都不同的两条路径不相交但靠近到 `NEAR_PASS_DISTANCE` 内也算交叉冲突。优先方 `conflictWinner`（无信号）、规则 `conflictRule`、信号路口同时放行时的 `conflictSignalWinner`，取点和判定顺序见 [sim/graph：冲突点与优先方](junction-conflicts.md)。
- **路口控制**（`controlPart.ts`）：
  - 每条连接边带所属流向（`edgeMovement`）、进口让行标志（`edgeSign`，仅无信号路口）、左转待转区末端弧长（`edgeWaitStop`，左转红灯时车头不越过这里，自行车二次过街见 [bikes](bikes.md#路口规则)；无为 -1）、待行区起点（`edgeZoneStart`，几何层 `crosswalkExit`加 `WAITING_ZONE_END_MARGIN`）、待行区列宽（`edgeZoneColumnWidth`，决定自行车能否错开）。
  - 每条边带能走它的车型掩码（`edgeVehicleTypes`，位 i 为车型 i）：车道边去掉所在路段限行的车型（`bannedVehicleTypes`）；连接边与出口车道边的掩码取交，所以驶入限行路段的连接边也不让被禁的车型走；掉头连接还按 `uturnRadius` 只放最小掉头半径不大于它的车型（`uturnTypeMask`）。寻路图的后继掩码由它合成（[寻路](routing.md)）。
  - 生效的控制方式（信号灯或无信号、让行标志、配时方案）只由几何层的 `JunctionGeometry.control` 给出。
  - 生效控制方式是信号灯的路口（含没有 `control`、按道路等级自动装的，`signalAuto`）各占一个信号路口编号，按节点 id 升序。每个信号路口有相位表、流向表（驶入、驶出路段和转向）、相位差、是否感应控制、右转受灯控的进口道；全图的表按信号路口编号排列，用 `signalPhaseStart`、`signalMovementStart` 分段（`packSignals.ts`）；方案里已不存在的流向不进相位表。
  - 车道图只存方案；亮灯相位和感应延长由引擎推进（`docs/modules/sim-engine.md`，灯色判定在 `src/core/geometry/signalState.ts`）。数据模型和默认配时见[路口控制的数据与默认配时](../../.agents/notes/implemented/architecture/2026-10-29-路口控制的数据与默认配时.md)，模拟侧的用法见[信号灯和让行标志的模拟](../../.agents/notes/implemented/architecture/2026-10-30-信号灯和让行标志的模拟.md)。
- **增量编译**：中间结果按路段（`segmentPart.ts`）和按节点（`nodePart.ts`）缓存，几何变更事件里涉及的才重算，打包（`pack.ts`、`packSignals.ts`）仍是整图一次，数组每次新分配。失效只扩展一层：路段变了，它新旧两端的节点重算；节点变了，关联路段重算（实线区取决于终点路口的臂数）。编译抛错后下一次全部重算。

## 限制

- 打包是整图的，路网规模大时每次编译的分配量随之增大；性能阈值见 `src/sim/graph/perf.test.ts`。
- 冲突只有路口内连接边之间一种：路口外没有冲突；两个路口之间不共享冲突。
- `cache` 必须与 `network` 同步；`LaneGraphCompiler` 通过订阅 `GeometryCache` 的 `change` 事件得知变更，不读路网事件。
- 车道图里有人行横道和连接边穿过横道的位置（[行人过街](pedestrians.md)）。自行车的限制见 [bikes](bikes.md#限制)。

## 扩展点

- **新增每条边的属性**：在 `types.ts` 的 `LaneGraph` 加字段；在 `segmentPart.ts`（车道边）或 `nodePart.ts`（连接边）算出并放进中间结果；在 `pack.ts` 写入新分配的数组。同一次提交补 `compile.fuzz.test.ts` 能覆盖到的比较（增量与全量逐字段相同）。
- **新增节点种类**：几何层先给出路口几何。不需要连接边的（零长度直连）加进 `nodePart.ts` 的 `DIRECT_KINDS`；需要冲突和控制的走连接边路径。
- **新增冲突类型或优先规则**：`types.ts` 加 `CONFLICT_*` 或 `RULE_*`；检测在 `conflicts.ts`，判定在 `priority.ts`，同步更新 [冲突点与优先方](junction-conflicts.md)；引擎侧是否理解新类型见 `docs/modules/sim-engine.md`。
- **新增路口控制方式的数据**：`controlPart.ts` 和 `packSignals.ts`，字段加在 `LaneGraph` 的"路口控制"一节。
- 修改 `LaneGraph` 字段含义属于契约变更，引擎（`src/sim/engine`）和 `src/app/TrafficSim.ts` 都要同步检查。

## 测试入口

- `src/sim/graph/compile.test.ts`、`compileScenarios.test.ts`：逐场景检查边、后继、点和弧长（示例城市、双层道路只在验收档跑，见 `src/core/testing/tier.ts`）。
- `src/sim/graph/compile.fuzz.test.ts`：随机修改路网，增量与全量编译逐字段比较；验收档跑全部随机种子。
- `src/sim/graph/conflicts.test.ts`、`priority.test.ts`：冲突点与优先方。
- `src/sim/graph/control.test.ts`：控制方式、流向、相位、让行标志。
- `src/sim/graph/ramp.test.ts`、`transition.test.ts`、`seamApproach.test.ts`、`laneEditing.test.ts`：匝道与附加车道、变宽点、接缝进口道、车道编辑对应的边和相邻关系。
- `src/sim/graph/perf.test.ts`：编译耗时（性能测试，任务说明写明才跑）。
- 测试共用工具：`src/sim/graph/testing.ts`。
- 场景哈希：`node scripts/scenario-hash.mjs` 比较两份代码的车道图哈希，用于"逐位不变"的验收。
