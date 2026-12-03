# 路口细项：掉头方式、掉头段长度、人行横道

[junction-settings](junction-settings.md) 的子页，涉及 [geometry](geometry.md)、[uturn-zone](uturn-zone.md)、[traffic-edit](traffic-edit.md)。玩家对一个路口设的三项细节，存在节点上，默认值不存。

## 数据

| 数据 | 含义 | 没有值时 |
|---|---|---|
| `RoadNode.uturnMode` | 路口掉头方式：`'inside'`（路口内掉头，不用掉头段）、`'none'`（禁止掉头：不生成默认掉头，`laneLinks` 里的掉头连接不生效但保留）；读档只接受这两个值，≥ 3 条臂的节点才有 | 路段掉头段（有放得下的臂时），放不下的臂路口内掉头 |
| `RoadNode.uturnZoneLength` | 掉头段长度（米，整数，`UTURN_ZONE_LENGTH_MIN`～`UTURN_ZONE_LENGTH_MAX` = 10～40）；只对路段掉头段有意义 | `UTURN_ZONE_LENGTH`（20 m） |
| `RoadNode.crosswalkEdits` | 路口人行横道的修改，每条 `{segment, removed?, shift?}`：`removed` 删掉这条臂的横道（行人绕行），`shift`（1～`CROSSWALK_SHIFT_MAX` = 6 m，整数）把横道沿这条臂往路段内挪；按路段 id 升序，没有修改的臂不写 | 每条臂都画横道，位置按 `CROSSWALK_OFFSET` |

`src/core/network/junctionDetail.ts`：

- `planSetUturn(net, nodeId, choice, length?)`：`choice` 为 `'zone'`（默认）、`'inside'`、`'none'`，默认值不存。选 `'none'` 时 `laneLinks` 里的掉头连接保留、生成连接时跳过，改回别的方式后恢复；有臂放不下掉头段时给提示。`uturnChoiceOf`、`uturnLengthOf` 读当前值。
- `planSetCrosswalk(net, nodeId, segment, change)`：删除或挪动一条臂的横道；挪动后横道带不复存在时拒绝。`crosswalkEditOf` 读当前值。
- 校验（`junctionDetailProblems`，`validate.ts` 第 10 步调用）：`crosswalkEdits` 里的路段是这个节点的臂、`shift` 在范围内。读档入口（`RoadNetwork.ts`）校验字段形状。
- 联动（`controlLinkage.ts`）：臂数变到 < 3 时三项设定都去掉；加减臂时 `uturnMode`、`uturnZoneLength` 保留，`crosswalkEdits` 只保留还在的臂并跟着路段改名。
- 几何：`junctionLayout.ts` 的 `withZones` 取 `uturnZoneLength`；`uturnMode` 有值时不用掉头段；`armAllowsUturn`、`laneConnections` 在 `'none'` 时不生成默认掉头；`crossings.ts` 读 `crosswalkEdits`（删除的臂横道宽度 0，挪动的臂横道带内移）。玩家写的 `laneLinks` 优先于默认掉头。

## 界面

模式 `'marks'`，`JunctionMarkEditor`（`src/tools/JunctionMarkEditor.ts`，共用的选路口逻辑在 `JunctionPick.ts`），底部小面板 `JunctionMarkPanel`（`TrafficEditPanels.tsx`）。圆盘菜单选"人行横道""掉头""待转区"后只显示这一类的标记（`MarkKind`），标记是路口高程平面上的圆点（画面 `src/render/MarkOverlay.ts`）：

- 人行横道：每条有横道的臂一个圆点，点一下删除，已删除的臂在入口处留一个灰点，点一下恢复；不能拖动。存档里已有的"内移"照旧生效，界面不再改它。
- 掉头：路口中心一个圆点，点一下按 路段掉头段 → 路口内掉头 → 禁止掉头 轮换；选"路段掉头段"时每个有掉头段的臂在掉头段远端有一个紫色端点，拖动改长度（10～40 m，每 1 m 取整，松手提交，所有臂一起改）。小面板里也有三个方式按钮。
- 待转区、待行区：每个进口道两个圆点（左转待转区、直行待行区），点一下开关（只有一条车道的进口，两个圆点沿路前后错开 1.4 m，不重叠），走信号编辑器的 `waitingZone`、`straightWaitingZone` 动作；放不下或没有信号灯时圆点是红色，悬停提示原因。
- 每次修改一条撤销记录，经 `planSetUturn`、`planSetCrosswalk`；`TrafficTool.setJunctionUturn`，经 `AppApi` 传给界面。

## 车道转向

`LaneLinkEditor`（选路口的逻辑在 `JunctionPick.ts`），纯函数在 `laneLinkEdit.ts`，画面在 `src/render/LaneLinkOverlay.ts`：

- 光标移到路口上时高亮，点击选中。选中后每条驶入车道在停止线前 6 m 画一块深色底板，上面是这条车道现在能去的转向箭头（直行、左转、右转、掉头）；光标在箭头上时底板变蓝，并画出这条车道的连接曲线（直行、左转、右转、掉头分别是白、橙、青、紫，`TURN_COLORS`）。
- 点箭头切换到下一个转向组合（`nextTurns`）：候选转向来自 `junctionLaneTurns`（按到各出口臂的夹角分类，只有最左车道且路口允许掉头时才有掉头），组合只取相邻的转向，循环一圈回到起点。`setLaneTurns` 算出整个路口的主连接：保留已有的同转向连接，其余连到该出口臂上最近的驶出车道，再经 `planSetLaneLinks` 提交。
- 小面板只有"恢复默认"（`planResetLaneLinks`）；改车道连接让信号配时恢复自动时状态栏说明（`resetNotice`）。
- 禁止左转、禁止掉头不再单独设开关：把箭头里去掉左转或掉头即可。

## 测试入口

`src/core/network/junctionDetail.test.ts`（规划、校验、联动、存档往返）、`src/core/network/approachRules.test.ts`（展宽做法和渐变段长度）。
