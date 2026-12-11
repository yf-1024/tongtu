# 路口细项：掉头方式、掉头段长度、人行横道

[junction-settings](junction-settings.md) 的子页，涉及 [geometry](geometry.md)、[uturn-zone](uturn-zone.md)、[traffic-edit](traffic-edit.md)。玩家对一个路口设的三项细节，存在节点上，默认值不存。

## 数据

| 数据 | 含义 | 没有值时 |
|---|---|---|
| `RoadNode.uturnMode` | 路口掉头方式：`'inside'`（路口内掉头，不用掉头段）、`'none'`（禁止掉头：不生成默认掉头，`laneLinks` 里的掉头连接不生效但保留）；读档只接受这两个值，≥ 3 条臂的节点才有 | 路段掉头段（有放得下的臂时），放不下的臂路口内掉头 |
| `RoadNode.uturnZoneLength` | 掉头段长度（米，整数，`UTURN_ZONE_LENGTH_MIN`～`UTURN_ZONE_LENGTH_MAX` = 10～40）；只对路段掉头段有意义 | `UTURN_ZONE_LENGTH`（20 m） |
| `RoadNode.crosswalkEdits` | 路口人行横道的修改，每条 `{segment, removed?, shift?}`：`removed` 删掉这条臂的横道（行人绕行），`shift`（1～`CROSSWALK_SHIFT_MAX` = 6 m，整数）把横道沿这条臂往路段内挪；按路段 id 升序，没有修改的臂不写 | 每条臂都画横道，位置按 `CROSSWALK_OFFSET` |

`src/core/network/junctionDetail.ts`：

- `planSetUturn(net, nodeId, choice, length?)`：`choice` 为 `'zone'`（默认）、`'inside'`、`'none'`，默认值不存。选 `'none'` 时 `laneLinks` 里的掉头连接保留、生成连接时跳过，改回别的方式后恢复；有臂退回路口里掉头时给提示，写明是哪个进口。`uturnChoiceOf`、`uturnLengthOf` 读当前值。
- `planSetCrosswalk(net, nodeId, segment, change)`：删除或挪动一条臂的横道；挪动后横道带不复存在时拒绝。`crosswalkEditOf` 读当前值。
- 校验（`junctionDetailProblems`，`validate.ts` 第 10 步调用）：`crosswalkEdits` 里的路段是这个节点的臂、`shift` 在范围内。读档入口（`RoadNetwork.ts`）校验字段形状。
- 联动（`controlLinkage.ts`）：臂数变到 < 3 时三项设定都去掉；加减臂时 `uturnMode`、`uturnZoneLength` 保留，`crosswalkEdits` 只保留还在的臂并跟着路段改名。
- 几何：`junctionLayout.ts` 的 `withZones` 取 `uturnZoneLength`；`uturnMode` 有值时不用掉头段；`armAllowsUturn`、`laneConnections` 在 `'none'` 时不生成默认掉头；`crossings.ts` 读 `crosswalkEdits`（删除的臂横道宽度 0，挪动的臂横道带内移）。玩家写的 `laneLinks` 优先于默认掉头。

## 界面

模式 `'marks'`，`JunctionMarkEditor`（`src/tools/JunctionMarkEditor.ts`，共用的选路口逻辑在 `JunctionPick.ts`），底部小面板 `JunctionMarkPanel`（`TrafficEditPanels.tsx`）。圆盘菜单选"人行横道""掉头""待转区"后只显示这一类的标记（`MarkKind`），标记画在路口高程平面上（画面 `src/render/MarkOverlay.ts`）：能点的是圆（开着实心，关着或点不开的是虚线空心圆，悬停时画"+"或"×"表示点了之后打开还是关闭），能拖的是方块（悬停黄框）：

- 人行横道：每条有横道的臂一个实心圆，点一下删除，已删除的臂在入口处留一个虚线空心圆，点一下恢复；不能拖动。存档里已有的"内移"照旧生效，界面不再改它。
- 掉头：路口中心一个圆，只开关：允许（路段掉头段或路口内掉头，实心）点了改为禁止掉头，禁止（虚线空心）点了改为路段掉头段；"路口内掉头"在小面板的三个方式按钮里选。选"路段掉头段"时每个有掉头段的臂在掉头段远端有一个方块，拖动改长度（10～40 m，每 1 m 取整，松手提交，所有臂一起改）。放不下掉头段的臂退回路口里掉头（[掉头段](uturn-zone.md)），在这条臂的进口道上有一个红色虚线空心圆，点一下说明原因；小面板在掉头段长度下面用琥珀色列出退回的进口（`JunctionMarkInfo.fallbackArms`，`src/tools/uturnFallback.ts` 的 `uturnFallbackArms`），路口内掉头方式下没有。
- 待转区、待行区：每个进口道两个圆（左转待转区、直行待行区），点一下开关（只有一条车道的进口，两个圆沿路前后错开 1.4 m，不重叠），走信号编辑器的 `waitingZone`、`straightWaitingZone` 动作；放不下或没有信号灯时是红色虚线空心圆，悬停提示原因。
- 每次修改一条撤销记录，经 `planSetUturn`、`planSetCrosswalk`；`TrafficTool.setJunctionUturn`，经 `AppApi` 传给界面。

## 控制方式

面板顶上的四种控制方式（`ControlMode`，`signalEditInfo.ts`）。core 只有"信号"和"无信号 + 各进口标志"，后三种都是无信号加标志：

- 让行：全部进口减速让行（`allYieldSigns`）。
- 主路优先：主路进口无标志，其余进口减速让行（`priorityRoadSigns`）。主路取道路等级最高的臂；最高等级的臂不是正好两条时，取含最高等级臂、等级和车道数之和最大的一对相对臂。
- 无控制：没有标志。
- 高亮哪种按标志个数推出（`modeOfSigns`）：都有是让行，都没有是无控制，其余是主路优先；改单个进口的标志后随之变化。

## 车道连接

`LaneLinkEditor`（选路口的逻辑在 `JunctionPick.ts`），纯函数在 `laneLinkEdit.ts`，画面在 `src/render/LaneLinkOverlay.ts`：

- 光标移到路口上时高亮，点击选中。选中后每条进口车道在停止线处一个蓝色实心方块（进口连接点，`junctionLaneDots`），每条出口车道起点一个白色方框（出口连接点），并画出路口的全部主连接（直行、左转、右转、掉头分别是白、橙、青、紫，`TURN_COLORS`）。
- 点进口连接点选中这条车道（`picked`）：整条进口车道从停止线往上游 14 m 高亮（`laneEndShape`），连接点换成黄色外圈，其他车道的连线变淡；和它还没连着的出口连接点变绿框，已经连着的换成实心（`linked`）。
- 选中进口车道后点出口连接点加一条连接（游戏接口操作 `addLaneLink`，已连着时说明）；选中保持不变，可以接着连这条车道的其他出口；再点同一个进口连接点、点空白或按 Esc 取消选中。
- 点连线（0.9 m 内）删除它（操作 `removeLaneLink`）；一条车道的最后一条连接不能删，状态栏说明原因。悬停连线时加粗并在光标处画"×"。
- 增删经 `planAddLaneLink`、`planRemoveLaneLink`（core，主连接取 `motorConnections`，改完经 `planSetLaneLinks` 整组提交），一次修改一条撤销记录。路面导向箭头由 core 按连接画。
- 没有连线的车道画红色：进口车道没有去向（`junctionLaneDots` 的进口点没有以它为起点的连线）、出口车道没有车驶入；底部提示写条数（`LaneLinkEditor.deadLanes`）。在分组里点到路口空白处会退回圆盘，并通知一句。
- 小面板只有"恢复默认"（`planResetLaneLinks`）；改车道连接让信号配时恢复自动时状态栏说明（`resetNotice`）。
- 禁止左转、禁止掉头不单独设开关：删掉对应的连线即可。

## 测试入口

`src/core/network/junctionDetail.test.ts`（规划、校验、联动、存档往返）、`src/core/network/approachRules.test.ts`（展宽做法和渐变段长度）。


