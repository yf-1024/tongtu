# core/network：规划被拒时的冲突对象

[road-planning](road-planning.md) 的子页。拒绝原因是"离某个对象太近"时，`PlanResult`、`MoveNodeResult`、`RedrawResult` 的失败分支带 `blocker`（只给最近的一处）：圈出的位置和半径、差多少米、建议往哪挪（单位向量）、给玩家看的一句话（方位词，不含编号）。`checkPlannedChange` 的可选参数 `blockers` 收集；覆盖三类：

- 新路离已有路口太近（`planAddRoad` 的 `stopGapBlocker`、`nodeGapBlocker`，及 `resolveOnSegment`）：差 = 要求的间距（3 m / 8 m）− 实际；方向 = 远离已有路口。
- 路口退让放不下（`junctionShapeProblem` 的退让截断）：`ArmCut.grow` 记这条臂的路段至少还要加长多少米（`growToFit`，`cutbackLimit` 的反算），取最小的一条；方向 = 这条臂离开路口的方向。
- 路面与已有路段、路口重叠：用分离轴（`separation`）算挪多远才让开，轴只取垂直于路的方向和路口轮廓的边；挪的是新修或被拖动的一方。净空不足、敞开槽这类挪不开的只圈出对象，文字用规划已有说明。

交角太小等没有对象的拒绝只有文字，写出实际值、要求值和差值。预览和拖动（`BlockerRing`）用红圈标出，标签写 `blocker.text`。

测试：`planBlocker.test.ts`。
