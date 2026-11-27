# 斑马线车人轮流放行

属于[行人过街](pedestrians.md)。只在步行倍数大于 0 时对斑马线生效（步行倍数为 0 和信号路口不变）。行人连续到达时横道上总有人，车等不到空档；车只须让正在通过的人（《道路交通安全法》第四十七条），所以静止且被行人挡住的车静止累计满 `VEHICLE_WAIT_LIMIT`（30 s）后可以让新到的人暂停起步。取舍和实测见[斑马线车人轮流放行](../../.agents/notes/implemented/feature/2026-11-24-斑马线车人轮流放行.md)。

- 报告：静止（慢于 `waitSpeed`）的车因行人停在停止线前（`JunctionControl`）或路口里的横道前（`crosswalkStopGap`）时调 `Pedestrians.noteVehicleWait`；按车辆编号记起算时刻，报告断开超过 1.5 s 的车不算。
- 开始：任一辆车等满 30 s，这辆车还要经过的所有斑马线（进口、出口横道）一起进入放车阶段（`CrosswalkPeople.giveWay`）：在等的和新到的人不起步（`startOpen` 为假，车辆让行也不再算他们），已在横道上的人走完。
- 结束：放车阶段里仍有静止的车被人挡住时刷新 `releaseFrom`；组内没有车被挡住满 `RELEASE_LIMIT`（15 s），或停止线前 15 m 内没有车满 1.5 s，回到行人阶段，在等的人按起步额度起步。
- 下一次放车至少再等 30 s；`Pedestrians.giveWays` 累计进入放车阶段的横道次数。


## 参数

`VEHICLE_WAIT_LIMIT`（30 s）、`RELEASE_LIMIT`（15 s）在 `src/sim/engine/pedestrians/pedestrians.ts`。

## 统计与测试

`scripts/measure.mjs --fields standing` 输出车辆静止和停止线前等行人的连续时长（`standing*`、`pedWait*`）、`crosswalkGiveWays`。测试在 `src/sim/engine/pedestrians/pedestrians.test.ts`（连续行人下的放车、步行倍数为 0）。

## 短进口道
进口道很短（两个路口相邻）时，车一进入范围就按 `junctionCommitDecel` 判成停不下、不经判定直接承诺。此时横道上有人而按 `PEDESTRIAN_STOP_DECEL`（6 m/s²）仍停得下，就不承诺，走停止线前的判定（`JunctionControl.register`）。

## 兜底分类
兜底分类：`deadlockBreaksPedestrians`（要过的横道有人）、`deadlockBreaksBikes`（其余里有自行车）、`deadlockBreaksVehicles`（其余），和即总数。另按路口类型拆分：`deadlockBreaksAtSignal`（启用的信号路口）、`deadlockBreaksNoSignal`（无信号路口），两项和也等于总数。
