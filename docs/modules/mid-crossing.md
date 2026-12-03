# 路段人行横道

[junction-settings](junction-settings.md) 的子页，涉及 [geometry](geometry.md)、[sim/graph](sim-graph.md)、[步行网络](walk-network.md)、[traffic-edit](traffic-edit.md)。

路段中间由玩家放置的人行横道，默认没有。依据：CJJ 37-2012（2016 年版）第 9.2.4 条（间距宜 250～300 m）；GB 5768.3-2025 第 8.5.5、8.5.6 条（横道处标线断开、无信号横道设停止线和预告标识线）；GB 51038-2015 第 13.5.3 条第 5 款（预告菱形）。

## 数据

- `RoadNode.midCrossing = { control: 'zebra' | 'button' }`：斑马线或行人按钮信号。做成路段中间的 2 条臂节点，做法同[掉头开口](junction-settings.md#掉头开口)：放置 = 在点击处切分路段，两段沿用交通属性；节点不是接缝，修路不会合掉它。
- 规划操作在 `src/core/network/midCrossings.ts`：`planAddMidCrossing(net, segmentId, s, control)`、`planSetMidCrossingControl`、`planRemoveMidCrossing`（两侧能无损合成一段时合回去）。切开路段放节点和去掉节点合回路段与掉头开口共用 `segmentNodeEdit.ts`。选中后可沿路拖动：`planMoveNode`（`moveNode.ts` 的 `placementProblem`）按与放置相同的条件检查（离端点 ≥ `MID_CROSSING_END_GAP`、横道带画得出），不满足拒绝。
- 拒绝条件：快速路和匝道、单向路、桥上、环形路段、有附加车道或端点偏移的路段（`nodeType.ts` 的 `midCrossingArmProblem`）；离路段端点不到 `MID_CROSSING_END_GAP`（30 m）；两端路口放不下。
- 接上新路成为路口、横断面改得放不下时清掉 `midCrossing`。存档读写、变更集克隆和比较、校验与 `uturnOpening` 同处理。

## 几何

- 节点类型是 `junction`，2 条臂，按直线画的弯道（`bend.ts`，`BendOpening.allMedians`：节点范围内所有实体分隔带，包括机非分隔带和中央分隔带，都换成路面，斑马线连续画过去；依据 CJJ 193-2012 第 5.5.5 条，人行横道与人行道缘石坡道平顺相接）；`JunctionLayout.crossing` 记下它是路段横道。两臂各退让 `CROSSWALK_OFFSET + 横道宽 / 2`，一条横道带居中。
- 横道带只记在 `arms[0]` 名下（`crossings.ts` 的 `computeMidCrossing`），两个方向的连接都穿过它一次（`crossingBands.ts` 的 `connectionCrossings`）。
- 分隔带断开处的端面画法同掉头开口（`BendShape.openedMedians`，渲染在 `roadPieces.ts` 的 `buildBendPiece`）。
- 两个方向各画停止线（`SegmentEndCap.crossingEnd`）；纵向标线在横道处断开（`bend.ts` 的 `MarkingGap`）。斑马线在两个方向的进口前 `CROSSWALK_WARNING_DISTANCES`（35、50 m）处各画一组预告菱形（`'crosswalk-warning'`，3 m × 1.5 m）；按钮信号不画。

## 控制和模拟

- 斑马线：节点没有信号控制，车道图里的横道自动按斑马线处理，车让行人用路口横道的同一套规则（`crosswalkBlocked`、`J_WAIT_PED`），本功能不改引擎的让行规则。
- 行人按钮信号：`junctionControlData` 对横道节点（`crossingControlData`）生成感应控制的两相位方案：相位 1 放行全部直行流向，相位 2 没有流向（行人专用），`plan.walkOnCall` 为真，绿灯按横道长度满足行人最短绿灯。`auto` 为假，所以 `autoSignals=false` 时也生效。
- `walkOnCall`：感应控制里行人专用相位平时每个周期都放行；`walkOnCall` 时只有横道上有人在等才放行（`actuated.ts` 的 `walkOnly`），没人时车辆相位一直绿灯。车道图里记在 `signalActuated`（2 = 感应控制且 `walkOnCall`）。
- 步行网络不需要专门代码：节点的横道边把两侧人行道连起来，人行道被节点切成两段，见[步行网络](walk-network.md)。

## 工具

道路编辑模式里点路段上的人行横道节点（`MidCrossingEditor`，继承 `SegmentNodeEditor`，子面板 `MidCrossingPanel`，见 [traffic-edit](traffic-edit.md#路段人行横道页)）：

- 光标在路段上时按放下后的横道范围显示预览，光标旁写"点击放人行横道"；放不下时写原因；路段长于 `MID_CROSSING_SPACING_MAX`（300 m）时再提示"超过 300 m 没有过街设施"。
- 左键点路段放一条斑马线并选中它（一条撤销记录）；点已有横道选中。子面板"斑马线 / 行人按钮信号"改控制方式，"删除横道"去掉它。
- 编辑模式里路段圆盘点"人行横道"进入放置状态，规则同掉头开口的放置状态（[traffic-edit](traffic-edit.md#路段掉头页)）：放不下时红色虚影加原因，点击放下可连续放，点已有横道删除、按住拖动挪位置，右键回圆盘。

## 测试入口

`midCrossings.test.ts`、`geometry/midCrossing.test.ts`、`sim/graph/midCrossing.test.ts`、`sim/engine/junction/midCrossing.test.ts`、`sim/engine/junction/midCrossingWalkers.test.ts`（真实行人走过横道，机动车和自行车让行）、`compile.fuzz.test.ts`；场景 `midCrossing`（斑马线在 x = −100，按钮信号在 x = 100）。
