# api：游戏接口

位置：`src/api/`。按名字读游戏的运行情况、改路网，给开发期验证和调试用，第二期给 AI 用。设计见[统一的运行数据与操作接口](../../.agents/notes/proposed/architecture/2026-12-11-统一的运行数据与操作接口.md)（提案）。

只依赖 core 和 sim，不 import three、react、DOM，在 Node 里能直接运行。现在有结构查询、运行数据查询、操作目录和 Node 无界面会话。

## 怎么用

浏览器开发模式下 `window.tongtu.api`（`devApi.ts` 创建，传入取当前路网和几何的函数，读档换地图后仍然有效）：

| 方法 | 作用 |
| --- | --- |
| `await api.call(名字, 参数)` | 唯一入口。按参数描述校验；成功返回 `{ ok: true, value }`，失败返回 `{ ok: false, errors: [{ path, message }] }`，不抛错 |
| `api.poll(名字, 参数, 间隔秒, 回调)` | 定期查询：先调一次，收到结果后等间隔（真实秒）再调；每次结果（成功或出错）都回调，返回 `{ stop() }`。调用 5 秒没结果就重发，旧结果丢弃 |
| `api.catalog()` | 目录：`{ queries, actions }`，每项有 `name`、`title`、`returns`（返回字段说明，含单位）、`params`（JSON Schema）；操作另有 `undoable` |
| `await api.preview(名字, 参数)` | 预览一项操作：只规划，路网不变，返回结果摘要 |
| `await api.apply(名字, 参数)` | 提交一项操作：路网修改进撤销栈，返回同样的摘要 |
| `api.undo()`、`api.redo()` | 撤销、重做撤销栈的一步；返回 `{ done, canUndo, canRedo, undoLabel, redoLabel }` |

`call('catalog')` 返回同样的内容。`call` 只调查询；操作用 `preview`、`apply`（同样按参数描述校验，错误同样带路径）。

## 查询

返回值只含普通对象，能直接 `JSON.stringify`。每个返回的路口、路段带 `label`（"主干路 × 次干路 #12"）；调用时只认 id。长度米、高程米（绝对高度）、限速 km/h、角度度。

| 查询 | 参数 | 返回 |
| --- | --- | --- |
| `find` | `kind`（`node` / `segment`）；`near: { x, y, radius }`、`degree`、`control`（只找节点）；`roadClass`、`crossSection`（只找路段）；`limit`（默认 100） | `{ total, items }` |
| `junction` | `id`（要是平面路口：3 条及以上的臂） | 各臂（路段、方位角、进出口机动车道数、禁左禁掉头）、流向、控制方式；信号路口有相位、绿灯、黄灯、全红、周期、相位差、待转区；无信号路口有让行标志 |
| `segment` | `id` | 两端节点和类型、长度、横断面、机动车道数、限速、限行、进口道实线长度 |
| `catalog` | 无 | 目录 |

### 运行数据查询

需要模拟后端（`ApiWorld.sim`）和至少一份快照；否则返回 `{ ok: false }`，错误里写原因。结果都带 `time`（最近一份快照的模拟秒；Worker 里的统计可能比它晚几步）。字段名带单位：`…Seconds`、`…Meters`、`…Mps`（m/s）、`…PerHour`（辆/小时）。流量、车速是滑动平均（`edgeStats.ts`）；延误、排队口径同路口面板（`junctionStats.ts`）；排队指车速低于 1 m/s。

| 查询 | 参数 | 返回 |
| --- | --- | --- |
| `overview` | 无 | 在网机动车数（不含自行车）、出发排队数、累计完成出行、近期平均出行用时、平均车速、整体车速比、各管制方式路口数、最堵的 3 个路口 |
| `junctions` | `control`（`signal` / `signs` / `none`）、`sort`（`delay` / `id`）、`limit`（默认 50） | `{ total, items }`：每个平面路口的管制方式、是否自动、臂数、平均延误、最长排队；全路网口径同交通管理面板 |
| `junction` | `id` | 在结构之外多 `stats`：平均延误、信号路口当前相位和阶段剩余秒数（感应控制剩余秒为 null）、每个进口的排队辆数和长度、延误、左直右掉流量 |
| `segment` | `id` | 在结构之外多 `stats`：每个方向的流量、车速、车速比、车数、排队数、剩余路线经过的车数和起终点分组（前 5 组） |
| `lanes` | 路段 `id` | 每条机动车道：方向、laneIndex、用途、能走的转向、流量、车速、车速比、车数、排队数 |
| `vehicle` | 车辆编号 | 车型、位置、车速、起终点、剩余路线和路程、在等什么（`wait.kind` 和中文说明、挡住它的车或横道）、累计停车秒和延误秒；车不在路网上时 `found: false` |
| `vehicles` | `near`（圆）、`limit`（默认 50） | `{ total, items }`：最近一份快照里的编号、车型、位置、车速；给了 `near` 按距离排序 |

没有模拟快照时，`junction`、`segment` 只返回结构（不带 `stats`）。路口、路段的管制方式按几何里生效的控制算，`?signals=off` 的显示替换不计入。

### 模拟后端

`simBackend.ts` 的 `SimBackend` 是运行数据的来源：`time()`、`stats()`、`signal(node)`、`vehicles()` 读最近一份快照，`overview`、`junction`、`roadUse`、`lanes`、`vehicle` 返回 Promise。浏览器实现 `src/app/browserSimBackend.ts` 包装 `TrafficSim` 的回调式查询（`api` 不能依赖 app，所以实现放在 app）；Node 实现在 `headless.ts`。

`lanes` 靠 `laneTable.ts` 的 `LaneTable`（车道图机动车道边 → 路段、方向、laneIndex、转向）解读 Worker 的 `LaneLoad`（按边编号排列的车速、流量、车数、排队数，见 `sim/engine/laneLoad.ts`）。`TrafficSim` 在车道图转移给 Worker 前建表，请求时把当时的表和结果配对，路网修改后旧结果仍按旧表解读。一条车道被进口道展宽、掉头区切成几段边时：流量取各段最大，车速按边长加权，车数相加。

各字段的含义以 `catalog()` 里的 `returns` 为准。`junction` 的方位角 0 为正北、顺时针；core 内部的角度是从 +x 逆时针的弧度，接口已换算。

## 操作

位置：`src/api/actions/`（每项操作包装 core 的 `planXxx`，只规划、不提交）、`src/api/executor.ts`（预览、提交、撤销、摘要）、`src/api/summary.ts`（从变更集生成摘要）。范围参数 `scope`：`segment` 只这一段，`road` 整条路（`wholeRoad`）。

| 操作 | 参数 | 包装的规划函数 |
| --- | --- | --- |
| `addRoad` | `from`、`to`（`{x, y}` 米）、`crossSectionId`、`elevation`（离地高度，默认 0） | `planAddRoad`（`addRoad.ts`） |
| `removeRoad` | `id`（路段）或 `ids`（一批路段，二选一）、`scope`（默认 `segment`，给了 `ids` 时不看） | `planRemoveRoads` |
| `setSegmentTraffic` | `id` 或 `ids`、`scope`；`speedLimitKmh`、`otherSpeedLimitKmh`、`noLaneChange`、`bannedVehicles`（`smallTruck`、`truck`、`bus`、`bike`）、`approachSolidLength`；`reset`（要恢复默认的项）。至少给一项 | `planTrafficBatch` |
| `changeSection` | `id` 或 `ids`、`scope`、`crossSectionId`；换不了的路段被跳过，原因写进 `warnings` | `planSectionBatch` |
| `setJunctionControl` | `id`（路口）、`kind`（`auto`、`signal` 自动配时、`unsignalized`）、`signs`（无信号时各进口标志） | `planSetJunctionControl` |
| `setApproachSign` | `id`、`approach`（进口路段）、`sign`（`yield`、`stop`、`none`） | `planSetApproachSign` |
| `setTurnBan` | `id`、`approach`、`turn`（`left`、`uturn`）、`banned`（默认 true） | `planSetTurnBan` |
| `resetLaneLinks` | `id` | `planResetLaneLinks` |
| `greenWave` | `ids`（依次相邻的信号路口，至少 2 个）、`speedKmh`（默认 40） | `planGreenWave` |
| `setRuntime` | `demandPerMinute`、`speed`（`"0"` 暂停、`"1"`、`"2"`、`"4"`、`"6"`）、`walkMultiplier`、`bikeMultiplier`、`fastForwardSeconds` | `TrafficSim`（经 `App.gameHost()`） |

结果摘要（路网修改，预览和提交相同）：`applied`（是否已提交）、`empty`（变更集为空，不入撤销栈）、`nodes` 和 `segments` 的 `added`、`removed` id 和 `modified`（每项 `id` 与 `fields`：字段名、改前值、改后值）、`splits`、`merges`、`warnings`、`extra`（操作特有，如 `addRoad` 的 `newSegmentIds`）、`undoLabel`。规划失败返回 `{ ok: false, errors: [{ path: '', message }] }`，`message` 是 `planXxx` 的错误原文；参数错误的 `path` 指到出错参数。

`setRuntime` 不进撤销栈，不能撤销：预览只返回 `{ before, after }`，提交生效并返回同样的结构；`fastForwardSeconds` 在其他项设置之后执行，推进完成才返回，页面在后台时不推进。

执行器要的外部能力（撤销栈、运行设置）由 `createGameApi` 的第二个参数 `host` 给出；浏览器里是 `App.gameHost()`。

### 加一项操作

在 `src/api/actions/` 导出一个 `ActionDef`（名字、`title`（同时是撤销记录名）、参数描述、返回说明、`plan(world, args)`），在 `actions/index.ts` 登记；执行器和摘要不用改。

### 界面也走操作目录

界面工具改路网走 `EditorContext.actions`（`EditorActions`，`src/app/editorActions.ts` 实现），经 `src/api/commit.ts` 的 `commitAction` 规划、提交，撤销记录名由工具给；执行器同走 `commitAction`。

已迁移：删路、交通属性（分幅限速除外）、换横断面、管制方式四选一、让行标志、车道连接恢复默认。其余（手动配时、保留当前控制、反转、进口道展宽、车道连接逐条增删、修路、立交、环岛、绿波）仍自己提交。

## Node 无界面游戏

`headless.ts`：不开界面，同一套 `GameApi` 在 Node 进程里跑，可 `run(秒)`、`fork()` 做对照试算；说明见 [game-api-headless](game-api-headless.md)。

## 参数描述和入口校验

`schema.ts`：一份参数描述同时做校验和导出 JSON Schema。类型有数字、整数、字符串、布尔、枚举、id、数组、对象；每项带中文说明，数字可带范围，字段可选或带默认值。

- `call` 是入口，参数类型是 `unknown`：校验类型、范围、枚举、必填，拒绝未知参数，`id` 类参数还检查对象存在且种类对（`junction` 要求平面路口）。一次返回全部错误，`path` 指到出错参数（`near.radius`、`ids[2]`）。
- 默认值写在描述里，校验通过后填一次；不通过时不补默认值。
- 类型化调用（界面、`devApi`）不经过校验，按 TypeScript 类型。
- 不引入校验库。

## 加一项查询

在 `src/api/` 新建文件，导出一个 `QueryDef`（名字、一句中文说明、参数描述、返回字段说明、`run(world, args)`），在 `GameApi.ts` 的 `queries` 里登记。`run` 可以返回 Promise；`run` 抛出的错误由 `call` 转成 `{ ok: false }`。

## 和 devApi 的关系

`devApi.ts` 的 `find.nodes`、`find.segments`、`addRoad` 是接口的别名：`find` 调 `findNodes`、`findSegments`，`addRoad` 调 `planStraightRoad`（修路规划，规划失败抛错），提交仍走撤销栈。`click`、`drag`、`lookAt`、`toScreen`、`saveShot`、`perfMeasure` 是页面控制，不是游戏接口，留在 `devApi`。

`junctionName` 在 `src/api/labels.ts`（`overviewWatch.ts` 里还有一份相同的，待面板迁移时改引用）。道路分类中文名 `ROAD_CLASS_NAMES` 在 `src/core/network/roadClassNames.ts`（`src/ui/roadClassNames.ts` 转出）。

## 测试

`schema.test.ts`（校验、JSON Schema）、`GameApi.test.ts`（结构查询、目录）、`runQueries.test.ts`（3 × 3 网格同进程模拟）、`actions.test.ts`（每项操作预览不改路网、提交后撤销重做、运行设置）；`src/app/editorActions.test.ts`（界面操作换成目录参数）。
