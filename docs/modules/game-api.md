# api：游戏接口

位置：`src/api/`。按名字读游戏的运行情况、改路网，给开发期验证和调试用，第二期给 AI 用。设计见[统一的运行数据与操作接口](../../.agents/notes/implemented/architecture/2026-12-11-统一的运行数据与操作接口.md)。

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
| `blocks` | 无 | 全部[街坊](blocks.md)：`count`、`totalArea`（米²）、`items`（每项 `key`、`area`、`holes` 洞数、`corners`、`segments` 边界路段、`bounds`）；没有街坊缓存的会话报错 |
| `parcels` | 无 | 全部[地块](parcels.md)：`count`、`totalArea`（米²）、`items`（每项 `block` 街坊 key、`index` 街坊内序号、`area`、`marker` 生效的标记点 id 或 null、`use` 用地性质或 null、`floorArea` 地上建筑面积、`point` 内部一点、`bounds`）、`splitLines`（`id`、`points`）、`markers`（`id`、`x`、`y`、`use`、`intensity`、`far`、`height`、`commercialShare`）；没有地块缓存的会话报错 |
| `catalog` | 无 | 目录 |

### 运行数据查询

`overview`、`junctions`、`junction`（带 `stats`）、`segment`（带 `stats`）、`lanes`、`vehicle`、`vehicles`、`doors`（见[门的测试操作](#门的测试操作)）：需要模拟后端和至少一份快照，字段、口径和模拟后端的实现见 [game-api-run-data](game-api-run-data.md)。

## 操作

位置：`src/api/actions/`（每项操作包装 core 的 `planXxx`，只规划、不提交）、`src/api/executor.ts`（预览、提交、撤销、摘要）、`src/api/summary.ts`（从变更集生成摘要）。范围参数 `scope`：`segment` 只这一段，`road` 整条路（`wholeRoad`）。

| 操作 | 参数 | 包装的规划函数 |
| --- | --- | --- |
| `addRoad` | `from`、`to`（`{x, y}` 米）、`crossSectionId`、`elevation`（高度，离地高度，默认 0，0 为地面，正为高架，负为隧道） | `planAddRoad`（`addRoad.ts`） |
| `removeRoad` | `id`（路段）或 `ids`（一批路段，二选一）、`scope`（默认 `segment`，给了 `ids` 时不看） | `planRemoveRoads` |
| `setSegmentTraffic` | `id` 或 `ids`、`scope`；`speedLimitKmh`、`otherSpeedLimitKmh`、`noLaneChange`、`bannedVehicles`（`smallTruck`、`truck`、`bus`、`bike`）、`approachSolidLength`；`reset`（要恢复默认的项）。至少给一项 | `planTrafficBatch` |
| `changeSection` | `id` 或 `ids`、`scope`、`crossSectionId`；换不了的路段被跳过，原因写进 `warnings` | `planSectionBatch` |
| `setPartTraffic` | `pieces`（`{ id, part? }` 数组：组合路段上的第 part 幅，普通路段不给 part）、`speedLimitKmh`、`bannedVehicles`、`noLaneChange`；没给的项不变 | `planSetPartTraffic` |
| `applySection` | `crossSectionId`、`paths`（多条路，每条是沿路排列的路段 id 数组） | `planSectionApply` |
| `reverseRoad` | `id` 或 `ids`、`scope`；单向路反方向，跳过的写进 `warnings` | `planSectionBatch`（反转） |
| `setJunctionControl` | `id`（路口）、`kind`（`auto`、`signal` 自动配时、`unsignalized`）、`signs`（无信号时各进口标志） | `planSetJunctionControl` |
| `setSignalPlan` | `id`、`plan`（相位、绿灯、相位差、黄灯、全红、受灯控右转、待转区、待行区）或 `keepControl: true`（关掉自动，把当前生效的控制原样存下），二选一；`waveId`（路口属于这条绿波记录时，新配时的指纹一起存进记录，只和 `plan` 用） | `planSetJunctionControl`、`planSetPlanInWave` |
| `setApproachSign` | `id`、`approach`（进口路段）、`sign`（`yield`、`stop`、`none`） | `planSetApproachSign` |
| `setTurnBan` | `id`、`approach`、`turn`（`left`、`uturn`）、`banned`（默认 true） | `planSetTurnBan` |
| `resetLaneLinks` | `id` | `planResetLaneLinks` |
| `addLaneLink`、`removeLaneLink` | `id`、`from`、`to`（`{ segment, laneIndex }`）；加一条、删一条车道连接，已经连着、没有这条、删最后一条时返回原因 | `planAddLaneLink`、`planRemoveLaneLink` |
| `setApproachWidening` | `id`（路段）、`end`（`start`、`end`）、`widening`（`turn`、`length`、`taper`、`method`、`lanes`、`exitLanes`；不给表示取消）；`extra.segmentId` 是改完后设着展宽的路段 | `planApproachWidening` |
| `greenWave` | `ids`（依次相邻的信号路口，至少 2 个）、`speedKmh`（默认 40）、`waveId`（更新这条已有记录，不给则新建）；结果带 `extra.waveId` | `planGreenWave` |
| `removeGreenWave` | `waveId` | `planRemoveGreenWave` |
| `addSplitLine` | `points`（`{x, y}` 数组，至少两个）；两端吸附到红线或切分线 | `planAddSplitLine`（`core/parcels/operations.ts`） |
| `removeSplitLine` | `id` | `planRemoveSplitLine` |
| `zoneParcels` | `points`（各点所在的地块）、`use`（六种性质，`none` 清除）、`intensity`（默认 `mid`）、`commercialShare`（只用于 `mixed`）；指标取档的默认值 | `planZoneParcels` |
| `setParcelIndicators` | `id`（标记点）、`far`（容积率）、`height`（限高 米）、`commercialShare`（只有商住混合）；超出档上限时 `warnings` 写明，不拒绝 | `planSetParcelIndicators` |
| `removeParcelMarker` | `id`；地块回到未规划 | `planRemoveMarker` |
| `setRuntime` | `demandPerMinute`、`speed`（`"0"` 暂停、`"1"`、`"2"`、`"4"`、`"6"`）、`walkMultiplier`、`bikeMultiplier`、`vehicleMixPercent`（交通组成，4 项整数百分比，和为 100）、`fastForwardSeconds` | `TrafficSim`（经 `App.gameHost()`） |

结果摘要（路网修改，预览和提交相同）：`applied`（是否已提交）、`empty`（变更集为空，不入撤销栈）、`nodes` 和 `segments` 的 `added`、`removed` id 和 `modified`（每项 `id` 与 `fields`：字段名、改前值、改后值）、`splits`、`merges`、`warnings`、`extra`（操作特有，如 `addRoad` 的 `newSegmentIds`）、`undoLabel`。规划失败返回 `{ ok: false, errors: [{ path: '', message }] }`，`message` 是 `planXxx` 的错误原文；参数错误的 `path` 指到出错参数。

`setRuntime` 不进撤销栈，不能撤销：预览只返回 `{ before, after }`，提交生效并返回同样的结构；`fastForwardSeconds` 在其他项设置之后执行，推进完成才返回，页面在后台时不推进。

执行器要的外部能力（撤销栈、运行设置）由 `createGameApi` 的第二个参数 `host` 给出；浏览器里是 `App.gameHost()`。

### 门的测试操作

`addDoor`、`removeDoor`、`addDoorTrips` 和查询 `doors`（`src/api/actions/doors.ts`）：在模拟里放门、加以门为起终点的出行，不进撤销栈，参数和结果见[门](doors.md#游戏接口)。

### 加一项操作

在 `src/api/actions/` 导出一个 `ActionDef`（名字、`title`（同时是撤销记录名）、参数描述、返回说明、`plan(world, args)`），在 `actions/index.ts` 登记；执行器和摘要不用改。

### 界面也走操作目录

界面工具经 `EditorContext.actions`（`src/app/editorActions.ts`）调目录项，用 `src/api/commit.ts` 的 `commitAction` 规划、提交，撤销记录名由工具给；执行器同走它。已迁移：删路、交通属性（含分幅限速）、换横断面、反转、套用横断面、管制方式四选一、手动配时、让行标志、进口道展宽、车道连接增删和恢复默认、绿波（生成和改相位差）；其余（修路、立交、环岛、改路名、分开合并主辅路等）仍自己提交。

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

`junctionName` 在 `src/api/labels.ts`（`overviewWatch.ts` 有相同的一份，待迁移）。道路分类中文名 `ROAD_CLASS_NAMES` 在 `src/core/network/roadClassNames.ts`（`src/ui/roadClassNames.ts` 转出）。

## 测试

`schema.test.ts`（校验）、`GameApi.test.ts`（结构查询）、`runQueries.test.ts`（3 × 3 网格同进程模拟）、`actions.test.ts`（预览不改路网、提交后撤销重做）；`src/app/editorActions.test.ts`。
