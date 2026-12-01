# tools：交通工具（绿波，及点选编辑嵌入的路口、路段交通编辑）

位置：`src/tools/TrafficTool.ts` 和它的各个编辑器，子面板在 `src/ui/`，覆盖层在 `src/render/`。[tools 主页](tools.md)的子页。绿波见 [green-wave](green-wave.md)；标志、信号灯、路口着色的画法见 [junction-signs](junction-signs.md)。

## 模式

- 交通工具（id `traffic`）在操作栏"拆除"之后，面板（`TrafficSubPanel`）放绿波（`signal` 模式的绿波子模式）和进口道加车道（`widen` 模式），退出回到交通统计。
- 路口、路段的编辑在道路编辑模式里点选后出现（[ui](../design/ui.md#点选编辑)）：`EditTool` 持有第二份嵌入的 `TrafficTool`（`embedded`，App 里叫 `junctionTool`，数据推到 `useUiStore.junctionEdit`），点路口调 `pickJunction`（信号与让行、车道功能两页，`switchJunctionPage` 换页并保持选中）、点掉头开口或人行横道节点调 `pickSmallNode`；面板是 `JunctionEditPanel`（挂在 `EditPanel` 里）。`AppActions.trafficEditor()` 按当前工具把信号、车道连接、掉头、横道的操作交给 `trafficTool` 或 `junctionTool`。
- 选中路段的交通属性经 `app.setRoadTraffic` → `RoadEditor.changeTraffic` → `planTrafficBatch` 批量设到所有选中路段，一条撤销记录。
- 换路型：建造菜单的"替换"工具（`ReplaceTool`，id `replace`，归道路类别）：点已有的路，调 `RoadEditor.replaceSection` 把整条路换成建造菜单选中的横断面。
- 模式（`TrafficMode`）决定地图上的点击做什么，归 `TrafficTool` 所有。
- 子面板只显示工具推来的数据（`TrafficEditInfo`，类型在 `trafficEditTypes.ts`、`signalEditTypes.ts`），操作经 `AppApi` 回到工具，每次修改是一条撤销记录。
- 右键 / Esc 逐级退回（`TrafficTool.onCancel`）：选中的车 → 绿波子模式 → 选中的驶入车道 → 选中的路口或路段 → 交通统计页 → 浏览工具（嵌入的那份由 `EditTool.onCancel` 驱动，退完后退出编辑模式）。
- 车道功能、信号与让行、禁止变道、限速页选中路口或路段后调 `EditorContext.reveal`（点由 `revealPoints.ts` 给出：路口的车行道多边形，或路段上点击处前后 15 m 的中心线），被底部面板或右侧交通面板挡住时平移镜头（`ViewReveal`），只在选中的那一刻判断一次。
- 点到的节点不是路口时，状态栏按种类说明（`notJunctionText`：分合流点、分幅点、变宽点不是路口；至少 3 条路相交才是路口）。

## 交通统计页

- 地图上标出出入口：只连着一条路段的节点（道路的断头端）画一个外径 8 m 的绿色圆环，贴在节点高程的路面上，路网变了就更新。左键点车选中，看它的路线（见 [vehicle-render](vehicle-render.md)）。
- **出行率**：滑块档位 `DEMAND_STEPS`（0～3000 次每分钟），0 显示"不生成新车"，默认 120。玩家的选择记在本地存储 `tongtu.demandPerMinute`；URL 参数 `?demand=N` 只设定本次的初始值，不写入本地存储。
- **步行倍数**：出行率下面一行，见 [walk-trips](walk-trips.md#参数与-url)；统计里"步行出行"一组与对外出入口并排。
- **交通组成**：默认收起，折叠按钮上写各车型占比；展开后是小客车、小货车、大货车、大客车四个百分比滑块；拖动一种时其余按原比例分摊剩下的份额，总和保持 100%（`setMixShare`）；记在本地存储 `tongtu.vehicleMix`，`?scene=` 场景也用它。
- 统计每秒约 10 次刷新。不生成车辆时用琥珀色写出原因（断头端自动成为出入口，至少需要两个）。
- 开发者数据默认收起，两个折叠按钮切模式后保持展开状态；游戏里不做不变量检查，"不变量违反"显示"—（游戏里不检查）"，`?checkInvariants=1` 时显示实际计数。

## 车道功能页

`LaneLinkEditor`，纯函数在 `laneLinkEdit.ts`，画面在 `src/render/LaneLinkOverlay.ts`：

- 光标移到路口上时高亮，点击选中。选中后每条驶入车道在停止线处一个蓝色圆点，每条驶出车道起点一个绿色圆点；现有连接画成曲线，直行、左转、右转、掉头分别是白、橙、青、紫（`TURN_COLORS`）。覆盖层抬高 0.25 m。
- 圆点在路口高程平面上拾取，离光标 1.7 m 以内最近的一个（`nearestDot`）。点蓝点选中这条驶入车道，只高亮它的连接，其余连接淡显；再点绿点增加或删掉一条连接（`toggleLaneLink`），只增删主连接：左转的额外落点照常画出，但不在被增删的连接里；点额外落点的出口车道是把它加成完整的主连接（[路口的车道连接与控制](junction-control.md)"玩家的覆盖值"）。不能删掉一条驶入车道的最后一个连接，状态栏说明原因。再点已选中的蓝点、或点路口以外，取消选中车道。
- 子面板按进口道列出（"东进口"等，core 的 `approachShortName`），每个进口道有"禁止左转""禁止掉头"开关；默认规则下这个进口道没有这个转向时开关不可用。另有"恢复默认"按钮。
- 修改都经 core 的 `planSetLaneLinks`、`planSetTurnBan`、`planResetLaneLinks`。

## 选中路段的交通属性、进口道加车道

圆盘菜单（`EditPanel.tsx`）里改：

- **禁止变道**：进口道实线长度 0～100 m，−、+ 每步 10 m，默认 30 m；"整段禁止变道"开关。
- **限速**：20～120 km/h（`SPEED_OPTIONS`）；"除小客车外"：同路段限速和低于路段生效限速的档位（`otherSpeedOptions`），路段限速改到不高于它时 core 在同一个变更集里清掉它。
- **车型限行**：禁止小货车、大货车、大客车（`BANNABLE_TYPES`，小客车不能禁），存成车型掩码 `bannedVehicleTypes`；多选时统一设到所有段。
- 设成与默认相同的值时存成"没有值"（`planTrafficBatch`）。
- **进口道加车道**（`widen` 模式，规则见 [进口道展宽](approach-widening.md)）：入口是交通管理面板的"进口道加车道"按钮（点一段路，面板 `WideningPanel`）。

## 路段掉头页

`UturnOpeningEditor`（继承 `SegmentNodeEditor`），子面板 `UturnOpeningPanel`（`TrafficEditPanels.tsx`）：

- 地图上每个掉头开口的范围画成橙色半透明块。光标在路段上时按放下后的开口范围显示预览，光标旁写"点击放掉头开口"；放不下时不画预览，光标旁写原因。
- 左键点路段在那里放一个开口并选中它（一条撤销记录）；点已有开口选中；点路口时状态栏说明路口里不能放。
- 子面板每个方向一个"允许掉头"开关，按车辆行驶方向写（"东往西方向"）；只剩一个方向时这个开关不可用。"删除开口"去掉选中的开口。
- 选中后按住开口拖动沿路移动（`SegmentNodeEditor` 的 `onPointerUp` 调 `planMoveNode`，松手才提交；放不下时拒绝，不清掉设定）。
- 修改经 core 的 `planAddUturnOpening`、`planSetUturnOpening`、`planRemoveUturnOpening`，移动经 `planMoveNode`。

## 路口细项页

见[路口细项](junction-detail.md#界面)。

## 路段人行横道页

操作见[路段人行横道](mid-crossing.md#工具)。

## 信号与让行页

`SignalEditor`，配时的修改在 `signalPlanEdit.ts`，面板数据在 `signalEditInfo.ts`，面板在 `SignalPanel.tsx`、`SignalPlanEditor.tsx`、`SignalTimeline.tsx`：

- 进入时地图上按控制方式给路口着色（`JunctionControlOverlay`）；悬停高亮、点击选中路口。
- **控制方式**：自动（括号里写现在是信号灯还是无信号）、信号灯、无信号；"恢复自动"。生成不出方案的路口"信号灯"不可用。
- **无信号**：每个进口道一个选择：无、减速让行、停车让行。`?signals=off` 时自动装灯的路口按无信号显示，标志按钮不可用并说明"先把控制方式改成无信号"。
- **配时编辑都从生效的方案出发**（`JunctionGeometry.control.plan`，`editPlan` 算出新方案交给 core 的 `planSetJunctionControl`）：自动配时的路口第一次修改时就以自动方案为基础存成玩家的方案。冲突、流向没有绿灯这些规则只在 core 判断，被拒绝时状态栏显示原因。
- **面板从上到下**：控制方式；行人过街（有人行横道的路口每条横道一行：长度，步行倍数为 0 时加过街流量，数据来自 `GeometryCache.getCrosswalks`，见[路口设计](../design/junctions.md#行人过街流量)；模拟里有人的横道再加实测的平均等待和已过街人数，见 [pedestrians](pedestrians.md#统计)）；时间条；模板（不适用的不可用，`templateProblem`）；相位表；"加一个相位"（空相位，绿灯 `NEW_PHASE_GREEN` 20 s）；"行人专用相位"（没有流向的相位，`addWalkPhase`）；进口设置（每个进口一行："右转受灯控""左转待转区""直行待行区"）；感应控制和相位差。
- **相位表**：每个相位一行：绿灯 −/+（每步 5 s；感应控制时是最短、最长两组），按进口排的左转、直行、右转箭头（不显示掉头），上移、下移、删除。箭头三种状态：亮绿灯、可以加入、不可用；不可用时悬停或点击说明原因（与谁冲突，或"先打开右转受灯控"）。删除会让某个流向没有绿灯、或只剩 2 个相位时不可用。不可用的按钮用变灰样式加 `aria-disabled`（`GatedButton`），不用 `disabled`。
- **右转受灯控**打开时把这个进口道的右转挂到同一进口直行亮绿灯的相位（没有直行时跟左转，再没有时单独加一个相位）；关掉时从相位里去掉右转，空了的相位删掉。
- **待转区开关**：规则上能设、但几何放不下时置灰，原因"路口太小，放不下待转区"（`WAITING_TOO_SMALL`）；直行待行区不可用的原因见 `STRAIGHT_ZONE_ISSUES`。已打开、后来放不下的开关仍能关。
- **感应控制**：打开时每个相位的最短绿灯取 min(`DEFAULT_MIN_GREEN`, 绿灯)；关掉时去掉最短绿灯，开、关一次回到原方案。相位差每步 5 s，在周期内循环。套用模板保留感应控制、相位差（对新周期取模）和仍满足条件的待转区。
- **时间条**：第一行写"自动配时 · 周期 N s（改动后存为自定义方案）"或"自定义配时 · 周期 N s"；一个周期一条横条，按相位分段画绿、黄、全红，每个流向一行自己的绿灯时段；竖线随模拟时间走（`cyclePosition`，每秒约 10 次）。感应控制时按最长绿灯画，并标明"感应控制按来车缩短"。下面每条横道（`timedCrosswalks`）一行行人灯；行人绿灯不够或红灯超过 90 s 时标红并列出原因，不拒绝方案（`pedestrianRows`）。
- 一次改很多值的操作（套用模板、改控制方式、恢复自动、生成绿波）在状态栏说一句结果，如"已套用两相位模板：2 个相位，周期 46 s"；撤销记录的名字是 `planActionLabel`。

## 状态栏通知

规划结果里有路口的车道连接或信号配时因为臂变了而恢复默认时，状态栏通知"路口的车道连接已恢复默认""路口的信号配时已恢复默认"，两种都有时合成一条（`hints.ts` 的 `resetNotice`）。恢复默认本身由 core 在同一个变更集里完成。
