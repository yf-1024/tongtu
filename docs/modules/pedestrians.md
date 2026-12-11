# 行人过街与转弯车让行

每条人行横道有一份过街时刻序列，穿过横道的车在横道前让行：信号路口的人随行人灯走，无信号路口的斑马线上人到了就走。过街的人来自[步行出行](walk-trips.md)（步行倍数大于 0），或按[过街流量](../glossary.md)随机到达（步行倍数为 0）。玩法规则见 [junctions](../design/junctions.md#行人过街)。

## 职责

| 位置 | 内容 |
|---|---|
| `src/core/geometry/pedestrianSignal.ts` | `crosswalkReleased`、`runWalkTime`：横道在哪些相位放行、一段连续放行的行人绿灯（配时和模拟共用，来自 [junction-control](junction-control.md#行人信号)） |
| `src/core/geometry/crossingBands.ts`、`crossingCurbs.ts` | `connectionCrossings`：连接穿过横道带的弧长和横向区间；`bandCurbs`、`curbsAt`：横道带两端路缘随深度的位置 |
| `src/sim/graph/packCrosswalks.ts`、`nodePart.ts` 的 `buildCrosswalkPart` | 车道图里的横道和连接边穿过横道的记录 |
| `src/sim/engine/pedestrians/pedestrians.ts` | `Pedestrians`：过街时刻序列、起步、占用查询 |
| `src/sim/engine/junction/crosswalkYield.ts` | 停止线前判定、路口里停车用的占用查询 |
| `src/sim/engine/signals/controller.ts`、`actuated.ts` | 横道的放行相位、起步窗口、感应控制的行人呼叫 |
| `src/render/pedestrians/` | 画过街的人（见"画面"） |
| `src/render/signals/PedestrianLights.ts`、`pedestrianHeads.ts` | 行人信号灯头 |

## 车道图里的横道

车道图（`src/sim/graph/types.ts` 的"人行横道"一节）给每条横道一个编号（按节点顺序），存所在节点、横穿的臂（`crosswalkSegment`、`crosswalkEnd`）、长度、过街流量。横道长度、流量与 `GeometryCache.getCrosswalks` 相同。

每条连接边穿过的横道按 `edgeCrossingStart` 分段存（驶入臂、驶出臂各至多一条，掉头不记）：

- `crossingWalk`：横道编号。
- `crossingSIn`、`crossingSOut`：路径在横道带里的弧长区间（米，从连接边起点量）。
- `crossingLo`、`crossingHi`：路径中心线在横道上的横向区间，不含车身宽度。

横向位置 x 从横道一端量起：x = 0 在面向路口时横道的右端（驶入这条臂的车道一侧），x = 横道长度在左端。世界坐标 = 横道带的 `origin` + 左向单位向量 ×（x − 长度 / 2），左向 = (−inward.y, inward.x)。
带画线方框的横道按方框拆成几段：`crosswalkLeg` 0 整条，1 … n + 1 是 n 个方框分出的各段。

## 过街时刻序列

`Pedestrians.people[w]` 是横道 w 上的人（`CrosswalkPeople`）；没有行人的横道为 null。满足下面一条的横道有人：在启用的信号路口里、至少一个相位放行（`SignalController.crosswalkSignal[w] >= 0`）；或者是斑马线，即不在启用的信号路口里（`SignalController.crosswalkZebra[w] === 1`，含 `&signals=off` 时自动装灯的路口）。

- `walking`：在走的人，按起步时刻先后排列。`Walker` 有 `dir`（0 从 x = 0 走向 x = 长度，1 相反）、`arrive`（到达横道端的模拟秒）、`start`（起步时刻）、`speed`、`person`（步行出行的人的编号，泊松到达的为 -1）。走完的步行出行的人记进 `finished`，`Walking` 取走。
- 时刻 t 离起点 (t − start) × `speed`，dir 1 的 x = 长度 − 这个距离。步行出行的人用自由步速，泊松到达的人按 `PERSON_SPEED_MIN`～`PERSON_SPEED_MAX` 均匀抽。走完的人逐个移出。信号配时、起步窗口和预判未到的人按设计步速 `WALK_SPEED`（1.0 m/s）。
- `waiting`：在横道端等的人，按到达先后排列，`start` 为 Infinity，站在 dir 对应的那一端。
- `next`：两个方向下一个人到达的时刻。
  - 随机到达（`poissonArrivals`，步行倍数为 0）：每个方向一个泊松过程，到达率为流量的一半，用行人自己的随机数流（`PEDESTRIAN_STREAM`）；流量为 0 的横道没有人到达。
  - 泊松到达时 `update` 只处理有人的横道和到达时刻已到的横道（空闲横道的堆 `ArrivalQueue` 按下一个到达时刻排序），按横道编号顺序，结果与逐条检查相同；第一次更新、`setPoisson`、`arrive` 之后下一次逐条检查并重建名单。直接往 `waiting` 里加人（只有测试这样做）要改用 `arrive`。`walking` 记最早走完时刻 `walkEnd`，没人走完时不逐个检查。
  - 步行倍数大于 0（`setPoisson(false)`）：`incoming` 是正走向横道的人登记的到达时刻（`announce`），`next` 取最早的，没有为 Infinity；人到了由 `arrive` 放进 `waiting`。

## 起步

- 放行：`crosswalkReleased` 的规则见 [junctions](../design/junctions.md#行人信号)。
- 行人灯（`SignalController.walkLightGreen`）：当前相位放行这条横道，并且在绿灯阶段或下一个相位也放行；含绿闪。
- 起步窗口（`SignalController.walkOpen`）：行人灯变绿后 max(W − 长度 / `WALK_SPEED`, 0) 秒加一步。W 是行人绿灯（`runWalkTime`）：定时控制是这一段连续放行的相位的绿灯；感应控制只算当前相位的最短绿灯（`ActuatedJunction.minGreenOf`）。窗口开着时在等的人按到达先后起步。
- 步行倍数大于 0 时行人绿灯（不含绿闪，`walkGreenNow`）期间都能起步，按排起步，受起步额度（`allow`）限制，见 [walk-trips](walk-trips.md#通行能力)。
- 已承诺、停不下（`canStopBeforeCrosswalk` 为假）的车正要驶过这个人要走的位置时，这个人等它过去；停在横道带上、慢于 `waitSpeed` 的车按一直占着算。同方向后面的人也等。
- 绕车过街（只在步行倍数大于 0 时）：一个方向的人被停在横道带上的车连续挡住 `AROUND_PARKED_AFTER`（3 s）以上时从车后起步，计 `aroundParked`，按方向计时、不分车辆。
- 感应控制：有人在等的横道呼叫放行它的相位（`ActuatedJunction.pedestrianWaiting`），与车辆请求同样参与切换。路口停在该相位不切换、起步窗口已过时，`restartWalk` 从现在起重新计绿灯并重开窗口。

## 斑马线

无信号路口的横道（`crosswalkZebra`）起步窗口一直开着，到达的人马上起步，只在两种车正要驶过他要走的位置时等：已承诺、停不下的车；已驶过停止线、在路口里的车（登记位置 ≥ 0）。对应地，驶过停止线的车在 `crosswalkStopGap` 里只让已经在走的人。车辆在停止线前的让行与信号路口相同。

在停止线前等行人（`J_WAIT_PED`）的车所在的无信号路口记为有车在动（`JunctionControl.wait`），路口里横道前等人的车同样，都不触发防死锁兜底（见 [junction-yield](junction-yield.md)"兜底"）。

## 车人轮流放行

步行倍数大于 0 时，斑马线上车连续等满 30 s 后，新到的人暂停起步、车成串通过，至多约 15 s 后回到行人阶段。规则见[斑马线车人轮流放行](pedestrians-give-way.md)。

## 车辆让行

所有穿过横道的非掉头连接都让行。占用：行人进入路径的横向区间（两侧各加 `pedestrianClearance`）到离开的时段，与车头到横道带、车尾离开横道带的时间窗口（`earliestTime`、`latestTime`）重叠。能起步时，在等的人按现在起步（不考虑起步额度）、下一个到达的人按到达时刻起步算进去。

- 停止线前（`JunctionControl` 的判定）：冲突放行之后再查 `crosswalkBlocked`，窗口两端各加 `pedestrianTimeMargin`；占用时在停止线前等，状态 `J_WAIT_PED`，等待时间不计入 `junctionWait`。许可左转照常驶到等待点。
- 驶向许可左转等待点、待转区（`Holds.tryHold`）：只查等待点之前的横道，停下后车身仍压着的横道按一直占着算；等待点放行时查全部横道。
- 路口里（`JunctionGuard`）：横道上它要经过的位置有人或马上有人、车还停得下时，车头停在横道带前 0.5 m。这个停车点写在 `crosswalkGap`，`movement.ts` 单独算一次 IDM 加速度再与其他约束取小。
- 停得下：慢于 `waitSpeed`，或按 `junctionCommitDecel` 能停在横道带前（`canStopBeforeCrosswalk`）。慢车（≤ 2 m/s）继续让按 `PEDESTRIAN_STOP_DECEL` 判断（`mustKeepStopping`）。短进口道上的急停让行见 [pedestrians-give-way](pedestrians-give-way.md#短进口道)。

## 参数与 URL

- `SimConfig.pedestrians`（默认 true）：false 时不建 `Pedestrians`、不查占用、感应控制不收行人呼叫，结果与没有行人时逐位相同。URL `&pedestrians=off`，`scenario-hash.mjs --pedestrians off`。
- `pedestrianClearance`、`pedestrianTimeMargin` 见 [catalog](../generated/catalog.md)。

## 统计

`JunctionStats` 上：`pedestrianWaits`（进入 `J_WAIT_PED` 的次数）、`pedestrianJunctionStops`（驶过停止线后为行人停着的车·秒，不含等待点里的车）、`crosswalkOverlaps`、`crosswalkOverlapsBikes`（机动车、自行车车身驶过横道时对应位置有人的车次，按各自半车宽算，含车尾还在横道上的车）。`Pedestrians`：`crossings`、`waitSum`、`aroundParked`（绕车过街人次）。`measure.mjs` 输出这几项。

每条横道另有累计 `CrosswalkPeople.stats`（过街人数、等待总秒数、最长等待、没放完次数），换图时随横道接上、流量变了清零。`Simulation.crosswalkStats(node)`（`Pedestrians.readings`）经 Worker 消息 `inspectCrosswalks` 取一个路口的横道统计，`src/app/CrosswalkWatch.ts` 在信号模式选中路口时每 0.5 s 查一次显示在交通子面板"行人过街"一行。

## 画面

- **快照**：`Pedestrians.writePeople` 把 `people` 写进行人记录区（[sim-engine](sim-engine.md)"快照"）：横道（节点、路段、端、段号）、方向、到达和起步时刻（相对快照时间）、外观编号、人的编号（[walk-trips](walk-trips.md#画面)）。同一横道的人连在一起，先在等的。
- **摆位**（`peoplePlacement.ts` 的 `placePeople`）：只用最近快照和显示时间 t；没到达、走完的不画。两端路缘见 `crosswalkFrames`。
  - 在等的人：出发端转角人行道上按六边形（人距 0.75 m）由近到远占位，只取离自己横道端比离别的横道端（`CrosswalkFrame.ends`）近 1 m 以上的位置；排满后加三角形空隙中心（约 0.43 m），再满从头叠放，不往外扩。
  - 在走的人：x = (t − 起步时刻) × `personSpeed`，从一侧路缘走到另一侧，同排起步的人在横道宽度上分列。
- **步态**（`gait.ts`、`personMaterial.ts`）：相位 = 2π × 已走的距离 ÷ 1.4 m（一个周期左右各迈一步），摆幅 = 0.26 × 步速、封顶 0.42 rad，起步后 0.4 m 内从站姿摆开；髋部随腿张开的程度下沉，向前迈的那条腿抬脚 0.05 m；手臂绕肩、与同侧的腿反相摆，摆幅是腿的 0.7 倍。站着的人摆幅 0、腿并拢、手臂自然下垂；外观编号的高 8 位错开相位，一群人不会同手同脚。
- **模型**（`personModel.ts`）：身高 1.68 m；上衣、头、两条腿、两条手臂和手一个 `InstancedMesh`：腿的顶点带 `legSide`（绕髋部摆），手臂和手的顶点带 `armSide`（绕肩摆）；手是袖口下一小块皮肤色方块，不分手指。材质见 [vehicle-render](vehicle-render.md)。
- **接触阴影**：每人脚下一块（外沿半长 0.5 m、半宽 0.34 m），朝太阳反方向、随镜头距离淡出，与树、灯杆同一层，见 [contact-shadow](contact-shadow.md)。
- **绘制调用**：行人两个（人、接触阴影），每人 140 个三角形（人 80 个：上衣和头 20 个、两条腿 20 个、两条手臂和手 40 个；接触阴影 60 个）。
- **行人灯头**（`pedestrianHeads.ts`、`PedestrianLights.ts`，GB 14886-2016）：信号控制路口里过街流量 > 0 的横道两端各一个，在横道外沿延长线上、近边路缘外 1.0 m（`PED_HEAD_CURB_OFFSET`），面向对端；上红下绿，下沿离人行道 2.0 m。灯色取 `pedestrianLight`，绿闪按模拟时间每秒一次。
- `&pedestrians=off`：没有行人记录，不建行人灯头。

## 换图

`graphChange.ts` 新建 `Pedestrians` 时传入旧的：按节点 id + 横穿的臂接过同一条横道上的人和下一个到达时刻，随机数序列接着用。

## 限制

- 已经停不下的车会驶过有人的位置（如行人灯变绿那一步刚驶过停止线的车）。
- 横道上在走的人互不阻挡。
- 显示时间与快照时间之间走完横道的人在对岸前消失（快进时明显）。
- 标志标线不看 `&signals=off` 和 `&pedestrians=off`：关闭信号时斑马线进口不立"让行人"，关闭行人时标志标线照常画。
- 车因出口排队停在刚驶过的冲突点后面时，斜着的车身可能仍伸进对方路径，冲突判定按已驶过放行对方。
- 许可左转等待点离停止线近时，等空档的左转车车尾压在本进口横道上；只在这条横道行人红灯时这样等，自己的灯结束时清尾（见 [junction-signals](junction-signals.md)"路口里等待"）。
- 出口车道排队溢回时车停在出口横道上，行人靠绕车过街放行。
- 人行道上的人走上另一条边（或从横道接上人行道）时步态相位从头算，腿和手臂的姿态会跳一下。
- 腿和手臂只在前后方向摆，不弯肘；手是一小块方块，不分手指。

## 测试

`src/sim/engine/pedestrians/pedestrians.test.ts`（快照里的行人、让行、起步窗口、感应控制的行人呼叫、无信号路口的斑马线、绕车过街、换图、关闭）、`src/core/geometry/pedestrianSignal.test.ts`、`src/sim/graph/crosswalks.test.ts`、`src/render/pedestrians/peoplePlacement.test.ts`、`gait.test.ts`、`personModel.test.ts`、`src/render/signals/pedestrianHeads.test.ts`。
