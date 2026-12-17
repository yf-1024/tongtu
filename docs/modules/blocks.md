# blocks：街坊识别

位置：`src/core/blocks/`。从路网和几何缓存找出[街坊](../glossary.md)（地面道路围合的区域）和它的红线，路网修改后增量更新。玩法规则见[区域规划](../design/zoning.md#街坊和地块)，决策理由见[街坊识别](../../.agents/notes/implemented/architecture/2026-10-29-街坊识别.md)。

街坊是从路网推导出来的缓存，不进存档。

## 对外接口

| 符号 | 文件 | 作用 |
| --- | --- | --- |
| `BlockCache` | `BlockCache.ts` | 订阅 `GeometryCache` 的变更事件，增量维护全部街坊；`blocks()`（按 key 升序）、`getBlock(key)`、`blockAt(点)`、`size`、`events`（`change`：`added`、`removed`、`changed` 三组 key）、`dispose()` |
| `computeBlocks` | `BlockCache.ts` | 全量识别一次，不订阅事件；测试和一次性计算用 |
| `Block`、`BlockBoundaryEdge`、`BlockChangeEvent` | `types.ts` | 输出类型，字段含义见类型注释 |
| `isGroundRoad` | `groundRoad.ts` | 路段是否参与围合 |
| `checkBlockInvariants`、`checkBlocksClearOfRoads` | `invariants.ts` | 不变量检查（测试用）：轮廓方向、不自相交、洞在外轮廓内、面积和 key 与边界一致；街坊不压在地面道路上 |

街坊被切分线切成地块，见 [parcels](parcels.md)。

持有方：`src/app/World.ts` 的 `World.blocks`（浏览器里随路网一起换，经 `App.blocks` 读）、`src/api/headless.ts` 的 `HeadlessGame.blocks`。游戏接口的 `blocks` 查询读它（[game-api](game-api.md)），返回 `count`、`totalArea`（米²）、`items`（每项 `key`、`area`、`holes` 洞数、`corners`、`segments` 边界路段、`bounds`）。

## 规则

- **参与围合的道路**：贴地路段（`isTerrainSegment`），或两端节点离地高度绝对值都不超过 `GROUND_MAX_HEIGHT`（0.5 m）的路段。高架、隧道、一端在地面的坡道都不围合，地面上的街坊从它们上方或下方连成一片。
- **面**：参与围合的路段构成平面图，每条路段拆成两条有向路段，面在前进方向左侧；到达节点后从到达的臂顺时针找下一条参与围合的臂，臂的顺序取 `JunctionGeometry.arms`。中心线有向面积大于 1 m² 的面是有界面，其余是各连通分量的外侧面。
- **红线**：沿路段取面向街坊一侧的横断面最外缘（`surfaces` 第一条的左缘或最后一条的右缘，有人行道时就是人行道外边缘）；在路口取 `JunctionGeometry.cornerEdges`，按弯道画的路口取弯道最外两侧的外缘，退化路口和延续节点用直线；断头端取端口横线；中间夹着不参与围合的臂时横穿它们的端口。直线上的中间点删去（容差 1 µm），弯道保留采样点。
- **洞**：每个连通分量的外侧面挂到包含它一个节点的最小有界面下，作为洞；红线与外轮廓相交的洞不计入。
- **不算街坊**：扣除洞以后面积小于 `MIN_BLOCK_AREA`（64 m²）、平均宽度（2 × 面积 / 总周长）小于 `MIN_BLOCK_WIDTH`（2 m）、红线翻转或自相交的面。
- **key**：外轮廓上全部有向路段排序后拼成的字符串（如 `3+,7-,12+`），洞不参与。外轮廓拓扑不变时 key 不变；在街坊边上接一条路、分割边界路段都会改变 key。
- **确定性**：同一路网两次计算，结果逐字段相同（含 key 和顶点顺序）；增量结果与全量重算逐字段相同。

## 增量更新

几何变更事件里更新、删除的路段和节点，加上参与围合与否变了的路段的两端节点，经过它们的面重新追踪，其余面原样保留。洞的归属每次全局重算。内容没变的街坊沿用旧对象。

## 测试

- `blocks.test.ts`：网格、宽窄不同的道路、断头路凹口、弯道、高架和隧道不分割、洞、事件、确定性、贴地路、红线沿弯道。
- `ramps.test.ts`：立交、鼻端闭合、分幅点、双幅路之间的细长面、主辅路组合路段（带进出口、辅路接入口）围出的街坊。
- `blocks.fuzz.test.ts`：随机修路、删路、撤销、重做，每步检查增量 = 全量、事件准确、不变量成立。
- `blocks.perf.test.ts`：40 × 40 网格全量识别和单次修路后的更新耗时（性能档）。

## 限制

- 环岛的中心岛被环道围合，是街坊。
- 平行修建、红线间距 2 m 以上的两条路之间的长条是街坊。
- 两端在地面、中间穿山或跨谷的路段按地面道路围合。
- 不看水系：道路围住的水面算在街坊里，面积也计入。
- 上面三种街坊都能作地块（[parcels](parcels.md#限制)）。
