# 模块页：sim/engine 门

[sim/engine 主页](sim-engine.md)的子页：[车行门](../glossary.md)在模拟里的实现。门是路段一个方向最右车道上的一个位置，出行可以从门出发、到门结束。实现在 `src/sim/engine/doors/`（`doors.ts` 的 `Doors`，`doorSpawning.ts` 的 `spawnFromDoors`）。玩法见[区域规划](../design/zoning.md#门)；地块的门放在哪、怎么同步进模拟见[地块的门](parcels-doors.md)，地块出行生成见[地块出行生成](parcel-trips.md)。

## 位置

- 门按放门时的平面点 `(x, y)` 和行驶方向记录（`DoorSpec`：路段、方向、平面点）。门在当前车道图上的位置是：这个方向的最右车道上离平面点最近的点（`Doors.place`），车道切向与记录的行驶方向夹角要小于 90°。
- 最右车道：这个方向的机动车车道边里最右的一条，不算附加车道（变速车道、辅助车道）和展宽新增的车道，也不算禁止小客车的车道。
- 门离车道边起点至少 20 m（`START_MARGIN`，从左侧车道驶入的车要来得及换到最右车道），离终点至少 5 m（`END_MARGIN`）；车道边太短时放在中点。
- 只能右进右出（GB 50647 第 4.1.2 条对干路的要求；支路上的门也这样，见[门的模拟](../../.agents/notes/implemented/feature/2026-12-17-门的模拟.md)）：门属于一个方向，车只汇入、只驶离这个方向的最右车道。要去对向的车向前开，在下一个能掉头或转弯的地方绕回；从对向来的车绕到同向再进门。
- 门 id 从 1 起，不复用；`Simulation.addDoor` 放门时找不到车道或平面点离车道超过 30 m（`PLACE_TOLERANCE`）抛错。

## 从门出发（`spawnFromDoors`）

- 从门出发的出行排在门内（`Doors.push`），不占路面，没有排队上限。
- 每步在出入口放车（`spawnFromQueues`）之后，每个门最多放一辆车，本步寻路额度用完就停；起始的门每步轮换。
- 放车条件（`hasRoom`）：新车车头在门处，到前车车尾（或停车点）的间距 ≥ `idmMinGap` + min(`doorExitSpeed`, 前车车速) × 车头时距；后车到新车车尾的间距 ≥ `idmMinGap`，且后车按 IDM 对以 `doorExitSpeed` 行驶的新车算出的加速度不低于 −`idmDecel`；相邻车道上刚换出、还压在门附近的车（`LaneChanger.ghostIn`）也挡住放车。门所在车道边上没有前车时，前车取各后继边上最靠后的车（断头路接出的车道边只有 8 m，前车已驶入后继边）。不满足时出行留在门内，不寻路、不取随机数、不占车辆编号。
- 满足后从门所在的有向路段寻路（占一次寻路额度）。终点是出入口、找不到路线时（门所在路段只能右转进断头路，到不了其他出入口），终点换成从这个门能到的出入口之一（`Doors.reachableGateways`，第一次用到时逐个寻路，缓存到换图）再寻路；仍找不到（或终点是门）的出行丢弃，计入 `unroutable`。驶入速度按出入口放车的规则算，再不超过 `doorExitSpeed`（右转出门的速度）。
- 门所在车道禁止这个车型时出行丢弃，计入 `unroutable`。

## 到门结束

- 终点是门的车，路线的最后一个有向路段是门所在的有向路段（`EngineState.goalDs`）；出入口放车、重新寻路、换图后的路线检查都用它代替终点出入口。
- 变道：在最后一个有向路段上，目标车道是门所在车道（`Doors.laneNeed`），强制变道的变道窗口终点是门；不向左自由变道。见[变道](lane-change.md#目标车道)。
- 到达（`Doors.arrive`）：车在门所在的有向路段、路线最后一段（路线作废等重新寻路时不看这一条）上，在门所在车道上（或从所在车道向右换不到门所在车道），车头越过门不超过 15 m（`ARRIVE_WINDOW`）时移除，计完成的出行和出行时间，不计入出入口的进出车数。
- 错过门（在别的车道上开过了门、驶出路段）的车计入 `Doors.missed`（不计走错车道），路线作废，按缺省连接继续走并紧急重新寻路，绕回来再进门。路线走到门所在路段后，`Navigator.next` 在车道边末端给出缺省连接（偏离路线），前车查找和路口减速、让行都按这条去向，不是路线走完；车道边末端有车道尽头（加速车道）时仍返回 -1。门所在路段直接通到断头时没有路可绕，计入走失（`lostVehicles`）；从之后的位置找不到回门的路线时按终点不可达改去出入口（[寻路](routing.md)），这次出行算在那个出入口完成。

## 起终点和查询

- `Simulation.addDoorTrip(from, to, type)`：起点、终点是出入口节点（`{ node }`）或门（`{ door }`），至少一端是门。起点是出入口的出行排进出入口的排队（`TripQueues` 的 `door` 字段记终点门），起点是门的排在门内。
- `Simulation.doorOp`：放门、拆门、同步地块的门（`sync`，见[地块的门](parcels-doors.md#接进模拟)）、增加出行、读数的统一入口，Worker 消息 `doors` 和游戏接口的 `addDoor`、`removeDoor`、`addDoorTrips`、`doors` 都走它（见下面"游戏接口"）。
- `Simulation.doors()` 给每个门的读数（`DoorReading`）：所在路段和方向、是否找到位置、车道边和弧长、门内排队数、累计驶出和到达的车数。门的计数不进 `stats()`，没有门时模拟结果与没有这个模块时逐位相同。
- 车辆的 `originDoor`、`destDoor`（`VehicleStore`）：起点、终点门 id，不是门为 -1；`vehicleInfo`、路段用车（`roadUse`）按它分组，终点是门时 `destNode` 为 -1。

## 游戏接口

`src/api/actions/doors.ts`：在模拟里放门、加以门为起终点的出行，给测试和出行生成用。门是模拟状态，不是路网数据：不进撤销栈，预览只校验参数、返回当前的门；要模拟后端（`SimBackend.doors`，浏览器经 Worker 消息 `doors`，先把未发出的路网修改发给 Worker）。

| 操作 | 参数 | 结果 |
| --- | --- | --- |
| `addDoor` | `segment`、`direction`（`forward` 从 start 到 end，`backward`）、`distance`（离 start 节点的中心线弧长，米） | `id` 新门 id |
| `removeDoor` | `door` | 门内排队丢弃，开往它的车改去随机出入口 |
| `addDoorTrips` | `from`、`to`（各给 `node` 出入口节点或 `door` 门 id 之一，至少一端是门）、`count`（默认 1）、`vehicleType`（0 到 3，默认 0 小客车） | 门内或出入口排队增加；出入口排队放不下时整批报错 |

结果都是 `{ kind: 'door', action, applied, id, doors }`，`doors` 是操作后全部门的读数；查询 `doors` 只返回 `{ time, doors }`。每个门：`id`、`key`（地块的车行门是"标记点 id:vehicle"，用 `addDoor` 放的为 null）、`segment`、`direction`、`placed`（在当前路网上找到了位置）、`queued`、`departed`、`arrived`。

## 拆门和换图

- `Simulation.removeDoor(id)`：门内排队的出行丢弃（`editDroppedTrips`），正开往它的车改去随机的出入口。出入口排队里去它的出行在出发时找不到路线，丢弃并计入 `unroutable`（终点是门的出行找不到路线时都这样，不换终点）。
- 换图（[换图](graph-change.md)）时门按记录的平面点在原路段上重新找位置；路段被切分、合并时在接替的路段里找，记录的路段和方向随之更新。找不到（路段被删、方向反了）时门留着、排队留着，不放车、不能到达（`placed` 为 false），路网恢复后重新找到。门内排队的出行终点出入口没有对应时丢弃。
- 正开往门的车：门找到了位置，路线照常检查和重新寻路；找不到时改去随机的出入口。

## 限制

- 用 `addDoor` 放的门只在车道图上，不画在画面上；地块的门由[地块的门](parcels-doors.md)画出和拖动。
- 错过门的车绕不回来时走失或改去出入口，不计入门的到达数。
- 门内排队没有长度上限；排在最前面的出行等待超过 600 模拟秒放弃（`Doors.gaveUp`，等待起点 `DoorRecord.since`），机动车总数（`VehicleStore.motorCount`，不含自行车）到 `vehicleLimit` 时不放车，见[地块出行生成](parcel-trips.md#总量上限和放弃)。
