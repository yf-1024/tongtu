# 修路交互的文件分工

[tools 页](tools.md)的子页。位置：`src/tools/`。

`src/tools/` 里每个源文件不超过 800 行；`RoadTool`、`RampPen`、`RoadEditor` 的状态留在主类（或状态类）里，其余逻辑按职责拆到下面的文件，调用方直接 import 实际所在的文件。

| 文件 | 职责 |
|---|---|
| `RoadTool.ts` | 修路工具主类：设置、指针和键盘、起点与连续绘制、`runPlan`、`update` 节流 |
| `roadPenTypes.ts` | 设置类型 `RoadToolSettings`、`PenState`（抽出的函数读本笔状态用的只读视图）等 |
| `roadPenQueries.ts` | 由设置推出的判断和取值：`parallelOn`、`isRamp`、`penRole`、`penRoads`、`innerLimit`、`penPieces` |
| `roadPenHover.ts` | 光标处吸附：`computeHover`（实际起点、沿线路径、曲线求解、按坡度改高程） |
| `roadCurveSolve.ts` | 曲线线形：`solveCurve`、`solveFree`、`offsetPathTo`、起向与路端方向 |
| `roadPenPlan.ts` | 规划与虚影：`planSingle`（逐交点规划、主辅路主幅立体交叉）、`planAlong`、`planParallel`（逐交点标签）、`roadPreview`、`parallelPreview` |
| `roadPlanPreview.ts` | 规划结果的虚影几何（变宽点、弯道、合幅）和只读纵断面数据 |
| `roadPenLabel.ts` | 光标处浮动标签的内容：`penLabel`、键入框提示 `entryLines` |
| `roadPenEntry.ts` | R、G 共用键入框的状态和按键处理 `PenEntry` |
| `RoadToolOverlay.ts` | 场景里的临时图形：吸附标记、引导线、高度线、切线、虚影、阻挡圈；交点和水段标签（`setCrossingLabels`、`setCrossingActive`）、匝道净空标签、坐标投影 `screenPoint` |
| `roadRampState.ts` | 匝道笔接管指针期间修路笔显示的提示、高差标注、状态栏读数 |
| `roadToolHints.ts` | 状态栏提示文案 |
| `RampPen.ts` | 匝道笔主类：对外读取、生命周期、点击、完成与撤回、每帧 `update` |
| `rampPenState.ts` | 匝道笔的常量、类型和全部可变状态 `RampPenState` |
| `rampPenLine.ts` | 匝道线形：起点与方向、半径、绕行避让、`solvePath` |
| `rampPenHover.ts` | 匝道笔悬停判定：分合流点、分岔点、远端 |
| `rampPenRequest.ts` | 出口、入口、分岔、连接匝道、draft 的请求组装（含逐水段过水选择换算）与纯规划 |
| `rampPenPlan.ts` | 每帧规划与预览、半径超限条带、交叉点、水段标签（`waterMarksFor`） |
| `rampPenLabel.ts` | 标记圈和浮动标签行（水段提示点标签或按 3 切换） |
| `rampPenConfirm.ts` | 点击确认并提交各类匝道 |
| `rampPenShape.ts` | 条带、带状几何的小工具 |
| `RoadEditor.ts` | 点选编辑主类：指针、悬停、拖动、预览、`update`、提交 |
| `roadEditorState.ts`、`roadEditorTypes.ts` | 选中、弯点、拖动、规划结果等共用状态，以及选中、拖动、结果的类型 |
| `editPanelInfo.ts` | 面板信息 `EditPanelInfo` 及其发布 |
| `roadEditActions.ts` | 改横断面、反转、分开与合成、主辅路互换、替换、限速和限行、删除 |
| `roadEditorPlan.ts` | 按当前拖动的手柄规划一次修改 `planDrag` |
| `roadEditorHandles.ts` | 选中路链上的手柄列表 |
| `roadEditorKeys.ts` | 编辑模式的键盘：V 加弯点、R 键入半径、Delete、PageUp / PageDown |
| `roadEditorProfile.ts` | 纵断面图的发布、变坡点选中、预览与提交 |
