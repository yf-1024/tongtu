# core/network：主辅路的整条选中和分幅编辑

[主辅路自动合幅](road-planning-combine.md)的子页：编辑模式选中一条主辅路的范围、圆盘里的幅选择，以及按幅改限速、限行、变道、横断面、分段换幅，分开和合成一条，把已有的一条普通路换成主辅路和还原。代码在 `src/core/network/mainSideRange.ts`、`src/core/network/partEdit.ts`、`src/core/network/mainSideEdit.ts`、`src/tools/RoadEditor.ts`。

- **整条选中**（`mainSideRange.ts` 的 `wholeRoad`，`RoadEditorState.chainOf`（`roadEditorState.ts`））：点一条路选中的整条路是它的路链，路链端点是合幅点（`dualSplitNode` 的主干是组合路段）时穿过合幅点，把组合路段和各幅的路链一起选上，到路口或断头为止。删除删整条。
- **幅选择**：选中范围里有组合路段时，圆盘中心一排"整条 | 各幅"（`partLabels`：主幅叫"主路"、其余叫"辅路"，同名时东西走向的路加北、南，其余加西、东，按地图位置从北到南或从西到东排）。默认"整条"；点击处那一幅预先用虚线框标出（`RoadEditor.partAtClick`：点在组合路段上按路面条带取，点在合幅点外的路上按它属于哪一幅）。选了一幅后地图上只高亮这一幅（`partPick.ts` 的 `partStrips`、`overlayGeometry.ts` 的 `stripsOverlayGeometry`），限速、限行、变道只改这一幅在选中范围里的各段（`partRange`：组合路段路链上的这一幅、合幅点另一侧这一幅的路链，再到下一个组合路段的同一幅；`partEdit.ts` 的 `planSetPartTraffic`），不显示高度、进口道实线和"除小客车外"限速。
- **分开**（`planSplitRange`）：把选中范围里的组合路段拆回各自独立的路，一端是路口时在路口一侧留下 `junctionReach` 长的组合路段，一端是合幅点或断头时这一端整个拆开（`uncombineRange`）。幅数 ≥ 3 时各幅都分开。中间有接缝或拆开部分不到 `COMBINE_MIN_RUN` 时报错。
- **合成一条**（`planJoinRange`）：选中范围里的普通路段能找到平行路组（`groupAt`）时，用 `combineRun` 在两端的合幅点或断头之间合成，两端是合幅点时和那一侧的组合路段接成一段。主辅之间只能有绿化带：合成时主路带人行道、非机动车道的横断面按 `combinedSection.ts` 的 `mainOnlyParts` 换成对应主路横断面（`collector-4`、`collector-3board-4`、`arterial-3board-6-barrier`、`arterial-4board-6`、`arterial-4board-8` 各有对应的主路预设，车道位置相同），各条路的中线位置不动、红线间距补回变窄的部分（`combineRun`）。组里没有单向辅路时不换；接长已有组合路段时与它的幅保持一致。其余横断面（支路、旧存档预设）保持原样；独立的平行路只在平交处局部合幅时（`combineForRoad`、`planParallelCombined`）不换：合幅点两侧这一幅的横断面要相同，换了路口生成不了（`combineRun` 的 `asMainSection` 只在合成一条时为 true）。

分幅换横断面不放面板，由建造菜单的"选路型再点已有路段替换"调 `planChangePartSection`：点在组合路段上时按点击处落在哪个横断面元素的路面条带上取幅（`src/core/geometry/partPick.ts` 的 `combinedPartAt`，渐变段里元素横移也取对；两幅之间的分隔带按中线分），点不在路面条带上时退回 `partAt` 按横向偏移取最近一幅（`RoadEditor.replaceSection`）。拖合幅点见 `combineDrag.ts` 的 `planDragCombinePoint`（沿路滑动即 `planMoveNode`；组合路段另一端也是合幅点或断头、拖到 10 m 内时调 `splitBackRun` 整段拆回）。整段限速（多选批量改、交通面板）覆盖各幅限速。

- **分幅限速**：`RoadSegment.partSpeedsKmh`，按组合横断面的幅序存各幅限速，没存的幅取 `speedLimitKmh`，再没有取该幅横断面预设（`segmentSpeed.ts` 的 `partSpeedsOf`）。`planSetPartTraffic` 改一幅的限速，全部等于预设时不存。`planSetSegmentTraffic` 改整段限速时清掉它。车道图按车道所在的幅取速度（`SegmentPart.edgeSpeed`，`nodePart` 取连接两端边速度和转弯速度的较小者）；`speedOf` 对组合路段取各幅最小值，给只要一个值的调用方。合幅时 `combineRun` 把各条路的限速带进 `partSpeedsKmh`，拆回时 `uncombineRange` 按幅还原为 `speedLimitKmh`；`sameTraffic` 把它算进接缝合并的比较。
- **分幅限行、分幅禁止变道**：`RoadSegment.partBannedVehicleTypes`、`partNoLaneChange`，只在各幅不同时存（此时没有 `bannedVehicleTypes`、`noLaneChange`），各幅相同时存回整段字段（`segmentSpeed.ts` 的 `storePartBans`、`storePartNoLaneChange`）。车道图按车道所在的幅取限行和能否变道（`segmentPart.ts`，`edgeTypes` 按车道边存），某一幅禁自行车时只去掉这一幅的自行车边；标线按幅画实线（`segment.ts` 的 `noLaneChangeElements`）。合幅、拆回时和分幅限速一样带上。弯道节点（`bend.ts`）只看整段 `noLaneChange`。
- **分幅换横断面**（`partEdit.ts` 的 `planChangePartSection`）：同一幅的各段一起换，包括组合路段、合幅点另一边这一幅接的路链（到下一个合幅点或路口），以及那条路链另一头又是合幅点时的另一条组合路段。节点位置不动，各幅端点偏移按新宽度重算，控制点平移。只能在城市道路、同样单双向、`canCombine` 的横断面之间换；变宽到与相邻幅重叠时按 `finishSectionEdit` 的重叠检查拒绝（相邻幅的绝对位置不变），变窄通常可以。
- **分段换幅**：一条主辅路可以在中间换一幅的横断面（例如主路从次干路主路升成主干路主路），换幅处是分段点，分段点两侧分别选中、分别设置。从组合路段的断头续画另一种主路等级的预设就得到这个点；`planChangePartSection` 只改分段点同一侧的路链。节点判成变宽那一幅的变宽点（`transition.ts` 的 `combinedMatch`），其余幅直通：不增删车道、不画换道线和车道数变少标志，元素宽度不变；路面随整条路加宽平移。不止一幅不同、幅数不同时仍按 2 条臂的路口处理。规则见 [变宽点](ramp-geometry.md#变宽点)。

## 换成主辅路、还原

代码在 `src/core/network/mainSideEdit.ts`（`planMakeMainSide`、`planRestorePlain`、`makeMainSideProblem`、`restorePlainProblem`），界面入口在[主辅路进出口](side-opening.md)同一条路段圆盘上，`RoadEditor.makeMainSideRoad` / `restorePlainRoad`。

- **换成主辅路**（`planMakeMainSide`）：编辑模式选中一条普通路，圆盘「换成主辅路」。作用范围是这条路的路链（两个路口之间，或路口到断头；不要求选中一段），整条路链换成组合横断面 `[左辅路（反向）| 派生主幅 | 右辅路]`（`mainSideComboId`；辅路 `local-oneway-2`，幅间红线间距 0）。组合横断面居中、主幅在中间，主路的机动车道在路段上的位置与改前相同；主幅是原横断面派生的 `mainside:<原横断面>`（见[横断面预设](cross-sections.md#派生主幅横断面)）。只改横断面：曲线、节点、路段 id、限速、限行、禁止变道都不动，两端的路口按新横断面重建（与改横断面同一条 `finishSectionEdit`：车道列表变了的节点恢复默认车道连接、整理信号方案，进口道展宽、掉头开口、路段人行横道、进出口按规则取消并提示）；路口放不下时拒绝并说明。主辅之间的进出口不随换主辅路生成，仍用圆盘的「出口」「入口」。
- **还原原来的路型**（`planRestorePlain`）：选中用「换成主辅路」换出来的道路（点主路、辅路任一处都可以），圆盘「还原原来的路型」把整条路链换回 `mainside:` 记着的原横断面。换的过程中没有动曲线、节点、路段 id 和交通属性，换完的内容与换之前逐位相同；换完后给辅路单独设的限速、限行、禁止变道取消（普通横断面没有分幅字段，留着存档读不回来），换断面按规则取消的进口道展宽、掉头开口、路段人行横道、进出口也不会回来，状态栏一并说明。
- **不能换、不能还原的情况**：已经是一条主辅路、单向路、匝道、高速公路、带变速车道（附加车道）、接在合幅点或变宽点上（带端点偏移）。还原只认 `[左辅路（反向）| 派生主幅 | 右辅路]` 这一种组合：主辅路预设卡片修的、换完又改过某一幅分段换幅的还原不了（只能重新换）；主路下穿拆成合幅点的先把主路改回地面再还原。拒绝时写明。菜单项按 `makeMainSideProblem`、`restorePlainProblem` 的结果显示。

## 测试入口

`src/core/network/mainSideEdit.test.ts`（两个路口之间整条换、主路车道位置不动、两端路口重建、还原与换之前逐位相同、撤销重做、拒绝的情况、派生主幅横断面）、`src/core/network/partEdit.test.ts`、`mainSideRange.test.ts`（整条范围、幅名、按幅限行和禁止变道、分开和合成一条）、`mainSidePreset.test.ts`（续画另一种主路等级的分段换幅）、`src/core/geometry/transition.test.ts`（分段换幅的元素对应和渐变段）、`src/sim/graph/transition.test.ts`（分段换幅的车道边）、`src/core/geometry/partPick.test.ts`、`src/sim/graph/partSpeed.test.ts`、`src/tools/RoadEditor.select.test.ts`（组合路段）；场景 `mainSideRoad`、`mainSideConvert`。
