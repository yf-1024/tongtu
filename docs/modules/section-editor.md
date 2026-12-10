# 横断面编辑器

玩家自己组合横断面（issue #449、#456）。核心检查和 id 在 [cross-sections](cross-sections.md#自定义横断面)，本页只写界面和 app 的接线。

## 入口和流程

- 修路面板支路、次干路、主干路各分类末尾有"我的预设"组，组里的"+ 新建预设"打开编辑器，起点是选中的路型（`roadPanelCards.ts` 的 `MY_PRESETS_TITLE`、`RoadSubPanel.tsx` 的 `NewPresetCard`；store 的 `sectionEditor`）。编辑器在修路和替换工具下显示在修路面板上方。
- 保存的预设（`custom-N`）排在分类卡片的"我的预设"组里。已建道路用"替换"工具选这张卡片点路换上，走变更集、可撤销。没有删除入口。

## 编辑器面板

`SectionEditor.tsx`，草稿操作（加、删、挪、调宽、补到整格、转 `CrossSection`）在 `sectionDraft.ts`，都是纯函数。

- 条状预览：每段一个按钮，按宽度比例排，写着宽度（米），点一段选中；颜色和标线取自 `crossSectionInfo`。
- 元件库：机动车道、公交专用道（标"暂不限行"）、非机动车道、人行道、绿化带、护栏、路缘带；新元件加在选中元素右边，默认宽度见 `PARTS`。新车道方向取左边最近一条车道的方向。
- 选中元素的属性：宽度（每次 0.25 m）、车道用途和方向、分隔带样式、左右挪、删除。
- 名称、等级（支路、次干路、主干路）、限速（每次 10 km/h）。
- 检查列表：`crossSectionProblems` 的结果，红色拒绝挡住"保存预设"，黄色建议照存；点一条选中对应元素。红线不是整格时条下方有"补到整格"，加宽最宽的非车道元素（`padTarget`）。

## app 接线

- `AppApi.newSectionDraft(baseId)`：复制横断面内容作草稿，名字"我的预设 N"；组合、主辅路横断面和快速路、高速、匝道不能作起点。
- `AppApi.saveCustomSection(draft)`：`registerCrossSection` 注册成新 id，`refreshCrossSections` 重做卡片列表，安排存档（注册不进变更集），选为修路横断面。
- `App.refreshCrossSections`：换地图、读档（`setWorld`）和保存新预设后重做 store 的 `crossSections`（`panelCardInfos(lookup, listCrossSections())`）；修路笔选的横断面不在新路网里时退回 `collector-4`。

## 测试入口

`src/ui/sectionDraft.test.ts`（草稿操作）、`src/ui/roadPanelCards.test.ts`（"我的预设"分组）、`src/core/network/customSection.test.ts`（检查）。
