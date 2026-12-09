# core/network：修路和拆路的规划规则

[network](network.md) 的子页。`planAddRoad`、`planRemoveSegment` 对接缝、断头、变宽点、双层道路、快速路的处理，以及校验 `checkPlannedChange`。附加车道和匝道见 [ramp-data](ramp-data.md)，路口设定的联动见 [junction-settings](junction-settings.md)。

## 校验

`planBase.ts` 的 `checkPlannedChange`，修路、平行修路、匝道操作共用，发现错误就停止：

1. 新节点不低于地面（切分时在路段中间新建的节点也查）。
2. 节点、新路段不出地图（`mapBounds.ts`），修路时截在边界上。
3. 新路段长度不小于 `MIN_SEGMENT_LENGTH`（8 m）；坡度超过 `GRADE_MAX`（12%）拒绝，报错写两端高差和至少要多长；城市道路逐段对照 CJJ 37 表 6.3.1（`urbanGradeWarnings`），匝道类路段超过 `GRADE_WARN`（6%）警告；碰到的变坡点按竖曲线最小半径和长度警告（`verticalCurveWarnings`），都不拒绝。
4. 高速公路禁止平交、快速路平交给建议（`expresswayAtGradeProblem`）：臂数增加到 ≥ 3 的非分合流、非分幅节点上，有高速公路臂（`forbidsAtGrade`）拒绝（`EXPRESSWAY_AT_GRADE_MESSAGE`），有快速路臂（`advisesAgainstAtGrade`，含组合横断面）只给建议 `EXPRESSWAY_AT_GRADE_ADVICE`。旧存档已有的平交不报，`validateNetwork` 不查；无辅路的双幅快速路被横路穿过按路口放不下拒绝。
5. 边缘对齐的变宽点上不能再接路。
6. 夹角：与新路段有关的臂之间小于 `MIN_ANGLE`（15°）拒绝（分合流节点、分幅点除外）；成为路口时交角偏小不提示。
7. 受影响的节点路口放得下、形状合法；节点类型变了时，相关路段另一端的路口和变宽点也查，只报这次修改新产生的问题。
8. 路面与不共享节点的路面、路口同层重叠（红线贴合按 `GUARDRAIL_TOUCH_TOLERANCE` 豁免：护栏贴护栏，或方向夹角不超过 `PARALLEL_TOUCH_ANGLE` 的平行贴合），立体交叉的高差不小于 `MIN_CLEARANCE`（5 m），不够拒绝并写还差多少；5 m 到 `STANDARD_CLEARANCE`（5.5 m）之间照建并警告。主路下穿链路可盖范围（端口线外 22.2 m）以外的敞开槽上方不能有离地 ≤ `GROUND_BAND` 的路面，净空够也拒绝，报"与主路下穿的敞开槽重叠"（`TRENCH_OVERLAP_MESSAGE`）；盖板范围以内的地面路压在上面可以修（顶板下面是暗埋段）。
9. 附近高架的桥墩因这次修改挪不开、门式墩也跨不过去时只警告"桥墩无处落地"，不拒绝；这一步的路口几何（`planPierWorld`）不算标线。

## 双层道路

新路中心线与已有路段在平面上重合（共线重叠）时，按重叠的弧长区间比较路面高差：已有路段按几何层的 `surfaceProfile` 和节点间线性插值 `segmentElevationAt` 比，取小的。

- 高差全程不小于 `MIN_CLEARANCE`：放行，就是双层道路，上下两层不生成路口。
- 高差小于 `AT_GRADE_MAX_DZ`（1 m）：报"与已有道路重叠"。
- 介于两者之间：报"与已有道路重叠，净空不足（高差 x m，立体交叉至少 5 m）"。
- 两条路只是交叉（不重叠）时：高差不超过 1 m 生成路口，不少于 5 m 立体交叉，中间报"净空不足（高差 x m，立体交叉至少 5 m，还差 y m；…）"，位置由预览的交叉点标签和纵断面图标出。

沿已有道路正上方吸附和取曲线见 [snapping](snapping.md)"双层道路"。

## 接缝和断头附近

接缝是只连两段路的节点。无损合成的条件（`seamMerge.ts` 的 `mergeRoad`：横断面和按段设置相同、切线夹角不超过 0.5°、曲线和高程偏差不超过 0.1 m、反向相接只合左右对称的横断面）。

- **修路穿过接缝、断头附近**（`seamFixes.ts` 的 `SeamFixes`）：交点或吸附在路段上的端点离路段端点 3～8 m（`NODE_REUSE_DISTANCE`～`MIN_SEGMENT_LENGTH`）时：端点是能合成的接缝就先合成一段，再在交点处分割；端点是断头就去掉断头外那一截，交点成为路口；端点是路口或接缝合不成时拒绝，提示分别是"离已有路口太近（x m，至少 8 m）"和"离两段路的接缝太近（x m，至少 8 m）"。
- **拆路后不留接缝**（`seamCleanup.ts` 的 `mergeSeams`）：删掉一条臂后只剩两段路、能无损合成时，在同一个变更集里合成一段；合成后另一端路口出现新的形状问题时保留接缝。
- **空地端点压在中心线上**（`operations.ts` 的 `touchedSegment`）：距中心线不超过 1e-6 m 且同层时接在路上。
- **续画自动合成**（`operations.ts` 的 `joinAtEnds`）：新路的起点或终点是断头、修完正好连着两段路、能无损合成且都没有附加车道时，在同一个变更集里合成一段，撤销一次撤回。`mergeSeams: false` 时不合成。合成后通不过校验时用不合成的。
- **路口退让被紧挨的接缝截断**（`operations.ts` 的 `finishPlan`、`seamCleanup.ts` 的 `mergeForJunction`）：先沿这条路合掉接缝，退让仍落在紧邻的一段；合不成时报"路口需要退让 X m，这条路离路口 D m 处的接缝两侧合不成一段"。

沿路往远处走只有一套：`src/core/geometry/approachChain.ts` 的 `nextAcrossNode`，渐变段、路口合接缝都经 `seamCleanup.ts` 的 `mergeAlongRoad`。

## 变宽相接

- **对齐方式**（`AddRoadRequest.startAlign` / `endAlign`）：只用在吸附到断头节点的一端，`'center'`、`'left'`、`'right'`，左右按新路的画线方向。新路较窄时新路段这一端带偏移，节点不动；新路较宽时节点挪到新路的中心线端点，已有路段在这一端加偏移，曲线不变。`alignedEndPoint` 给出新路这一端中心线端点的位置。
- **渐变段的可用长度**：渐变段画在较宽的一条路段里，可用长度按整条路量。放不下时 `seamCleanup.ts` 的 `mergeForTaper` 沿较宽的路一段一段往远处合掉接缝，直到放得下；遇到合不成的接缝、路口、变宽点、分合流点或路的尽头仍放不下时拒绝，提示写明需要多长、量到了什么、只够多少。
- **车道数的步长**（`planBase.ts` 的 `laneStepProblem`）：两条单幅快速路接成的变宽点车道数相差大于 1 时拒绝（JTG D20 第 11.4.1 条，参照公路规范），只查规划、不进 `validateNetwork`。
- **报错里的办法**（`taperAdvice.ts`）：原因之后接"办法：……"，给出把路口挪远或把较宽的路画长的米数、更短的对齐方式（`shorterAligns`），或改用宽度更接近的道路。
- **高速接快速路的逐级限速**（`seamSpeedSteps.ts`）。

## 规划的缓存

`planLayouts.ts` 的 `plannedLayout` 代替 `computeJunctionLayout` 给规划用（`planBase.ts`、`seamCleanup.ts`、`approachRules.ts`）：

- 计算时记下读到的每一项（节点、路段、横断面、曲线、地面）的内容；下次同一节点读到的内容全部相同时，直接返回上次的布局对象。
- 节点、路段、横断面按内容比较（0 和 −0 算不同）；曲线按它的输入（路段和两端节点）比较，叠加视图里改过的路段每次都重建曲线对象；地面按对象比较；掉头默认开关（`uturnSetting`，不经过视图读取）也要相同。
- 只比较内容，不看路网或叠加视图；不在路网变更时清空。复用布局对象也让按它缓存的桥墩检查几何命中。每个节点只留最近一次，最多 256 个节点。

## 切分和合并的记录

修路切分已有路段、合成接缝、修剪断头都会让路段换 id。变更集的 `splits`（`SegmentSplit`，字段见其注释）和 `merges` 说明哪几条新路段接替了被删的路段，模拟据此保留车辆和路线；撤销时同一条记录反过来用。同一个变更集里先切分、后合并，中间的小段用 `tempSegments` 里的临时 id。多步合成时改写见 `combineRecords`。

## 路链重画和拖节点

- **路链**（`roadChain.ts` 的 `findRoadChain`）：度数为 2、横断面相同、公共节点处切向夹角不超过 `CHAIN_TANGENT_EPS`（0.05 rad）的连续路段，两端停在不满足这些条件的节点。匝道用 `sameCrossSection = false`（近主线一段换单车道）。
- **普通路重画**（`redrawChain.ts` 的 `planRedrawChain`）：两端位置不动；该端节点连着别的路就保持端点切向；中间按**弯点**（`vias`）逐段求相切圆弧链（`solvePath`，最后一段两端相切，`radius` 锁半径，`candidate` 换候选）。结果沿用旧路段 id（多出的新建、多余的删），端点节点的路口设定和车辆因此保留；端点路段 id 变了时（`carryJunctionSettings`）路口设定跟着改指新路段。带 `auxLanes` 或 `startShift` / `endShift` 的路链、环形路链拒绝。
- **交点**（`chainVertex`、`RedrawRequest.vertex`）：路链是直线—单圆弧—直线时有交点（两端切线的交点）；给 `vertex` 时 `solveChain` 用 `vertexArc` 求线形，半径小于半路宽加余量拒绝。锁了切向的一端，交点在它的切线射线上（`RoadEditor` 投影）；两端都锁时没有手柄。
- **匝道重画**（`rampRedraw.ts` 的 `planRedrawAny`）：匝道路链先拆掉（不合并主线接缝），再按新位置重新 `planRamp`（与 `RampPen` 同法）；分合流点位置给 `sites`，用 `findRampSite` 沿主线滑动，变速车道和三角区由 `planRamp` 重算。分岔、分幅点上的匝道、两端同为出口或入口的不支持。限制：主线上拆除留下的接缝节点不再合并；非复用路段上的车辆被移除。
- **拖节点**（`moveNode.ts` 的 `planMoveNode`）：只改位置和高程，关联路段的 c1、c2 跟着平移（端点切向不变，匝道仍与主线相切），id 不变，用 `checkPlannedChange` 和匝道规则（`rampProblems`）校验；只有连着组合路段的拒绝（整组编辑另做）。分合流点、变宽点、分幅点、分岔节点、掉头开口、路段人行横道只能沿路拖：沿路的路段手柄长度按两端点距离缩放，直路拖后仍是直的；`slidePath` 给拖动路径（两侧主线，分幅点和分岔点沿主干并向另一侧沿切向外推），`slideTarget` 把光标位置落到路径上，`planMoveNode` 自己也落一次。渐变段占满整条路段的变速车道随路段变长变短（`followAuxTapers`），渐变段只占一部分的保持长度、放不下由匝道规则拒绝；变速车道短于规范只建议；展宽或掉头开口、路段人行横道还要满足新建时的放置条件（`placementProblem`），否则拒绝。
- **逐级限速点**：两侧限速不同的延续节点（`isSpeedStepNode`）在点选编辑里画手柄，可拖；选中后 Delete 调 `mergeSpeedStep.ts` 的 `planMergeSpeedStep`，两段合成一段、限速取较低的（曲线容差放宽到 6 m，拖过的两段不再是同一条三次曲线）。
- **改横断面、反转**（`changeSection.ts`）：`planChangeCrossSection` 换整条路链（`sectionGroup` 同组，改单行时反向段一起反）；`planReverseRoad` 反转整条单向路，分合流、分岔、分幅点、附加车道、偏移、双幅成对拒绝。id 不变；`finishSectionEdit` 在车道变了的端点清车道连接、展宽，整理配时，再查规则。点选编辑按选中的路段批量改：`sectionBatch.ts`；批量改限速：`editSelection.ts`。
- 每次重画、拖动、改横断面、反转是一个变更集，即一条撤销记录。预览每帧重算（示例城市中位数约 3.5 ms），超过 16 ms 时降到约 10 次/秒。

## 测试入口

`operations.test.ts`、`planBase.test.ts`、`splitRecords.test.ts`、`parallelCross.test.ts`、`seams.test.ts`、`seamJoin.test.ts`、`seamJunction.test.ts`、`taperAdvice.test.ts`、`roadChain` / `redrawChain` / `moveNode` / `rampRedraw` / `changeSection` 的同名测试；双层道路的规划和吸附在 `src/core/snapping/alongRoad.test.ts`。
