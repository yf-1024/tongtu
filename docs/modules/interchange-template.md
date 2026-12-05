# core/network：立交模板

位置：`src/core/network/interchangeTemplate.ts`（交点、适用条件、各形式的步骤、逐步规划）、`src/core/network/interchangeBuild.ts`（在规划基座上逐步调用修路笔的规划函数）；工具在 `src/tools/InterchangeTool.ts`，Worker 端处理器在 `src/core/network/interchangeJob.ts`，主线程端在 `src/tools/InterchangeClient.ts`，面板内容在 `src/ui/InterchangeSubPanel.tsx`（立交形式卡片和规格，放在道路面板 `RoadSubPanel` 的框架里）。本页是 [network 页](network.md)的子页；匝道本身的数据和规则见 [ramp-data](ramp-data.md)。

## 对外契约

| 入口 | 说明 |
|---|---|
| `findCrossing(base, p)` | 点 `p` 附近 `CROSSING_SNAP_RADIUS`（60 m）内最近的两条道路的平面交点：双幅路（`pairedCarriageway` 成对）算一条道路，交点取各幅交点的平均；匝道不算；同一条路在只连两段的节点处相接不算交点。返回 `Crossing`、原因文字（高差不足 `MIN_CLEARANCE`，不是立体交叉）或 `null` |
| `Crossing` | 交点 `center`、局部坐标轴 `u`（主线方向，右侧一幅的行车方向）和 `w`（被交路方向，指向 `u` 的左侧）、上层 `main` 和下层 `cross`（`CrossingRoad`：路段、横断面、是否双幅、单幅宽、交点处高程）、匝道指标用的规范 `code`（`rampCodeOf` 按两条路判定）、单幅被交路在交点附近弯曲时的中线 `crossPath`（直线或双幅时 null） |
| `crossingProblem(base, c, form)` | 这种形式能不能放在这个交点；能放时 `null` |
| `bendProblem(c, form, tier)` | 被交路弯曲时端部路口处的交角是否满足要求；能放时 `null` |
| `TemplateRun` | 逐步规划：`step()` 走一步，`finished`、`done`、`total` 给进度，`result()` 给 `TemplatePlan`；`changeset` 是已规划部分，`view` 是逐步叠加了它的规划基座（预览用） |
| `planInterchange(base, c, form, tier)` | 一次走完 `TemplateRun` |
| `TemplatePlan` | 成功：合成的一个变更集、警告、占地（`interchangeOf`，模板新修的匝道算一座）。失败：错误、警告、挡路的路段 `blocked`、挡路时去掉它们规划出的占地 |
| `InterchangeBuilder` | 在 `extendBase(基座, 已合成的变更集)` 上调规划函数（`exit`、`entry`、`connect`、`collector`、`road`、`onewayPair`、`nodeAt`、`control`），结果用 `combineChangesets` 合进去；一步失败抛 `BuildStepError` |

## 规则

- **形式**（`InterchangeForm`）：菱形、单点菱形、部分苜蓿叶（A 型）、紧凑苜蓿叶。各形式中心对称，按局部坐标写出两半的步骤（`frameOf` 的 `flip` 绕交点转 180°）。
- **下穿式**（`Crossing.mainBelow`）：上层是单幅路、下层是双幅路时，下层双幅路是主线、上层单幅路是被交路。支持菱形、单点菱形、部分苜蓿叶，被交路要在地面上（离地不超过 `GROUND_BAND`）；紧凑苜蓿叶报"还不支持主线下穿"。出入口不按高差取，而是 `placeAlongMain` 从 `DIAMOND.rampX` 起沿主线每 10 m 试一处：主线离地深度不超过 3 m（敞开段里或地面上）才试，规划成功且无警告就用，都有警告时用警告最少的（`InterchangeBuilder` 的 `snapshot`、`restore` 退回）。匝道加一个中间点（出入口朝交点 140 m、离主线外缘 10 m、地面高程）。出入口在接缝（纵坡变化处）附近会把竖曲线挤短而报警告，所以常落在远离接缝的一段，匝道可达数百米。部分苜蓿叶：环形匝道入口先按同样办法找位置，出口从入口位置外移（出口与入口的设计间距）起找，中间点随出口外移、高程取地面。单点菱形：单行路在交点两侧 `SPUI.pairEnd` 内贴地面（压在主线隧道顶上）；`spuiCovered` 要求这两处主线都是暗埋段（离地深度不小于 `COVER_MIN_DEPTH`）；四条匝道各自 `placeAlongMain`，中间点随出入口外移同样的量、高程取地面，不检查与被交路的最小高差。场景 `underpassSite`。
- **适用条件**（`crossingProblem`）：
  - 交角离 90° 不超过 20°（`MAX_SKEW_DEG`）；主线是双幅路（上跨时在上层，下穿时在下层）。
  - 菱形、单点菱形、部分苜蓿叶：下层是快速路、高速公路以外的双向单幅道路。
  - 单点菱形：主线比被交路高 `SPUI_MIN_RISE`（6.5 m）以上。
  - 紧凑苜蓿叶：下层也是双幅路。
  - 交点 `EXISTING_REACH`（250 m）内已有匝道时不放（单点菱形的匝道离交点 120 m 以外）。
  - 被交路弯曲时（`bendProblem`）：菱形、部分苜蓿叶的端部路口处被交路与主线的交角也要在 70° 以上，否则报"被交路弯得太急"。其余步骤在弯曲被交路上失败时，错误最后附一条"被交路在交点附近是弯的（半径约 R m）"（`bendNote`）。
- **规格档**（`InterchangeTier`）：只有 `TIERED_FORMS`（部分苜蓿叶、紧凑苜蓿叶）分两档；标准档半径用一般值，紧凑档环形匝道用极限值（`rampCurveRadius(...).limit`，修路笔的极限值候选），规划带"低于一般值"的警告。菱形、单点菱形只有一档，工具传 `standard`。
- **取值**：各形式、档位的距离和横向位置在 `interchangeTemplate.ts` 的 `DIAMOND`、`SPUI`、`PARCLO`、`CLOVER`；横向位置按主线单幅宽给，菱形出入口距离按高差和纵坡加长，主线设计速度高于 80 km/h 时菱形、部分苜蓿叶的出口外移，紧凑苜蓿叶按路宽超出 16 m 的量外移。
- **坡地和起伏地形**：端部路口、单行路端点取被交路上那处的实际路面高程，出口、入口的中间点按主线出入口与被交路（单行路）两端的实际高程插值，单行路在坡地上贴地（`profile: 'terrain'`）。上跨式模板每一步规划完检查新匝道中心线离地，低于 `RAMP_CUT_MAX`（1 m）时整座失败并写明最低点（匝道会钻进地形）；失败原因在交点周围模板范围内的地形起伏（`templateReach`、`terrainRelief`）超过 `TERRAIN_RELIEF_NOTE`（4 m）时另附一句地形说明和改法（换到坡缓处，或逐条修匝道）。下穿式模板的匝道本来就在敞开段里，不查。
- **路口控制**：单点菱形的中心路口设 `spuiPlan` 三相位信号，部分苜蓿叶的端部路口设信号灯；菱形端部路口不设，按道路等级自动决定。
- **挡路**：交点 `CLEAR_RADIUS`（900 m）内有两条交叉道路以外的路段时分两遍（交点处的路段和经只连两段的节点接出去的路段都算交叉道路本身）。第一遍在去掉这些路段的视图上规划，量出占地；占地凸包内有这些路段（`blocked`）就整座失败，不拆路。没有再在真实路网上规划第二遍，`total` 是步数的两倍。
- **缺墩警告**：各步重复报的"桥墩无处落地"去掉，按整座立交的变更集用 `newMissingPiers` 数一次。
- **撤销**：工具用 `EditorContext.execute('修立交（形式）', changeset)` 提交，一条撤销记录。

## 工具

- `InterchangeTool`（id `interchange`，道路的子工具）：指针移动只置脏；`update` 里重找交点，交点、形式、规格档或 `revision` 变了就让 `InterchangeClient.start` 在 Worker 里开始新的规划，旧的作废；每帧只处理已收到的最新进度。
- **Worker 规划**：`createPlanHost`（`interchangeJob.ts`）建 `TemplateRun`，每步让出事件循环并发回 `FromPlanWorker` 进度（`done`、`total`、预览路段和路口 id 列表、新出现的几何对象、生成完时的 `TemplatePlan`）。`InterchangeClient`（`PlanPort` 为通道，测试里用内存通道）按任务号丢弃过期消息，用 id 表还原几何对象列表；路网用 `toJSON` 传入，`revision` 没变不重发；地形随路网 JSON 的 `terrain` 字段传入，Worker 里的 `Ground` 与主线程相同。
- 预览：已规划部分用 `plannedPreviewGeometry(run.view, run.changeset)` 画：几何取自规划时已算好的缓存（`planPierWorld`），网格按几何对象复用（`PreviewMeshes.sync`），几何在 Worker 里算好后发来，每步只为新改动的路段和路口建网格；生成中蓝色，生成完按结果绿、琥珀、红；挡路的路段红色高亮；占地画凸包轮廓，状态栏读数用 `interchangeReading`。
- 左键：生成完且成功时放下；还在生成时提示"立交还在生成"；失败时通知错误。

- **弯曲的被交路**：`findCrossing` 取单幅被交路交点两侧各 `CROSS_PATH_REACH`（600 m）的中线（经只连两段的节点接出去），偏离切线都不超过 `STRAIGHT_TOLERANCE`（0.01 m）时按直线处理。弯曲时 `frameOf` 的 `c` 沿中线量弧长、沿该处法向偏移；部分苜蓿叶的单行路仍沿主线方向，笔线越过被交路中线 `PAIR_OVERSHOOT`（1 m），由修路笔接成路口。单点菱形的信号相位按臂在路口处的切向分被交路和匝道一侧。

## 限制

- 主线按交点处的切向直线取，主线在交点附近有弯时出入口点吸附不到主线（`findRampSite`），规划失败。
- 模板的平面布置按平地取值；坡陡到地面匝道会钻进地形时整座拒绝并说明原因，不下挖山体、不自动改线。
- 紧凑苜蓿叶的被交路（双幅路）按切线取点，弯曲时集散车道和匝道可能接不上。
- 样例立交（`src/core/testing/interchanges.ts`）没有改用模板生成，它们的参数按车流调过。

## 测试入口

`src/tools/InterchangeClient.test.ts`：经结构化克隆的通道跑 Worker 处理器，结果和每步几何与直接规划相同，新任务打断旧任务。`interchangeTemplate.test.ts`：空地图上四种形式、两档无警告和撤销重做往返；验收档覆盖 `expressway-1way-3`、`expressway-1way-4-20m`、`highway-1way-3` 和 6～12 m 高差，以及示例城市北面空地上新修的跨线处；不能放的情形和挡路；弯曲的被交路（验收档三种曲率）和弯得太急的提示。`src/sim/graph/interchangeTemplate.test.ts`：弯曲被交路上的部分苜蓿叶在车道图里连通。场景 `interchangeSites` 给浏览器里试放。
