# core/network：修路和拆路的规划规则

[network](network.md) 的子页。`planAddRoad`、`planRemoveSegment` 对接缝、断头、变宽点、双层道路、快速路的处理，以及校验 `checkPlannedChange`。附加车道和匝道见 [ramp-data](ramp-data.md)，路口设定的联动见 [junction-settings](junction-settings.md)。

## 校验

`planBase.ts` 的 `checkPlannedChange`，修路、平行修路、匝道操作共用，发现错误就停止：

1. 新节点不低于地面（切分时在路段中间新建的节点也查）。
2. 节点、新路段不出地图（`mapBounds.ts`），修路时截在边界上。
3. 新路段长度不小于 `MIN_SEGMENT_LENGTH`（8 m）；坡度超过 `GRADE_MAX`（12%）拒绝；城市道路逐段对照 CJJ 37 表 6.3.1（`urbanGradeWarnings`），匝道类路段超过 `GRADE_WARN`（6%）警告；碰到的变坡点按竖曲线最小半径和长度警告（`verticalCurveWarnings`），都不拒绝。
4. 快速路禁止平交（`expresswayAtGradeProblem`）：这次修改让节点的臂数增加到 3 条及以上、其中有单幅快速路（`forbidsAtGrade`）、并且节点不是分合流节点或分幅点时拒绝，提示 `EXPRESSWAY_AT_GRADE_MESSAGE`。只看臂数增加的节点，旧存档里已有的平交和单纯切分不报；只留给旧存档的双向快速路 `expressway-6` 不受限制；`validateNetwork` 不查这一条。
5. 边缘对齐的变宽点上不能再接路。
6. 夹角：与新路段有关的臂之间小于 `MIN_ANGLE`（15°）拒绝（分合流节点、分幅点除外）；成为路口时新旧臂的交角小于 `JUNCTION_ANGLE_WARN`（70°）警告。
7. 受影响的节点路口放得下、形状合法；节点类型变了时，相关路段另一端的路口和变宽点也查，只报这次修改新产生的问题。
8. 路面与不共享节点的路面、路口同层重叠（红线贴合按 `GUARDRAIL_TOUCH_TOLERANCE` 豁免：护栏贴护栏，或方向夹角不超过 `PARALLEL_TOUCH_ANGLE` 的平行贴合），立体交叉的高差不小于 `MIN_CLEARANCE`（5 m）。
9. 附近高架的桥墩因这次修改挪不开、门式墩也跨不过去时只警告"桥墩无处落地"，不拒绝；这一步的路口几何（`planPierWorld`）不算标线。立墩规则见[桥墩立墩规则](../../.agents/notes/implemented/architecture/2026-10-30-桥墩立墩规则.md)。

## 双层道路

新路中心线与已有路段在平面上重合（共线重叠）时，按重叠的弧长区间比较路面高差：已有路段同时按几何层的路面剖面（`surfaceProfile`）和节点间线性插值（`segmentElevationAt`）比，取小的。

- 高差全程不小于 `MIN_CLEARANCE`：放行，就是双层道路，上下两层不生成路口。
- 高差小于 `AT_GRADE_MAX_DZ`（1 m）：报"与已有道路重叠"。
- 介于两者之间：报"与已有道路重叠，净空不足（高差 x m，立体交叉至少 5 m）"。

沿已有道路正上方吸附和取曲线见 [snapping](snapping.md)"双层道路"。

## 接缝和断头附近

接缝是只连两段路的节点，画面上看不出来。无损合成的条件（`seamMerge.ts` 的 `mergeRoad`：横断面和按段设置相同、切线夹角不超过 0.5°、曲线和高程偏差不超过 0.1 m、反向相接只合左右对称的横断面）见[接缝合并与断头修剪](../../.agents/notes/implemented/architecture/2026-10-29-接缝合并与断头修剪.md)。

- **修路穿过接缝、断头附近**（`seamFixes.ts` 的 `SeamFixes`）：交点或吸附在路段上的端点离路段端点 3～8 m（`NODE_REUSE_DISTANCE`～`MIN_SEGMENT_LENGTH`）时：端点是能合成的接缝就先合成一段，再在交点处分割；端点是断头就去掉断头外那一截，交点成为路口；端点是路口或接缝合不成时拒绝，提示分别是"离已有路口太近（x m，至少 8 m）"和"离两段路的接缝太近（x m，至少 8 m）"。
- **拆路后不留接缝**（`seamCleanup.ts` 的 `mergeSeams`）：删掉一条臂后只剩两段路、能无损合成时，在同一个变更集里合成一段；合成后另一端路口出现新的形状问题时保留接缝。
- **空地端点压在中心线上**（`operations.ts` 的 `touchedSegment`）：距中心线不超过 1e-6 m 且同层时接在路上，不靠求交的浮点结果。
- **续画自动合成**（`operations.ts` 的 `joinAtEnds`）：新路的起点或终点原来是断头、修完正好连着两段路、能无损合成且都没有附加车道时，在同一个变更集里合成一段，撤销一次撤回。`mergeSeams: false` 时不合成（测试用）。合成后通不过校验时用不合成的。
- **路口退让被紧挨的接缝截断**（`operations.ts` 的 `finishPlan`、`seamCleanup.ts` 的 `mergeForJunction`）：先沿这条路合掉接缝，退让仍落在紧邻的一段；合不成时报"路口需要退让 X m，这条路离路口 D m 处的接缝两侧合不成一段"。见[非机动车横道虚线对齐边线、路口退让沿路合接缝](../../.agents/notes/implemented/feature/2026-11-04-非机动车横道虚线对齐边线和路口沿路合接缝.md)。

沿路往远处走只有一套：`src/core/geometry/approachChain.ts` 的 `nextAcrossNode`，渐变段、路口合接缝都经 `seamCleanup.ts` 的 `mergeAlongRoad`。

## 变宽相接

- **对齐方式**（`AddRoadRequest.startAlign` / `endAlign`）：只用在吸附到断头节点的一端，`'center'`、`'left'`、`'right'`，左右按新路的画线方向。新路较窄时新路段这一端带偏移，节点不动；新路较宽时节点挪到新路的中心线端点，已有路段在这一端加偏移，曲线不变。`alignedEndPoint` 给出新路这一端中心线端点的位置。
- **渐变段的可用长度**：渐变段画在较宽的一条路段里，可用长度的规则见[续画合成一段与按整条路量长度](../../.agents/notes/implemented/architecture/2026-10-31-续画合成一段与按整条路量长度.md)。放不下时 `seamCleanup.ts` 的 `mergeForTaper` 沿较宽的路一段一段往远处合掉接缝，直到放得下；遇到合不成的接缝、路口、变宽点、分合流点或路的尽头仍放不下时拒绝，提示写明需要多长、量到了什么、只够多少。
- **车道数的步长**（`planBase.ts` 的 `laneStepProblem`）：两条单幅快速路接成的变宽点车道数相差大于 1 时拒绝（JTG D20 第 11.4.1 条，参照公路规范），只查规划、不进 `validateNetwork`。理由见[主线车道数增减](../../.agents/notes/implemented/feature/2026-11-09-主线车道数增减.md)。
- **报错里的办法**（`taperAdvice.ts`）：原因之后接"办法：……"，给出把路口挪远或把较宽的路画长的米数、更短的对齐方式（`shorterAligns`），或改用宽度更接近的道路。规则见[变宽相接](../../.agents/notes/implemented/architecture/2026-10-30-变宽相接.md)"放不下时报错里的办法"。
- **高速接快速路的逐级限速**（`seamSpeedSteps.ts`）：见[高速与快速路直接相接](../../.agents/notes/implemented/feature/2026-11-19-高速与快速路直接相接.md)。

## 规划的缓存

画线时每次重新规划都要重算变更集附近节点的路口布局，其实大多没变。`planLayouts.ts` 的 `plannedLayout` 代替 `computeJunctionLayout` 给规划用（`planBase.ts`、`seamCleanup.ts`、`approachRules.ts`）：

- 计算时记下读到的每一项（节点、路段、横断面、曲线、地面）的内容；下次同一节点读到的内容全部相同时，直接返回上次的布局对象。
- 节点、路段、横断面按内容比较（0 和 −0 算不同）；曲线按它的输入（路段和两端节点）比较，叠加视图里改过的路段每次都重建曲线对象；地面按对象比较；掉头默认开关（`uturnSetting`，不经过视图读取）也要相同。
- 只比较内容，不看是哪个路网或叠加视图，所以同一次规划里接缝合并、规划校验、规划基座在不同叠加视图上算同一个路口也能命中；不需要在路网变更时清空。每个节点只留最近一次，最多 256 个节点。
- 复用布局对象也让按它缓存的桥墩检查几何命中。

## 切分和合并的记录

修路切分已有路段、合成接缝、修剪断头都会让路段换 id。变更集的 `splits`（`SegmentSplit`，字段见其注释）和 `merges` 说明哪几条新路段接替了被删的路段，模拟据此保留车辆和路线；撤销时同一条记录反过来用。同一个变更集里先切分、后合并，中间的小段用 `tempSegments` 里的临时 id。多步合成时改写见 `combineRecords`。格式见[变更集与撤销](../../.agents/notes/implemented/architecture/2026-10-28-变更集与撤销.md)，拆法见[接缝合并与断头修剪](../../.agents/notes/implemented/architecture/2026-10-29-接缝合并与断头修剪.md)。

## 路链重画和拖节点

- **路链**（`roadChain.ts` 的 `findRoadChain`）：度数为 2、横断面相同、公共节点处切向夹角不超过 `CHAIN_TANGENT_EPS`（0.05 rad）的连续路段，两端停在不满足这些条件的节点。匝道用 `sameCrossSection = false`（近主线一段换单车道）。
- **普通路重画**（`redrawChain.ts` 的 `planRedrawChain`）：两端位置不动；该端节点连着别的路就保持端点切向；中间按**弯点**（`vias`）逐段求相切圆弧链（`solvePath`，最后一段两端相切，`radius` 锁半径，`candidate` 换候选）。结果沿用旧路段 id（多出的新建、多余的删），端点节点的路口设定和车辆因此保留；端点路段 id 变了才清路口设定。带 `auxLanes` 或 `startShift` / `endShift` 的路链、环形路链拒绝。
- **交点手柄**（`redrawChain.ts` 的 `chainVertex`、`RedrawRequest.vertex`）：路链是直线—单圆弧—直线（`vertexArc` 能原样重现）时，两端切线的交点就是交点；给 `vertex` 时 `solveChain` 用 `vertexArc` 求线形（`radius` 同样锁半径，半径小于半路宽加 `MIN_RADIUS_MARGIN` 拒绝）。锁了切向的一端交点要在它的切线射线上（由 `AdjustTool` 投影）；两端都锁时交点固定，不显示手柄。
- **匝道重画**（`rampRedraw.ts` 的 `planRedrawAny`）：匝道路链先拆掉（不合并主线接缝），再按新位置重新 `planRamp`（与 `RampPen` 同法）；分合流点位置给 `sites`，用 `findRampSite` 沿主线滑动，变速车道和三角区由 `planRamp` 重算。分岔、分幅点上的匝道、两端同为出口或入口的不支持。限制：主线上拆除留下的接缝节点不再合并；非复用路段上的车辆被移除。
- **拖节点**（`moveNode.ts` 的 `planMoveNode`）：只改位置和高程，关联路段的 c1、c2 跟着平移，id 不变，用 `checkPlannedChange` 校验；分合流、分幅、分岔点，带 `auxLanes` / 偏移、双幅成对（`pairedCarriageway`）的拒绝；展宽或掉头开口放不下也拒绝。
- **改横断面、反转**（`changeSection.ts`）：`planChangeCrossSection` 换整条路链（`sectionGroup` 同组，改单行时反向段一起反）；`planReverseRoad` 反转整条单向路，分合流、分岔、分幅点、附加车道、偏移、双幅成对拒绝。id 不变；`finishSectionEdit` 在车道变了的端点清车道连接、展宽，整理配时，再查规则。升级工具按路径改：`sectionBatch.ts`。
- 每次重画、拖动、改横断面、反转是一个变更集，即一条撤销记录。预览每帧重算（示例城市中位数约 3.5 ms），超过 16 ms 时降到约 10 次/秒。

## 测试入口

`operations.test.ts`、`planBase.test.ts`、`splitRecords.test.ts`、`parallelCross.test.ts`、`seams.test.ts`、`seamJoin.test.ts`、`seamJunction.test.ts`、`taperAdvice.test.ts`、`roadChain` / `redrawChain` / `moveNode` / `rampRedraw` / `changeSection` 的同名测试；双层道路的规划和吸附在 `src/core/snapping/alongRoad.test.ts`。
