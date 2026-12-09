# 分段点

[junction-settings](junction-settings.md) 的子页，涉及 [road-planning](road-planning.md)、[traffic-edit](traffic-edit.md)。

玩家在路上放的 2 条臂节点，把一条路分成两条，两侧分别选中、分别改横断面和限速。规则见 [road-rules](../design/road-rules.md)。

## 数据

- `RoadNode.splitPoint = true`。放置 = 在点击处切分路段（`segmentNodeEdit.ts` 的 `splitSegmentWithNode`），两段沿用原路段的全部属性；不是接缝（`seamMerge.ts` 的 `isSeam` 为假），修路和换横断面不会把它合掉。
- 路链（`roadChain.ts` 的 `findRoadChain`）在分段点处停下，所以点一侧只选中这一侧，替换工具和圆盘"限速"只改这一侧；另一侧的横断面和限速不变。两侧横断面不同时，分段点是普通的变宽点，渐变段按 [变宽点](ramp-geometry.md#变宽点) 的规则画。
- 规划在 `src/core/network/splitPoints.ts`：`planAddSplitPoint(net, segmentId, s)`、`planRemoveSplitPoint(net, nodeId)`。去掉分段点走 `removeMidMark`：两侧横断面、限速等相同、能无损合成一段时合回一条路，合不成时留下没有标记的普通接缝。放置和删除各是一条撤销记录。
- 拒绝条件：环形路段、主辅路的组合路段、带变速车道或端点偏移的路段、桥上、隧道里；离路口、断头或另一个分段点不到 `SPLIT_POINT_END_GAP`（30 m，沿路量到节点中心），提示写离什么、现在多远、还差多少米；`checkPlannedChange` 不通过。
- 拖动：`planMoveNode` 沿两侧的路滑动（`moveNode.ts` 的 `slideOf`），落点按 `splitPointPlacementProblem` 检查，两侧路段都要不短于 `SPLIT_POINT_END_GAP`。
- 存档读写、变更集克隆和比较、`carryJunctionSettings`（仍是 2 条臂就保留）、`validateNetwork`（要正好是 2 条不同路段的臂）与路段人行横道同处理。

## 工具

- 编辑模式里选中路，圆盘"在此分段"进入放置状态（`SplitPointEditor`，继承 `SegmentNodeEditor`，规则同[路段人行横道的放置状态](mid-crossing.md#工具)）：光标在路上时画出绿色的放置位置；放不下时变红，光标旁写原因；左键放下，可连续放；点已有分段点删除；按住拖动挪位置；右键回圆盘。
- 分段点没有路口几何，标记画成横跨路面的一块（`SplitPointEditor` 的 `nodeBand`），点中靠地面距离判断（`mineAt`，`PICK_RADIUS`）。
- 选中的路两端的分段点显示为节点方框，可拖；选中后按 Delete 删除（`RoadEditor`）。

## 测试入口

`splitPoints.test.ts`。
