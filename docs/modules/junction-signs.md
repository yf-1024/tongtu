# render：标志、信号灯和路口着色

目录 `src/render/signs/`、`src/render/signals/`。[render 主页](render.md)的子页：路边标志、信号灯、信息牌立在哪里、什么时候显示，信号模式下路口怎么着色。"算位置"的文件都是不依赖 three 网格的纯函数，条文依据写在各文件头部。

## 共同规则

- **大小随镜头距离放大**（`signScale.ts`），只影响画面；布置和重叠检查按实物尺寸算。镜头距离是相机到地面目标点的距离，由 app 每帧传入。
  - 禁行、让行、车道数变少的圆牌和三角牌（`turnBanSignSize`）：距离 ≥ `SIGN_FULL_DISTANCE`（400 m）时直径 `TURN_BAN_SIGN_SIZE`（2.6 m），更近时按距离的平方根缩小，下限 `TURN_BAN_SIGN_MIN`（0.9 m，接近实物）。
  - 信号灯头（`signalLampSize`）是圆牌直径 × `SIGNAL_LAMP_RATIO`。
- 标志贴图用 canvas 现画（`signTextures.ts`），样式按 GB 5768.2。
- **绘制调用**：`ApproachSigns` 的全部立柱是一个实例化网格，牌面按种类各一个实例化网格（牌面始终正对镜头，画法同 three 的 Sprite，见 `billboardMaterial`），不是每块牌一个 Sprite、每根立柱一个 Mesh；`stress=grid` 里 6080 根立柱、12160 块牌因此从约 1.8 万个对象、1.38 万次绘制调用降到几十次。全部标志整体重建，`stress=grid` 约 11～17 ms。
- 路网每变一次，标志、信号灯、路口着色由调用方整体重建。
- 信号灯杆、让行和禁行标志的立柱不落在路口里的横道带上（`src/render/roads/crossingClearance.test.ts`，横道带见[路口标线](junction-markings.md#横道带)）。
- 信号灯杆、信息牌立柱、行人灯杆、标志立柱的落地处各画一块接触阴影（[接触阴影](contact-shadow.md)），按实物尺寸，不随上面标志的大小缩放。

## 进口道标志

`ApproachSigns`（位置在 `approachSignPlacements`）在任何模式、任何工具下都显示，每根立柱上最多 2 块牌（GB 51038-2015 第 4.3.4 条第 3 款），最上面一块顶部离地 `SIGN_TOP`（5 m）：

- **路边基准位置**（`approachPostBase`）：驶来车辆的右侧、停止线后面（沿臂往外 1.5 m）；离车行道边缘的距离由 `curbPostOffset` 给出：有人行道时站在人行道上、离车行道边缘 0.8 m（人行道窄时站在它的中线上），没有人行道时站在车行道边缘外 0.8 m，快速路在护栏外（第 4.3.6 条）。
- **让行标志**（减速让行的倒三角"让"、停车让行的八角形"停"）：无信号路口设了让行的进口道，单独一根立柱，立在基准位置。
- **让行人**：无信号路口有人行横道、有机动车驶入的进口；信号路口右转不受灯控、有机动车右转驶向有人行横道的臂的进口（`yieldsToPedestrians`；只看机动车道的连接）。减速让行标志下面挂辅助标志"让行人"（白底黑字黑边框，宽高比 2:1，高是正方形牌的一半），立在基准位置；已有让行标志时挂在原标志下面。
- **禁止左转**：有让行立柱时立在它上游 4 m 的路边，没有时立在基准位置。
- **禁止掉头**：已有禁止左转时不再设；有中央分隔带（两侧最近车道方向相反、有高度的分隔带）时立在分隔带末端：端口处有半圆端面时立在端面底边（整宽处），不立在半圆上；没有时立在路边（GB 51038-2015 第 6.9.2 条）。
- 禁行标志的条件来自几何层的 `JunctionGeometry.approachBans`：默认规则下这个进口道有这个转向，现在的车道连接里一条都没有。
- 信号灯有自己的灯杆，不与这些标志共用立柱。

## 注意车道数变少

变宽点收掉车道时（`laneReductionSignPlacements`，由 `ApproachSigns` 一起立，单独一根立柱）：

- 每个收掉车道的渐变段、每个收掉车道的行驶方向一块，立在渐变段起点再往上游 M 处（`SegmentGeometry.tapers` 的 `signStation`；M 按 GB 51038-2015 第 8.18.2 条：限速 ≥ 60 km/h 取 100 m，其余 50 m）。超出较宽路段时立在上游路段上。
- 立在车辆前进方向的右侧（第 4.3.1 条），离路边的距离与进口道标志同一规则（`curbPostOffset`）。
- 图形朝收掉车道的一侧收窄；快速路用绿底版本（第 8.18.3 条）。

## 出入口标志

位置由 `src/core/geometry/rampSigns.ts` 的 `rampSigns`（`GeometryCache.rampSigns`）给出路段和弧长，立柱的路边位置在 `rampSignPlacements.ts`（规则同"注意车道数变少"，`roadsidePoint`），由 `ApproachSigns` 一起立，每块单独一根立柱：

- **出口预告**（绿底白字方牌，宽高比 2:1）：每个分流节点，以减速车道渐变段起点为基准，沿主线往上游 `EXIT_SIGN_DISTANCES`（2000、1000、500、0 m，GB 51038-2015 第 9.7.2 条）各一块；0 m 的画斜向右下的箭头。沿主线走过延续节点，走到路口、断头或别的分合流节点就停，够不着的不立。
- **左侧出入口**（`RampSign.left`）：出口预告和注意合流立在行驶方向左侧（中央分隔带一侧，`roadsidePoint` 按反方向取），0 m 出口标志的箭头和注意合流的图形水平镜像。
- **注意合流**（黄底三角）：每个合流节点的匝道上，离节点 `mergeSignDistance`（匝道限速 ≥ 60 km/h 取 100 m，其余 50 m）处一块，匝道不够长时取中点（第 7.16.1 条）。

不做：驶出匝道三角地带端部的出口标志、门架式标志（第 9.9.2 条）。

## 主辅路进出口标志

位置由 `src/core/geometry/sideOpeningSigns.ts` 的 `sideOpeningSigns`（`GeometryCache.sideOpeningSigns`）给出路段、弧长和立柱横向位置，立柱三维位置在 `sideOpeningSignPlacements.ts`，由 `ApproachSigns` 一起立，每块单独一根立柱。只看开口数据（`RoadNode.sideOpening`、生效的 `JunctionLayout.side` 和两臂退让、变速车道 `AuxLane.part`），不看开口画法。

- **立在哪**：主路上、主幅与这个开口相邻辅幅之间的绿化分隔带里（GB 51038-2015 第 8.6.2 条），离辅路一侧分隔带边缘 `SIDE_SIGN_INSET`（0.75 m，分隔带窄于 1.5 m 时立在中线）；主幅里还有机非分隔带时取离辅幅车道最近的一条。主路一侧的变速车道和辅路一侧的新增车道各占去分隔带的一条车道宽，立柱立在剩下的部分里（不小于 1.5 m），不压这两条车道。开口端外 `SIDE_SIGN_GAP`（2 m）以内不立（分隔带端面）。
- **出口，主幅是快速路、高速公路**：出口预告（牌面同匝道）以减速车道渐变段起点为基准（减速车道占满上游一臂整条路段，渐变段在远端；没有变速车道时以开口上游端外 2 m 为基准），往上游 2000、1000、500、0 m（第 9.7.2 条）；开口下游端外 2 m 立出口标志"出口"加斜向上箭头（第 9.9.2 条，绿底）。
- **出口，主幅是其他等级**：分岔起始点（有减速车道时是渐变段起点，没有时是开口上游端外 2 m）立[地点方向标志](../glossary.md)"辅路"加斜向下箭头（第 8.6.1～8.6.3 条，蓝底）。
- **入口**：开口上游端再往上游 `mergeSignDistance`（主幅限速 ≥ 60 km/h 取 100 m，其余 50 m，第 7.16.2 条）立注意合流，图形从辅幅一侧并入；够不着时退到上游同一横断面路段上能立的最远处（第 7.16.2 条允许不满足前置距离）。辅幅在行驶方向左侧时连续两块、间距 `LEFT_MERGE_SPACING`（100 m，第 7.16.4 条），第二块够不着时两块一起往开口方向挪，挪不下才只立一块。出口标志落在下游路段远端的退让范围里时不立；主幅与辅幅之间没有绿化分隔带时这处开口不立标志。
- 沿主路往上游走过只连两条路段的节点（含别的进出口），横断面变了、方向反了、走到路口或断头就停，落在节点退让范围里的不立。
- 辅幅在行驶方向左侧时（只有单向主幅才会有左侧出口）0 m 预告、出口标志、"辅路"的箭头水平镜像。

不做：门架式标志、出口名称、入口标志、辅路上的标志。

## 对外出入口指路牌

`src/core/geometry/borderSigns.ts` 的 `borderSigns`（`GeometryCache.borderSigns`）：地图边界上的每个断头，有驶向边界的机动车道时，在离边界 `BORDER_SIGN_DISTANCE`（100 m，路段不够长取中点）处立一块，行驶方向右侧路边（`roadsidePoint`），由 `ApproachSigns` 立。牌面 2:1，向上箭头加"往北"等方向（`MAP_SIDE_TEXT`），高速公路、快速路绿底，其余蓝底（GB 5768.2 指路标志的底色）。

## 信号灯和直行待行区信息牌

- 灯杆位置、灯组组合、灯面朝向按 GB 14886；分工：`signalPoles.ts` 算灯杆候选位置，`signalHeads.ts` 选位置、定灯组、检查灯头不重叠，`SignalLights.ts` 建网格、改灯色。
- 灯色来自 `SignalStateSource`（`displayControl.ts`），由 `src/app/SignalDisplay.ts` 提供：读模拟快照里的相位和阶段，快照里还没有这个路口时按定时方案在主线程算。只在路口的相位或阶段变化时改这个路口的灯色。配时时间条上的竖线位置是 `cyclePosition`。
- `?signals=off` 时自动装的灯按"无信号、没有标志"显示（`displayedControl`），与模拟一致。
- **直行待行区的可变信息牌**（`infoBoards.ts`，GB 51038-2015 第 12.6.3 条）：每个画出了直行待行区的进口道一块，挂在这个进口道最优先的主灯杆位置（直行出口一侧）；那里已有灯杆时挂在杆上，没有时单独立一根 `BOARD_POST_HEIGHT`（4.5 m）的立柱；牌面对着驶来的车。直行第一次亮绿灯的相位的前一个相位（横向左转）在绿灯阶段时亮"直行进入待行区"，其余时间暗（`straightZoneBoardLit`，在 `src/core/geometry/signalState.ts`）。放大规则与灯头相同。

## 信号模式的路口着色

`JunctionControlOverlay` 在交通工具的信号模式和交通管理面板打开时显示（两处由不同的开关控制，不会同时显示）：全部路口的车行道多边形合并成一个半透明网格，顶点颜色按控制方式（`controlCategory`）：信号灯橙、有让行标志蓝、无信号灰，玩家设过的深、自动的浅（`CONTROL_COLORS`，面板图例用同一张表）。比标线略高，盖住路口里的标线。交通管理面板那一路由 `JunctionColoring`（`src/app/JunctionColoring.ts`）持有，开关是 store 的 `trafficColoring`。

## 测试入口

`ApproachSigns.test.ts`、`laneReductionSigns.test.ts`、`rampSignPlacements.test.ts`、`sideOpeningSignPlacements.test.ts`、`src/core/geometry/sideOpeningSigns.test.ts`、`signScale.test.ts`、`signalHeads.test.ts`、`infoBoards.test.ts`、`src/render/roads/crossingClearance.test.ts`。
