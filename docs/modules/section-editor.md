# 横断面编辑器

玩家自己组合横断面（issue #449、#456）。核心检查和 id 在 [cross-sections](cross-sections.md#自定义横断面)，本页只写界面和 app 的接线。

## 入口和流程

- 修路面板支路、次干路、主干路各分类末尾有"我的预设"组，组里的"+ 新建预设"打开编辑器，起点是选中的路型（`roadPanelCards.ts` 的 `MY_PRESETS_TITLE`、`RoadSubPanel.tsx` 的 `NewPresetCard`；store 的 `sectionEditor`）。编辑器在修路、替换工具和编辑模式下显示在界面下方。
- 保存的预设（`custom-N`）排在分类卡片的"我的预设"组里。已建道路用"替换"工具选这张卡片点路换上，走变更集、可撤销。没有删除入口。

## 套用到已建道路

编辑模式（E）选中一条路，圆盘"改横断面"打开编辑器，起点是这条路现在的横断面，标题写"改横断面"（`EditPanel.tsx` 的路段分组、`AppApi.editRoadSection`）。主辅路（含分开后的主幅）、环道、快速路、高速和匝道不能改；多选时先只选一条。

底部"保存并套用到选中的路"先 `saveCustomSection` 存成新的 `custom-N`，再打开确认框（`SectionApplyDialog.tsx`，store 的 `sectionApply`）：

- **范围**（`roadEditActions.ts` 的 `SectionApplyKind`）：整条路（选中那条路的整条路链，到路口或路头为止）、只这一段（选中缩到一段时才可选，否则灰掉并提示先"在此分段"或再点一次这条路）、所有用了「选中那条路现在的横断面」的路（`sectionBatch.ts` 的 `pathsUsingSection` 按路链分组）。
- **预览和确认**：确认框里画改动前、改动后的横断面示意条和红线宽度差，列出改几段、多少路口的车道连接恢复默认、配时整理、取消的展宽和掉头开口、跳过和拒绝的段；有拒绝项时"套用"不可用。按 #449 方案不做三维实时预览。
- **提交**：`roadEditActions.ts` 的 `planApplySection`（预览，不碰路网）和 `applySection`（套用）。多条互不相连的路分别用 `planSectionBatch` 规划、沿前一条的结果再规划下一条，变更集合成一个变更集（`sectionBatch.ts` 的 `planSectionApply`），撤销栏显示"改横断面"，一步退回。
- **和"替换"工具的关系**：替换工具仍用于选卡片后点一条路，不经过确认框；它看不到编辑模式的选中，所以批量套用只从圆盘进。

## 编辑器面板

`SectionEditor.tsx`，草稿操作（加、删、挪、调宽、补到整格、转 `CrossSection`）在 `sectionDraft.ts`，都是纯函数。

- 条状预览：每段一个按钮，按宽度比例排，写着宽度（米），点一段选中；颜色和标线取自 `crossSectionInfo`。
- 元件库：机动车道、公交专用道（标"暂不限行"）、非机动车道、人行道、绿化带、护栏、路缘带，默认宽度见 `PARTS`。
  - 选中一段时，新元件加在选中那段右边，新车道方向取左边最近一条车道的方向。
  - 没选中时按类型放（`insertSpot`）：车道加在同向车道外侧（正向在右、反向在左；同向没有同类车道时机动车道贴内侧、非机动车道贴外侧）；分隔带双向时加在两向车道之间、单向时加在车道外侧；人行道加在最右侧，右端已经是人行道时加宽那一段（`insertNewPart`）。
  - 没选中时新车道方向优取正向，整条横断面全是反向车道时取反向。
- 选中元素的属性：宽度（每次 0.25 m）、车道用途和方向、分隔带样式、左右挪、删除。
- 名称、等级（支路、次干路、主干路）、限速（每次 10 km/h）。
- 检查列表：`crossSectionProblems` 的结果，红色拒绝挡住"保存预设"，黄色建议照存；点一条选中对应元素。红线不是整格时条下方有"补到整格"，加宽最宽的非车道元素（`padTarget`）。

## app 接线

- `AppApi.newSectionDraft(baseId)`：复制横断面内容作草稿，名字"我的预设 N"；组合、主辅路横断面和快速路、高速、匝道不能作起点。
- `AppApi.saveCustomSection(draft)`：`registerCrossSection` 注册成新 id，`refreshCrossSections` 重做卡片列表，安排存档（注册不进变更集），选为修路横断面。
- `App.refreshCrossSections`：换地图、读档（`setWorld`）和保存新预设后重做 store 的 `crossSections`（`panelCardInfos(lookup, listCrossSections())`）；修路笔选的横断面不在新路网里时退回 `collector-4`。

## 测试入口

`src/ui/sectionDraft.test.ts`（草稿操作）、`src/ui/roadPanelCards.test.ts`（"我的预设"分组）、`src/core/network/customSection.test.ts`（检查）。
