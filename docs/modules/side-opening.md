# 主辅路进出口

[junction-settings](junction-settings.md) 的子页，涉及 [geometry](geometry.md)、[routing](routing.md)、[道路规划：组合路段](road-planning-combine.md)。

组合路段（主辅路）中间车辆在主路和辅路之间横移的节点（`RoadNode.sideOpening = { from, to }`，从组合横断面第 from 幅驶向相邻的第 to 幅，幅序面向臂路段 start → end 从左到右）。出口从主幅驶向辅幅，入口反过来；一个节点只开一个方向。规划在 `src/core/network/sideOpenings.ts`，几何在 `src/core/geometry/sideOpening.ts`。依据：GB 51038-2015 条文说明（主辅道分合流处渐变率 1/6～1/14）、第 12.11.5 条（减速让行线）；CJJ 37-2012（2016 年版）第 6.2.8 条（分隔带开口长度）；GB 50647-2011 表 5.3.3（快速路出入口间距）。

- **生效条件**（`src/core/geometry/nodeType.ts` 的 `sideOpeningFrom`）：2 条臂、同一个组合横断面、方向一致；两幅相邻、驶入幅有同向机动车道；没有端点偏移，附加车道只能是一条占用分隔带的变速车道（见下）；不在桥上或隧道里。不满足时按延续节点处理，`validateNetwork` 报结构错误（`sideOpeningProblems`）。
- **开口长度**（`geometry/sideOpening.ts` 的 `sideOpeningLanes`）：驶出幅最靠这条分隔带的车道中线到驶入幅最靠这条分隔带的同向车道中线的横向距离 × `SIDE_OPENING_SLOPE`（6），至少 `SIDE_OPENING_MIN_LENGTH`（20 m）；两臂各退让一半。
- **放置**（`planAddSideOpening`）：只有主辅路能设（`sideOpeningSegmentProblem`），路段上不能有别的附加车道；中间分隔带里有主路的辅路组合路段（[主路单独下穿、上跨](road-planning-combine-main-cross.md)）两侧辅路方向相反，没有可设的出口、入口；开口与路口进口道重叠时拒绝（`sideOpeningPlacementProblem`，进口道 = 路口退让 + 展宽段和渐变段，多臂路口没有展宽时按 `SIDE_OPENING_APPROACH_DEFAULT` 30 m；[辅路接入口](side-join.md)的进口道只算横路臂和辅路上横路口的范围，没有这 30 m），放不下时按 `junctionShapeProblem` 拒绝。同一条分隔带上相邻进出口间距不足 `SIDE_OPENING_SPACING`（300 m）时照建并给建议（`sideOpeningSpacingWarnings`）；与同一条分隔带上的辅路接入口不到 80 m 时照建并给建议（`sideJoinRules.ts` 的 `SIDE_JOIN_OPENING_SPACING`）；主幅是快速路时按 GB 50647-2011 表 5.3.3 按主幅限速查出—出、出—入、入—入、入—出四种间距。
- **变速车道**（`AuxLane.part`）：开口一侧的路段带一条占用分隔带的附加车道，出口在开口上游（直接式减速车道），入口在开口下游（平行式加速车道）；贴在主幅与相邻辅幅之间的一侧，分隔带相应变窄（`segmentProfile` 的 `partAuxAnchor`、`segmentAux.ts` 的 `auxSpanEdge`），剩余宽度不足 `MEDIAN_MIN_WIDTH`（1.5 m）时拒绝。放置时 `planAddSideOpening` 带 `SideOpeningLane`：长度默认取 `rampLaneLengths` 的规范长度（主幅限速、纵坡修正），玩家给的长度太短、路段放不下拒绝并写差多少，短于规范照建并建议，不自动缩短；变速车道只在开口紧邻的一段路段内，渐变段在远端，满宽端接开口节点；变速车道只能加在主幅最外侧车道与路段同向的一侧，反向一侧退回普通开口并提示。主幅是快速路、高速公路时编辑模式默认带（`sideOpeningLaneByDefault`），带不了时放普通开口并说明原因；主干路等级的规划接口支持，界面上的开关未做。删除进出口时变速车道一起去掉，两端接缝能合的合回。含快速路幅的组合路段 `roadClass` 取最高，变速车道的合法性（`partAuxProblems`、`auxEndProblem`）只看所在幅，不套整条路的等级限制。
  - **几何**：开口节点的两臂元素个数不同，`junctionLayout.ts` 用 `padArm` 给没有变速车道的一臂补一条 1 mm 宽的车道元素；`sideOpeningShape` 以变速车道满宽一端的元素边界定哪些分隔带换成路面和开口长度，另一端的分隔带边缘沿变速车道渐变线收边（`SideOpeningEnds`）。变速车道不参与直行默认连接，只经连接边（`side`）与另一幅相连。
    - **标线**（`segmentAux.ts` 的 `auxLayoutOnSegment`、`bend.ts` 的 `bendMarkings`）：减速车道个数和路面箭头沿用匝道（箭头只画在粗虚线段）；变速车道和主线最外侧车道之间从上游到开口依次是粗虚线（45 cm，3 m 实线加 3 m 间隔）、粗实线（45 cm，不短于 2 m）和三角地带，入口顺序反过来。三角地带贴分隔带端头：出口的宽端在端头、V 形线尖端朝车流上游，入口的宽端在端头、尖端朝下游；外围是 20 cm 白实线，内部 V 形线 45 cm 宽、间距 1 m、与外围线成 45°（`gore.ts` 的 `goreChevrons`）。三角地带长加粗实线长取出入口段总长的 1/3（`ENTRY_SOLID_FRACTION`）：出口从减速车道渐变起点到分隔带端头，入口从分隔带端头到加速车道渐变终点，即路段上的变速车道加弯道里的三角地带；变速车道很短、三角地带本身已超过 1/3 时粗实线取 2 m。没有变速车道的开口没有可与车道并排的三角地带，只按驶出一侧开口长度的 1/3 在末端画粗实线，其余是白色虚线车行道边缘线。
    - **变道窗口**（`AuxLaneGeometry.changeFrom`、`changeTo`）：与上面两种标线的分界一致，只有粗虚线段能变道。出口车只在这里换进减速车道（开口没有变速车道时在开口处横移），入口车只在这里汇入主路；粗实线和三角地带段这一对车道之间不变道。
    - **限速**：变速车道取组合横断面里它贴着的那条主路幅的限速（`segmentPart.ts` 的 `partOfEdge`：基本车道按所在幅、附加车道按 `AuxLane.part`、展宽车道按元素位置最近的基本车道），不取整条横断面里最低的限速。
- **删除**（`planRemoveSideOpening`）：去掉节点，两段能合回就合回。沿路拖动走 `planMoveNode`（同掉头开口），拖到进口道上拒绝、间距不足给建议。换横断面后不再满足生效条件时开口被取消并给警告（`changeSection.ts`）。
- **界面**：编辑模式路段圆盘"出口""入口"两项（主辅路才有），进入放置状态（`src/tools/SideOpeningEditor.ts`），用哪条分隔带按鼠标离哪条近定，虚影带箭头标方向；点已有的进出口出小面板（`SideOpeningPanel`），能删除。同一条圆盘里普通路段还有"换成主辅路"、用这个动作换出来的道路有"还原原来的路型"（[分幅编辑](road-planning-combine-part.md#换成主辅路还原)）。
- **和换成主辅路的区别**：进出口是已有组合路段中间、分隔带上开的一个口，车在开口里斜着横移，两臂是同一个组合横断面；换成主辅路是把整条普通路的路链换成两侧都是辅路的组合横断面，主辅之间改由进出口在路段中间换幅，没有路段中间起止的辅路，也没有减速让行线、箭头和进出口标志。需要主辅之间在中途换幅用进出口；需要把一条普通路整条升级成主辅路用圆盘的「换成主辅路」。和横路接到辅路上的路口（[辅路接入口](side-join.md)）的区别见那一页。只有点在开口里（驶出车道和驶入车道靠分隔带的两条边界之间，`BendGeometry.sideArea`）才选中开口，点在开口节点范围内的其他车道选中离得近的那条臂的路段（`sideOpeningArmAt`，`RoadRenderer.pick` 调用）。
- **几何**：2 条臂的 `junction`（`JunctionLayout.side`，[geometry](geometry.md)"节点类型"）。两端口之间按直线的元素条带画，驶出车道和驶入车道之间高出路面的分隔带换成路面，开口是顺着连接边的平行四边形（`geometry/sideOpening.ts` 的 `sideOpeningShape`）：分隔带两端按 1/6 斜切，小于 45° 的尖角倒半径不超过 0.25 m（分隔带宽的 1/4）的圆角，剩下的块记在 `BendGeometry.sidePieces`（`roadPieces.ts` 画成高出路面的块），是[分隔带端头一律半圆](../../.agents/notes/implemented/feature/2026-11-24-分隔带端头一律半圆.md)的例外；开口里驶出一侧画白色虚线车行道边缘线、末端按上文的 1/3 换粗实线，驶入一侧画减速让行线（GB 51038-2015 第 12.11.5 条），两者的纵向范围按分隔带缺口在这条边界上的实际范围取（`SideOpeningShape` 的 `nearY`、`farY` 和 `rangeAt`，`bend.ts` 的 `bendMarkings`）。
- **标志**：出口预告、出口标志、"辅路"地点方向标志、注意合流，立在主辅分隔带里，见 [junction-signs](junction-signs.md#主辅路进出口标志)。
- **车道图**：直通车道直连，另加一条连接边（`laneConnections.ts` 的 `side`）：向右横移算右转、向左算左转，按转向让直行车。主路和辅路同属一个有向路段，车辆按再下一个转向提前选直行还是横移（[routing](routing.md)"车道适配与短进口道"的 `openingDs`）。

## 测试入口

`src/core/network/sideOpenings.test.ts`（放置、拒绝、建议、删除撤销、拖动、存档、开口形状）、`src/sim/engine/junction/sideOpening.test.ts`（连接边让行、模拟里出口和入口都有车走）；场景 `sideRoadOpening`、`sideRoadLanes`（变速车道）；标志 `src/core/geometry/sideOpeningSigns.test.ts`。
