# core/network：主辅路的整条选中和分幅编辑

[主辅路自动合幅](road-planning-combine.md)的子页：编辑模式选中一条主辅路的范围、圆盘里的幅选择，以及按幅改限速、限行、变道、横断面、分段换幅，分开和合成一条。代码在 `src/core/network/mainSideRange.ts`、`src/core/network/partEdit.ts`、`src/tools/RoadEditor.ts`。

- **整条选中**（`mainSideRange.ts` 的 `wholeRoad`，`RoadEditor.chainOf`）：点一条路选中的整条路是它的路链，路链端点是合幅点（`dualSplitNode` 的主干是组合路段）时穿过合幅点，把组合路段和各幅的路链一起选上，到路口或断头为止。删除删整条。
- **幅选择**：选中范围里有组合路段时，圆盘中心一排"整条 | 各幅"（`partLabels`：主幅叫"主路"、其余叫"辅路"，同名时东西走向的路加北、南，其余加西、东，按地图位置从北到南或从西到东排）。默认"整条"；点击处那一幅预先用虚线框标出（`RoadEditor.partAtClick`：点在组合路段上按路面条带取，点在合幅点外的路上按它属于哪一幅）。选了一幅后地图上只高亮这一幅（`partPick.ts` 的 `partStrips`、`overlayGeometry.ts` 的 `stripsOverlayGeometry`），限速、限行、变道只改这一幅在选中范围里的各段（`partRange`：组合路段路链上的这一幅、合幅点另一侧这一幅的路链，再到下一个组合路段的同一幅；`partEdit.ts` 的 `planSetPartTraffic`），不显示高度、进口道实线和"除小客车外"限速。
- **分开**（`planSplitRange`）：把选中范围里的组合路段拆回各自独立的路，一端是路口时在路口一侧留下 `junctionReach` 长的组合路段，一端是合幅点或断头时这一端整个拆开（`uncombineRange`）。幅数 ≥ 3 时各幅都分开。中间有接缝或拆开部分不到 `COMBINE_MIN_RUN` 时报错。
- **合成一条**（`planJoinRange`）：选中范围里的普通路段能找到平行路组（`groupAt`）时，用 `combineRun` 在两端的合幅点或断头之间合成，两端是合幅点时和那一侧的组合路段接成一段。主辅之间只能有绿化带：合成时主路带人行道、非机动车道的横断面按 `combinedSection.ts` 的 `mainOnlyParts` 换成对应主路横断面（`collector-4`、`collector-3board-4`、`arterial-3board-6-barrier`、`arterial-4board-6`、`arterial-4board-8` 各有对应的主路预设，车道位置相同），各条路的中线位置不动、红线间距补回变窄的部分（`combineRun`）。组里没有单向辅路时不换；接长已有组合路段时与它的幅保持一致。其余横断面（支路、旧存档预设）保持原样；独立的平行路只在平交处局部合幅时（`combineForRoad`、`planParallelCombined`）不换：合幅点两侧这一幅的横断面要相同，换了路口生成不了（`combineRun` 的 `asMainSection` 只在合成一条时为 true）。

分幅换横断面不放面板，由建造菜单的"选路型再点已有路段替换"调 `planChangePartSection`：点在组合路段上时按点击处落在哪个横断面元素的路面条带上取幅（`src/core/geometry/partPick.ts` 的 `combinedPartAt`，渐变段里元素横移也取对；两幅之间的分隔带按中线分），点不在路面条带上时退回 `partAt` 按横向偏移取最近一幅（`RoadEditor.replaceSection`）。拖合幅点见 `combineDrag.ts` 的 `planDragCombinePoint`（沿路滑动即 `planMoveNode`；组合路段另一端也是合幅点或断头、拖到 10 m 内时调 `splitBackRun` 整段拆回）。整段限速（多选批量改、交通面板）覆盖各幅限速。

- **分幅限速**：`RoadSegment.partSpeedsKmh`，按组合横断面的幅序存各幅限速，没存的幅取 `speedLimitKmh`，再没有取该幅横断面预设（`segmentSpeed.ts` 的 `partSpeedsOf`）。`planSetPartSpeed` 改一幅，全部等于预设时不存。`planSetSegmentTraffic` 改整段限速时清掉它。车道图按车道所在的幅取速度（`SegmentPart.edgeSpeed`，`nodePart` 取连接两端边速度和转弯速度的较小者）；`speedOf` 对组合路段取各幅最小值，给只要一个值的调用方。合幅时 `combineRun` 把各条路的限速带进 `partSpeedsKmh`，拆回时 `uncombineRange` 按幅还原为 `speedLimitKmh`；`sameTraffic` 把它算进接缝合并的比较。
- **分幅限行、分幅禁止变道**：`RoadSegment.partBannedVehicleTypes`、`partNoLaneChange`，只在各幅不同时存（此时没有 `bannedVehicleTypes`、`noLaneChange`），各幅相同时存回整段字段（`segmentSpeed.ts` 的 `storePartBans`、`storePartNoLaneChange`）。车道图按车道所在的幅取限行和能否变道（`segmentPart.ts`，`edgeTypes` 按车道边存），某一幅禁自行车时只去掉这一幅的自行车边；标线按幅画实线（`segment.ts` 的 `noLaneChangeElements`）。合幅、拆回时和分幅限速一样带上。弯道节点（`bend.ts`）只看整段 `noLaneChange`。
- **分幅换横断面**（`partEdit.ts` 的 `planChangePartSection`）：同一幅的各段一起换，包括组合路段、合幅点另一边这一幅接的路链（到下一个合幅点或路口），以及那条路链另一头又是合幅点时的另一条组合路段。节点位置不动，各幅端点偏移按新宽度重算，控制点平移。只能在城市道路、同样单双向、`canCombine` 的横断面之间换；变宽到与相邻幅重叠时按 `finishSectionEdit` 的重叠检查拒绝（相邻幅的绝对位置不变），变窄通常可以。
- **分段换幅**：一条主辅路可以在中间换一幅的横断面（例如主路从次干路主路升成主干路主路），换幅处是分段点，分段点两侧分别选中、分别设置。从组合路段的断头续画另一种主路等级的预设就得到这个点；`planChangePartSection` 只改分段点同一侧的路链。节点判成变宽那一幅的变宽点（`transition.ts` 的 `combinedMatch`），其余幅直通：不增删车道、不画换道线和车道数变少标志，元素宽度不变；路面随整条路加宽平移。不止一幅不同、幅数不同时仍按 2 条臂的路口处理。规则见 [变宽点](ramp-geometry.md#变宽点)。

## 加辅路、去辅路

代码在 `src/core/network/sidePart.ts`（`planAddSidePart`、`planRemoveSidePart`），界面入口在[主辅路进出口](side-opening.md#界面)同一条路段圆盘上，`RoadEditor.addSidePart` / `removeSidePart`。

- **加辅路**（`planAddSidePart`）：选中一段普通路，选左、右侧。这一段在离两端各 `SIDE_PART_END`（40 m，路段不够时缩短到中间放得下两端渐变段为止，两头各至少 `MIN_SEGMENT_LENGTH`）处切成三截：两头保留原来的横断面（平地段），中间一截换成两幅的组合横断面 `[主幅 | 辅路]`（右侧）或 `[辅路 | 主幅]`（左侧）。主幅是原横断面派生的派生主幅横断面（`combinedSection.ts` 的 `oneSideMainSection`：加辅路那一侧最外的路缘带、机非分隔带、非机动车道、人行道换成主路横断面的半条两侧分隔带；有对应主路预设的取它的边缘元素，没有的用路缘带 0.5 m + 绿化带 2.5 m），辅路是 `local-oneway-2`，左侧反向。中间一截整体横移 `(辅路宽 + 间距) / 2 − (原横断面宽 − 主幅宽) / 2`（左侧取负），使主幅的机动车道与两头平地段逐位对齐：主路不横移，只有新加的这一幅从无到有长出来。两端的节点是幅数增减点（变宽点，见 [ramp-geometry](ramp-geometry.md#变宽点)），新的一幅在它自己行车方向的起点给一条从主幅最外侧同向车道驶入辅路最内侧同向车道的连接（出口），终点给一条反过来的连接（入口）；辅路幅的内部车道在辅路里变道。限速：主幅沿用原路段的限速，辅路用预设的。
- **三截在同一条曲线上**：三截的控制点都取同一次 `splitBezier` 割出来的结果，切点的两个新节点位置取曲线端点（与 `bezierPoint` 可能差 1e-14）。中间一截的 `RoadSegment.originalCurve` 记下原来那一段的两个控制点。
- **去辅路**（`planRemoveSidePart`）：选中组合路段上的辅路那一幅（圆盘幅选择）。中间一截换回原横断面、两端的横向偏移清掉（控制点照 `originalCurve` 写回），两个分段点删掉，三截照常合成一段；合成后用 `originalCurve` 重写一遍合并出来的曲线，所以去掉以后的这一段与加辅路之前逐位相同（曲线的控制点完全一样）。只认用「加辅路」加的：组合横断面恰好两幅、其中一幅是派生主幅、另一幅是辅路、两端都是幅数增减点、另一臂是原横断面。预设的对称主辅路、三幅以上、两幅都不是派生主幅的用「分开」或重建，拒绝时写明原因。
- **不能加辅路的情况**：已经是一条主辅路、单向路、首尾相接的环形路段、接在合幅点或变宽点上（带端点偏移）、没有机动车道、派生不出主幅的横断面（匝道、高速公路），以及长度放不下两头平地段和两端渐变段的路段。

## 测试入口

`src/core/network/sidePart.test.ts`（加辅路左右两侧、去辅路逐位还原、车道连接、拒绝的情况）、`src/core/network/partEdit.test.ts`、`mainSideRange.test.ts`（整条范围、幅名、按幅限行和禁止变道、分开和合成一条）、`mainSidePreset.test.ts`（续画另一种主路等级的分段换幅）、`src/core/geometry/transition.test.ts`（分段换幅的元素对应和渐变段）、`src/sim/graph/transition.test.ts`（分段换幅的车道边）、`src/core/geometry/partPick.test.ts`、`src/sim/graph/partSpeed.test.ts`、`src/tools/RoadEditor.select.test.ts`（组合路段）；场景 `mainSideRoad`。
