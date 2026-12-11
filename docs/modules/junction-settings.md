# core/network：路口设定与路段交通属性

[network](network.md) 的子页，子页：[路段人行横道](mid-crossing.md)、[分段点](split-point.md)、[环岛](roundabout.md)、[路口细项](junction-detail.md)（掉头、横道设定）。玩家对路口、路段的设定（车道连接、禁止左转或掉头、控制方式、让行标志、绿波、掉头开口、路段限速和实线）怎样存、怎样校验、路网修改时怎样跟着变。由这些数据推出的连接路径、流向、冲突、自动配时、标线归几何层（[geometry](geometry.md)）。

## 数据

| 数据 | 位置 | 没有值时 |
|---|---|---|
| `RoadNode.laneLinks` | 路口里机动车道之间的连接 | 按默认规则生成连接 |
| `RoadNode.control` | `JunctionControl`：信号灯（可带 `SignalPlan`）或无信号（带进口道的让行标志） | 按道路等级自动决定，信号灯自动配时 |
| `RoadNode.uturnOpening` | 掉头开口：`from` 是允许掉头的驶入路段（这个节点的臂，1～2 个，升序），见下面"掉头开口" | 不是开口 |
| `RoadNode.pedestrianLevel` | 行人过街档位 `'low'` 或 `'high'`（[路口设计](../design/junctions.md#行人过街流量)），读档只接受这两个值 | "中"，横道按默认流量 |
| `RoadNode.joinMode` | 横路丁字接主辅路口的接法（[辅路接入口](side-join.md)） | 能做仅辅路就做，做不了是平交；`'side'` 与没有值相同 |
| `RoadSegment.speedLimitKmh` | 单独设定的限速 | 横断面预设的限速 |
| `RoadSegment.approachSolidLength` | 进口道实线长度，两端都适用 | 30 m |
| `RoadSegment.noLaneChange` | 整段禁止变道 | 允许变道 |
| `RoadSegment.otherSpeedLimitKmh` | 小客车以外车型（"除小客车外"）的限速，只在低于路段生效限速时有值 | 各车型都按路段限速 |
| `RoadSegment.bannedVehicleTypes` | 限行车型掩码，位 i 为车型 i（`vehicleTypes.ts`） | 不限行 |
| `RoadNetwork.settings.rules` | 批量规则：各等级默认限速 `classSpeedsKmh`、自动装灯门槛 `autoSignalClass`（`'collector'` 次干路及以上、`'arterial'` 主干路及以上） | 横断面预设的限速；门槛次干路 |
| `RoadNetwork.settings.greenWaves` | 玩家建的绿波记录 `GreenWaveRecord`：`id`、路口顺序、车速、各路口生成时的配时指纹 | 还没有绿波 |

- 车道连接和控制方式只对路口有效（`laneLinks.ts` 的 `isIntersectionNode`：至少 3 条臂，分合流节点、分幅点、变宽点都不是）。
- 都是可选字段，没有值时不写键。
- 常量在 `src/core/network/signals.ts`：黄灯 `SIGNAL_YELLOW` 3 s（玩家可设 `SIGNAL_YELLOW_MIN`～`SIGNAL_YELLOW_MAX` = 3～6 s）、全红 `SIGNAL_ALL_RED` 2 s（`SIGNAL_ALL_RED_MIN`～`SIGNAL_ALL_RED_MAX` = 0～6 s）、绿灯 `SIGNAL_GREEN_MIN`～`SIGNAL_GREEN_MAX`（5～120 s）。周期是全部相位的绿灯、黄灯、全红之和（`cycleLength`）。

## 校验

- **车道连接**（`laneLinks.ts` 的 `laneLinkProblems`，`validateNetwork` 和修改操作共用）：只在路口上；from 是驶入节点的机动车道，to 是驶离节点的机动车道，车道存在；没有重复；每条驶入的机动车道至少一条连接；快速路的臂不能掉头（组合路段按起终车道所在幅判断）。
- **掉头开口**（`uturnOpenings.ts` 的 `uturnOpeningProblems`）：`from` 非空、升序不重复、都是这个节点的臂。
- **路段交通属性**（`validate.ts` 的 `segmentTrafficProblems`）：限速在 `SPEED_LIMIT_MIN_KMH`～`SPEED_LIMIT_MAX_KMH`（10～120 km/h）；实线长度在 0～`APPROACH_SOLID_MAX`（100 m）；除小客车外的限速与限速范围相同；限行掩码是大于 0 的整数，只含 `BANNABLE_VEHICLE_TYPES`（小货车、大货车、大客车，小客车不能禁）。
- **批量规则**（`trafficSettings.ts` 的 `settingsProblems`）：各等级默认限速是 10～120 km/h 的整数；自动装灯门槛只接受两个值（读档时检查）。
- **绿波记录**（`greenWave.ts` 的 `greenWaveRecordProblems`）：id 是正整数且互不重复，至少 2 个路口、不重复，车速 10～120 km/h，配时指纹的个数和路口对得上。路口被拆、不再是信号路口不算存档错误，记录保留为失效。
- **控制的结构规则**（`controlRules.ts` 的 `junctionSettingsProblems`，`validateNetwork` 和修改操作共用，只看数据）：只在路口上；引用的路段是这个路口的臂，`from`、`approach` 有驶入的机动车道，`to` 有驶出的机动车道；至少 2 个相位；同一相位里没有重复的流向、没有掉头；绿灯、最短绿灯、相位差在范围内；受灯控右转、待转区、让行标志的列表里同一进口道不出现两次。
- **配时方案的几何规则**（`src/core/geometry/signalPlanCheck.ts` 的 `signalPlanProblems`，只在修改操作里检查，存档不查）：每个受灯控的流向至少在一个相位里亮绿灯（不受灯控的右转和掉头除外）；同一相位里有冲突的两个流向只能来自相对的臂；不受灯控的右转不能放进相位；待转区的进口道恰好一个左转流向，它第一次亮绿灯的相位之前的相位放行同一进口的直行、不放行左转；受灯控右转的进口道有右转流向。

## 修改操作

都是纯规划函数，返回变更集或中文错误，经撤销栈执行；没有变化时返回空变更集，不入栈。

- **车道连接**（`laneOperations.ts`）：`planSetLaneLinks` 设定一个路口的全部连接；`planResetLaneLinks` 恢复默认；`planSetTurnBan(net, nodeId, approach, turn, banned)` 一键禁止或恢复某个进口道的左转或掉头。存储前按车道排序去重，与当前默认连接完全相同时存为没有值。
  - 禁止：去掉这个进口道这个转向的全部连接；某条车道因此没有连接时，接到直行出口（没有直行就右转出口）里离它最近的机动车道，仍接不上就拒绝。
  - 恢复：把默认规则里这个进口道这个转向的连接加回来，禁止时补接的连接保留。
  - 节点还没有 `laneLinks` 时以当前默认连接为基础。
  - 存的都是主连接：当前连接里的左转额外落点（`alternate`）不存，由规则重新生成。
- **路段交通属性**：`planSetSegmentTraffic(net, segmentId, patch)`，`null` 清除；`noLaneChange: false` 与没有值相同，只存 `true`；限行掩码为 0 时存为没有值；除小客车外的限速不低于路段生效限速时清除，路段限速改到不高于它时在同一个变更集里一起清除。
- **控制方式**（`controlOperations.ts`）：`planSetJunctionControl(net, nodeId, control | null)`，`null` 恢复自动；信号灯方案要过结构规则和 `signalPlanProblems`。玩家存的 `control` 原样保存，不因与自动方式相同而存成没有值。
- **让行标志**：`planSetApproachSign` 只用于生效的控制方式是无信号的路口，以生效的标志为基础只改一个进口道。
- **行人档位**：`planSetPedestrianLevel(net, nodeId, level)`，`'medium'` 存为没有值；没有人行横道的节点拒绝。
- **路口接法**（`joinMode.ts` 的 `planSetJoinMode`）：见[辅路接入口](side-join.md)"界面"。
- **掉头开口**（`uturnOpenings.ts`）：`planAddUturnOpening(net, segmentId, s)` 在弧长 s 处切开路段、加开口，两个方向都能掉头；`planSetUturnOpening(net, nodeId, from)` 改允许掉头的方向，不能为空；`planRemoveUturnOpening(net, nodeId)` 去掉开口，两侧路段能无损合成一段时合回去。
- **绿波**（`greenWave.ts` 的 `planGreenWave(net, nodeIds, speedKmh, waveId = null)`）：`nodeIds` 是沿一条路依次相邻的信号路口，从第一个往最后一个协调一个方向；车速 `GREEN_WAVE_SPEED_MIN`～`GREEN_WAVE_SPEED_MAX`（10～120 km/h）。公共周期取最长的周期，其余路口按比例拉长绿灯；相位差按"第一个路口协调直行的绿灯开始时刻 + 沿线距离 / 车速"对齐；自动配时、感应控制的路口转为玩家的定时方案。不是信号路口、不相邻、方向上没有直行时拒绝。
  - 同一个变更集里写绿波记录（`NetworkSettings.greenWaves`）：`waveId` 为 null 时新建（同样一串路口已有记录时更新那一份），否则更新指定记录；记录存各路口生成后的配时指纹（`planSignature`），编号单调递增、不复用，随存档保存。`planRemoveGreenWave(net, waveId)` 只删记录，配时不动。`greenWaveStatus` 给列表状态：`ok`、`changed`（配时被单独改过）、`broken`（路口被拆、不再是信号路口或不再相邻）；记录不自动清理。
- **批量规则**（`trafficRules.ts`）：`planSetClassSpeedLimit(net, roadClass, speedKmh | null)` 设或取消一个等级的默认限速，只作用于没单独设过限速的路段，`null` 恢复横断面预设；限速变了可能让进口道展宽放不下，先按 `wideningProblems` 拦下。`planSetAutoSignalClass(net, value)` 改自动装灯门槛。

全局设定为什么放在变更集里、绿波记录为什么保留失效不自动清理，见[决策记录](../../.agents/notes/implemented/architecture/2026-12-11-全局交通设定走变更集.md)。

## 路网修改时的联动

在同一个变更集里完成，实现在 `controlLinkage.ts`：

- **节点的臂变了**（接上或删掉路段，`operations.ts` 的 `planAddRoad`、`planRemoveSegment`）：`carryJunctionSettings(…, keepOnArmChange = true)` 把设定改指新路段并返回臂的变化，`armChange.ts` 的 `completeArmChanges` 再按新路网整理：
  - 车道连接：筛掉连到被拆的臂、或车道已不存在的连接；新臂的连接用默认；因此没有连接的驶入车道补默认。拆路时提示"路口的车道连接已去掉连向被拆路段的部分"。
  - 信号配时：相位里去掉被拆的臂的流向，原来有流向现在空了的相位删掉；新臂的流向加一个新相位（提示一行），旧臂驶向新臂的流向放进该进口直行所在的相位（`reconcilePlan`）；整理不出合法方案时恢复自动配时（`controlReset`），右转灯控、待转区、待行区不再满足条件时取消并提示。
  - 无信号的让行标志：去掉被拆的臂的标志，其余保留。
  - 掉头开口：节点仍是两条臂且允许掉头的方向还在就保留。路段人行横道：仍是两条臂就保留。
  - 节点不再是路口时车道连接和控制方式清掉。行人档位保留，节点少于 3 条臂时清掉。
  - 其余入口（`autoCombine.ts` 续画合并、`rampDraft.ts`、`seamCleanup.ts`）不传 `keepOnArmChange`，臂变了仍全部恢复默认；`approachFixes` 取消进口道展宽时节点的车道连接也恢复默认。
- **切分路段、接缝合并**：设定里指向原路段的引用改指现在接着这个节点的路段；车道连接在与合成方向相反的一段上翻转车道号（`carryLaneLinks`）。切出来的每段路沿用原路段的交通属性。
- **车道连接变了**（`planSetLaneLinks`、`planSetTurnBan`、`planResetLaneLinks`）：已存方案按 `reconcileControl` 整理：去掉不再存在的流向、空相位、不再满足条件的待转区和受灯控右转，新出现的受灯控流向放进同一进口道直行所在的相位；不到 2 个相位或仍不合法时去掉 `plan`，恢复自动配时，控制方式仍是信号灯。
- **改横断面、反转方向**（`changeSection.ts`）：臂不变，设定保留；这条路的车道列表变了的一端清掉车道连接和进口道展宽，配时按 `reconcileControl` 整理（见 [road-planning](road-planning.md)"路链重画和拖节点"）。
- **批量规则变了**：变更事件带 `settingsChanged: true`，`GeometryCache` 整体重算（自动装灯和配时随之改变，玩家存过的方案不变）。绿波记录不随路网修改，状态在读取时由 `greenWaveStatus` 算出，由玩家手动删除。
- **通知界面**：成功结果带 `laneLinksReset`、`controlReset`（升序节点 id），由 `laneLinksResetBy`、`controlResetBy` 从变更集算出。

## 掉头开口

路段中间供车辆提前掉头的节点（[车道与标线](../design/lanes.md)），做成节点以复用连接边、冲突和让行规则。

- **生效条件**（`src/core/geometry/nodeType.ts` 的 `openingArmProblem`）：2 条臂、横断面相同、折角 < 10°；两条臂都是双向机动车道、不是快速路或匝道、没有附加车道和端点偏移；离地高度不超过 `PIER_MIN_ELEVATION`。不满足时几何层按延续节点处理，规划操作拒绝产生这种状态。
- **放置**：离路段端点不少于 `MIN_SEGMENT_LENGTH`；开口两臂各退让 `UTURN_OPENING_HALF`（10 m），放不下时拒绝（"掉头开口离路口或别的开口太近"）；一个方向都放不下掉头路径时拒绝。两段路沿用原路段的交通属性。
- 开口节点不是接缝（`isSeam` 为假），修路、删路不会把它合掉。
- 几何、车道连接和标线见 [geometry](geometry.md)"节点类型"。

## 主辅路进出口

组合路段中间车辆在主路和辅路之间横移的节点（`RoadNode.sideOpening`），见[主辅路进出口](side-opening.md)。

## 路段人行横道

路段中间的人行横道节点（`RoadNode.midCrossing`）：见[路段人行横道](mid-crossing.md)。

## 测试入口

`laneOperations.test.ts`、`controlOperations.test.ts`、`uturnOpenings.test.ts`、`sideOpenings.test.ts`（主辅路进出口，场景 `sideRoadOpening`）、`controlLinkage.test.ts`、`controlRules.test.ts`、`greenWave.test.ts`；绿波用 `corridor` 场景（`src/core/testing/scenarios.ts`）。
