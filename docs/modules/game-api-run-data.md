# api：运行数据查询和模拟后端

位置：`src/api/`，总览见 [game-api](game-api.md)。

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

## 模拟后端

`simBackend.ts` 的 `SimBackend` 是运行数据的来源：`time()`、`stats()`、`signal(node)`、`vehicles()` 读最近一份快照，`overview`、`junction`、`roadUse`、`lanes`、`vehicle` 返回 Promise。浏览器实现 `src/app/browserSimBackend.ts` 包装 `TrafficSim` 的回调式查询（`api` 不能依赖 app，所以实现放在 app）；Node 实现在 `headless.ts`。

`lanes` 靠 `laneTable.ts` 的 `LaneTable`（车道图机动车道边 → 路段、方向、laneIndex、转向）解读 Worker 的 `LaneLoad`（按边编号排列的车速、流量、车数、排队数，见 `sim/engine/laneLoad.ts`）。`TrafficSim` 在车道图转移给 Worker 前建表，请求时把当时的表和结果配对，路网修改后旧结果仍按旧表解读。一条车道被进口道展宽、掉头区切成几段边时：流量取各段最大，车速按边长加权，车数相加。

各字段的含义以 `catalog()` 里的 `returns` 为准。`junction` 的方位角 0 为正北、顺时针；core 内部的角度是从 +x 逆时针的弧度，接口已换算。
