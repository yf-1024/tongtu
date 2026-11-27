# 模块页：core/geometry 附加车道、分合流与变宽

[geometry 主页](geometry.md)的子页。本页写路段上的附加车道、分合流节点和分幅点、变宽点的几何规则。附加车道和端点偏移的数据（`AuxLane`、`startShift`、`endShift`）、合法性校验和修改操作在 [network 页](network.md)。出入口、三角区相关的常数在 `src/core/network/rampConstants.ts`，变宽点的常数和公式在 `src/core/geometry/transition.ts`。

## 附加车道的路段几何

实现在 `src/core/geometry/segment.ts` 的 `buildSegmentGeometry` 和 `segmentAux.ts`。弧长都是路段曲线上的弧长（从 start 节点算起）。

- **横向位置**（`auxSpanEdge`）：附加车道从基本车行道右缘起依次排开，宽度按 `auxWidthAt` 随弧长变化；附加车道左侧的元素不动，右侧的元素位置 = 基本横断面里的位置 + 附加车道在这一处的总宽。左侧附加车道（`AuxShape.left`）镜像。渐变到 0 的一端因此与没有附加车道的相邻路段逐位相同。
- **宽度为 0 的采样点**：车道路径跳过，表面条带退化成三角形。
- **分合流节点上的裁剪**：靠三角区一侧（`SegmentEndCap.goreClip`）车行道以外的元素条带从裁剪点才开始，节点到鼻端之间由三角区代替。
- **平坡段**（`SegmentEndCap.flat`）：分合流节点附近一段路面高程按离节点的弧长取主线坡度，横断面水平，见 [geometry 主页](geometry.md#语义)的"高程"。
- **出入口纵向标线**（`auxLayoutOnSegment`，GB 5768.3-2025 第 6.12 条、图 94）：粗线宽 `RAMP_DIVIDER_WIDTH`（0.45 m），虚线 `RAMP_DASH` / `RAMP_DASH_GAP`（3 m / 3 m）。
  - 起点接匝道（入口）：节点起先画粗实线，长度使"三角区长 + 实线长 = 出入口段总长 × `ENTRY_SOLID_FRACTION`（1/3）"，不短于 `RAMP_SOLID_MIN`（2 m）；出入口段总长 = 三角区长 + 本路段长。实线之后隔一个间隔起画粗虚线。
  - 终点接匝道（出口）：节点前 `RAMP_SOLID_MIN` 画粗实线，虚线按实线对齐。
  - 渐变端、贯通端：虚线画到端口。外侧边缘线跟着渐变。
- **变道窗口和车道尽头**（`SegmentGeometry.aux`）与标线的实线、虚线分界一致：起点渐变时从渐变段 `DECEL_ENTRY_FROM`（一半）处起；起点接匝道时从实线末端起；终点接匝道时到实线起点止，否则到端口。终点渐变时车道尽头在渐变段起点 + `END_STOP_FRACTION` × 渐变段长。
- **主线车道数增减**（`auxBasicLink`）：内侧附加车道一端接匝道、另一端在变宽点接基本车道时，与主线之间的标线按 GB 51038-2015 第 12.11.4 条改画：入口的附加车道延伸成新增车道，粗实线之后画同向车行道分界线；收掉的车道延续成减速车道，只在出口前 `laneDropMarkingLength`（单车道减速车道全长，限在 100～300 m）画粗虚线，之外是同向车行道分界线（`AuxLayoutOnSegment.plain`）。变道窗口不变。
- **角色**（`auxLaneRoles`）：加速、减速、辅助按整条车道两头接什么推导，经满宽的延续节点贯通的几段共用一个角色；一端接匝道、一端在变宽点接基本车道的按辅助车道；双车道时外侧一条的规则见 [geometry 主页](geometry.md#语义)的"附加车道"。

理由见[双幅快速路与匝道](../../.agents/notes/implemented/architecture/2026-10-30-双幅快速路与匝道.md)"路段几何"一节、[双车道变速车道](../../.agents/notes/implemented/feature/2026-11-04-双车道变速车道.md)。

## 出入口导向箭头

实现在 `src/core/geometry/rampArrows.ts`（`buildRampArrows`），由 `segment.ts` 接进 `SegmentGeometry.laneArrows`（形状模板和尺寸规则复用 `laneArrows.ts`）。只画在带附加车道的路段里：

- **减速车道**：右转箭头（`right`），第一个的尾端在变道窗口起点（`AuxLaneGeometry.changeFrom`）之后第一个车道放得下的位置；限速 ≥ 60 km/h 画 3 个，其余 2 个；间隔 `RAMP_ARROW_SPACING`（50 m），放不下时把间隔收小到不小于 3 倍箭头长，再放不下就少画；都在 `changeTo` 之内。
- **加速车道**：向左合流箭头，用路口的左转箭头形状（`left`）；从变道窗口起点起，最多 3 个，间隔同上。
- **主线**：减速车道渐变段起点所在路段里，最右侧基本车道在渐变段起点画一个直行加右转箭头（`straight-right`；左侧出入口全部镜像）；规范的上游 30～50 m 那个不画（渐变段从路段起点开始，上游在别的路段里）。
- 双车道变速车道每条附加车道各画一份；箭头尺寸、横向放得下的判断与路口进口道相同（`arrowScaleForSpeed`）。变速车道里箭头的 `tailStation`、`tipStation` 沿这条车道的行驶路径量。

依据：GB 51038-2015 第 12.11.3 条、JTG D82-2009 第 10.6.4、10.6.5 条；取值和偏差见[出入口标志和路面箭头](../../.agents/notes/implemented/feature/2026-11-09-出入口标志和路面箭头.md)。

## 分合流节点和分幅点

判定在 `nodeType.ts`，布局在 `junctionLayout.ts`，三角区在 `gore.ts`，车道连接在 `laneConnections.ts`。

- **判定**：3 条臂、恰好一条带偏移、另两条一进一出、去掉满宽附加车道后能直通且折角小于 10° → 匝道驶离节点是 `diverge`，驶入是 `merge`，同 `rampRules.ts` 的 `rampJunction`。
- **分幅点** `dual-split`（`splitRoles`，`SplitRoles` 是主干和从左到右的各幅）：3～5 条臂，一条不带偏移的主干接 2～4 幅带偏移的路（双向路分两幅，或一组平行路接组合路段，后者也叫合幅点）；各幅按主干坐标系里的偏移从左到右排、位置互不相同，车道换到主干坐标系后依次拼起来，逐条方向和用途与主干相同。两幅同为驶离或驶入、主干是快速路或匝道时不认，留给匝道分岔节点。`orderBySide` 把各幅排在主干之后，面向离开方向从右到左。`splitProblem`：方向偏差超过 `RAMP_TANGENT_TOLERANCE` 报不一致，相邻两幅路面（`partExtent`）交叠报重叠。
- **布局**：所有臂退让为 0；主线两臂的端口线取过节点、垂直于匝道切向的直线；退让上限把这两种节点当延续处理。分合流节点和分幅点不是路口：没有停止线、控制方式、流向。
- **车道连接**：主线基本车道 k → k，附加车道与匝道车道一一相连；分幅点主干每个方向的车道按横向位置分给各幅（落在这一幅路面范围内的），逐条相连，先连完全部主干驶入的再连各幅驶入的。都是零长度直连，转向记为直行。渐变到 0 的附加车道在节点上没有连接。
- **三角区**（`computeGore`）：沿匝道车行道左缘每 `GORE_SAMPLE_SPACING`（0.5 m）采样，投影到三角区一侧的主线臂（分流取下游臂，合流取上游臂），得到离主线车行道右缘的横向距离 d；鼻端是 d 第一次达到"两侧路肩加护栏宽 + 鼻端偏置"的点。匝道左缘离主线右缘不到 `GORE_EDGE_MIN_GAP`（1 cm）的一段，主线边缘顶点取匝道顶点的投影，两条折线不互相穿过。d 在鼻端前回落超过 `GORE_MONOTONE_TOLERANCE` 时报匝道与主线交叉；鼻端离主线臂另一端不到 `GORE_END_MARGIN`（8 m）时报主线太短（`GORE_MAIN_TOO_SHORT`）；匝道臂采样到离另一端 8 m 还没达到鼻端时报匝道离主线不够远（`GORE_RAMP_TOO_CLOSE`），`planRamp` 补上"按 Tab 换线形或加中间点"，不合接缝重试。左侧出入口（偏移为负）交换匝道与主线臂的角色求解再换回（`GoreLayout.left`）。
- **匝道分岔节点** `ramp-fork`（`forkRoles`）：退让为 0；三角区按 `forkGoreRoles`（右分支当匝道、左分支当主线臂）算；主干左边的车道接左分支。
- **三角区标线**（`goreMarkings`）：边缘线 `GORE_OUTLINE_WIDTH`（0.2 m）沿主线车行道右缘、匝道车行道左缘并在末端封口；V 形线宽 `GORE_CHEVRON_WIDTH`（0.45 m），与边缘线夹 45°，尖端迎向来车，相邻两条之间垂直净距 `GORE_CHEVRON_SPACING`（1 m）。
- **几何不变量**（`invariants.ts`）：三角区多边形逆时针、简单、面积大于 0，与同层路面条带不重叠；红线贴合（重叠不超过 `GUARDRAIL_TOUCH_TOLERANCE`，且护栏贴护栏或夹角不超过 `PARALLEL_TOUCH_ANGLE`）不算重叠。

理由见[双幅快速路与匝道](../../.agents/notes/implemented/architecture/2026-10-30-双幅快速路与匝道.md)"节点几何"一节。

### 路肩加宽

`computeGore` 给相连路段算出 `SegmentEndCap.shoulders`（侧、加宽量、离节点保持长 `hold`、收回长 `taper`），`segment.ts` 加宽这一侧的路肩元素（`shoulderElements`），护栏跟着外移；没有另外的多边形。规范依据和取舍见[出入口路肩宽度过渡](../../.agents/notes/implemented/feature/2026-11-19-出入口路肩宽度过渡.md)。

- **外侧路肩**（三角区对面，匝道分岔节点两侧）：外缘错开时较窄一条加宽到外缘重合；匝道保持到自己的三角区裁剪长度，主线臂保持 0。
- **鼻端偏置**（只在分流）：三角区一侧主线臂是匝道 → C1 2.5 m；否则匝道臂是匝道 → 3.0 m；否则 1.8 m（`NOSE_OFFSET`）。主线侧补到 C1，匝道侧加 0.6 m（`NOSE_OFFSET_WIDENING`；主线相互分流也补到 C1）。
- **收回长**（`shoulderTransitionLength`）：加宽量 × 渐变率分母（`noseTransitionRatio`，按路段限速取不低于它的一档），不短于 10 m；放不下时缩短到"路段长 − `GORE_END_MARGIN`"以内。
- **端口外缘点**（`junction.ts` 的 `withShoulderPort`）取加宽后的外缘。

检查辅助：`src/core/testing/shoulders.ts` 的 `shoulderProblems`。

## 变宽点

判定在 `nodeType.ts`，布局在 `junctionLayout.ts`，元素对应和渐变段长度在 `transition.ts`，渐变段几何和标线在 `segment.ts`、`segmentAux.ts`（`taperSpanEdge`）。

- **判定**（`transitionRoles`）：恰好 2 条不同的路段、横断面不同、折角小于 10°、较宽一条没有附加车道、元素能按种类和顺序对应。较窄一条可以带附加车道（主线车道数增减）：按这一端的有效元素对应，满宽的在内侧、渐变到 0 的在外侧，只接受同向、左红线对齐、两边车道一一对应（没有收掉、新增的车道）；较宽、较窄按基本横断面的总宽分。节点类型 `transition`，不是路口：退让为 0，没有路口多边形、停止线、控制方式。对应不上时按 2 条臂的路口处理。
- **对齐方式**（`TransitionAlign`）：较窄一条在这一端的偏移只能是 0（中心对齐）或 ±两条路总宽之差的一半（左、右红线对齐）。
- **元素对应**：车道按"机动 / 非机动 × 行驶方向"分组，较窄一条每组不多于较宽一条。双向路每个方向收掉最外侧的车道；单向路红线对齐时留靠对齐一侧的，中心对齐时收掉行驶方向右侧的。锚点之间的分隔带、人行道按种类和顺序对应，较宽一条多出的元素宽度渐变到 0。
- **渐变段**（`TaperGeometry`）：画在较宽路段里、紧挨节点，元素边缘从节点处的位置线性过渡到满宽位置。长度两侧取同一个值：车行道外缘横向变化量 W 较大一侧按 GB 5768.3-2025 公式（1）（`taperFormula`：V ≤ 60 km/h 时 V²W/155，否则 0.625VW）与表 4 最小值（`minTaperLength`）取大，V 取较宽路段的限速；单向路全程加宽取 `WIDENING_TAPER`（30 m），匝道单向加宽取 `RAMP_WIDENING_TAPER`（70 m）。两条单幅快速路之间收掉车道时再与 `LANE_REDUCTION_TAPER_RATE` × W（渐变率 1/50，JTG/T D21-2014 第 10.6.4 条）取大。
- **车道**：对应上的车道零长度直连（较窄一条满宽的附加车道按顺序接较宽一条的基本车道）；收掉的车道在渐变段里有车道尽头，新增的车道从渐变段里长出（`SegmentGeometry.transitionLanes`）。
- **标线**：边缘线跟着渐变；收掉的机动车道与它并入的车道之间画换道线（`CHANGE_LINE_DASH`，1 m / 1 m），从"注意车道数变少"标志位置画到节点；标志前置距离 `laneReductionSignDistance`（限速 ≥ 60 km/h 取 100 m，其他 50 m）；缩减侧机动车道外缘本来没有标线时补一条实线，延长 `endExtension`（≥ 60 km/h 取 40 m，其他 20 m）。

### 可用长度和放不下时的提示

- 可用长度（`transitionAvailable`）只量较宽的那一条路段：另一端是路口时减去那个路口在这条路段上的实际退让；另一端是同样较宽的变宽点时减去它需要的渐变段；其余（延续、断头、分合流节点、分幅点、在那边是较窄的一条）按另一端退让为 0；都再减余量 `CUTBACK_FREE_END_MARGIN`。首尾同点的环按路段长度的 45%。渐变段要跨过接缝时由规划先合掉接缝。
- 放不下时规划拒绝，提示（`taperProblem`）写明需要多长、较宽的路从变宽点到什么有多长，再给续画、换对齐方式或换宽度更接近的路的办法（`src/core/network/taperAdvice.ts`）。
- 旧存档或删路后留下的变宽点放不下时渐变段截短（`TaperGeometry.length` 小于 `required`），几何照常生成。

理由见[变宽相接](../../.agents/notes/implemented/architecture/2026-10-30-变宽相接.md)、[续画合成一段与按整条路量长度](../../.agents/notes/implemented/architecture/2026-10-31-续画合成一段与按整条路量长度.md)。
