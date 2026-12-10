# 界面组件库

`src/ui/components/`：深色毛玻璃风格的 React 组件，数值规范见 [ui-style](../design/ui-style.md)，状态和用法见 [ui-components](../design/ui-components.md)。

## 入口

- 用组件的地方 `import { Button, … } from './components'`（`index.ts`），它同时加载 `tokens.css` 和 `components.css`。组件所在的根元素加 `ui-scope` 类（字体、字号、按钮复位）。
- `tokens.css`：全部 CSS 变量（`--ui-*`），数值与 ui-style 一一对应；`components.css`：组件样式，只读变量，不写死数值。
- 组件：`Button`（主要、次要、文字、危险）、`Tabs`、`Segmented`、`Chip`、`Switch`、`Stepper`、`ListRow`、`Panel`（含 `GroupTitle`、`Card`）、`Toast`（`info`、`success`、`warning`、`error` 四种，`info` 无图标）、`Hint`、`Toolbar`、`ToolbarSeparator`、`ToolButton`。禁用整体 38% 不透明度；组件不收 `className`，样式变化只通过属性。
- 图标尺寸参数：`src/ui/icons.tsx` 的 `ChevronRightIcon`、`CloseIcon`、`CheckCircleIcon`、`WarningIcon`、`ErrorIcon` 带 `size`。

## 规范页

开发服务器打开 `/ui-kit.html`（`ui-kit.html` → `src/ui/components/kit/`）。页上每个组件列出默认、悬停、选中、禁用四种状态；悬停行用 `forceHover` 属性（加 `is-hover` 类，样式与 `:hover` 相同）固定显示。颜色色块的值读自 CSS 变量，字号字重和圆角读自实际渲染，改变量后规范页自动跟着变。`ui-kit.html` 不进生产构建。

## 限制

- 面板逐个迁移中，已迁移：修路面板右侧选项（`RoadSubPanel.tsx`）、工具条、操作提示条、顶部通知、路况条（`ActionBar.tsx`、`StatusBar.tsx` 的 `HintBar`/`NoticeBar`/`StatusInfo`、`TrafficBar.tsx`），其余仍用 `ui.css`。游戏界面根元素 `#ui`（`index.html`）带 `ui-scope` 类。
- 面板内布局（路口、信息面板等）不在组件库里，由各面板自己拼。

## 路口面板

编辑模式选中路口后的右侧面板（`src/ui/JunctionPanel.tsx`、`junction-panel.css`）。管制方式、让行标志、配时编辑器沿用 `SignalPanel.tsx` 导出的部件（旧样式类）。

- 结论：`junctionVerdict.ts`，按平均延误分级：不超过 20 秒/车畅通、35 秒轻度、55 秒中度，更高严重；点出 `junctionPanel` 标的排队最长进口；没有延误数据写"暂无统计"。平均延误来自 `JunctionDelayWatch`（`junctionDelay`）。
- 各进口排队来自 `roadAnalysis`：浏览模式点路口由 `vehicles.pickAt` 填，编辑模式由 `App.syncJunctionAnalysis` 按选中的路口填；编辑模式下 `RoadAnalysisPanel` 不重复显示。
- 打开车道连接、人行横道等分组时 `TrafficTool` 不在信号页，`junctionEdit.signal` 为 null，面板不显示管制方式；`EditTool.openGroup(null)` 回顶层时切回信号页。关闭按钮走 `AppApi.closeEditSelection`。
