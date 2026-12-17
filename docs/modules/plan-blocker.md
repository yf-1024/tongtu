# core/network：规划被拒时的冲突对象

[road-planning](road-planning.md) 的子页。拒绝原因是"离某个对象太近"时，`PlanResult`、`MoveNodeResult`、`RedrawResult` 的失败分支带 `blocker`（只给最近的一处）：圈出的位置和半径、差多少米、建议往哪挪（单位向量）、给玩家看的一行短句 `text`（方位词，不含编号）和可选的悬停说明 `detail`（差值、办法、规范条文；没有时不显示）。`checkPlannedChange` 的可选参数 `blockers` 收集；覆盖：

- 新路上两个落点太近（`planAddRoad` 的 `stopGapBlocker`、`nodeGapBlocker`）：差 = 要求的间距（3 m / 8 m）− 实际；方向 = 远离已有的路口或路端。离已有路口、接缝或断头 3～8 m 的端点或交点不走这里，由 `SeamFixes` 自动并入或截断（两端都是断头仍拒绝）。
- 路口退让放不下（`junctionShapeProblem` 的退让截断）：`ArmCut.grow` 记这条臂的路段至少还要加长多少米（`growToFit`，`cutbackLimit` 的反算），取最小的一条；方向 = 这条臂离开路口的方向。
- 路口形状无法生成（退让没被截断，圆角形状退化，如拖一条臂的端点到另一条臂旁边）、变宽点和路口接缝合不成：`shapeBlocker` 只圈出节点（半径同退让上限），`text` 写一行原因，`detail` 写具体数值和办法；退化没有可算的差值，`amount` 为 null。
- 路面与已有路段、路口重叠：用分离轴（`separation`）算挪多远才让开，轴只取垂直于路的方向和路口轮廓的边；挪的是新修或被拖动的一方。净空不足、敞开槽这类挪不开的只圈出对象，文字用规划已有说明。

- 沿已有路修路（`planAlongRoad`，平行路规划经它）：原样带回逐段规划的 `blocker`。
- 横穿放不下（`planCrossingRoad`）：圈出被交的那条路段（`markBlocker`），文字用原来的说明。
- 与已有道路共线重叠（`planAddRoad` 的 `collinearBlocker`）：圈出被压的路段，半径最大 30 m。

`blocker.elevation` 是冲突对象在圈处的路面高程（`withElevation`：节点取节点高程，路段取投影处高程），`BlockerRing` 按它画，高架上的冲突不画到地面。

交角太小等没有对象的拒绝只有短句文字。预览和拖动（`BlockerRing`）用红圈标出，标签写 `blocker.text`；`blocker.detail` 在预览标签、状态栏通知的悬停提示（`title`）里显示。警告的悬停说明用 `PlanResult.warningDetails`（按警告文字索引），同样在预览标签和通知里显示。

测试：`planBlocker.test.ts`。
