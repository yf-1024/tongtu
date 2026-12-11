# 环岛

[junction-settings](junction-settings.md) 的子页，涉及 [network](network.md)、[junction-yield](junction-yield.md)。平面无信号环岛的数据和规划（`src/core/network/roundabout.ts`）：圆心 + 中心岛半径 + 车道数，变成一圈单向环道路段，每条臂在环上接成普通 T 形路口，进口让行。画面见[环岛的画面](roundabout-render.md)；模拟适配见下文，建造工具见本页"建造工具"一节。规范依据见[决策记录](../../.agents/notes/implemented/feature/2026-12-10-环岛的数据模型.md)。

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

## 建造工具

`src/tools/RoundaboutTool.ts`，工具 id `roundabout`，修路面板里与"修路、替换、立交"并列的"环岛"按钮进入（`RoadSubPanel.tsx`，选项在 `RoundaboutSubPanel.tsx`）。

- **三步**：点圆心；移动鼠标（半径取圆心到光标的距离，取整米）；再点一下放下，一条撤销记录"修环岛"。也可按住拖出半径、松开放下。右键或 Esc 先取消圆心，再退出工具。`[` `]` 调半径（Shift 一次 5 m），面板的步进器和"1/2 车道"调同样的值。
- **预览**：每次光标移动调用 `planAddRoundabout`，成功时画出环道、臂和路口的虚影（`rampPreviewGeometry`），并画中心岛边线和环道外缘两圈；颜色随检查结果变。
- **三档提示**（`roundaboutLabel.ts`，光标旁标签）：规划返回 errors → 红字逐条列出，点击不放下；只有 warnings → 黄字逐条列出，可放下；都没有 → 绿色"点击放下环岛"。标签第一行写中心岛半径、车道数和环道设计速度。
- 默认半径 20 m、2 车道；半径选项 10～80 m。
- **改建为环岛**：选中路口的右侧面板（`JunctionPanel.tsx`）操作区下方单独一行的文字按钮"改建为环岛…"，点击先展开内嵌确认（写明会拆掉重建、半径和车道数取环岛工具的设置、可以撤销），确认后调 `EditTool.convertToRoundabout`：圆心取路口位置，半径和车道数用环岛工具的设置，同样走 `planAddRoundabout`（错误和警告用状态栏通知），成功后取消选中。

## 模拟适配

环道每段的车道边只有 11～14 m（其余在 T 形路口范围内），模拟层做了三处适配（[决策](../../.agents/notes/implemented/feature/2026-12-10-环岛的模拟适配.md)、[决策（双车道通行量）](../../.agents/notes/implemented/feature/2026-12-10-双车道环岛的通行量.md)）：

- **入环限制**：臂驶入环道（`LaneGraph.edgeRing` 为 2 的连接边）时，环道出口车道上已有别的车获准或承诺、还没驶上来就等待（`JunctionControl.ringEntryBusy`），否则环一满整圈停住（1 车道环岛每分钟 30 次出行起会锁死）。
- **进口按去向分环道车道**（2 车道环道）：环道进口按 `ringRoles` 分工，每条环道车道都能在环上继续走、也都能出环；臂进环时给每条驶入车道两个落点（最外侧、最内侧），选连接时按路线还要绕几段环道决定（`Navigator.ringWant`）：右转、直行（还要绕 1～2 段）进最外侧，左转（还要绕 3 段）进最内侧，两条车道各走各的车流（GB 50647-2011 环形交叉口：外侧车道供右转和直行、内侧车道供左转和掉头）。环道车道边之间的分界全程虚线，整条车道边都能变道（`src/sim/graph/segmentPart.ts`）。
- **进口停在让行线前**：环岛进口在让行线前等待时车头停在端口前 0.8 m，即让行线（中心在端口前 1 m、宽 0.4 m）的下游边，不压线；其他路口的进口仍停在端口前 0.5 m（`JunctionControl.wait`）。
- 环道限速由规划按中心岛半径定（`ringSpeedKmh`，20～40 km/h），写在环道路段的 `speedLimitKmh`，模拟直接用；臂进口默认减速让行、接环处节点 `uturnMode` 为 `'none'` 没有掉头，都在规划里设好。
- 局限：T 形路口的右转路缘半径进出口相同，没有"出口大于进口"。

## 测试

`src/core/network/roundabout.test.ts`（规划、拆除、改半径、存档往返、撤销）；测试场景 `roundabout`（`src/core/testing/scenarios.ts`，两条支路十字相交处建 2 车道环岛）；`src/sim/engine/junction/roundabout.test.ts`（车道图、通行量、不锁死、不走错车道）；测试场景 `roundabout1` 是同样的环岛、环道 1 车道（`scripts/measure.mjs --scene roundabout1` 读通行量）。
