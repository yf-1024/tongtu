# core/network：主辅路自动合幅

[network](network.md) 的子页（子页：[分幅编辑](road-planning-combine-part.md)、[主路单独下穿、上跨](road-planning-combine-main-cross.md)）。主辅路有两种存法：修路面板的主辅路预设（`combinedSection.ts` 的 `MAIN_SIDE_PRESETS`，横断面就是组合横断面 id）用单条修路笔修成一条组合路段（[组合横断面](cross-sections.md#组合横断面)，下面"整条主辅路"），与横路平交处是普通路口，不拆回；一组独立的平行路（平行开关修的、独立画的、旧存档）被别的路平交时，`planAddRoad`、`planParallelRoads` 在交点两侧把这组路合成一条组合路段，交点是普通路口，拆掉相交的路后拆回。合幅点的数据和合法性见 [ramp-data](ramp-data.md#合法性规则)。代码在 `src/core/network/autoCombine.ts`、`src/core/network/parallelCombine.ts`。

## 整条主辅路

`planAddRoad` 的横断面是组合横断面 id，走普通修路流程，与已有道路平交处是普通路口；没有合幅点，不在路口前后另外拆开。修路工具选主辅路卡片时平行开关不生效（`parallelOn`（`roadPenQueries.ts`），与已有道路默认平交；交点标签选下穿、上跨时由 `withMainCrossChoices` 把主幅换成 `planMainCross` 的立体交叉，辅路仍平交，见[主路单独下穿、上跨](road-planning-combine-main-cross.md)）。场景和测试搭非预设的主辅路用 `src/core/testing/combined.ts` 的 `planMainSideRoad`（横断面按平行布局拼出）。

- **续画**：单条修路笔从组合路段断头续画，`planAddRoad` 合并接缝，接成一段。`findParallelGroup` 在组合路段断头上返回 null，平行开关不从它续画。
- **拆路不拆回**：`fitTrunk` 对两端都是路口的组合路段，沿路口另一侧同方向的组合路段走（`reachesFuse`），走得到合幅点才按路口缩短或拆回；走不到（两头是断头）的是整条主辅路，不拆。一端路口一端断头、两端断头本来就不拆。
- **分段换幅**：在中间换一幅的横断面（续画另一种主路等级的预设），分段点是这一幅的变宽点、其余幅直通，见[分幅编辑](road-planning-combine-part.md)。

## 路口的接法

主辅路与横路平交处默认是一个普通路口：组合横断面是一条臂，主幅、辅幅的车道都算这条臂的进口道，一条停止线、一套信号，人行横道横跨整条臂（[车道与标线](../design/lanes.md)）。横路从一侧丁字接上来、满足条件时默认是[辅路接入口](side-join.md)，不看横路等级。默认车道连接按幅分配（`laneConnections.ts` 的 `mainSideArm`、`defaultPairs`，规则见 [junction-control](junction-control.md#默认规则)）：主幅可左转，横路左右转可进主幅或辅幅。玩家在车道连接编辑器里增删的 `laneLinks` 不受这条默认限制，可以手动把横路接到主幅。

平交按[修路规则](road-planning.md)第 4 条：主干路的主辅路照建；有快速路幅时只给建议（`expresswayAtGradeProblem`）；高速公路拒绝。主路不想被横路打断时，修路时点交点标签选下穿或上跨（或建成后在路口圆盘切换）用[主路单独下穿、上跨](road-planning-combine-main-cross.md)，地面路口只剩两侧辅路。

## 平行路组

`autoCombine.ts` 的 `groupAt`：从交点所在的路段沿法向找同组的路。同组的条件：2～4 条普通道路（`canAutoCombine`，不含快速路、匝道），都没有附加车道，方向平行（单位切向点积绝对值不小于 0.9995），相邻红线间距 0～`COMBINE_MAX_GAP`（20 m），高程相差不超过 0.3 m。条件不满足时不合幅，按不合幅的规则规划。

组里每条路按路链计算：经过接缝（只连两段、横断面相同、都没有端点偏移的节点）连起来的几段。曲线平行路由几段组成，合幅范围可以跨过它们之间的接缝。

## 合幅范围和合幅点

- **范围**（`spanAgainst`）：新路红线以内、与组的路面带平面相交（高差小于 `AT_GRADE_MAX_DZ`）的部分投到参考路链上，两侧各加新路半宽在组方向上的投影（夹角小于 15° 按 15° 算）和 `COMBINE_REACH`（进口道实线 30 m 加 10 m）。
- **每一端**（`combineRun`）：离路链端点不到 `COMBINE_MIN_RUN`（50 m）时，各条路这一端都是断头、并且都在这附近结束则组合路段修到路端；这一端是同一组已有的合幅点则接长原来的组合路段（原合幅点变成接缝，合成一段）；否则拒绝，提示"主辅路合幅要在交点两侧各留出 40 m（到对方红线）……"。
- **切点**：各条路在合幅点所在的法线上切开。某条路的切点离接缝或路段端点不到 `MIN_SEGMENT_LENGTH` 时，合幅点向外（远离交点）挪，最多挪 18 m。
- **线形**：组合路段按两端合幅点的切向用三次曲线连接（`hermite`，控制柄按圆弧近似取长）。各条路靠外的一截在合幅点一端带偏移（`partOffsets` 的值，与组合路段反向的取相反数），切向取组合路段的切向。
- **方向**：接长已有组合路段时沿用它的方向。新建时比较两个方向的组合横断面 id，取较小的一个；两个 id 相同（左右对称）时取走向 x 增大的方向，x 不变时取 y 增大的方向。两端要接的已有组合路段方向相反时拒绝。
- **切分记录**：被切的路段记为"靠外一截、临时路段、靠外一截"，车辆留在靠外的一截上（[切分和合并的记录](road-planning.md#切分和合并的记录)）。
- **接长已有组合路段**时组合横断面的间距沿用已有的。

## 修路

- **`planAddRoad`**：规划前调用 `combineForRoad`；合幅被拒绝时退回不合幅的规划，不合幅也不行才报合幅的错误。新路平面穿过、或端点吸附在组里的一条路上时合幅；新路穿过已有组合路段、离它端上的合幅点不到 `COMBINE_REACH` 时，把合幅点往外推（`growTrunk`，接长组合路段）。差多少在组合路段自己身上量（`bandSpan`），差不到 `PUSH_TOLERANCE`（3 m）不推。每次处理一处，在合幅后的路网上递归规划，全部合成一个变更集，撤销一次撤回。端点吸附的路段被合掉时，改为吸附到组合路段上的投影点。
- **`planParallelRoads`**（`parallelCombine.ts` 的 `planParallelCombined`）：新的一组整组能合（各条都通过 `canCombine`、间距在范围内、都在地图内）并且与已有道路平交时，沿笔线分段：平交范围（按上一节加长，相邻两段之间短于 `COMBINE_MIN_RUN` 的连成一段）修成组合路段，其余各条分开修，在分界处用 `fuseAt` 放合幅点接上。被新组穿过的已有平行路组由 `planAddRoad` 那一步合幅，两组相交时只有一个路口。整组不能合时逐条规划（[平行修路](ramp-data.md#平行修路)）。带 `ParallelRequest.water`（修路工具整组过水时传 `bridge`）时不合幅，每条路各自按自己的水段求桥的纵断面。带 `ParallelRequest.choices`（逐交点选平交 / 下穿 / 上跨，按笔线中心线的 `penCrossSectionId` 识别）时，每条平行路按同一被交路段和位置对应笔线交点的选择：选了立体交叉的已有道路不参与平交合幅，剩下的平交处仍合幅；含立体交叉的分开段或组合段用 `planCrossingRoad` 求纵断面（`planParallelCombined` 的 `liftedChoicesFor`，`src/core/snapping/alongRoad.ts` 的 `AlongRoadRequest` 透传 `ignoreSegments`、`ignoreNodes`、`mergeSeams`、`deferCheck`），笔线交点全平交且不过水时走原来的逐段规划。

## 拆路

合幅点上的一幅不能单独拆，要先拆横穿的路或组合路段。`planRemoveSegment` 在删除、合并接缝之后调用 `splitBackAfter`，对臂变少的节点上的组合路段按路口重新定长度（`fitTrunk`）：

- 两端都不是路口（以它为主干的合幅点，或一端合幅点、一端断头）：整段拆回各条平行路；
- 一端路口、一端合幅点：比路口需要的长度（`junctionReach`）长出 `SHRINK_MIN`（20 m）以上时，合幅点缩回到需要的位置。路口需要的长度与合幅时相同：相交道路红线在组合路段方向上的投影加 `COMBINE_REACH`；不到 20 m 的不缩；
- 两端都是路口：中间多出的部分不短于 `COMBINE_MIN_RUN` 时拆回，两侧各留一个新合幅点。

三种都由 `uncombineRange` 做：组合路段在范围端点切开（切点是新合幅点，靠外的一截换新 id，路口设置改指它，切分记录让车辆留在上面），范围内各条路中间补的一截按两端切向用三次曲线接上，属性（限速、限行等）沿用同一条路在最近的合幅点外那一段；范围端点在组合路段端上时，那里的合幅点上各幅接上补的一截、再合并接缝。

## 进口道展宽

组合路段在路口一端设[进口道展宽](approach-widening.md)、另一端是合幅点时，`planApproachWidening` 在展宽段 + 渐变段放不下时先把合幅点往外推（`growTrunk`），组合路段长到放得下展宽段、渐变段加 `APPROACH_MARGIN`（10 m，与合幅点离对方红线"进口道实线 + 10 m"的余量相同）；推出去后与下一个合幅点之间不到 `COMBINE_MIN_RUN` 时接成一段。展宽取消或缩短后按上一节的规则缩回。组合路段换了 id，结果里的 `segmentId` 是改完后的那一段，交通子面板跟着选中它。界面的可调上限按能推多远估（`trunkGrowRoom`：对面合幅点上各幅的路链至少留 `COMBINE_MIN_RUN`，再扣掉 `APPROACH_MARGIN`），实际推不开时报"组合路段加长不了"和原因。

## 预览

修路工具（`RoadTool.runPlan`）在规划结果里有组合路段时，虚影换成规划结果的几何：新路、组合路段、各幅靠外的一截，以及它们两端的路口和合幅点，单条修路和平行修路都是。被替换掉的原有路段在场景里照常显示，虚影叠在上面。

## 整组编辑

组合路段和普通路段一样可以拖节点、重画：拖连着组合路段的节点或沿组合路段拖合幅点（合幅范围随之变化），整组一起动；各幅的端点偏移在合幅点上，随组合路段的端点一起走（`moveNode.ts`、`redrawChain.ts`）。组合路段另一头的路口两侧是分开的路段，由路口的节点拖动处理。

## 分幅编辑

整条选中、幅选择、按幅改限速限行变道和横断面、分开和合成一条见子页 [分幅编辑](road-planning-combine-part.md)。

## 限制

- 组合路段和接在合幅点上的路不能整条（多选或单选整段）换横断面，单选组合路段后按幅换（`sectionBatch.ts`）。
- 隔着路口的两条组合路段分别编辑，不会一起改。

## 测试入口

`src/core/network/autoCombine.test.ts`（含展宽外推、拆路缩短、曲线组、整组编辑）、`src/tools/RoadTool.test.ts`"自动合幅的预览"；`mainSidePreset.test.ts`；场景 `combinedCross`、`mainSideRoad`（[场景目录](../generated/catalog.md)）。
