# 模块页：core/geometry 路口标线

[geometry 主页](geometry.md)的子页。本页写普通路口（`kind` 为 `junction`、≥ 3 条臂）里和进口道末端的标线：停止线与让行线、人行横道、待转区和直行待行区、导向箭头。车道连接和配时见[路口的车道连接与控制](junction-control.md)；分合流节点的三角区标线见[匝道与变宽](ramp-geometry.md)。尺寸常数都在 `src/core/geometry/constants.ts`，条文号写在常数的注释里。

路口里的标线由 `src/core/geometry/junctionMarkings.ts` 的 `junctionMarkings` 汇总：横道线（`crossings.ts`）、待转区和直行待行区；不画路口导向线（理由见[去掉左转导向线](../../.agents/notes/implemented/simplification/2026-11-13-去掉左转导向线.md)）。分合流节点只有三角区标线（`gore.ts`）。

## 停止线和让行线

- 停止线中心在端口前 `STOP_LINE_SETBACK`（1 m），宽 `STOP_LINE_WIDTH`（0.4 m），横跨进口机动车道。哪些进口画停止线见[默认控制方式](junction-control.md#默认控制方式)的 `capControl`。
- 设了让行标志的进口道，停止线换成让行线（`controlMarkings.ts` 的 `giveWayMarkings`）：两条平行线，各宽 `GIVE_WAY_LINE_WIDTH`、净距 `GIVE_WAY_LINE_GAP`（都是 0.2 m）。停车让行是两条实线；减速让行是两条虚线，线段 `GIVE_WAY_DASH`（0.6 m）、间隔 `GIVE_WAY_DASH_GAP`（0.2 m）。
- 减速让行线上游每条机动车道画一个倒三角（`yield-triangle`，常数 `YIELD_TRIANGLE_*`），非机动车道不画。
- 信号路口右转不受灯控的进口，只能右转的车道画减速让行线（`SegmentEndCap.rightYieldLanes`），见[右转让行人标志](../../.agents/notes/implemented/feature/2026-11-19-无信号路口斑马线和右转让行人标志.md)。
- 进口方向的纵向标线截到停止线（让行线）的上游边（`stopMarkingHalfDepth`）。纵向标线、进口实线的其余修正见[路口标线按国标修正](../../.agents/notes/implemented/feature/2026-10-30-路口标线按国标修正.md)。

## 人行横道

实现在 `crossings.ts`（编排，入口 `junctionCrossings` 只给横道带，`crosswalkMarkings` 给人行横道线，两者按布局对象各自缓存；只要横道带范围的待行区起点、`measure.ts` 不排线）、`crossingShape.ts`（一条臂的横道带形状）、`crossingConflicts.ts`（相交时逐级让）、`crossingMarkings.ts`（画线）、`crossingBands.ts`（横道带与车辆路径的关系）。只有普通路口有；弯道、延续节点、变宽点、分合流节点、断头没有。停止线和车辆停车点不因横道移动。

### 横道带

每条臂一条横道带，画在端口内侧的路口路面上，垂直于这条臂在端口处的方向。

横道带靠路口一侧的边离相交道路路缘石延长线 2 m，转角部分不足 6 m 时加大；端口由横道带反推，规则见 [geometry](geometry.md)"路口端口与转角"。

从端口往路口里依次是：

1. 端口到人行横道近边 `CROSSWALK_OFFSET`（0.7 m），使停止线下游边到人行横道是 `STOP_LINE_TO_CROSSWALK`（1.5 m）。
2. 人行横道，宽度按这条臂的道路等级（`crosswalkWidthFor`）：主干路和快速路 5 m、次干路 4 m、支路和匝道 3 m。臂两侧的转角有一侧没有人行道时这条臂不画人行横道；转角有没有人行道的判断与 `junctionArms.ts` 的 `cornerHasSidewalk` 相同（相邻两条臂在这一侧有一条有人行道就算有）。

横道带远边就是人行横道远边。不画人行横道的臂没有横道带。路口里不画非机动车横道线（GB 5768.3-2025 第 5.16.1 条只在"一定条件下"设置），理由见[去掉非机动车横道线](../../.agents/notes/implemented/simplification/2026-11-12-去掉非机动车横道线.md)。

横向范围是路口车行道多边形：每个深度上的横线伸到车行道边界，即转角处人行道的内缘。相邻两条臂的横道带在它们之间的转角处用分界线互相截断：分界线是从节点经过这个转角路缘圆弧中点的射线。

### 相交时逐级让

截断以后仍然放不下（横道带互相重叠、伸进不相邻的臂的路口、某个深度上不在车行道里、人行横道近边接不到两侧路缘）时，`resolveConflicts` 逐级处理，每一级里相交的臂中道路等级低的先让，等级相同时都让：

1. 人行横道收窄到 `CROSSWALK_NARROW_WIDTH`（3 m）；
2. 去掉人行横道。

近边接不到路缘直接到第 2 级。让完以后按道路等级从高到低回补被收窄的人行横道，恢复后有相交就退回。

### 横道线

- 人行横道线（`crosswalkStripes`）：白色平行粗实线，线宽 `CROSSWALK_LINE_WIDTH`（0.45 m）、线间距 `CROSSWALK_LINE_GAP`（0.6 m），每条线平行于行车方向、长度等于人行横道宽；在人行横道最宽处的横向范围里居中排列，每条线再按车行道边界和分界线裁短，裁剩不到 `CROSSING_MIN_LINE_LENGTH`（0.5 m）的不画。判断一条线在某个深度能不能画用 `spanInside`：整条线落在横线与车行道多边形相交的任意一段里就行，不要求这一段连着端口中点（斜接的臂两侧，转角路缘弧往路口里鼓出，鼓包外侧的路面是另一段）。横线与多边形的交点按深度缓存在 `Frame.crossings`，各条线在同一组采样深度上共用。
- 横道线横跨整个车行道不断开：中央分隔带在端口处收口，不伸进人行横道（见[分隔带端面](uturn-zone.md#分隔带端面)）。
- 画线方框（`crossingRefuge.ts` 的 `refugeOf`）：横道长于 16 m 且这条臂有实体中央分隔带、宽度不小于 1.5 m 时，在分隔带位置画白线方框（标线 `crosswalk-refuge`），框内不画条纹；见[横道画线方框二次过街](../../.agents/notes/implemented/feature/2026-11-24-横道画线方框二次过街.md)。

### 横道长度和过街流量

`crosswalkFlow.ts` 的 `junctionCrosswalks(layout)` 给每条横道带一项 `Crosswalk`（按 arms 的顺序），查询用 `GeometryCache.getCrosswalks(nodeId)`（布局已缓存），只有路网视图时用 `crosswalksAt(view, nodeId)`；不放进 `JunctionGeometry`，免得几何哈希变化。有方框的横道还有 `refuge`（方框的横向范围）和 `walkLength`（较长的半段，行人最短绿灯按它算）。每项是横穿的臂（`segmentId`、`end`）、长度（m，横穿的车行道宽 `|carriageRightOffset − carriageLeftOffset|`）、宽度（m，`far − near`）、过街流量（人/h，两个方向合计）。横道的标识是"节点 id + 横穿的臂"。流量规则见[路口设计](../design/junctions.md#行人过街流量)，常量 `CROSSWALK_FLOW_PER_SIDE`、`PEDESTRIAN_LEVEL_FACTOR`。

### 横道带与车辆路径

- `LaneConnection.crosswalkExit`：路径走出驶入臂人行横道远边处的弧长，由 `crossingBands.ts` 的 `withCrosswalkExits` 加上（`laneRules.ts` 的 `junctionLaneRules` 在算控制和待行区之前调用）。待行区的最短长度从这里量，待行区边线从这里画起；驶入臂没有人行横道时没有这个值。
- 待行区边线按边线自己的弧长从驶入臂人行横道远边画起（`junctionMarkings.ts` 用 `bandExit`），不从本臂的横道上穿过。

理由见[路口里的人行横道和非机动车横道](../../.agents/notes/implemented/feature/2026-10-31-路口里的人行横道和非机动车横道.md)、[去掉非机动车横道线](../../.agents/notes/implemented/simplification/2026-11-12-去掉非机动车横道线.md)、[路口转角半径与人行横道按规范定位](../../.agents/notes/implemented/feature/2026-11-09-路口转角半径与人行横道按规范定位.md)。

## 待转区和直行待行区

实现在 `waitingZones.ts`；条件检查在 `signalPlanCheck.ts`（见[配时方案检查](junction-control.md#配时方案检查)）。路口几何、自动配时和界面都调用同一个 `waitingZoneStops`，界面的"路口太小，放不下待转区"与模拟用的 `waitStop` 一致。

- **左转待转区**（`waitingZoneStops`）：设了待转区的进口道，每条左转连接的 `waitStop`（沿路径的弧长）= 前一个相位里亮绿灯的其他进口流向的路径第一次与它相交处之前 `WAITING_ZONE_CLEARANCE`（4 m）。不相交、或从 `crosswalkExit`（没有人行横道时从端口）量到 `waitStop` 不到 `WAITING_ZONE_MIN_LENGTH`（一辆小客车车长加前后余量各 `WAITING_ZONE_END_MARGIN` 0.5 m，共 5.8 m）的连接没有待转区。更长的车型放不放得下由模拟按车长判断（[信号路口](junction-signals.md)"路口里等待"）。同一条车道的左转连接（几条主连接和额外落点 `alternate`）共用一块待转区和一个等待点：`waitStop` 取各自等待点的最小值；不相交或自己的待转区太短的主连接不含，额外落点不相交时用共用的，自己的待转区太短时设了待转区期间去掉这条额外落点（待转区优先），去掉后重判全部待行区。标线只按主连接画，模拟里同一组连接的待转车占用合在一起算（`Holds.zoneSlot`），车停的位置相同。
- **直行待行区**：只给专用直行车道（这条车道的连接都是直行）上的直行连接，`waitStop` 算法与左转待转区相同，前一个相位是横向左转。待行区轮廓（路径从 `crosswalkExit` 到 `waitStop`、两侧各半个车道宽，车道宽按 `WAITING_ZONE_CHECK_WIDTH`）与同一路口别的进口道的待行区相交时整个进口道不生成，两个直行待行区互相交叉时都不生成；同一进口道的待行区不算交叉（`zoneLayout`）。生效的直行待行区（`placeWaitingZones`）：方案设了、满足条件的进口道先按生效算，横向左转驶入它直行出口车道的额外落点去掉，再判放不放得下；放不下的进口道移出、额外落点放回后重判，集合只减不增。放不下的原因记在 `JunctionGeometry.straightZoneIssues`。界面问"如果设上会怎样"时，用改了方案的 `OverlayView` 重算这个路口（`controlOperations.ts` 的 `straightZoneIssueIfSet`），与真正设上时走同一段代码。
- **标线**：待行区两侧白色或黄色虚线，线段、间隔 `WAITING_ZONE_DASH`、`WAITING_ZONE_DASH_GAP`（0.5 m）；末端一条停止线，宽 `WAITING_ZONE_STOP_WIDTH`（0.3 m）。边线从人行横道远边画起（GB 5768.3-2025 第 5.5.2 条：起始端与人行横道线或停止线间距不大于 50 cm）；驶入臂没有人行横道时从停止线下游边画起。左转待转区最左一条在进口车道是同向最左的机动车道时画黄色、其余白色；直行待行区全白。同一进口道的左转待转区和直行待行区分开画，不共用边线。

理由见[让行线、待转区、导向线与绿波](../../.agents/notes/implemented/architecture/2026-10-30-让行线待转区导向线与绿波.md)、[直行待行区](../../.agents/notes/implemented/feature/2026-10-30-直行待行区.md)。

## 导向箭头

实现在 `laneArrows.ts`，挂在 `SegmentGeometry.laneArrows`。普通路口每条进口机动车道画白色导向箭头：

- 种类由这条车道实际的车道连接推导（含玩家覆盖、禁止左转或掉头），形状按 GB 5768.3-2025 表 1；表 1 没有的组合不画。
- 尺寸按路段限速选图 42、43、44（全长 3、6、9 m），车道放不下时退到小一号。
- 第一组尖端离停止线中心 `FIRST_GROUP_GAP`（3 m），有倒三角时在其上游 1 m；第二组尾端与进口实线起点平齐；第三组在第二组上游 `PREVIEW_SPACING`（30 m）。放不下的组不画。进口道跨过延续节点时沿整条进口道排，见[进口道标线和车道数变少标志跨接缝](../../.agents/notes/implemented/feature/2026-10-31-进口道标线和车道数变少标志跨接缝.md)。

出入口变速车道和主线出口前的箭头是另一套规则，见[附加车道、分合流与变宽](ramp-geometry.md#出入口导向箭头)；`LaneArrow.ramp` 标出它们。

组合规则、尺寸取值和理由见[路口导向箭头](../../.agents/notes/implemented/feature/2026-10-30-路口导向箭头.md)。
