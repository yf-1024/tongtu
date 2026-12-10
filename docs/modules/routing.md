# 模块页：sim/engine 寻路

[sim/engine 主页](sim-engine.md)的子页：路线图、路线代价、A*、车道适配与短进口道、路口里选连接、重新寻路、终点不可达。实现在 `src/sim/engine/routing/` 和 `navigator.ts`。

## 路线图（`routing/routeGraph.ts`）

- 顶点是有向路段（路段 id × 方向），边是路口里存在机动车道连接的转向；延续节点处前后两条车道直接相连，转向记为 `TURN_NONE`（代价 0）。只由车道图决定，每次编译后建一次。
- 寻路只到有向路段，车道在局部由变道决定（[变道](lane-change.md)"目标车道"）。
- `succLanes`：每个转向由 u 的哪几条车道接出（掉头段记在前一段车道上）。
- 自行车不用这张图，路线是车道边序列，见[自行车出行](bikes.md#自行车出行)。

## 路线与路线池（`routing/routePool.ts` 的 `RoutePool`）

- 每辆车的路线是有向路段序列，存在共享路线池里，车辆记 `routeStart`、`routeLength` 和游标 `cursor`；游标指向车辆所在车道边（在连接边上时是它的出口车道）所属的有向路段。
- 路线池由固定大小的块组成（每块 2^16 个数），一条路线只放在一块里。新路线不比旧路线长时原地覆盖，否则追加到当前块末尾；放不下时，在用最少的块不到一半在用就压紧后接着用，否则新增一块。一条路线最长 2^16 个有向路段，超过时抛错。

## 代价与 A*（`routing/astar.ts` 的 `RouteSearch`）

- 按车型跳过转向：后继记录能走的车型（`succVehicleTypes`，各边 `edgeVehicleTypes` 的并），搜索跳过本车不能走的（半径不够的掉头、驶入限行路段）。
- 经转向 k 从 u 进入 w 的代价 = `dsTime[w]`（[车辆与跟车](vehicles.md)"路段统计"）× 代价系数 + `turnExtra[k]` + 转向惩罚（`turnPenalty*`，延续 0）+ 路口等待 + 短进口道惩罚；起点路段不计，后几项不乘系数。`turnExtra[k]` 是 u 上接到 w 的最快车道超出 `dsTime[u]` 的通行时间（≥ 0），转向车道的排队不被平均掉；第一跳限定了车道时不加（[寻路考虑拥堵](../../.agents/notes/implemented/feature/2026-11-29-寻路考虑拥堵.md)）。
- 代价系数（`routeCostFactor`）在 1 ± `routeFactorSpread` 内，由车辆的寻路种子和 `directedSegmentKey(w)` 经 splitmix32 混合算出。种子生成车辆时取、之后不变，换图后系数也不变。
- 路口等待（`RouteCosts.edgeDelay`）：信号路口按配时的平均红灯等待，停车让行的进口加 `stopSignRouteDelay`（`signals/controller.ts` 的 `routeDelays`）。
- 启发函数：终点是出入口的驶入路段时用这个终点的**下界表**（`routing/goalBounds.ts` 的 `GoalBounds`），否则用直线距离 × 系数。
  - 下界表：从终点反向做一次 Dijkstra，进入有向路段 w 的代价取 w 的通行时间 × 代价系数下限 + 转向惩罚 + 路口等待（不计转向的额外代价、短进口道惩罚和车型限制）；表里为 Infinity 的不展开。表第一次用到时算，沿用 `routeBoundRefresh` 秒（按 `EdgeStats.version` 计）后重算，沿用期间变快的路段会被高估。
  - 直线距离的系数取所有转向 u → w 中（w 的长度 / 限速 × 代价系数下限 + 转向惩罚）/ w 两端节点直线距离的最小值。不高估、满足三角不等式。掉头出行去途经路段（不是出入口）的那一段寻路用它。
- 优先队列是分桶队列（`bucketQueue.ts`）；终点已入队后，键大于终点键的顶点不入队。缓冲区在构造时按顶点数分配，每次查找只用查找编号区分新旧数据，不清零、不分配。
- `nearestGoal`：不带启发函数的单源搜索，找代价最小的能到的出入口（见下文"终点不可达"）。

## 车道适配与短进口道（`routing/laneFit.ts` 的 `LaneFit`）

- 给出：从哪条车道能进入路线的下一条有向路段、要跨几条车道（`lanesToTarget`，沿相邻车道到不了时为 `NO_TARGET`），以及变道窗口终点（`windowEnd`：实线区起点和车道尽头的较小者）。变道和寻路共用，结果只取决于车道图。
- 短进口道：变道窗口（末端接路口的车道边到实线区起点，取最短的一条）短于 `mandatoryDistance + mandatoryPerLane` 的有向路段。变道在它之前按再下一个转向选车道（`targetNeed`）。
- 经主辅路进出口驶入的有向路段（`openingDs`：某条车道既有直行、又有横移连接驶入它）同样按再下一个转向选车道，下游被新增车道再切一段时多看一层（`deep`）。主辅路同属一个有向路段，分隔带两侧不能变道，只看"能不能进入"选不出直行还是横移；这一侧都接不上再下一段时 `targetNeed` 为 `NO_TARGET`。
- 车道分组（`groupCount`、`groupOf`、`splitDs`、`groupTrans`）：有向路段的车道被分隔带分成互不相邻的几组（主辅路的辅路和主路）时，组间不能变道。分成几组的有向路段 u 按 `openingDs` 同样的方式用再下一个转向选车道（`targetNeed`、`bestToward`）。`groupTrans[k × 8 + 上游组]` 是经转向 k 能落进的下游组（位掩码）。
- 分组惩罚（`astar.ts` 的 `GROUPS`）：顶点记路线到达时可能在的组（沿父顶点按 `groupTrans` 推）；某一步没有一组接得上下游（只有辅路车道的支路驶入组合路段、之后要在辅路车道上直行）时按 `NO_TARGET_PENALTY` × `turnPenaltyShortLane` 计，之后哪一组都可能。起点取限定的第一跳车道所在组，否则全部组；同样只按代价最小的父顶点记组。
- 短进口道惩罚（`shortfall`）：路线从 p 经短进口道 u 驶入 w 时，在 p 上选最好的车道、驶入 u 后仍要跨而且来不及换完的车道数 × `turnPenaltyShortLane`。从 p 的任何车道驶入 u 都接不上 w（被主辅分隔带隔开；`openingDs` 的 u 除外）时，不管 u 短不短都按 20 条车道 × `turnPenaltyShortLane` 计，路线改走能走的幅。p 也是短进口道时（两段短进口道相连），车在 p 上停在哪条车道由从 p 的父顶点 pp 驶入时落在哪条决定，另按 pp 算一次（`chainShortfall`：在 pp 上选最好的车道，驶入 p 后到能接上 w 的车道仍要跨、而且 p 的窗口里来不及换完的车道数），取两者中大的。两者只按默认落点算，不计左转的额外落点（`LaneGraph.edgeAlternate`，`landing` 的 `defaultOnly`）；驶入之后的车道选择（`targetNeed`）仍按车辆实际的取法。车辆选连接仍用额外落点（下一节）。惩罚取决于 u 的父顶点（和祖父顶点），所以搜索结果不保证最短：u 只按代价最小的父顶点展开。两者按边平铺缓存（`shortfallCache`、`chainCache`，下标规则见 `laneFit.ts`）。

## 路口里选连接（`navigator.ts` 的 `Navigator.next`）

- 在能进入路线下一条有向路段、本车车型能走（`edgeVehicleTypes`）的后继里，取出口车道离"再下一个转向的目标车道"最近的（要跨的车道最少），相同取边编号最小的。再下一条有向路段经主辅路进出口驶入（`openingDs`）时，"目标车道"按再下一个转向两级判断（`targetNeed`）。左转的额外落点（[路口的车道连接与控制](junction-control.md)"默认规则"）也在这些后继里：唯一的左转车道驶入短进口道后紧接着右转时，车直接落在靠右的出口车道。臂进环时按还要绕几段环道选环道车道（`ringWant`，见环岛页）。
- 没有后继能进入下一条有向路段（走错车道），或路线已作废时，沿本车道按"直行（含延续）、右转、左转、掉头"的顺序取第一条，不看车型（车必须有去处）。
- 掉头段车道边（`edgeUturnZone`）不进寻路图；同一有向路段内驶入它时路线游标不前进，走错车道留到驶入连接边时判定（见[掉头段](uturn-zone.md#引擎)）。
- 找前车和驶入下一条边用同一个函数，车辆看到的前方和它实际走的一致。结果只取决于边、路线上的下三个有向路段和车型，每辆车缓存两条最近的结果。

## 掉头出行（`routing/viaRoute.ts` 的 `ViaRoute`）

- 出行起终点只能是出入口，沿最短路线几乎不需要掉头；掉头出行（[出行生成](demand.md)）带一个途经掉头点：路线 = 起点 → 有向路段 A → 掉头 → A 的对向路段 B → 终点。A、B 是同一路段的两个方向，A 到 B 有小客车能走的掉头转向（路口的掉头段、路段中间的掉头开口）；这样的对在 `ViaRoute` 构造时从路线图扫出。
- 出发时（`plan`）从候选序号起依次试最多 3 个对：起点到 A 的有向路段数不超过 `uturnMaxLegSegments`，且起点到 A、B 到终点都有路线才成功；B 到不了终点时改去从 B 出发最近的出入口（`nearestGoal`，常是来路的出入口）。都不成功就按普通出行。两段各占一次寻路额度。
- 车辆记 `viaFrom`、`viaTo`。重新寻路（`Rerouter.routeVehicle`）在车驶入 `viaTo` 之前保持这个途经点，已承诺的连接边照常保持；起点到 A 或 B 到终点走不通时清除途经点、按普通路线走。车驶入 `viaTo`（`movement.ts` 的 `crossEdges`）和换图时清除。
- 驶入掉头连接边的次数记在 `EngineState.uturnPasses`，掉头出行放出的车数记在 `uturnTrips`，`scripts/measure.mjs` 输出；不进快照。

## 重新寻路（`routing/rerouter.ts` 的 `Rerouter`）

- 触发：
  - 紧急（`requestUrgent`）：走错车道、换图后路线作废；车速低于 `waitSpeed` 累计 `waitReroute` × 2^n 秒（n 为车动起来后已触发的次数，计时随之清零）。
  - 定期（`requestPeriodic`）：间隔 `rerouteInterval` × (1 ± `rerouteJitter`)，抖动取车辆随机序列。
- 换路阈值（`keepsRoute`）：终点没换、原路线没作废时，新路线比原路线剩下部分（`RoutePool.copyRemaining`）的代价（`RouteSearch.pathCost`）省不到 max(`rerouteMinGainRatio` × 原代价, `rerouteMinGain`) 就不换；原路线接不上所在车道、已承诺的连接边时总换。
- 额度：每步 `routeBudget` 次寻路，依次给紧急队列、出入口放车、定期队列；没轮到的留在队列里，车辆暂沿原路线行驶。
- 起点限制：车头已在实线区里时第一个转向只能走所在车道的后继；其他位置（包括在连接边上）不限制，接不上的由强制变道解决。
- 已承诺通过某条连接边的车（所有路口）保持这条连接，从它的出口车道寻路；从那里到不了终点时才从所在车道寻路。
- 统计：`reroutes` 中路线变了的计 `rerouteChanges`（不进快照）；代价低估、路线分布见 `measure.mjs --fields costGap,routeShares`。

### 终点不可达

按顺序尝试，前一步成功就停：

1. 换终点：所在有向路段直通一个出入口（例如走错车道驶进了断头路）时改为那个出入口，否则在起点能到达的其他出入口中随机选一个（`pickDest`，取车辆随机序列）。
2. 车头在实线区里时，按编号依次找一个能到的出入口（`anyReachable`）：在实线区里只能沿所在车道驶出，随机换的终点多半也到不了。
3. 从所在位置（同样的车道限制）做一次 `nearestGoal`，改去代价最小的能到的出入口，出发地只在别处都到不了时才选；计入寻路额度和 `nearestExitReroutes`。典型情况是快速路上错过最后一个出口的车。
4. 都失败时移除车辆，计 `unroutable`。

## 限制

- 1 万辆车的性能场景里寻路约占每步耗时的四分之一（`scripts/measure-sim.mjs`）。网格上等长路线多，下界表按系数下限算，一次寻路仍展开约 1000 个顶点。
- 出行率很高（每分钟 3000 次、约 3 万辆车）时等待重新寻路的请求会积压数千个，期间车辆按旧路线行驶。
