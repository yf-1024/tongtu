# core/network：横断面预设

[network](network.md) 的子页。内置横断面预设的分类、宽度规则和 id、变体名的命名规则。预设的完整列表（元素、宽度、限速）以代码为准，见 [generated/catalog.md](../generated/catalog.md)"内置横断面预设"；新增预设的步骤见[新增横断面预设](../cookbook/add-cross-section-preset.md)。

## 分类与宽度

- 预设在 `src/core/network/crossSections.ts` 的 `BUILTIN_CROSS_SECTIONS`，元素从左到右（面向 start → end）。路肩、路缘带用 `median` / `paint`，绿化带用 `median` / `green`，护栏用 `median` / `barrier`。机动车道旁是绿化带或护栏时两侧各有一条路缘带（"路缘带 + 绿化带 + 路缘带"三个元素）。
- **中央分隔带**（`openedMedianRuns`）：对向机动车道之间的一串分隔带，含两侧路缘带，至少一条是绿化带或护栏。掉头段、掉头开口里整串换成路面，黄色左侧车行道边缘线画在车道边上；分隔带端面、桥墩只用其中的绿化带、护栏。车行道边缘线按车道行驶方向取色，左侧黄、右侧白（`edgeColor`，GB 5768.3-2025 第 5.4.3 条）。
- **主路预设**（id 写 `分类-main-车道数`，中央护栏的加 `-barrier`，`isMainSection`；变体名"主路 N 车道"）：两侧最外是半条两侧分隔带（绿化），不带人行道和非机动车道，宽度整格；与辅路合幅时两侧拼成整条分隔带，单独成路段时就是路缘。主辅路预设（`MAIN_SIDE_PRESETS`）每种主路一个：两侧各一条反向、同向的 `local-oneway-2`，间距 0，修路面板按主路分类放进"主辅路"一组（`roadPanelCards.ts`，卡片名由 `crossSectionInfo` 的 name 参数覆盖）。"合成一条"时带人行道、非机动车道的主路自动换成它（`mainOnlyParts`，见[分幅编辑](road-planning-combine-part.md)）：`collector-4`、`collector-3board-4` → `collector-main-4`，`arterial-3board-6-barrier` → `arterial-main-6-barrier`，`arterial-4board-6` → `arterial-main-6`，`arterial-4board-8` → `arterial-main-8`。
- 道路等级 `RoadClass`：支路 local、次干路 collector、主干路 arterial、快速路 expressway、高速公路 highway、匝道 ramp。快速路和高速公路在规则上同类（`isExpresswayOrHighway`）：不设掉头、可加附加车道。
- 总宽度就是红线宽度，是 `CELL_SIZE`（8 m）的整数倍：车道宽度固定，靠人行道、绿化带、路肩凑整。单幅快速路和匝道（`allowsHalfCell`）可以是半格 `HALF_CELL`（4 m）的整数倍，双幅修路时两幅合起来仍是整格。判断用 `isValidWidth`；格数是 `widthCells`。
- **单幅快速路**（`isSingleCarriageway`）：快速路或高速公路等级、全部车道同向，是双幅路的一个行车方向。能用平行开关修成双幅、能接匝道的都是它；高速公路的单幅不能平面相交，快速路的单幅平交只给建议。双向的 `expressway-6` 不是。快速路单幅各预设的右路肩都是 3 m，凑整格、半格的余量放在左侧路缘带上，最左、最右元素都是护栏。高速公路单向幅的左侧路缘带都是 0.75 m，余量放在右侧硬路肩（2.5 / 2.75 / 3.0 m），最右是 0.75 m 的土路肩护栏；"除小客车外"限速由 `defaultOtherSpeedLimit` 给出，`planAddRoad` 修路时写进路段的 `otherSpeedLimitKmh`。

## 命名规则

界面用"分类名 · 变体名"组合显示，`name` 只写变体名。`src/core/network/network.test.ts` 按下面的规则逐个检查内置预设。

- **变体名** = 机动车道总数 + "车道"，有分隔带时在后面写分隔方式：
  - "中央分隔"：对向机动车道之间有绿化带；
  - "中央护栏"：城市道路对向机动车道之间是护栏；
  - "机非分隔"：机动车道与非机动车道之间有绿化带；
  - 有几种时用" + "连接，如"中央分隔 + 机非分隔"、"中央护栏 + 机非分隔"。快速路和匝道的护栏不算分隔带，不写；
  - 城市道路没有非机动车道时末尾写"机非混行"。
  - 单行道在前面加"单行"；单幅快速路、高速公路单向幅加"单幅"；匝道都是单向的，不加；集散车道（匝道等级的一组，`isCollectorSection`）加"集散"。
- **id** = `分类-方向-板式-机动车道数`，各段没有时省略：
  - 分类：集散车道写 `cd`（如 `cd-1`），其余写道路等级。
  - 方向：单行道写 `oneway`，单幅快速路、高速公路单向幅写 `1way`，双向路省略。
  - 板式用国标术语，只按绿化带数：`2board` 两块板（只有中央分隔）、`3board` 三块板（只有机非分隔）、`4board` 四块板（两者都有），一块板省略。中央护栏计入机动车道路面宽度（CJJ 37 第 5.3.2 条第 2 款），不算一块板，在 id 末尾加 `-barrier`。
  - 例：`local-oneway-1`、`collector-3board-4`、`arterial-3board-6-barrier`、`arterial-4board-8`、`expressway-1way-3`。
- 主路（两侧最外是绿化分隔带）：id 写 `分类-main-车道数`、变体名写"主路 N 车道"，不写板式；中央是护栏的 id 末尾加 `-barrier`、变体名后加" · 中央护栏"（`arterial-main-6-barrier`）。
- 预设改了元素宽度、旧存档按新元素读入会出错时（贴合的两幅分开、附加车道与匝道车道不同宽），原 id 保留原元素（只给旧存档），新元素用 `原 id-总宽m`，例如 `expressway-1way-2-12m`、`ramp-2-12m`、`ramp-1-8m`（总宽不变、车道变窄）。只把绿化带拆出路缘带、车道位置不变的，id 不变。

## 旧存档

- `OLD_CROSS_SECTION_IDS`：只改了名、横断面不变的旧 id → 现在的 id，读档时换名，所以旧 id 不能再分配给新预设。
- `LEGACY_CROSS_SECTION_IDS`：只为读旧存档保留的预设，仍在注册表里（旧路段照常显示和模拟），修路面板不显示；面板用 `PANEL_CROSS_SECTIONS`。包括双向快速路 `expressway-6`，`expressway-1way-2`、`expressway-1way-4`、`ramp-2`、`ramp-1`（车道 4 m），下架的 32 m 单幅次干路 `collector-4-32m`、没有中央分隔的 40 m 主干路 `arterial-3board-6`（机非分隔带同样拆出了路缘带，车道位置不变）。测试夹具场景（`src/core/testing/scenarios.ts`、`src/sim/graph/testing.ts`、`src/sim/engine/ramp/testing.ts` 等）仍用 `ramp-1`、`arterial-3board-6`。压力场景和多数测试夹具用面板里的 24 m 次干路 `collector-4`。
- 自定义的横断面经 `RoadNetwork.registerCrossSection()` 注册：不能覆盖内置预设，宽度不满足 `isValidWidth` 时拒绝；只有非内置的进存档。玩家自己的预设见下一节。
- 组合横断面（[ramp-data](ramp-data.md#合法性规则)）不经玩家注册：`getCrossSection` 遇到没注册的 `combo:` id 时按 id 生成并注册，规划用的叠加视图和 `applyChangeset` 都查得到；免查整格（间距不一定是整格）。存档只写被路段引用的组合横断面，按 id 排在其他自定义横断面之后，不再引用的不写（等于注销）；读档按存档里的元素注册。

## 自定义横断面

`customSection.ts`，玩家自己组合的横断面（issue #449；编辑器界面见 [section-editor](section-editor.md)）。

- **id**：`custom-N`，N 是已有最大号加 1（`RoadNetwork.nextCustomSectionId`）；没有删除，号不复用；存档沿用 `crossSections`。
- **不可变**：同 id 再注册抛错，改一份就存成新 id（已建道路、撤销栈只引用 id）。
- **范围**：只能是支路、次干路、主干路；快速路、高速公路、匝道依赖固定预设，不开放。
- **检查**：`crossSectionProblems` 返回拒绝和建议（档位见[修路规则](../design/road-rules.md)），`registerCrossSection` 只拦拒绝档。机动车道最小宽按表 5.3.2（设计速度大于 60 km/h 取 3.75 m，否则 3.5 m），路缘带按表 5.3.5，非机动车道按第 5.3.3 条。人行道只能在最外侧，最外侧连续几段人行道当一段宽的人行道（`isEdgeSidewalk`）。
- **公交专用道**：`use: 'bus'` 可以放，模拟当普通机动车道，渲染画红色路面。

## 派生主幅横断面

把已有的一条普通路换成主辅路时用（[分幅编辑](road-planning-combine-part.md#换成主辅路还原)）。id 写 `mainside:<原横断面>`（`combinedSection.ts` 的 `mainSideSectionId`、`parseMainSideSectionId`），不注册：`RoadNetwork.getCrossSection` 按 id 现生成，和组合横断面一样只在被路段引用时写进存档（`contentJSON`）。

- **内容**：原横断面两侧最外侧机动车道以外的元素（路缘带、机非分隔带、非机动车道、人行道）换成主路横断面边缘的半条两侧分隔带。有对应主路预设的（`MAIN_SECTION_OF` 那一组）直接用那个预设的元素；没有的把两侧各自按原来的边缘宽度换成绿化带（靠车道一侧留 0.5 m 路缘带），总宽和车道位置都不变。
- **为什么**：主辅之间只能有绿化带、护栏（`canCombine`），原来的人行道、非机动车道要挪到辅路外侧去；按原横断面各自一侧的边缘宽度派生，主幅的机动车道才留在原来的位置。
- 总宽不必是整格（和组合横断面一样免查 `isValidWidth`）。

## 组合横断面

`combinedSection.ts`。一组平行路在路口前后合成的一条路段的横断面。`combinedElementLayout` 给出每个元素属于哪一幅、哪些是相邻两幅之间合出来的分隔带（`owners`、`separators`），拼横断面和分段换幅的变宽点判定共用这一份。`combineSections` 按组里各路从左到右拼元素，与组合路段反向的一条镜像，相邻两条之间的边缘元素加上红线间距合成分隔带（人行道、绿化边缘并入绿化带，护栏保持护栏、贴在快速路一侧，其余宽度是绿化带），每条车道的横向位置与原路段相同；等级取最高的一幅（主幅，用于显示和整条路一个等级的判断），限速取最低；每条车道按所在幅自己的等级判断自行车、掉头、进口道展宽规范（`laneRoadClassesOf`、`approachRoadClass`），路段中人行横道、掉头开口横跨整幅路，含快速路幅时不设；只合 `canCombine` 的路：支路、次干路、主干路、快速路，两侧最外是人行道、绿化分隔带（主路预设 `arterial-main-6`、`expressway-main-6`）或护栏（单幅快速路）；高速公路、匝道、旧的双向快速路不合。`canCombineAll` 另规定整组都是快速路时不合（没有辅路的双幅快速路各自接匝道）。渲染上护栏贴着绿化带或路段边缘的画单面混凝土护栏（`barrierLookAt`），合幅后快速路幅的护栏仍是混凝土。`partOffsets` 给各条路中线在组合路段上的位置，[合幅点](ramp-data.md#合法性规则)上的偏移按它写（反向的取相反数）。id 是 `combo:` 加各路横断面 id（反向加 `~r`）和间距交替、`|` 连接（`combinedSectionId`）。造合幅点的测试辅助是 `src/core/testing/combined.ts` 的 `combinedSplitNet`、`mainAndSideRoads`。

## 测试入口

`src/core/network/network.test.ts`（宽度、命名规则、面板顺序、路缘带、单幅快速路的元素、非机动车道和人行道宽度）、`legacyPresets.test.ts`（旧存档读入）、`combinedSection.test.ts`（组合横断面）、`src/core/geometry/combinedSplit.test.ts`（合幅点）。
