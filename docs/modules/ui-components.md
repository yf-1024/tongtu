# 界面组件库

`src/ui/components/`：深色毛玻璃风格的 React 组件，数值规范见 [ui-style](../design/ui-style.md)，状态和用法见 [ui-components](../design/ui-components.md)。

## 入口

- 用组件的地方 `import { Button, … } from './components'`（`index.ts`），它同时加载 `tokens.css` 和 `components.css`。组件所在的根元素加 `ui-scope` 类（字体、字号、按钮复位）。
- `tokens.css`：全部 CSS 变量（`--ui-*`），数值与 ui-style 一一对应；`components.css`：组件样式，只读变量，不写死数值。
- 组件：`Button`（主要、次要、文字、危险）、`Tabs`、`Segmented`、`Chip`、`Switch`、`Stepper`、`ListRow`、`Panel`（含 `GroupTitle`、`Card`）、`Toast`（`info`、`success`、`warning`、`error` 四种，`info` 无图标）、`Hint`、`Toolbar`、`ToolbarSeparator`、`ToolButton`。禁用整体 38% 不透明度；组件不收 `className`，样式变化只通过属性。
- 图标尺寸参数：`src/ui/icons.tsx` 的 `ChevronRightIcon`、`CloseIcon`、`CheckCircleIcon`、`WarningIcon`、`ErrorIcon` 带 `size`。

## 规范页

开发服务器打开 `/ui-kit.html`（`ui-kit.html` → `src/ui/components/kit/`）。页上每个组件列出默认、悬停、选中、禁用四种状态；悬停行用 `forceHover` 属性（加 `is-hover` 类，样式与 `:hover` 相同）固定显示。颜色色块的值读自 CSS 变量，字号字重和圆角读自实际渲染，改变量后规范页自动跟着变。`ui-kit.html` 不进生产构建。

## 信息面板概览页

`OverviewPage.tsx`：三个结论块（整体路况、平均通勤、平均车速，箭头是和 5 分钟前比）、最堵的路口列表（只列轻度拥堵及以上的路口，行内给档位名称和颜色；点一行调 `AppApi.focusJunction`，镜头平滑飞到路口上方，距离不超过 120 m，朝向不变，不改选中）、出行方式分段条；下面"更多数据"收起原来的明细（`TrafficStats.tsx` 的 `StatsMode`）。结论块的数字用大字、分/秒和 km/h 用小字，值再长也只在卡片内换行，不遮挡相邻卡片。

- 数据：`OverviewWatch`（`src/app/overviewWatch.ts`）每帧调用，概览页打开时每 2 s、关着时每 10 s（让 5 分钟对比一直有数据）发 Worker 消息 `inspectOverview`；刚打开概览页时立即查一次，有车但车速比还没查回来时 2 秒后重查。结果推到 store 的 `overview`。Worker 侧 `Simulation.overview` → `junctionStats.ts` 的 `trafficOverview`：整体车速比（有观测的车道边按边长加权平均车速比，见[决策记录](../../.agents/notes/implemented/feature/2026-12-10-整体路况按路段长度加权.md)）和延误前 N 名路口（一遍遍历机动车边，路口延误口径与 `junctionStats` 相同）。`limit` 为 null 时返回全部有观测的路口（交通管理清单用）。
- 对比：`TrendHistory`（`src/app/trendHistory.ts`）按模拟时间每 10 s 记一份，模拟时间倒退（换图）时清空。
- 阈值和取舍见[决策记录](../../.agents/notes/proposed/feature/2026-12-10-界面风格和组件库.md)。

## 信息面板的交通统计页

`TrafficStats.tsx` 的 `StatsMode`，信息面板概览页"更多数据"里：

- **出行率**：滑块档位 `DEMAND_STEPS`（0～3000 次每分钟），0 显示"不生成新车"，默认 120。玩家的选择记在本地存储 `tongtu.demandPerMinute`；URL 参数 `?demand=N` 只设定本次的初始值，不写入本地存储。
- **步行倍数**：出行率下面一行，见 [walk-trips](walk-trips.md#参数与-url)；统计里"步行出行"一组与对外出入口并排。
- **交通组成**：默认收起，折叠按钮上写各车型占比；展开后是小客车、小货车、大货车、大客车四个百分比滑块；拖动一种时其余按原比例分摊剩下的份额，总和保持 100%（`setMixShare`）；记在本地存储 `tongtu.vehicleMix`，`?scene=` 场景也用它。
- 统计每秒约 10 次刷新。不生成车辆时用琥珀色写出原因（断头端自动成为出入口，至少需要两个）。
- 开发者数据默认收起，两个折叠按钮切模式后保持展开状态；游戏里不做不变量检查，"不变量违反"显示"—（游戏里不检查）"，`?checkInvariants=1` 时显示实际计数。

## 交通管理面板

`TrafficSubPanel.tsx`（底栏"交通"），全路网的交通管理：

- 标题"交通管理"，副标题写路口总数和各管制方式的个数（信号、让行、无控制）。
- "地图按管制方式着色"开关（默认开，store 的 `trafficColoring`）下面一行图例：三种管制方式各给手动设置和自动两个色块，颜色取 `CONTROL_COLORS`（和 `JunctionControlOverlay` 同一张表）。
- 路口清单：`Segmented` 按全部、信号、让行筛选，列表每行用 `ListRow`，左边是路况圆点（`levelOfDelay`／`levelStyle`），中间是路口名和管制方式小标签（自动的另加"自动"），右边是等待秒数；没有观测写"暂无统计"。清单有高度上限，路口多时在里面滚动。
- 点一行 `AppApi.showJunction`：切到编辑模式、选中路口（`EditTool.selectJunction` → `TrafficTool.selectJunction`），镜头飞过去，右侧换成路口面板。
- 数据：`TrafficPanelWatch`（`src/app/TrafficPanelWatch.ts`）在清单打开时每 2 秒查一次 `inspectOverview`（`limit` 为 null），用 `GeometryCache` 的全路网路口、`displayedControl` 的管制方式和查回来的平均延误拼成 store 的 `trafficPanel`；路网版本变了也重新拼。同一份数据里还有绿波列表和批量规则的当前值。
- 绿波：一条记录一行（`TrafficGreenWaveRow`），写路名、方向、路口数、车速；状态不是 `ok` 时下面写"配时已改"或"失效"和原因。行尾"编辑"调 `AppApi.editGreenWave({ kind: 'edit', waveId })`，"删除"调 `AppApi.removeGreenWave`。下面是"新建绿波"。
- 批量规则：每个道路等级一行 `Segmented`（"预设"加这个等级预设用到的限速），自动装灯门槛一行（"次干路及以上""主干路及以上"），调 `AppApi.setRoadClassSpeedLimit`、`AppApi.setAutoSignalClass`。
- 进口道加车道不在这里，在编辑模式的路段圆盘里，见 [traffic-edit](traffic-edit.md#选中路段的交通属性进口道加车道)。

## 限制

- 面板逐个迁移中，已迁移：信息面板（`InfoViewPanel.tsx`、`OverviewPage.tsx`、`PerfPage.tsx`、`TrafficStats.tsx`、`infoview.css`）、修路面板右侧选项（`RoadSubPanel.tsx`）、工具条、操作提示条、顶部通知、路况条（`ActionBar.tsx`、`StatusBar.tsx` 的 `HintBar`/`NoticeBar`/`StatusInfo`、`TrafficBar.tsx`）、车辆面板（`VehiclePanel.tsx`）、路段统计（`RoadAnalysisPanel.tsx`）、交通面板（`TrafficSubPanel.tsx`、`JunctionEditPanel.tsx`、`TrafficEditPanels.tsx`、`SignalPanel.tsx`、`SignalPlanEditor.tsx`、`SignalTimeline.tsx`、`GreenWavePanel.tsx`、`signal.css`）、菜单和快捷键（`MenuButton.tsx`）、快照（`SnapshotPanel.tsx`）、纵断面（`ProfilePanel.tsx`）、指北针（`Compass.tsx`）、编辑模式圆盘菜单和下方面板（`EditPanel.tsx`、`radial.css`）、横断面编辑器和套用确认框（`SectionEditor.tsx`、`SectionApplyDialog.tsx`、`sectionEditor.css`、`sectionApply.css`）；`RoadSubPanel.tsx` 的道路卡片仍用 `ui.css`。游戏界面根元素 `#ui`（`index.html`）带 `ui-scope` 类。
- 面板内布局（路口、信息面板等）不在组件库里，由各面板自己拼。

## 路口面板

编辑模式选中路口后的右侧面板（`src/ui/JunctionPanel.tsx`、`junction-panel.css`）。管制方式、让行标志、配时编辑器来自 `SignalPanel.tsx`、`SignalPlanEditor.tsx` 导出的部件。

- 结论：`junctionVerdict.ts`，按平均延误分五档（`src/app/junctionLevels.ts` 的 `levelOfDelay`：≤10 秒/车畅通、≤20 基本畅通、≤35 轻度拥堵、≤55 中度拥堵，更高严重拥堵），名称和颜色与路段五档路况色同一套；轻度拥堵及以上点出 `junctionPanel` 标的排队最长进口，畅通和基本畅通只写档位名称；没有延误数据写"暂无统计"。平均延误来自 `JunctionDelayWatch`（`junctionDelay`）。分界和取舍见[决策记录](../../.agents/notes/implemented/feature/2026-12-10-路口按延误分五档.md)。
- 标题用 `AppApi.junctionName`（与概览页最堵路口同一个函数，`overviewWatch.ts`），副标题写 `管制方式（自动|自动配时|固定）· N 个进口`，主辅路路口再接上接法；`signal.auto` 为假但配时仍是自动方案时写"自动配时"，改过配时或无信号时写"固定"（环岛、立交模板也会写死控制，不一定是玩家设的）。管制方式是一个 `Switch`"管制方式自动"（只管管制方式由谁定；括号里的"自动配时"指配时方案）加一个始终显示实际方式的 `Segmented` 四选一；开着自动时未选中的选项变浅，点任一项发 `choice` 关掉自动；关开关则发 `keepControl`，把当前生效的控制（各进口标志、自动配时方案）原样存成玩家的设定，一步撤销，路口行为不变。信号路口的配时摘要取 `signal.plan` 的相位数、`cycle`、`actuated`（感应控制写"最长周期"），下面一条按各相位 `green` 和共用的 `yellow`、`allRed` 比例画的缩略条。操作按钮全部次要样式，`selected` 跟 `radial.stage`；改建为环岛用文字按钮，点击展开内嵌确认（半径、车道数取环岛工具的设置），确认后调 `AppApi.convertToRoundabout`，一次变更集、可以撤销。
- 各进口排队来自 `roadAnalysis`：信息视图打开时浏览模式点路口由 `vehicles.pickAt` 填（信息视图关着时点路和路口不响应），编辑模式由 `App.syncJunctionAnalysis` 按选中的路口填；编辑模式下 `RoadAnalysisPanel` 不重复显示。
- 打开车道连接、人行横道等分组时 `TrafficTool` 不在信号页，`junctionEdit.signal` 为 null。面板沿用同一个路口上一份信号数据（`useRef` 按 `nodeId` 记账），副标题、排队和操作入口保持不变，管制方式只读并注明改完这一项再改；`EditTool.openGroup(null)` 回顶层时切回信号页。关闭按钮走 `AppApi.closeEditSelection`。
- 下方面板和时间条：`EditBottomPanel`（`src/ui/EditPanel.tsx`），`UiRoot`（`src/ui/UiRoot.tsx`）把它放进底部 dock；右侧路口面板的高度随 dock 收缩，两者不遮挡。
