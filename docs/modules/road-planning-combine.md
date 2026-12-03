# core/network：主辅路自动合幅

[network](network.md) 的子页。主辅路有两种存法：平行开关把整组能合的笔修成一条组合路段（[组合横断面](cross-sections.md#组合横断面)，下面"整条主辅路"），与横路平交处是普通路口，不拆回；别的路（独立画的、旧存档、`separate: true`）平交时，`planAddRoad`、`planParallelRoads` 在交点两侧把这组路合成一条组合路段，交点是普通路口，拆掉相交的路后拆回。合幅点的数据和合法性见 [ramp-data](ramp-data.md#合法性规则)。代码在 `src/core/network/autoCombine.ts`、`src/core/network/parallelCombine.ts`。

## 整条主辅路

`planParallelRoads`（`parallelRoad.ts` 的 `wholeRoadSpec`）：请求不带 `separate: true`、整组各条都通过 `canCombine`、相邻间距 0～`COMBINE_MAX_GAP`、笔线两端在地图内时，整组按**一条路**规划：横断面是各条按行车方向拼成的组合横断面（`combinedSectionId`，与笔同向，左侧单向路反向），逐段走 `planAddRoad` 的普通修路流程，与已有道路平交处是普通路口。没有合幅点，不在路口前后另外拆开。结果里各条路共用这条组合路段的 `segmentIds`、起终点节点。不满足、或传 `separate: true`（旧场景、测试、立交模板）时修成几条独立的路，平交处局部合幅照旧。

- **续画**：`findParallelGroup` 在组合路段的断头上返回整组（各幅都接在这个断头节点上，偏移取 `partOffsets`；断头是路段起点时左右、行车方向倒过来）。`wholeRoadSpec` 见到所有条共用一个组合路段断头时，沿用该路段的横断面；断头是路段起点时规划方向倒过来；接在断头上的那一段与原路段合成一段。从旧的各自独立的路端续画（每条一个断头节点）仍修成几条独立的路。
- **拆路不拆回**：`fitTrunk` 对两端都是路口的组合路段，沿路口另一侧同方向的组合路段走（`reachesFuse`），走得到合幅点才按路口缩短或拆回；走不到（两头是断头）的是整条主辅路，不拆。一端路口一端断头、两端断头本来就不拆。

## 平行路组

`autoCombine.ts` 的 `groupAt`：从交点所在的路段沿法向找同组的路。同组的条件：2～4 条普通道路（`canAutoCombine`：`canCombine` 且不是快速路；路口前后的自动合幅不合快速路），都没有附加车道，方向平行（单位切向点积绝对值不小于 0.9995），相邻红线间距 0～`COMBINE_MAX_GAP`（20 m），高程相差不超过 0.3 m。条件不满足时不合幅，按不合幅的规则规划。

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
- **`planParallelRoads`**（`parallelCombine.ts` 的 `planParallelCombined`）：新的一组整组能合（各条都通过 `canCombine`、间距在范围内、都在地图内）并且与已有道路平交时，沿笔线分段：平交范围（按上一节加长，相邻两段之间短于 `COMBINE_MIN_RUN` 的连成一段）修成组合路段，其余各条分开修，在分界处用 `fuseAt` 放合幅点接上。被新组穿过的已有平行路组由 `planAddRoad` 那一步合幅，两组相交时只有一个路口。整组不能合时逐条规划（[平行修路](ramp-data.md#平行修路)）。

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

点选一条组合路段，面板列出各幅（从左到右），选一幅后改它的限速（`RoadEditor.selectPart`、`changeSpeed`）；分幅换横断面不放面板，由建造菜单的"选路型再点已有路段替换"调 `planChangePartSection`：点在组合路段上时按点击处落在哪个横断面元素的路面条带上取幅（`src/core/geometry/partPick.ts` 的 `combinedPartAt`，渐变段里元素横移也取对；两幅之间的分隔带按中线分），点不在路面条带上时退回 `partAt` 按横向偏移取最近一幅（`RoadEditor.replaceSection`）。拖合幅点见 `combineDrag.ts` 的 `planDragCombinePoint`（沿路滑动即 `planMoveNode`；组合路段另一端也是合幅点或断头、拖到 10 m 内时调 `splitBackRun` 整段拆回）。整段限速（多选批量改、交通面板）覆盖各幅限速。

- **分幅限速**：`RoadSegment.partSpeedsKmh`，按组合横断面的幅序存各幅限速，没存的幅取 `speedLimitKmh`，再没有取该幅横断面预设（`segmentSpeed.ts` 的 `partSpeedsOf`）。`planSetPartSpeed` 改一幅，全部等于预设时不存。`planSetSegmentTraffic` 改整段限速时清掉它。车道图按车道所在的幅取速度（`SegmentPart.edgeSpeed`，`nodePart` 取连接两端边速度和转弯速度的较小者）；`speedOf` 对组合路段取各幅最小值，给只要一个值的调用方。合幅时 `combineRun` 把各条路的限速带进 `partSpeedsKmh`，拆回时 `uncombineRange` 按幅还原为 `speedLimitKmh`；`sameTraffic` 把它算进接缝合并的比较。
- **分幅换横断面**（`partEdit.ts` 的 `planChangePartSection`）：同一幅的各段一起换，包括组合路段、合幅点另一边这一幅接的路链（到下一个合幅点或路口），以及那条路链另一头又是合幅点时的另一条组合路段。节点位置不动，各幅端点偏移按新宽度重算，控制点平移。只能在城市道路、同样单双向、`canCombine` 的横断面之间换；变宽到与相邻幅重叠时按 `finishSectionEdit` 的重叠检查拒绝（相邻幅的绝对位置不变），变窄通常可以。

## 限制

- 组合路段和接在合幅点上的路不能整条（多选或单选整段）换横断面，单选组合路段后按幅换（`changeSection.ts` 的 `planChangeCrossSection`、`sectionBatch.ts`）。
- 隔着路口的两条组合路段分别编辑，不会一起改。

## 测试入口

`src/core/network/autoCombine.test.ts`（含展宽外推、拆路缩短、曲线组、整组编辑）、`partEdit.test.ts`、`src/core/geometry/partPick.test.ts`、`src/sim/graph/partSpeed.test.ts`、`src/tools/RoadEditor.select.test.ts`（组合路段）、`src/tools/RoadTool.test.ts`"自动合幅的预览"；`parallelOneRoad.test.ts`；场景 `combinedCross`、`mainSideRoad`（[场景目录](../generated/catalog.md)）。
