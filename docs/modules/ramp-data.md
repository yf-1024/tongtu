# core/network：附加车道、端点偏移与匝道

[network](network.md) 的子页：附加车道和端点偏移的数据、合法性规则，平行修路、匝道、切分时的处理。形状和标线见 [geometry](geometry.md)，驾驶行为见 [sim/engine](sim-engine.md)。理由和放弃的方案见[双幅快速路与匝道](../../.agents/notes/implemented/architecture/2026-10-30-双幅快速路与匝道.md)、[变宽相接](../../.agents/notes/implemented/architecture/2026-10-30-变宽相接.md)、[双车道变速车道](../../.agents/notes/implemented/feature/2026-11-04-双车道变速车道.md)。

## 数据

- **附加车道** `RoadSegment.auxLanes`（`AuxLane`）：贴在最右侧机动车道外侧、右路肩之前（`left: true` 时在最左侧机动车道外侧，即左侧出入口），贯穿整条路段，从内到外排列，行驶方向与路段相同，用途是 car；宽度 `width` 取所接匝道的车道宽；`startTaper` / `endTaper` 是两端的渐变段长度，渐变段内宽度沿弧长从 0 线性变到满宽，没有值即满宽。
- **车道编号**：附加车道的 laneIndex = 基本车道数 + 在 `auxLanes` 里的序号，基本车道编号、`laneLinks`、车道图稳定键不受附加车道增删影响。
- **路段曲线仍是基本横断面的中心线**：附加车道只向外加宽，基本车道在任何节点上都对齐。
- **端点偏移** `startShift` / `endShift`：端点相对节点的横向偏移（米，向右为正）。用在三处：匝道接分合流节点的一端、分幅点上的各幅、变宽点上较窄的一条，取值见合法性规则。
- **带偏移的曲线端点**（`view.ts` 的 `segmentBezier`）：端点离节点 |shift|，且"端点 − 节点"垂直于该端的切向，偏移为正时在切向右侧；`tangentControlPoint` 按这条规则反算让端点与给定方向相切的控制点。没有偏移时曲线直接连到节点。
- 存档：都是可选键，没有值时不写；`NETWORK_JSON_VERSION` 不变；增删走 `segments.modified` 的完整快照。

## 有效横断面

`segmentProfile.ts` 的 `segmentProfile(view, seg)` 给出路段的基本横断面加上附加车道：`elements`（满宽时，附加车道插在最右侧机动车道之后、右路肩之前）、`spans`（基本横断面的元素位置不变，附加车道右侧的元素整体右移；左侧附加车道镜像）、`lanes`（先基本车道，后附加车道）、`firstAuxLane`。按路段取车道、条带、宽度一律用它；`laneInfos(cs)`、`elementSpans(cs)`、`totalWidth(cs)` 只描述横断面本身。没有附加车道时与按横断面算的逐位相同。有进口道展宽时还插入新车道，见 [approach-widening](approach-widening.md#有效横断面和车道编号)。

同一文件的 `auxWidthAt`（弧长处附加车道宽度）、`sideExtentsAt`（左右外缘到中心线的距离，规划重叠检查和空间索引用）、`endElements`（这一端的元素，宽度为 0 的附加车道去掉）。

## 合法性规则

实现在 `rampRules.ts`（`segmentRampProblems`、`rampNodeProblems`、`rampProblems`），`validateNetwork` 和规划共用。常数在 `rampConstants.ts`。

**路段上的附加车道**：

- 只能加在快速路或匝道等级、全部机动车道与路段同向的单向路段上；带匝道偏移的路段不能加。偏移都在边缘对齐的变宽点上的路段仍是主线（`onlyTransitionShifts`）。
- 最多 2 条，宽度相同；有 `auxLanes` 键时不能是空数组。
- 每端渐变段不短于 `AUX_TAPER_MIN`（30 m）。两端都渐变时两端之和不超过路段长度 − `AUX_FULL_MIN`（8 m）；只有一端渐变时渐变段可以占满整条路段（直接式出口）。长度比较留 `AUX_LENGTH_EPS`（1 mm）余量。
- 附加车道都在同一侧；左侧的不能接变宽点；贯通时两边同侧。
- 每一端必须是下面之一：(a) 全部渐变到 0，这一端是延续节点或断头；(b) 全部满宽，这一端是分合流节点，这条路段是匝道驶出（分流的上游段）或驶入（合流的下游段）的那一段；(c) 全部满宽，这一端是延续节点，相邻路段同向接着走，在这里有同样条数、同宽、满宽的附加车道（贯通的辅助车道，或被切分过）；(d) 这一端是变宽点，满宽的接较宽一条的基本车道（主线车道数增减，见 [ramp-geometry](ramp-geometry.md#变宽点)）。

**分合流节点**（按数据认定：有一条臂在这个节点上带偏移）：

- 恰好 3 条不同的路段，只有一条（匝道）带偏移；另两条主线臂一条驶入、一条驶出，基本横断面相同，折角小于延续节点的上限（`CONTINUATION_MAX_DEVIATION`）。
- 匝道是单向的；匝道机动车道数等于主线在这一端满宽附加车道的条数，宽度相同；匝道第 k 条机动车道中线（偏移 + 它在匝道横断面里的位置）落在第 k 条附加车道中线上，误差不超过 `RAMP_SHIFT_TOLERANCE`。
- 匝道在偏移端与主线相切，夹角不超过 `RAMP_TANGENT_TOLERANCE`（0.5°）。
- 不是路口，不能设定车道连接、控制方式。

**匝道分岔节点**（`rampFork`，两条分支同为驶离或驶入）：3 条匝道等级、机动车道全部同向的路段；主干不带偏移，车道数等于两条分支之和、同宽；偏移小的是左分支，分支车道中线对齐主干对应车道，与主干相切；不是路口。

**分幅点**（`dualSplitNode`）：不带偏移的主干（双向路或[组合路段](cross-sections.md#组合横断面)）接 2～4 幅带偏移的路；各幅与主干相切，车道换到主干坐标系后依次对齐主干车道，方向、用途、宽度相同。不设进口道展宽和路口设定。两幅同为驶入或驶离、主干是快速路或匝道的是分岔节点。

**变宽点上的偏移**：只在 2 条臂的节点上，带偏移的必须是较窄的一条，取值只能是中心、左右红线对齐三种，节点要能被几何层判成变宽点（`isShiftedTransition`）；不能设定路口设定。边缘对齐的变宽点上不能再接路（`planBase.ts` 的 `checkPlannedChange`）。

## 切分与合并

- **切分**（`auxSplit.ts` 的 `splitAuxLanes`）：每一段复制一份附加车道，起点渐变只留在第一段、终点渐变只留在最后一段，切点处两侧都是满宽，按规则 (c) 贯通。切点落在渐变段内时拒绝；带匝道偏移的路段不能在中间切开；变宽点上的偏移切开后只留在接变宽点的那一段（修路切分和 `Draft.split` 相同）。`Draft.split` 例外：偏移留在接分合流节点的一段。
- **接缝合并**：附加车道相同的两段能合并；带端点偏移的路段不参与；有附加车道的路段不能反向合入。续画自动合成要求两段都没有附加车道。条件见[接缝合并与断头修剪](../../.agents/notes/implemented/architecture/2026-10-29-接缝合并与断头修剪.md)、[续画合成一段与按整条路量长度](../../.agents/notes/implemented/architecture/2026-10-31-续画合成一段与按整条路量长度.md)。

## 平行修路

`parallelRoad.ts` 的 `planParallelRoads`（设计见[道路建造](../design/roads.md)）：

- `layoutParallel` 按宽度和间距排出各条路中线到笔线的偏移（向右为正）；单向路偏移为负的反向。
- 各条取笔线的偏移线（`parallelLines`，`offsetPathLine`），折叠时整组拒绝；各经 `planAddRoad`（`mergeSeams: false`）依次规划，合成一个变更集；红线贴合豁免重叠，间距 0 能修。与已有道路平交、整组能合时分段修成组合路段（[自动合幅](road-planning-combine.md)）。
- 匝道类的路：端点落在主线右侧时按主线定向（`rampDirection`），`planParallelRamp` 修成出入口、连接匝道或集散车道（两端同侧）。
- 组不入存档：`findParallelGroup` 按几何从断头识别同组路端（高程、方向、沿路位置相同，横向相邻红线间距 0～20 m，2～4 条），`findParallelGroupNear` 按点找，`groupRoads` 转成续画请求。
- `planDualCarriageway`：单幅两条、间距 0 的便捷调用。

## 匝道操作

代码在 `src/core/network/`：`rampPlan.ts`（规划）、`rampFork.ts`（匝道分岔）、`rampStage.ts`（选址阶段）、`rampChain.ts`（主线链）、`rampChecks.ts`（不合规检查）、`rampRemoval.ts`（拆除修补）、`rampSite.ts`（工具选址）、`rampTypes.ts`、`rampDraft.ts`。

- `planRamp` 修出口（直接式：减速车道在分流点上游，`startTaper` 是渐变段）或入口（平行式：加速车道在合流点下游，`endTaper` 是渐变段），变速车道长度按主线限速和纵坡查 `rampConstants.ts` 的表。入口到下游出口的主线距离短于 `throughAuxLength` 时两段变速车道自动贯通成辅助车道（与修的先后无关）。
- **匝道的笔**（`rampPath.ts`）：`RampRequest.strokes` 按绘制顺序给一串笔，除最后一笔外都带中间点。曲线笔控制点在上一笔末端切线上；圆弧笔与上一笔相切过终点，每段不超过 45°；path 笔直接给贝塞尔分段。每段一条路段，高程按弧长插值；近主线一段带偏移。工具用 `rampDrawStart`、`rampPathEnd`。
- **集散车道**（`planCollectorLane`）：主线偏移线两端各接一段 S 形贝塞尔，经 `planConnectRamp` 修；间距见 `collectorGap`。
- **连接匝道**（`planConnectRamp`）：在中间切开（`splitMiddle`），先修出口再重找合流点修入口；两端各自的侧由 `exitSide`、`entrySide` 给出（缺省右侧）。path 笔端点偏差超 0.5 m 报错。
- **远端切向对齐**（`farAlignDirection`）：远端是车流接得上的匝道端头时，最后一笔（曲线、反向曲线）终点切向与它一致。
- **多段匝道的车道数过渡节点**（`transitionSpot`）：较宽一侧到下一个节点够放渐变段，落在段内就切开，找不到时报错。
- **设计速度**：`designSpeedKmh` 非预设时写成各段 `speedLimitKmh`，半径、纵坡按它查；与主线限速差超过 30 km/h 时出口从分流节点起切出逐级限速段（`speedStepPlan`）；重画取 `rampDesignSpeed`；拆除、父匝道上跨接缝分合流用 `speedStepGroup`、`planAcrossSpeedSteps`。见[设计速度](../../.agents/notes/implemented/feature/2026-11-18-匝道设计速度.md)、[按主线速度分档](../../.agents/notes/implemented/feature/2026-11-18-匝道规则按主线速度分档.md)。
- 线形数据（`rampShapeOf`）按整条匝道算；"半径 < 半路宽 + 2 m"逐段判；`radiusSpans` 是半径低于一般值、极限值的区段，见[匝道多笔与圆弧](../../.agents/notes/implemented/feature/2026-11-09-匝道多笔与圆弧.md)。
- `checkRampSite` 只校验分合流点并给出附加车道范围（`level`：够长、偏短、放不下），`rampSiteRanges` 给光标附近各处的档位；分合流点离延续节点 3～8 m 时，接缝能无损合成就先合掉，否则两侧横断面相同时吸附到接缝上并警告。
- **变速车道缩短**（`siteStage` 的 `roomOnMain`、`shortLaneFloor`、`shrinkLengths`）：放不下规范长度时缩到放下并警告（`SiteStage.shortened`），缩到下限 `SHORT_LANE_MIN_RATIO` 仍放不下才拒绝，见[匝道规则放宽](../../.agents/notes/implemented/feature/2026-11-18-匝道规则放宽.md)。
- **主线车道数增减**（`laneChangeSite`）：入口下游（出口上游）`throughAuxLength` 内是左红线对齐、车道数加一（减一）的变宽点时，附加车道满宽到那里，条件、警告和取值见[主线车道数增减](../../.agents/notes/implemented/feature/2026-11-09-主线车道数增减.md)。
- **父匝道**：`isRampMain`、`laneLengthsOn`、`effectiveJunctionLanes`、`goreIntervals`、`branchSpacingWarnings`，见[匝道之间的分合流](../../.agents/notes/implemented/feature/2026-11-09-匝道之间的分合流.md)。
- **双车道父匝道上的双车道出入口**（`effectiveJunctionLanes`、`RAMP_MERGE_AUX_DOUBLE`）和**匝道分岔**（`rampFork.ts` 的 `planRampFork`）见[匝道分岔与匝道之间的双车道出入口](../../.agents/notes/implemented/feature/2026-11-18-匝道分岔与匝道之间的双车道出入口.md)。
- 分合流节点的规范检查（间距、车道平衡、收车道渐变段、限速差 `speedStepWarnings`、主线半径 `mainRadiusWarnings`）在 `rampChecks.ts`，只警告，阈值在 `rampConstants.ts`；变速车道偏短由 `rampStage.ts` 在规划时报。
- **立交占地**（`interchangeFootprint.ts`）：分组（含经地面道路 ≤ 600 m 的）、凸包面积、枢纽与一般立交，见[立交占地显示](../../.agents/notes/implemented/feature/2026-11-19-立交占地显示.md)；立交模板见 [interchange-template](interchange-template.md)。
- 拆除（`rampRemovalFix`）：分合流节点、分幅点、分岔节点少了臂时，所有带偏移的路段脱钩成断头、清掉偏移（合幅点除外，见[自动合幅](road-planning-combine.md#拆路)）；附加车道失去匝道时，另一端仍接匝道就恢复成变速车道，否则整段去掉、合掉接缝。

## 测试入口

`ramp*.test.ts`、`parallel*.test.ts`、`auxLanes.test.ts`、`segmentProfile.test.ts`、`laneBalance.test.ts`；造场景的函数在 `rampTesting.ts`（`forkNet` 是手摆的匝道分岔节点）；场景 `rampLoop`、`laneBalance`、`rampBranch`、`rampFork`。样例立交 `cloverleafCD`、`turbine`、`directionalY` 在 `interchanges.ts`（检查见同名测试和 `src/sim/interchanges.test.ts`）。
