# core/network：路网数据与变更集

## 职责

`src/core/network/` 保存路网这份权威数据（节点、路段、横断面、路口的玩家设定），规划所有修改并校验，输出变更集；`src/core/commands/` 执行、撤销、重做变更集。形状（路口多边形、车道曲线、标线）是从这些数据推出来的，归 geometry 管，不在本页。

## 对外契约

| 内容 | 位置 |
|---|---|
| 数据类型（`RoadNode`、`RoadSegment`、`CrossSection`、`AuxLane`、`LaneLink`、`JunctionControl`、`SignalPlan`）。契约文件，改动规则见 [worker 技能](../../.agents/skills/worker/SKILL.md)第 4 条 | `src/core/network/types.ts` |
| 路网容器：查询、`applyChangeset`、变更事件、存档（`toJSON`、`contentJSON`、`fromJSON`） | `src/core/network/RoadNetwork.ts` |
| 只读视图 `NetworkView`、叠加未应用变更集的 `OverlayView`、路段曲线 `segmentBezier` | `src/core/network/view.ts` |
| 变更集类型与 `invertChangeset`、`combineChangesets`、对象复制与比较 | `src/core/commands/Changeset.ts` |
| 撤销栈 `UndoStack` | `src/core/commands/UndoStack.ts` |
| 规划函数：修路 `planAddRoad`、拆路 `planRemoveSegment`、车道连接与路段属性（`laneOperations.ts`）、路口控制（`controlOperations.ts`）、绿波 `planGreenWave`、批量规则（`trafficRules.ts`）、平行路 `planParallelRoads`、匝道 `planRamp` | `src/core/network/` 下对应文件 |
| 全局交通设定 `NetworkSettings`：批量规则、绿波记录的读写、比较和存档格式 | `src/core/network/trafficSettings.ts` |
| 路名：自动起名 `pickRoadName`、从路端接着修沿用原名 `continuedRoadName`、同一条路的路段 `sameRoadSegments`、改名 `planRenameRoad`（切分沿用 `cloneSegment` 复制路名，合并取较长一段的名字） | `src/core/network/roadNames.ts` |
| 规划结果的校验 `checkPlannedChange`、规划基座 `PlanBase` | `src/core/network/planBase.ts` |
| 线形规范对照：按设计速度查最小半径、最小长度、最大纵坡，给档位和警告句子 | `src/core/network/alignment.ts` |
| 竖曲线 | `verticalCurve.ts` |
| 全量不变量检查 `validateNetwork` | `src/core/network/validate.ts` |
| 规则常数（最小路段长度、净空、坡度、限速范围等） | `src/core/network/rules.ts`；匝道与变速车道常数在 `rampConstants.ts` |

调用约定：

- 规划函数是纯函数，读路网、返回 `{ ok: true, changeset, warnings, ... }` 或 `{ ok: false, errors, warnings }`，错误文字是中文，不改路网。
- 修改只能 `UndoStack.execute(label, changeset)`，它调用 `RoadNetwork.applyChangeset`，这是唯一的修改入口，也是唯一发出变更事件的地方。空变更集不入栈。
- 变更事件 `NetworkChangeEvent` 只带 id 集合（升序）和按应用方向的 `splits`、`merges`；接收方自己查最新数据。批量规则变了时额外带 `settingsChanged: true`（没有变化时不写这个键）。
- 几何推导和规划校验只依赖 `NetworkView`，不依赖 `RoadNetwork` 本身。

## 语义

- **坐标与方向**：x 向东、y 向北、z 为高程；路段方向 start → end，右侧通行。见 [architecture.md](../architecture.md)。
- **路段**：三次贝塞尔曲线，端点是两端节点；有 `startShift`、`endShift` 时曲线端点从节点沿右法向移开（匝道接分合流节点、较窄一条接变宽点）。曲线由 `RoadNetwork.getCurve` 缓存，变更集应用时失效。
- **高程**：节点高程是绝对高度；与地面比较用离地高度（`src/core/ground.ts`），路与路比较直接比高程。模型层沿曲线线性插值（`segmentElevationAt`；`profile` 为 `terrain` 的贴地路段沿平顺后的地形，见 [terrain](terrain.md#贴地路段)），路面的实际高度以几何层为准。
- **id**：节点、路段、绿波记录各一个计数器，单调递增、永不复用；撤销不回退计数器；计数器随存档保存（`nextNodeId`、`nextSegmentId`、`nextGreenWaveId`），读档时取存档值与"现有最大 id + 1"中较大的。重做用变更集里的原 id 重建对象。
- **变更集**：新增、删除（完整快照）、修改（前后快照）；全局交通设定（`NetworkSettings`：批量规则、绿波记录）的修改放在 `settings` 里（前后整份设定）。`applyChangeset` 先核对快照与当前状态一致，不一致抛错。切分、合并记录（`splits`、`merges`）说明哪几条新路段接替了被删的路段，模拟靠它搬车；只出现在记录里、从未入网的路段 id 放在 `tempSegments`，也不再分配给别的路段。
- **可选字段没有值时不写键**（`cloneNode`、`cloneSegment`、`cloneNetworkSettings` 保证）。没有值与空数组是两种状态。`contentJSON` 只在 `settings` 非空时写它。
- **全局交通设定**（`NetworkSettings`）：`rules` 是批量规则（各等级默认限速、自动装灯门槛），`greenWaves` 是玩家建的绿波记录；读写、比较、存档格式在 `trafficSettings.ts`。设定的比较是结构比较，撤销重做、自动存档和快照都按同一份变更集回退；`NetworkView.rules` 只暴露批量规则，几何用它决定默认控制方式和限速。
- **删除联动**：接上或删掉路口的臂时，玩家设定（`laneLinks`、`control`、`uturnOpening`）在同一个变更集里保留还有效的部分、失效的部分恢复默认（见 junction-settings 页）；切分、接缝合并时改指新路段。规划结果的 `laneLinksReset`、`controlReset` 列出被恢复的节点。实现在 `laneLinks.ts`、`controlLinkage.ts`。
- **横断面**：从左到右的元素列表；`laneIndex` 只数车道元素；总宽度（红线宽度）是 `CELL_SIZE`（8 m）整数倍，单幅快速路和匝道可以是半格（`isValidWidth`）。内置预设见 `crossSections.ts` 的 `BUILTIN_CROSS_SECTIONS`，玩家自定义的经 `registerCrossSection` 注册，只有非内置的进存档。注册不属于变更集，注册后不删除。
- **有效横断面**：路段的车道、条带、宽度一律用 `segmentProfile`（基本横断面加附加车道），不直接用 `laneInfos(cs)`。附加车道排在基本车道之后，基本车道的编号和 `laneLinks` 不受附加车道增删影响。规则见 `rampRules.ts`。
- **路口数据**：`laneLinks`、`control` 存在节点上，只对平面路口有效；判断是不是路口用 `isIntersection`（`src/core/geometry/types.ts`）。`control` 没有值时按道路等级自动决定；信号相位的合法性在 `controlRules.ts`、`src/core/geometry/signalPlanCheck.ts`。
- **接缝**：只连两段路的节点。拆路、续画、变宽点渐变段跨接缝时合成一段（`seamMerge.ts`、`seamCleanup.ts`、`seamFixes.ts`），路段 id 会变，由 `splits`、`merges` 记录去向。
- **不变量**（`validateNetwork` 检查）：节点与路段引用双向一致；没有孤立节点；路段不首尾同点、长度不小于 `MIN_SEGMENT_LENGTH`；节点离地不低于 −20 m；相交的路段共享节点，否则高差不小于 `MIN_CLEARANCE`；横断面已注册；车道连接、控制、附加车道和偏移合法；交通属性在范围内。高速公路不与其他道路平面相交只在规划时检查（`planBase.ts` 的 `expresswayAtGradeProblem`），存档里的数据不查。
- **隧道**（`tunnelRules.ts`）：隧道里不能有平面路口、路段人行横道、掉头开口；洞口见[隧道洞口规范](tunnel-portal.md)。
- **规划与应用的关系**：规划用 `PlanBase`（路网加若干未应用变更集，`extendBase` 叠加），平行修路后一条在"路网 + 前一条"上规划。
- **线形与规范的对照**：半径、平曲线长度、纵坡不合规范只进 `warnings` 不拦。阈值只在 `alignment.ts`，规划与标签共用；城市道路用 CJJ 37，匝道由 `rampCode.ts` 选 CJJ 152、JTG/T D21。平曲线长度按首尾相接的一串弯道路段累计（`urbanRunWarnings`；平行路由 `planParallelRoads` 整条给）。`RampPlanResult.shape` 是匝道的线形数据和实际出入口车道数。

## 限制

- 存档版本 `NETWORK_JSON_VERSION` 只有一个，`fromJSON` 拒绝其他版本；旧横断面 id 在读档时按 `OLD_CROSS_SECTION_IDS` 换名，`LEGACY_CROSS_SECTION_IDS` 里的预设只用于读档。
- 附加车道每段路最多 2 条（双车道变速车道），同宽，只能向右加宽，用途固定为 car。`RampRequest.junctionLanes` 为 `'double'` 且匝道有 2 条机动车道时主线加 2 条，缺省 `'single'`；长度表见 `rampConstants.ts`。
- 横断面不能删除、不能修改，只能新注册。
- 地面是 `Ground` 接口，归路网所有；存档里的 `terrain` 字段决定它，没有就是平地。数据、生成器和存档字段见 [地形](terrain.md)。
- 地块、小区、公交线路不是路网的一部分。

## 扩展点

- **新增路段或节点字段**：改 `types.ts`（契约）；同步 `cloneNode`/`cloneSegment`、`sameNode`/`sameSegment`（`Changeset.ts`）、`view.ts` 的 `ReadonlyRoadNode`、`RoadNetwork.ts` 的 `contentJSON`/`fromJSON`、`validateNetwork`；可选字段没有值时不写键。
- **新增修改操作**：在 `src/core/network/` 写一个返回变更集的纯规划函数，用 `checkPlannedChange` 校验，臂变化时带上 `carryJunctionSettings` 之类的联动；不要直接改 `RoadNetwork`。
- **新增横断面预设**：加到 `BUILTIN_CROSS_SECTIONS`，宽度满足 `isValidWidth`，id 不得与 `OLD_CROSS_SECTION_IDS` 里的旧 id 重名；改宽度的预设保留原 id（放进 `LEGACY_CROSS_SECTION_IDS`）并用新 id 注册新宽度。
- **新增校验规则**：规则常数放 `rules.ts`；全量检查加进 `validateNetwork`，规划时的检查加进 `checkPlannedChange`，两处用同一个判断函数。
- **新增存档字段**：在 `RoadNetwork.fromJSON` 里读取并检查结构，取值范围放 `validateNetwork`，复杂结构的读取单独成文件（参考 `controlJSON.ts`）。

## 测试入口

- 路网容器、变更集、存档往返、撤销栈：`network.test.ts`；规划与不变量：`operations.test.ts`、`splitRecords.test.ts`、`seams.test.ts`、`seamJoin.test.ts`。
- 车道、控制：`laneOperations.test.ts`、`controlOperations.test.ts`、`controlLinkage.test.ts`、`controlRules.test.ts`、`greenWave.test.ts`、`trafficRules.test.ts`（批量规则）。
- 平行路、匝道、附加车道：`parallelRoad.test.ts`、`rampPlan.test.ts`、`rampChecks.test.ts`、`rampRemoval.test.ts`、`rampRules.test.ts`、`rampSite.test.ts`、`auxLanes.test.ts`、`taperAdvice.test.ts`；场景函数在 `rampTesting.ts`。
- 线形规范对照：`alignment.test.ts`（查表数值、取档、档位与警告句子）、`rampCode.test.ts`；规划里的对照在 `planBase.test.ts`、`rampPlan.test.ts`。
- 旧预设与存档：`legacyPresets.test.ts`（数据在 `fixtures/`）。
- 运行：`npx vitest run src/core/network`。
- 场景整体不变的验收用 `scripts/scenario-hash.mjs`，见 [testing.md](../testing.md)。

## 子页

- [路口设定与路段交通属性](junction-settings.md)：车道连接、禁转、限速、实线、控制方式、绿波。
- [附加车道、端点偏移与匝道](ramp-data.md)：附加车道、有效横断面、匝道、平行修路。
- [变速车道的玩家设定](ramp-lane.md)：形式、长度、贯通、车道数增减的设定和修改。
- [立交模板](interchange-template.md)：整座立交一次规划。
- [进口道展宽](approach-widening.md)：不改红线宽度加一条左转或右转专用车道。
- [下穿 / 上跨](crossing-road.md)：自动算纵断面。
- [修路和拆路的规划规则](road-planning.md)：规划检查、双层道路、接缝合并、续画合成、变宽对齐。
- [主辅路自动合幅](road-planning-combine.md)：平行路组平交时合幅、拆回；[分幅编辑](road-planning-combine-part.md)。
- [地形](terrain.md)：高度图、生成器、`terrain` 存档字段。
- [横断面预设](cross-sections.md)：分类、宽度规则、id 和变体名的命名规则。
