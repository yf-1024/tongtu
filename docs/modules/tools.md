# 模块页：tools

位置：`src/tools/`。本页管编辑工具：把指针和键盘输入变成对路网的修改。路网数据见 [network 页](network.md)，几何见 [geometry 页](geometry.md)，吸附引擎在 `src/core/snapping/`。分层与依赖方向见 [architecture.md](../architecture.md)。

## 职责

`ToolManager` 把画布上的指针、滚轮、键盘分派给当前工具、全局快捷键和相机；每个工具实现 `Tool` 接口，经 `EditorContext` 读路网、改路网（只能提交变更集）、写状态栏和浮动标签。工具自己不持有路网，也不直接改路网。

## 对外契约

| 入口 | 文件 | 说明 |
|---|---|---|
| `Tool`、`ToolContext`、`ToolPointerEvent` | `Tool.ts` | 工具接口：`id`、`activate(ctx)`、`deactivate()`，其余回调都可选（指针、取消、右键单击、按键、每帧 `update`） |
| `EditorContext` | `EditorContext.ts` | 编辑类工具从 app 拿到的全部能力：`network`、`geometry`、`revision`、`execute`、提示与通知、拾取、浮动标签、镜头避让、选中车辆（`VehiclePicker`） |
| `ToolManager` | `ToolManager.ts` | 注册与切换（`register`、`setActive`）、输入分派、`pickGround`、`pickAboveGround`、`syncPointerToCamera` |
| 具体工具 | 见下表 | 都由 `src/app/App.ts` 构造、经 `AppActions.registerTool` 注册；操作栏按注册顺序显示 |

输入分派（`ToolManager.ts`）：

- 左键按下、移动、松开交给当前工具；右键拖动属于相机，不交给工具；中键拖动旋转相机。
- 右键单击（位移小于 `RIGHT_CLICK_SLOP_PX`）和 Esc 都调 `onCancel`。
- 按键顺序：当前工具 `onKeyDown`（返回 `true` 则止）→ 撤销重做 → Esc → `onShortcut`（`AppActions.onShortcut`，如 B 切拆除、空格暂停）→ 相机。输入框里的按键一律不处理。
- 指针在 UI 面板上时事件不到画布。
- 滚轮来源（鼠标或触控板）推测、换算成相机操作在 `wheelInput.ts`。

具体工具：

| 工具 | 文件 | 职责 |
|---|---|---|
| `BrowseTool` | `BrowseTool.ts` | 默认工具，不改路网；点车选中 |
| `RoadTool` | `RoadTool.ts` | 修路：1 直线（可折角）、2 曲线（Shift 本笔折角），再按 2 切自动 / 自由（`setCurveFree`）。自动：续画、接路端时相切，终点在空地是圆弧、在路端两端相切，第一笔没有起向时是直线（`solveCurve`）；Tab 切候选，终点按住拖出方向。自由：`role()` 多一个 `'control'`，交点法 `vertexArc`（`solveFree`）；起点有方向时控制点经 `projectOntoRay` 锁在切线上；终点在路端时按自动；匝道、沿线不用（`freeOn`）；平行时控制点定整组中心线，半径按转向内侧最苛刻的那条路对照（`innerLimit`）；R 与 G 共用一个键入框，R 锁定半径或在规范档位间切换，G 键入纵坡；曲线用 `planAlongRoad` 一次修出；连续绘制、抬高；平行开关（`setParallel`）打开时笔线是整组中心线，起点落在一组路端上就整组续画（`findParallelGroupNear`），预览用 `parallelLines`；两端在同一偏移线上时沿它修；所有点经吸附引擎，规划交给 core 的 `planAddRoad`、`planParallelRoads`，预览用 `PreviewMeshes`；引导线画法在 `guideLine.ts` |
| `RampPen` | `RampPen.ts` | `RoadTool` 选匝道类横断面、没开平行时接管指针的匝道笔，按点的位置决定修什么：起点点主线（或单向匝道）是出口（点在中心线左边是左侧出口）；起点在空地或路端、终点点主线是入口，之前可放中间点（`draft` 模式，不接主线修匝道类路）；与主线高差够净空时是中间点（`passesOver`）；起点点一条主线、终点点另一处主线是连接匝道（`planConnectRamp`，一条撤销记录）；集散车道横断面同侧两点是集散车道；点双车道匝道断头是修分岔（`planRampFork`，先后画两条分支，一起提交）。线形一律用 `tangentCandidates` 解两端相切的线（出口、入口的另一端自由），两端都有方向时传入 `bypassObstacles` 取的障碍，候选末尾是绕行、极限值候选（`limitCandidates`），以 `path` 笔交给 `planRamp`；点已有道路、双击或 Enter 完成；R 半径、Tab 换候选、G 坡度、PageUp / Down 高度由 `RoadTool` 持有；每笔候选序号归零（`newStroke`）；4 切换出入口车道数；设计速度随请求传入；右键 / Esc / Backspace 逐个撤回；预览、条带和交叉点标注每帧重算 |
| `InterchangeTool` | `InterchangeTool.ts` | 立交模板，见 [interchange-template](interchange-template.md#工具) |
| `BulldozeTool` | `BulldozeTool.ts` | 点击删除，或按住拖动选起点到当前段的最短路径（`core/network/segmentPath.ts`）后删除（`planRemoveRoads`） |
| `AdjustTool` | `AdjustTool.ts`、`ChainHandles.ts` | 道路子面板里与"修路"并列的"调整"：点道路选中路链，显示节点、弯点、新增位置手柄；拖弯点重画整条路链，拖交点（菱形，圆弧两端切线的交点，`chainVertex`，锁了切向的一端沿切线射线移动）改半径和切点，拖节点改形状（匝道分合流点沿主线滑动），R 半径、Tab 换线形、Delete 删弯点、PageUp / PageDown 节点高度；选中后点卡片改横断面、单向路可反转（`AdjustPanelInfo`）；规划交给 `planRedrawAny`、`planMoveNode`、`changeSection.ts`；`RoadTool.onBuilt` 让它预先选中刚修的路 |
| `UpgradeTool` | `UpgradeTool.ts` | 道路子面板的"升级"：目标是修路笔的横断面或"反转方向"；单击或拖出 `segmentPath` 路径，交给 `planSectionBatch` |
| `TrafficTool` | `TrafficTool.ts` | 交通工具，交通面板的页决定点击做什么，各页的编辑器见 [traffic-edit](traffic-edit.md) |

`RoadTool`、`TrafficTool` 的构造参数里有推给界面的回调（设置、子面板数据）；界面的操作经 `App` 转调工具的方法（如 `TrafficTool.editSignal`）。子面板数据的类型在 `trafficEditTypes.ts`、`signalEditTypes.ts`、`greenWaveInfo.ts`；从路网算出这些数据的纯函数在 `signalEditInfo.ts`、`greenWaveInfo.ts`，配时的修改在 `signalPlanEdit.ts`，车道连接的修改在 `laneLinkEdit.ts`。

## 语义

- **修改只走 `EditorContext.execute(label, changeset)`**：交给撤销栈，一次调用是一条撤销记录。规划函数返回变更集或中文错误，不修改路网，见[变更集与撤销](../../.agents/notes/implemented/architecture/2026-10-28-变更集与撤销.md)。
- **不缓存路网实例**：`network`、`geometry` 是 getter，新建地图或载入场景会替换实例，工具每次通过 `editor` 取。
- **`revision` 判过期**：路网每变一次（执行、撤销、重做、换地图）加 1；工具在 `update` 里比较上次记下的值，变了就重算规划、重画高亮。
- **预览合并到帧**：指针事件只置脏标记，重算在 `update` 里做；相机动而指针没动时，`ToolManager.syncPointerToCamera` 补发一次移动事件。Alt 按下或松开同样补发。
- **覆盖层生命周期**：工具往 `ToolContext.overlay` 放预览对象，`deactivate` 时必须全部移除并释放几何，同一时刻最多一份高亮（`OverlayHighlight`、`PreviewMeshes`）。
- **拾取**：`ToolPointerEvent.ground` 是光标射线与地面（`Ground`）的交点；其他高度用 `pickGround`（绝对高程水平面）或 `pickAboveGround`（离地高度曲面），不得写死 0，见[地面高程抽象](../../.agents/notes/implemented/architecture/2026-10-30-地面高程抽象.md)。
- **取消逐级退回**：`onCancel` 先取消最内层状态（选中车辆、正在画的起点、选中的路口等），没有可退的才 `exitTool` 回浏览工具；各工具退回顺序写在自己的 `onCancel` 注释里。
- **状态栏提示**：`setHint` 常驻到下一次调用，`notify` 几秒后消失。提示随设备（鼠标或触控板）变化时传函数（`HintText`），取消键的写法用 `hints.ts` 的 `cancelKeys`。提示左侧的读数用 `setStatusReading`（匝道笔的立交占地，`RampPen.statusReading`、`format.ts` 的 `interchangeReading`），app 切换工具时清掉。
- **按坡度建造与交叉点标注**：`RoadTool` 按 G 键入坡度（截到 ±12%），终点是自由点时高程 = 起点高程 + 坡度 × 弧长；预览用 `measureRoad(...).crossings` 在每个与已有道路的交叉点标出两路高程和高差，不足 `MIN_CLEARANCE` 时写"不足"。匝道笔同样生效（`RampPen.crossings`）。
- **浮动标签的线形数据**：`RoadTool`（含 `RampPen`）的标签写宽度、弧长、圆心角、转角、最小半径、平曲线长度、坡度、净空、匝道长度和出入口车道数；与规范的对照行由 `format.ts` 的 `limitLine`、`gradeLimitLine` 生成，颜色按 `alignment.ts` 的档位，规划和标签共用同一份阈值，已在标签上按档位显示过的警告不再重复一行。
- **镜头避让**：选中对象后调 `reveal(points)`，点由 `revealPoints.ts` 给出；app 在子面板排好后平移镜头。
- **吸附与引导线**：`RoadTool`（含 `RampPen`）用 `src/core/snapping/` 的 `computeSnap`，开关由界面持有、每次查询时读取（`getSnapSettings`）。规则见[吸附与对齐](../../.agents/notes/implemented/feature/2026-10-29-吸附与对齐.md)。
- 信号、车道连接、绿波的界面行为见[信号配时界面](../../.agents/notes/implemented/feature/2026-10-30-信号配时界面.md)、[车道编辑界面](../../.agents/notes/implemented/feature/2026-10-29-车道编辑界面.md)、[绿波工具与导向线拖动](../../.agents/notes/implemented/feature/2026-10-30-绿波工具与导向线拖动.md)；匝道的规则见[双幅快速路与匝道](../../.agents/notes/implemented/architecture/2026-10-30-双幅快速路与匝道.md)。

## 限制

- `Tool` 回调没有触屏手势；触控板双指轻点按浏览器右键单击处理。
- 工具里的标记、预览用 three 对象，不进 core；`src/tools/` 可以引用 `src/render/`（拾取、覆盖层几何），反方向不行。
- `EditorContext` 只给编辑类工具；`BrowseTool` 也用同一个对象，没有单独的只读版本。
- 同一时刻只有一个当前工具；`TrafficTool` 的多个模式是它内部的状态，不是多个工具。

## 扩展点

- **新工具**：
  1. 新建 `XxxTool.ts` 实现 `Tool`，`id` 唯一（`ToolManager.register` 重复会抛错）；构造参数只收 `EditorContext` 和需要推给界面的回调。
  2. `activate` 里放覆盖层对象、设提示；`deactivate` 里全部清掉；改路网只用 `editor.execute`。
  3. 规划逻辑放 `src/core/`（纯函数，返回变更集或错误），工具只做输入、预览和调用。
  4. 在 `src/app/App.ts` 构造并 `registerTool(tool, { label, parent? })`；`parent` 让它显示为另一个工具的子项（匝道属于道路）。
  5. 需要全局快捷键时改 `AppActions.onShortcut`；需要子面板时在 `src/ui/` 加面板，数据类型放 `src/tools/` 的 `*Types.ts`。
- **交通工具加新模式**：`trafficEditTypes.ts` 的 `TrafficMode` 加值；新建编辑器类（实现 `TrafficTool.ts` 的 `ModeEditor` 接口，参照 `SegmentTrafficEditor`；路段中间的小节点继承 `SegmentNodeEditor`）；`TrafficTool.current()` 加一支，`changed` 里加子面板数据。
- **`EditorContext` 加能力**：改 `EditorContext.ts`，在 `src/app/App.ts` 的 `editorContext()` 实现，并补各测试里手写的假 `EditorContext`（`RoadTool.test.ts`、`RoadTool.ramp.test.ts`）。

## 测试入口

- `RoadTool.test.ts`、`RoadTool.ramp.test.ts`：用手写的假 `EditorContext` 驱动工具，检查规划、提示、预览和提交的变更集；不用 `vi.mock`。
- 纯函数各有同名测试：`signalPlanEdit.test.ts`、`laneLinkEdit.test.ts`、`guideLine.test.ts`、`greenWaveInfo.test.ts`、`wheelInput.test.ts`、`format.test.ts`。
- 覆盖层的线宽、颜色、透明度不进单元测试，在浏览器里看。
- `AdjustTool`、`BulldozeTool`、`TrafficTool`、`InterchangeTool` 和各 `*Editor` 类没有单测，靠 core 的规划函数测试和试玩覆盖。

## 子页

- [交通工具](traffic-edit.md)：交通统计、路口设置、路段设置三组页。
- [绿波工具](green-wave.md)：绿波点选、时距图。
