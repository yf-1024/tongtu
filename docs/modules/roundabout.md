# 环岛

[junction-settings](junction-settings.md) 的子页，涉及 [network](network.md)、[junction-yield](junction-yield.md)。平面无信号环岛的数据和规划（`src/core/network/roundabout.ts`）：圆心 + 中心岛半径 + 车道数，变成一圈单向环道路段，每条臂在环上接成普通 T 形路口，进口让行。画面见[环岛的画面](roundabout-render.md)；模拟适配、建造工具不在本页范围。规范依据见[决策记录](../../.agents/notes/implemented/feature/2026-12-10-环岛的数据模型.md)。

## 数据

- 环岛没有独立实体。环道路段带 `RoadSegment.ring`（`RingInfo`：环岛 id、圆心、中心岛半径），同一个环岛的所有环道路段记录相同；环岛 id 是第一条环道路段的 id，环道路段 id 连续（`ringSegmentIdsOf`）。臂和臂接环处的 T 形路口都是普通的路段和节点。
- 环道路段单向，沿逆时针（靠右通行），圆心在行驶方向左侧。每段圆弧一条三次贝塞尔；超过 120° 的圆弧中间加分段点（`RoadNode.splitPoint`），每段不超过 90°。
- 环道横断面 `ring-1`、`ring-2`（`isRingSection`）：左侧 0.3 m 路缘靠中心岛，右侧是人行道；车道宽 4.5 m（1 车道）、4.2 m（2 车道）含小型车加宽（CJJ 152-2010 表 4.6.3）；红线宽 8 m、12 m，环道是半格宽度的横断面（`allowsHalfCell`）。非机动车在最外侧车道混行。修路面板不显示这两个预设。
- 环道中心线半径 = 中心岛半径 + 红线宽 / 2（`ringLayout`）。
- 臂接环处的节点：`control` 为无信号、该臂进口设让行标志（`armSign`，null 为不设）；`uturnMode` 为 `'none'`。环道上的车不让行，由已有的"有标志的进口让无标志的流向"规则通行（[junction-yield](junction-yield.md)）。
- 存档：`ring` 随路段读写（`RoadNetwork.fromJSON` 的 `parseRing`）；变更集克隆和比较带 `ring`；`validateNetwork` 检查环道路段用环道横断面、同一环岛的圆心和半径一致、环岛 id 指向存在的环道路段。

## 规划

| 函数 | 作用 |
|---|---|
| `planAddRoundabout(net, { center, islandRadius, lanes, armSign })` | 建环岛；返回环岛 id、环道路段、臂接环处节点、臂路段 |
| `planRemoveRoundabout(net, roundaboutId)` | 拆掉环道，臂接环处的节点留下成为断头 |
| `planChangeRoundabout(net, roundaboutId, { islandRadius, lanes, armSign })` | 拆掉后在同一圆心按新参数重建 |
| `findRoundabout(view, id, candidateIds)` | 读环岛：圆心、半径、车道数、环道路段、接环处节点 |

建环岛时按中心线圆周处理圆周附近的道路：

- 两端都在圆内的路段整条删除；穿过圆周的路段在圆周处截断，圆外的一段成为臂（新路段 id，按变更集的 `splits` 记录，圆内的一段和穿出再穿入的中间一段为临时路段）。
- 末端是断头、没碰到圆周但指向圆心（偏角 ≤ 30°、40 m 内）的路段，延伸到圆周。
- 臂数少于 2 或多于 5 拒绝；新建多于 4 条给警告（JTG/T 3322-2026 第 5.1.3 条）。
- 拒绝：中心岛半径小于 10 m；环内的路段没有穿出圆周；已是环道、带匝道偏移或变速车道、主辅路的路段；桥上或隧道里；接快速路、高速公路；与现有道路的重叠、路口形状等 `checkPlannedChange` 的检查。
- 警告：半径小于 15 m（GB 50647-2011 第 4.4.1 条）；小于环道设计速度对应的最小半径（CJJ 152 表 4.6.2-1，`ringSpeedKmh`）；相邻两臂之间的环道短于最小交织长度（表 4.6.2-2，`minWeavingLength`）；臂间夹角差别大；接主干路；进口车道数多于环道车道数；纵坡不小于 3%。

## 已知问题

模拟层目前不能让环岛正常通行（`src/sim/engine/junction/roundabout.test.ts` 用 `it.fails` 复现，由"模拟适配"部分处理）：

- **1 车道环岛环满锁死**：环道每段的车道边只有 12～14 m（其余在 T 形路口范围内），容纳车辆很少。每分钟 40 次出行起整圈停住，防死锁兜底每次移除停了 120 s 的车；每分钟 20 次通畅。
- **2 车道环岛内侧车道的车绕圈**：车道边太短，出环前来不及变道，被判为走错车道重新寻路，再绕一圈。没有锁死。
- T 形路口的右转路缘半径进出口相同，没有"出口大于进口"。

## 测试

`src/core/network/roundabout.test.ts`（规划、拆除、改半径、存档往返、撤销）；测试场景 `roundabout`（`src/core/testing/scenarios.ts`，两条支路十字相交处建 2 车道环岛）；`src/sim/engine/junction/roundabout.test.ts`（通行和已知问题）。
