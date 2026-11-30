# 路口掉头段与分隔带端面

[geometry](geometry.md) 的子页，涉及 [sim/graph](sim-graph.md) 和 [sim/engine](sim-engine.md)。玩法规则见[车道与标线](../design/lanes.md)，决策见[决策记录](../../.agents/notes/implemented/feature/2026-11-10-路口掉头段与分隔带端头.md)。

## 几何

- **掉头段的范围**：沿路段从端口外 `UTURN_ZONE_NEAR`（停止线上游边，1.2 m）到 `UTURN_ZONE_FAR`（21.2 m），长 `UTURN_ZONE_LENGTH`（20 m）。
- **哪些臂有**（`src/core/geometry/uturnZone.ts` 的 `uturnZoneShape`）：≥ 3 条臂的路口；这条臂能掉头（`armAllowsUturn`：节点有 `laneLinks` 时看有没有掉回本路段的连接，否则非快速路且 `uturnSetting` 打开）；路段扣掉两端退让后不短于 `UTURN_ZONE_MIN_SEGMENT`（2 × 21.2 + 5 m），另一端是变宽点、这条路段较宽时再扣渐变段，另一端有进口道展宽时再扣展宽段和渐变段（渐变段里车道位置在变，掉头连接按满宽车道位置生成）；没有附加车道和端点偏移；两个方向都有机动车道；掉头路径放得下。放不下的臂没有掉头段，退回路口里掉头（`defaultUturn`，跟随本进口直行或左转的灯，让所有方向）。另一端的退让或渐变段变了，这个路口重算（`junctionLayout.ts` 的 `farReserve`、`sameTransitionInputs`）。
- **布局字段**：`JunctionLayout.zoneRoom` 是放得下的掉头段（不论能不能掉头，车道连接编辑按它判断），`zones` 是生效的。
- **进口道展宽**：这一端有展宽时掉头段整个落在满宽的展宽段里（展宽段不短于 30 m），车道位置取端部布置（`endLanes`），最左进口车道是新车道；压缩后的中央分隔带照样打开。
- **掉头路径**（`defaultZoneUturn`）：从最左进口机动车道在掉头段上游端的点出发，回到转弯半径最大（最外侧）的驶出机动车道，路径横跨沿途的同向车道。放得下的范围是掉头段里最左进口车道外侧边到驶出方向最外车道的多边形。连接带 `LaneConnection.uturnZone`。
- **不受灯控**：掉头段里的掉头不属于任何流向（`junctionControlData` 在归组前排除 `uturnZone` 连接），不进相位，不与流向冲突。
- **路段几何**（`SegmentGeometry.uturnZones`，`SegmentUturnZone`）：掉头段里对向机动车道之间的绿化带、护栏换成路面（`openedStrips`），上游端的端面见[分隔带端面](#分隔带端面)；没有实体分隔带时这一段中心线画黄色虚实线，虚线在进口一侧，虚线相位从停止线端算；没有停止线的臂也画。有实体分隔带时（`openedStrips` 非空），换成路面的分隔带两侧各画一条黄线（`src/core/network/crossSections.ts` 的 `openedMedianRuns` 取这串分隔带的两侧边界）：进口一侧虚线、驶出一侧实线，都画到停止线上游边。掉头开口的同一规则在 `src/core/geometry/bend.ts` 的 `bendMarkings`。
- **掉头开口**：`planAddUturnOpening` 拒绝离路口掉头段上游端不到 `UTURN_OPENING_ZONE_GAP`（50 m）的新开口，只检查新放。

## 路口里的掉头路径

放不下掉头段的臂在路口里掉头（`src/core/geometry/uturn.ts`）：从驶入车道终点沿行驶方向进入路口，左转 180° 回到驶出车道起点；由直线和同一半径的圆弧组成，切线连续。半径按 `UTURN_RADII`（6、5、4、3 m）从大到小试，进入前先直行的距离按 `UTURN_LEADS` 从小到大试，第一个整条路径都在路口车行道多边形以内的为准；都放不下时不生成。用的半径记在 `LaneConnection.uturnRadius`，模拟只让 `VehicleSpec.minUturnRadius` 不大于它的车型走（候选最大 6 m，所以只有小客车在路口掉头）。

## 车道图

- 有掉头段的进口道，每条进口机动车道在掉头段上游端切成两条车道边：前一段稳定键不变，后一段是掉头段车道边（`edgeUturnZone` = 1，键加 `z`），两段零长度直连，同属一个有向路段。
- 掉头连接从前一段末端出发，`edgeFree` = 1，没有灯；其余连接从掉头段车道边出发。
- 驶出车道完整不截短。掉头连接汇入驶出车道中间：`edgeEntryS` 是连接走完后车头在驶出车道上的弧长（离端口 21.2 m），其他连接边为 0。车头过连接终点后 `s += edgeEntryS − edgeLength`；车尾还在连接上的判断是 `s − edgeEntryS < 车长`。
- 掉头段里的掉头连接边没有让行标志（`src/sim/graph/controlPart.ts`）：它在停止线之前、不进路口，不在掉头段上游端停车让行；汇入前的让行只由引擎的汇入让行决定。
- 冲突：掉头连接与同一路口其他连接没有路口内的合流冲突（它不进路口）；退回路口里掉头的臂仍按[冲突点与优先方](junction-conflicts.md)处理。

## 引擎

- **寻路**：寻路图、`collectFirstHop` 跳过掉头段车道边；导航在同一有向路段内进入掉头段车道边时游标不前进，`offRoute` 留到驶入连接边时判定。
- **路口登记、感应检测**：车在前一段上就按到停止线的距离登记；感应检测跨到前一段。
- **分流处的前车**：进口车道在上游端分成掉头连接和掉头段车道边，两者并排走一段，互相挡着（`src/sim/engine/leader.ts` 的 `considerSibling`）。
- **汇入让行**（`considerMerge`、`mergeBlocked`、`considerFeeder`）：掉头车在让行点（路径上离同向驶出车道中线不到 3 m 的第一点）之前，遇到下面任一情况就停：驶出车道上有车车尾离汇入点不到 7 m，或车头离汇入点不到 6 m + 车速 × 4 s；别的连接上有车 4 s 内到达同一条驶出车道。同一条臂的另一条掉头连接上的车，按各自车头到汇入点（驶出车道 21.2 m 处）的距离比较，近的先走、相等按车辆编号，只让比自己先到的车；该连接终点在驶出车道上的位置是 `edgeEntryS`，不是 0。过了让行点不再让行。驶出车道在汇入点处排着静止的队（`mergeQueued`）时，掉头车在进口车道停止线前等出口，不驶上连接边（[决策](../../.agents/notes/implemented/bug-fix/2026-11-28-掉头车在静止的队前停止线前等.md)）；驶出车道上的后车把已过让行点的掉头车当前车。同一条臂有几条掉头连接（玩家编辑：同一进口车道掉头到不同驶出车道）时，驶出车道对应全部汇入或横跨它的掉头连接（`feeders`）。
- **让出横穿区**（`keepClear`）：车道被掉头连接横穿或汇入（`feeders`），车道上的车车头还在横穿区之前（汇入点 − 6 m，汇入让行不再算它挡路）时，下面几种情况停在这一点：这条掉头连接上的车已过让行点、正在横穿或汇入，换算到本车道上的车头还在本车之后（找前车看不到它，换算车头越过本车后按前车跟）；本车因前车或停车点没法整辆驶过横穿区（车尾越过汇入点 + 7 m，留出最小间距），并且掉头车停在让行点之前等着（车速低于 1 m/s）、或者进口车道最前面的车在停止线前等着驶入这条掉头连接（`waitingAtLine`）、或者前车自己是要驶入掉头连接、汇入此刻被挡住的掉头车（紧跟掉头车驶来的车不必等对向掉头车停稳就让开）。还没驶入这条车道（在上游连接上）时按换算到这条车道上的位置判断。按 4 m/s² 来不及停下的车照常跟车；按这个停车点减速时减速度不超过 4 m/s²，停不住、越过横穿区起点后照常跟车（`movement.ts`）。和车辆自己的停车点一样，变道时评估目标车道上的跟车也算它，`ownStop = false` 的查找不算。取舍见[排队车让出掉头横穿区](../../.agents/notes/implemented/bug-fix/2026-11-17-排队车让出掉头横穿区.md)。
- **掉头车到驶出车道上前车的间距**（`mergeGap`，找前车和防重叠共用）：按前车在驶出车道上的弧长换算。掉头车还没过让行点、前车车尾还没过汇入点时，间距不小于到让行点的距离，前车按速度为 0 的停车点处理（本车要停在让行点等，不按前车车速跟车）。
- **换图**：`placeOnLane`、`settleFront` 搬车时也试 `z` 键，掉头段车道边上车尾落在前一段时不移除；路线里缺掉头段有向路段时自动插入或去掉。

## 分隔带端面

分隔带条带的收口（`src/core/geometry/stripEnds.ts`，结果是 `SegmentGeometry.stripEnds`、`StripEnd`）：

- 所有高出路面的分隔带（`style` 不是 `paint`）端头都是半圆，半径 = 宽 / 2（CJJ 193-2012 第 5.5.4 条）。不做 JTG D20-2017 第 6.3.3 条第 4 款的弹头形，见[分隔带端头一律半圆](../../.agents/notes/implemented/feature/2026-11-24-分隔带端头一律半圆.md)。轮廓按圆弧参数角每 10° 取一点。
- 掉头段上游端、掉头开口两端：中央分隔带。
- 路口端口、尽头路端口、不画成弯道的 2 条臂路口端口（`SegmentEndCap.stripsContinue` 为空）处：机非分隔带；没有掉头段的中央分隔带，包括不能掉头的进口道（禁止掉头、快速路）。中央分隔带不伸进路口，人行横道连续（GB 51038-2015 第 12.9.5 条图 86(a)），偏离 CJJ 152-2010 第 4.5.4 条第 2 款，见[不设中央分隔带端头](../../.agents/notes/implemented/simplification/2026-11-16-不设中央分隔带端头.md)；也不设实体行人过街安全岛（见[不设行人过街安全岛](../../.agents/notes/implemented/simplification/2026-11-16-不设行人过街安全岛.md)），长横道在分隔带位置画线方框，见[横道画线方框二次过街](../../.agents/notes/implemented/feature/2026-11-24-横道画线方框二次过街.md)。路段人行横道的端口同样给机非分隔带收口。
- 画成弯道的 2 条臂路口、延续节点、分合流节点、变宽点里分隔带接着画下去，不收口；变宽点渐变段里收窄到 0 的分隔带是楔形，不做端头。
- 尖端都在原来平端面的位置，端头往分隔带里收：开口长度、掉头段范围和掉头路径不变。端头底边不加进路段采样点，轮廓画到底边外侧最近的采样点，多出的一段是整宽。两端的端头会相接（底边越过路段中点）时缩短到放得下的长度，端头成为半椭圆；短于 0.1 m 的不做。
- 渲染（`buildSegmentPiece`）：端头范围里原条带画成路面，端头轮廓按条带自己的外观画成高出路面的块；尖端在端口的条带不画端面。

## 测试

`src/core/geometry/stripEnds.test.ts`（端面形状、不能掉头的臂分隔带在端口处半圆）、`laneEditing.test.ts`（掉头段里的掉头）；`src/sim/graph/compileScenarios.test.ts`、`priority.test.ts`、`conflicts.test.ts`（车道图）；`src/sim/engine/routing/uturn.test.ts`、`transitionMerge.test.ts`、`junction/uturnZoneMerge.test.ts`、`uturnZoneQueue.test.ts`（让出横穿区）；掉头开口 50 m 见 `src/core/network/uturnOpenings.test.ts`。
