# 步行出行

行人按出行在[步行网络](walk-network.md)上从起点走到终点，到人行横道时交给[行人过街](pedestrians.md)等灯、起步、过街，走完横道接着走。依据提案[行人和自行车全路径出行](../../.agents/notes/proposed/feature/2026-11-19-行人和自行车全路径出行.md)第 2、3.1 节，取舍见[步行出行](../../.agents/notes/implemented/feature/2026-11-19-步行出行.md)。

## 职责

| 位置 | 内容 |
|---|---|
| `src/sim/engine/walking/walking.ts` | `Walking`：出行生成、出发时寻路、事件驱动的移动、过街接入、换图、统计（`WalkTripStats`） |
| `src/sim/engine/walking/walkPlaces.ts` | `WalkPlaces`：起终点的候选位置和按距离抽终点；`walkPointAt`、`walkNearest` |
| `src/sim/engine/walking/walkSearch.ts` | `WalkSearch`：步行网络上的 A* |
| `src/sim/engine/walking/walkerSnapshot.ts` | `writeWalkers`：人行道行人写进快照；`walkerInfo`：选中行人的查询 |
| `src/render/pedestrians/`、`src/app/VehicleSelection.ts` | 画人行道上的人、点选行人（见"画面"） |
| `src/sim/engine/walking/eventHeap.ts` | `EventHeap`：按走到边末端的时刻排的最小堆 |
| `src/sim/engine/walking/crowding.ts` | `Crowding`：每条人行道、转角边上的人数、平均人数；`crowdSpeedCap`、`serviceLevel` |
| `src/sim/engine/signals/controller.ts` 的 `crosswalkRouteWaits` | 信号横道的预计等待（寻路代价） |

`EngineState.walking` 在打开行人（`SimConfig.pedestrians`）并且车道图有 `walk` 时建立，每步在 `Pedestrians.update` 之前调用 `Walking.update`。

## 出行生成

- **出行率** = 步行倍数（`SimConfig.walkMultiplier`）× 机动车出行率（`demandPerMinute`），泊松过程到达。倍数为 0 时不生成出行、不取随机数。
- **起点**：每段路每侧人行道切成不超过 25 m 的小段，权重 = 长度 × 道路等级系数（主干路 3、次干路 2、支路 1）；按权重抽一小段，再在段上均匀抽位置。
- **终点**：先抽直线距离 d（对数正态，中位数 500 m，截断在 100～2000 m），在小段中点离起点 [0.8 d, 1.2 d] 的小段里按权重抽，没有就放宽到 [0.5 d, 2 d]，仍没有计"没有合适终点"，不出发。
- **人**：自由步速（`Person.free`）在 1.1～1.5 m/s 均匀抽，人行道上的实际速度见"通行能力"，过横道时也按这个速度；另抽一个个体种子。
- **人数上限**：行人数达到 `MAX_WALKERS`（30 万）后不生成新出行，计入 `overflow`，面板显示"行人太多而放弃"并提示一次；人走完后恢复。
- 随机数只用自己的序列 `WALK_STREAM`，不影响机动车和泊松过街的人。

## 寻路

出发时寻路一次，路线是步行网络边和方向的序列（`routeItem`）。不可达时放弃并计"不可达"，不换终点重抽。

- 代价（秒）：人行道、转角 = 长度 ÷ 自由步速 × 个体系数（不计拥挤）；横道 = 长度 ÷ `WALK_SPEED` × 个体系数 + 预计等待。
- 个体系数按（个体种子，边）散列到 0.9～1.1，同一对起终点的人不全走同一条路。
- 预计等待 = 行人红灯² ÷ (2 × 周期)，红灯 = 周期 − 放行这条横道的相位绿灯之和（与机动车 `routeDelays` 同一算法）；斑马线为 0；`Pedestrians.people` 里为 null 的横道（信号路口里没有相位放行）不能走。
- 启发值 = 到终点的直线距离 ÷ 本人速度 × 0.9。

## 移动

一维匀速：人在一条边上的位置 = 进入时已走的距离 + 速度（`Person.speed`，进入这条边时定）×（t − 进入时刻）。只在走到边末端（或终点）时处理一次，`EventHeap` 按这个时刻排，每步弹出到时的人，开销与人数无关。

- **到横道**：以 `Walker`（`person` 为人的编号）进入 `Pedestrians` 这条横道的 `waiting`（`Pedestrians.arrive`），等灯、起步、让行都按[行人过街](pedestrians.md#起步)。走完横道时 `Pedestrians` 把（人，走完的时刻）记进 `finished`，下一步开头 `Walking` 取出，接着走下一条边。
- **预告到达**：人走上横道前的那条边时登记预计到达时刻（`Pedestrians.announce`），横道的 `next` 取最早的一个，车辆让行据此预判。
- **到终点**：计完成，绕行系数 = 实际走过的路程 ÷ 起终点直线距离。

## 画面

- **快照**：`Simulation.writeSnapshot` 调 `writeWalkers`，把不在横道上的人写进人行道行人记录区（格式见 `src/sim/snapshot.ts`）：编号、快照时刻的位置（人行道中线，沿走向右侧法向加横向偏移 =（外观编号低 16 位映射到 [−0.5, 0.5)）×（有效宽度 − 0.7 m））、走的方向、速度、在这条边上已走的距离、外观编号（`personLook`）。横道上的人由 `Pedestrians.writePeople` 写横道记录，带人的编号；外观编号对步行出行的人按编号散列，对随机到达的人按到达时刻散列。
- **视野**：只写 `Simulation.setPeopleView` 范围内的人，null 时不写；默认不裁剪。游戏里每次推进由主线程给出镜头看到的地面矩形，镜头比目标点高出 800 m 以上时为 null（见 [sim-engine](sim-engine.md)"主线程接线"）。`snapshotBytes` 按全部人数留空间。
- **摆位**（`peoplePlacement.ts` 的 `placeWalkers`）：显示时间早于快照时刻时沿走向往回推 (快照时刻 − 显示时间) × 速度，不超过在这条边上已走的距离；z 抬高人行道高度。与横道上的人一起由 `PedestrianRenderer` 画，同一套模型和实例矩阵。
- **点选**：`VehicleSelection.pickAt` 光标下没有车时找人（`PedestrianRenderer.pick`，瞄准人身中部，容差 max(0.6 m, 10 像素)），只能选步行出行的人。选中期间每 0.5 s 查询 `Simulation.walkerInfo`（Worker 消息 `inspectWalker`）：状态（步行中、等灯、过街中）、速度、出发时刻、起终点、从当前位置到终点的路线折线（沿人行道、转角、横道中线）和剩余路程。路线和起终点标记用 `RouteOverlay`，面板用车辆面板（"行人 #编号"），可以跟随；查询为 null（到达终点或被移除）时面板显示"已到达终点或已移除"。

## 通行能力

取舍见[人行道和横道通行能力](../../.agents/notes/implemented/feature/2026-11-19-人行道和横道通行能力.md)。

- **人行道降速**：人走上人行道、转角边时，人均面积 A = max(长度, 10 m) × 有效宽度 ÷ 这条边上的人数（含自己），速度 = min(自由步速, `crowdSpeedCap(A)`)，走完这条边前不变。速度上限按 CJJ 37 表 4.5.2 插值：A = 0 → 0.3、0.5 → 0.8、1.2 → 1.0、2.0 → 1.1、4.0 → 1.5 m/s，A ≥ 4.0 不限。横道边不计人数。
- **服务水平**：一级 A ≥ 2.0、二级 ≥ 1.2、三级 ≥ 0.5、四级 < 0.5（m²/人），A 按近 60 s 的指数平均人数算（`Crowding.level`）。
- **横道起步**：行人绿灯（不含绿闪）期间都能起步（实施条例第三十九条），晚起步的人红灯后走完。按排起步：每个方向一排最多 max(1, ⌊横道宽 ÷ `START_ROW_SPACING`（0.75）⌋) 人，同一方向相邻两排相隔 `ROW_INTERVAL`（0.8 s）。起步额度两个方向共用（`CrosswalkPeople.allow`）：信号横道一次绿灯能起步 宽度 × `START_RATE_PER_M`（0.6，CJJ 37 表 4.5.1）× max(配时绿灯秒数（`walkGreenTime`）, 已绿秒数) 人，绿灯开始时刻（`walkGreenStart`）变了重新计；斑马线额度按每秒 宽度 × 0.6 恢复、上限一排。
- **叠加层**：交通面板"步行出行"一组标题行的"显示服务水平"，步行倍数改为 0 时自动关闭（`AppApi.setWalkLevelOverlay`）。打开时 `TrafficSim` 每秒经 Worker 消息 `inspectWalkLevels` 取 `Walking.edgeLevels()`，`WalkNetworkOverlay.showLevels` 画：一级绿、二级黄绿、三级橙、四级红，横道灰；边数对不上（刚换图）时丢弃。

## 步行倍数大于 0 时的横道

`Pedestrians` 不按过街流量生成泊松到达（`setPoisson(false)`），横道上的人都是走来的；倍数改回 0 时恢复，已在横道上的人照常走完。

## 换图

`graphChange.ts` 把旧的 `Walking` 传给新的：

- 人按步行网络边的稳定键对应到新图，位置按弧长比例换算；所在的人行道被切开或改了，投影到接替它的人行道上（水平距离 3 m 内）。所在边没了的人移除，计"修路时移除"。
- 终点按同样的规则对应；对应不上的人移除。
- 剩余路线有边对应不上的，走到当前边末端时从当前位置重新寻路，不可达移除并计"不可达"。
- 正在横道上的人随 `Pedestrians` 的换图接过；横道没了或新图里这条横道没有人的，移除。
- 人行道、转角上的人沿用换图前的速度，只在新边上重新计人数，不再算一次限速、不计"因拥挤走慢"；平均人数按稳定键接到新边上。

## 参数与 URL

- `SimConfig.walkMultiplier`：模拟默认 0；游戏默认 2（`src/ui/store.ts` 的 `DEFAULT_WALK_MULTIPLIER`），交通面板"交通统计"页的"步行倍数"滑块（0～5 倍）调整，记在本地存储 `tongtu.walkMultiplier` 和道路快照的交通设置里；URL `&walk=倍数` 只设本次的初始值。运行中改用 `Simulation.setWalkMultiplier`（Worker 消息 `setWalkMultiplier`）。
- `&pedestrians=off` 时没有步行出行，面板不显示步行倍数。

## 统计

`Simulation.walkStats()`（`WalkTripStats`）：路网上的行人、已出发、已完成、不可达、没有合适终点、修路时移除、平均绕行系数、绕行系数大于 2 的占比、平均出行时间（秒）；人行道服务水平一至四级的长度占比（只算路段人行道，每模拟秒最多算一次）、因拥挤走慢的人次、横道排队最多的人数（`Pedestrians.maxQueue`）、能起步的时段结束时还有人在等的次数（`leftovers`，斑马线不计；这两项只在步行倍数大于 0 时计）。随每份快照消息发到主线程（`SimClient.walk`），交通面板"交通统计"页的"步行出行"一组显示（服务水平长度占比只在打开叠加层时显示），因拥挤走慢、排队最多、没放完三项在"开发者数据"里。`scripts/measure.mjs --walk 倍数` 输出 `walk*` 各列（含 `walkCrowdSlowed`、`walkSidewalkLevel1`、`walkMaxQueue`、`walkLeftovers`）。

## 限制

- 走完横道的那一步（`Pedestrians` 已移出、`Walking` 下一步才接回），这个人不在任何快照记录里，画面上少画一步。
- 视野外和镜头高于 800 m 时不画人行道上的人；横道上的人不裁剪。
- 人行道的人均面积按整条边平均：刚过完横道的一群人在长人行道上局部很挤也不降速；后走上边的人变挤不影响先走上的人。
- 哪些信号横道参与配时、有行人灯头仍按过街流量 > 0 判断，与步行出行实际走不走无关。
- 起终点的权重用道路等级代替沿街用地强度。

## 测试

`src/sim/engine/walking/crowding.test.ts`（速度上限和分级、平均人数、拥挤降速、横道起步额度）、`src/sim/engine/walking/walkerSnapshot.test.ts`（快照记录、视野、查询的路线、过街时的横道记录）、`src/render/pedestrians/peoplePlacement.test.ts`（人行道上的人往回推）、`src/sim/engine/walking/walking.test.ts`（倍数为 0 不取随机数、起终点距离区间、A* 过横道和绕路、不可达、事件到达时刻、过街接入、打开再关闭、换图；验收档：网格上 10 分钟的绕行系数）。
