# 主辅路进出口：分隔带窄

[side-opening](side-opening.md) 的子页。分隔带窄时没有位置给变速车道、新增车道，按绿化宽 w 分档：

按分隔带绿化宽 w 分三档（`rampConstants.ts`；依据 CJJ 193-2012 表 5.3.4 绿化带最小宽 1.5 m、GB 5768.3-2025 导流线）：
- **w ≥ 5.0 m**：变速车道、新增车道和绿化带都照常。
- **4.0 m ≤ w < 5.0 m（画线分隔）**：车道照建；占用后分隔带剩余宽度小于 `SIDE_GREEN_MIN_REST`（1.5 m）的一段不留绿化带和路缘，改画白实线封闭的导流线区（`segment.ts` 把分隔带条带按剩余宽度拆成绿化条带和 `paint` 条带，导流线轮廓是 `gore-outline`），剩余宽度回到 1.5 m 以上处恢复绿化。
  - 导流线区的画法（GB 5768.3-2025 第 12.11.2 条、第 13.8 条）：外围线白实线宽 20 cm；内部 V 形线宽 45 cm、间距 100 cm、与外围线夹角 45°，尖端迎向车流上游，与开口的三角地带一致（`goreChevrons.ts` 的 `stripChevrons`，车流方向取附加车道的方向）。
  - 封口：条带与绿化段相接处画横线封口；条带在路段端点接开口的三角地带时不封口，三角地带宽端的横线也不画（`bend.ts` `parallelGoreMarkings`，宽端宽度小于 `SIDE_GREEN_MIN_REST` 时），整块导流线区连成一块，中间没有横线。
  - 放不下 V 形线：45 cm 的填充线加外围线和线间净距后，条带最窄处小于约 1.0 m（`STRIP_CHEVRON_MIN_WIDTH`）时整条条带只画外围线，不画断续的 V 形线。4.5 m 分隔带配 3.5 m 车道时剩余宽 1.0 m，属于这种；配 3.25 m 车道时剩余约 1.25–1.7 m，画 V 形线。剩余宽不足 `SIDE_GORE_MIN_WIDTH`（0.5 m）的路段拒绝加车道（`partAuxProblems`）。
- **w < 4.0 m（加长开口，没有变速车道）**：开口长 `sideChannelLength(gap)` = 9 × (gap + 3.5)，gap 是主辅两侧车道边缘之间的净距（含 0.5 m 路缘带；2.0 m 的分隔带约 50 m），两端平头；两块三角地带围出宽 `SIDE_CHANNEL_WIDTH`（3.5 m）、斜率 1:`SIDE_CHANNEL_SLOPE`（9）的斜通道（`geometry/sideOpening.ts` 的 `SideChannel`、`channelGores`，三角地带复用 `parallelGoreMarkings`），通道本身是普通开口（`BendSide.channel`、`BendGeometry.sideChannel`），主路边线虚线通过通道（`bend.ts` 的 `channelMarkings`）。出口在辅路上游车道上通道入口处画垂直于辅路的让行线加倒三角，辅路来车让主路驶出的车；入口在通道主路一端画垂直于通道的让行线，驶入主路的车让主路车。让行线只画在需要让行的那条车道上。sim 里出口的横移连接优先于辅路直行连接（`nodePart.ts` 的 `channelExitFirst`），入口保持默认（直行优先）。
- 带不下标准长度的变速车道或新增车道时退到加长开口，提示里写差多少；加长开口也放不下时拒绝并写差多少。编辑模式出口、入口按钮在分隔带窄时提示“分隔带窄，主路没有变速车道”。局部加宽不做。

## 降级说明（#368）

放不下变速车道或新增车道时照建简化版，原因是结构化的 `Degrade`（`network/degrades.ts`：`code` 类型、`part` 缺主路变速车道还是辅路新增车道、`gap` 差值、`footprint` 缺的车道在路上的位置、`text` 说明，`DEGRADE_FIX` 是改法）。
- 放置：`openingLanePlan` 产出，`planAddSideOpening` 结果的 `degrades` 带出；编辑器用 `planAddSideOpeningAuto`（带变速车道失败时退回不带车道的开口，两次的降级合并）。预览标签写说明和改法，`degradeGhost` 把缺的车道画成虚线轮廓（`tools/degradeGhost.ts`），虚影只盖开口所在一侧（`BendGeometry.sideArea`）。
- 建成后不存进路网：选中进出口时 `sideOpeningDegrades` 按现有横断面和路段长度重算（把开口两侧路段当作放置前的一整段再跑 `openingLanePlan`），只报路段上确实没有的那条车道，显示在 `SideOpeningPanel`。
- 主路下穿某侧辅路不设进口道展宽：`planMainCross` 结果带 `degrades`，同时记在路口节点 `approachDegrades`（路段 id + 说明，存档读写）；`approachDegradeTexts` 只返回路段仍在、这一端仍没有展宽的，`joinInfoOf` 接在圆盘中心的接法原因后面。

## 测试入口

场景 `sideRoadMedian45`（分隔带 4.5 m，画线分隔）、`sideRoadMedian20`（分隔带 2.0 m，加长开口）；`src/core/network/sideOpenings.test.ts`（分隔带窄的几何和放置）、`src/sim/engine/junction/sideOpening.test.ts`（出口让行优先）。
