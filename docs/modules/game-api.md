# api：游戏接口

位置：`src/api/`。按名字读游戏的运行情况、改路网，给开发期验证和调试用，第二期给 AI 用。设计见[统一的运行数据与操作接口](../../.agents/notes/proposed/architecture/2026-12-11-统一的运行数据与操作接口.md)（提案）。

只依赖 core 和 sim，不 import three、react、DOM，在 Node 里能直接运行。现在有结构查询；运行数据查询、操作目录、Node 无界面会话在后续任务里加。

## 怎么用

浏览器开发模式下 `window.tongtu.api`（`devApi.ts` 创建，传入取当前路网和几何的函数，读档换地图后仍然有效）：

| 方法 | 作用 |
| --- | --- |
| `await api.call(名字, 参数)` | 唯一入口。按参数描述校验；成功返回 `{ ok: true, value }`，失败返回 `{ ok: false, errors: [{ path, message }] }`，不抛错 |
| `api.catalog()` | 目录：`{ queries, actions }`，每项有 `name`、`title`、`returns`（返回字段说明，含单位）、`params`（JSON Schema）；`actions` 现在为空 |

`call('catalog')` 返回同样的内容。

## 查询

返回值只含普通对象，能直接 `JSON.stringify`。每个返回的路口、路段带 `label`（"主干路 × 次干路 #12"）；调用时只认 id。长度米、高程米（绝对高度）、限速 km/h、角度度。

| 查询 | 参数 | 返回 |
| --- | --- | --- |
| `find` | `kind`（`node` / `segment`）；`near: { x, y, radius }`、`degree`、`control`（只找节点）；`roadClass`、`crossSection`（只找路段）；`limit`（默认 100） | `{ total, items }` |
| `junction` | `id`（要是平面路口：3 条及以上的臂） | 各臂（路段、方位角、进出口机动车道数、禁左禁掉头）、流向、控制方式；信号路口有相位、绿灯、黄灯、全红、周期、相位差、待转区；无信号路口有让行标志 |
| `segment` | `id` | 两端节点和类型、长度、横断面、机动车道数、限速、限行、进口道实线长度 |
| `catalog` | 无 | 目录 |

各字段的含义以 `catalog()` 里的 `returns` 为准。`junction` 的方位角 0 为正北、顺时针；core 内部的角度是从 +x 逆时针的弧度，接口已换算。

## 参数描述和入口校验

`schema.ts`：一份参数描述同时做校验和导出 JSON Schema。类型有数字、整数、字符串、布尔、枚举、id、数组、对象；每项带中文说明，数字可带范围，字段可选或带默认值。

- `call` 是入口，参数类型是 `unknown`：校验类型、范围、枚举、必填，拒绝未知参数，`id` 类参数还检查对象存在且种类对（`junction` 要求平面路口）。一次返回全部错误，`path` 指到出错参数（`near.radius`、`ids[2]`）。
- 默认值写在描述里，校验通过后填一次；不通过时不补默认值。
- 类型化调用（界面、`devApi`）不经过校验，按 TypeScript 类型。
- 不引入校验库。

## 加一项查询

在 `src/api/` 新建文件，导出一个 `QueryDef`（名字、一句中文说明、参数描述、返回字段说明、`run(world, args)`），在 `GameApi.ts` 的 `queries` 里登记。`run` 可以返回 Promise。

## 和 devApi 的关系

`devApi.ts` 的 `find.nodes`、`find.segments`、`addRoad` 是接口的别名：`find` 调 `findNodes`、`findSegments`，`addRoad` 调 `planStraightRoad`（修路规划，规划失败抛错），提交仍走撤销栈。`click`、`drag`、`lookAt`、`toScreen`、`saveShot`、`perfMeasure` 是页面控制，不是游戏接口，留在 `devApi`。

`junctionName` 现在在 `src/api/labels.ts`；`src/app/overviewWatch.ts` 里还有一份相同的，待面板迁移时改为引用这里。道路分类中文名 `ROAD_CLASS_NAMES` 放在 `src/core/network/roadClassNames.ts`，`src/ui/roadClassNames.ts` 转出。

## 测试

`src/api/schema.test.ts`（校验和 JSON Schema 导出）、`src/api/GameApi.test.ts`（`cross` 场景的 `find`、`junction`、`segment`、错误参数、目录）。
