# core/network：变速车道的玩家设定

[ramp-data](ramp-data.md) 的子页：变速车道的形式、长度、贯通、主线车道数增减都由玩家定，自动取值只是默认值（设计见[修路由玩家控制，游戏只检查](../../.agents/notes/proposed/feature/2026-12-01-修路由玩家控制游戏只检查.md)）。

- **设定**（`RampRequest.lane`，`RampLaneSetting`：`form`、`length`、`through`、`laneChange`，缺省的项自动取值）：形式缺省为单车道出口直接式、其余平行式，长度按表和纵坡；`through: false` 不贯通，`true` 距离超过 `throughAuxLength` 也贯通；`laneChange: false` 取消主线车道数增减。不自动缩短：放不下（`siteStage` 的 `roomOnMain`）拒绝，写明还差多少、往哪挪或改短；短于规范长度照建并给建议；形式、长度的绝对下限是直接式 `AUX_TAPER_MIN`、平行式再加 `AUX_FULL_MIN`。只有拆除后恢复已有的变速车道（`existing` 非空）缩短到放下。
- **改已有的变速车道**（`rampLane.ts`）：`rampLaneOf` 从附加车道数据读出形式、长度、贯通、车道数增减，没有另存；`planEditRampLane` 去掉这条变速车道（贯通时整条辅助车道）的附加车道，再按"现状 + 修改"重放，`null` 表示这一项恢复自动；贯通断开后另一端按不贯通恢复；`customRampLane` 给出与自动结果不同的项，重画匝道（`rampRedraw.ts`）沿用它们。
- **界面接入**：不做面板。编辑模式里变速车道的自由端（出口在上游端、入口在下游端）沿主线拖，拖动结果调 `planEditRampLane(network, 节点, { length })`，拖到对面入口、出口的变速车道上调 `{ through: true }`，拖增减车道的端点调 `{ laneChange }`；`rampLaneOf` 给把手初始长度。把手在 `RoadEditor` 的 `handleList`（`lane` 种类）：`rampLaneEnd` 给把手位置（贯通时在另一端分合流点向本端 14 m 处，避开节点把手），`planDragRampLane(network, 节点, 指针地面位置)` 把指针投影到主线链得长度（取整米，最短 10 m），到达沿拖动方向最近的另一类分合流点改调 `{ through: true }`，贯通的车道没拖到那里则 `{ through: false, length }`；增减车道的端点是变宽点，用节点把手滑动。
