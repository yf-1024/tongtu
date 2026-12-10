# 主辅路进出口：分隔带窄

[side-opening](side-opening.md) 的子页。分隔带窄时没有位置给变速车道、新增车道，按绿化宽 w 分档：

按分隔带绿化宽 w 分三档（`rampConstants.ts`；依据 CJJ 193-2012 表 5.3.4 绿化带最小宽 1.5 m、GB 5768.3-2025 导流线）：
- **w ≥ 5.0 m**：变速车道、新增车道和绿化带都照常。
- **4.0 m ≤ w < 5.0 m（画线分隔）**：车道照建；占用后分隔带剩余宽度小于 `SIDE_GREEN_MIN_REST`（1.5 m）的一段不留绿化带和路缘，改画白实线封闭的导流线区（`segment.ts` 把分隔带条带按剩余宽度拆成绿化条带和 `paint` 条带，导流线轮廓是 `gore-outline`），剩余宽度回到 1.5 m 以上处恢复绿化。剩余宽不足 `SIDE_GORE_MIN_WIDTH`（0.5 m）的路段拒绝加车道（`partAuxProblems`）。
- **w < 4.0 m（加长开口，没有变速车道）**：开口长 `sideChannelLength(gap)` = 9 × (gap + 3.5)，gap 是主辅两侧车道边缘之间的净距（含 0.5 m 路缘带；2.0 m 的分隔带约 50 m），两端平头；两块三角地带围出宽 `SIDE_CHANNEL_WIDTH`（3.5 m）、斜率 1:`SIDE_CHANNEL_SLOPE`（9）的斜通道（`geometry/sideOpening.ts` 的 `SideChannel`、`channelGores`，三角地带复用 `parallelGoreMarkings`），通道本身是普通开口（`BendSide.channel`、`BendGeometry.sideChannel`），主路边线虚线通过通道（`bend.ts` 的 `channelMarkings`）。出口在辅路上游车道上通道入口处画垂直于辅路的让行线加倒三角，辅路来车让主路驶出的车；入口在通道主路一端画垂直于通道的让行线，驶入主路的车让主路车。让行线只画在需要让行的那条车道上。sim 里出口的横移连接优先于辅路直行连接（`nodePart.ts` 的 `channelExitFirst`），入口保持默认（直行优先）。
- 带不下标准长度的变速车道或新增车道时退到加长开口，提示里写差多少；加长开口也放不下时拒绝并写差多少。编辑模式出口、入口按钮在分隔带窄时提示“分隔带窄，主路没有变速车道”。局部加宽不做。

## 测试入口

场景 `sideRoadMedian45`（分隔带 4.5 m，画线分隔）、`sideRoadMedian20`（分隔带 2.0 m，加长开口）；`src/core/network/sideOpenings.test.ts`（分隔带窄的几何和放置）、`src/sim/engine/junction/sideOpening.test.ts`（出口让行优先）。
