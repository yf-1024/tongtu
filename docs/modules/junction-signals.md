# 模块页：sim/engine 信号控制

本页是 [sim-engine](sim-engine.md) 的子页，写信号灯怎样进入模拟：控制器与灯色、信号路口的放行规则、感应控制、在路口里等待（许可左转、左转待转区、直行待行区）和绿波。代码在 `src/sim/engine/signals/` 和 `src/sim/engine/junction/` 的 `signalRules.ts`、`holds.ts`。这些规则加在 [junction-yield](junction-yield.md) 的放行条件上；参数取值见 [generated/catalog.md](../generated/catalog.md)。

信号方案、相位、流向、自动配时、待转区的几何由 core 给出（`src/core/geometry/junctionControl.ts`、`src/core/geometry/signalState.ts`），车道图把它们编译成按连接边、按信号路口的数组（`edgeSignal`、`edgeMovement`、`edgeWaitStop` 等，见 [sim-graph](sim-graph.md)）。

## 控制器与灯色

`signals/controller.ts` 的 `SignalController`，每步在路口判定之前推进：

- **启用哪些路口**：模拟配置 `autoSignals` 为真时启用车道图里全部信号路口；为假时只启用玩家设的（`signalAuto` 为假），自动装的按无信号路口处理。浏览器参数 `?signals=off` 对应 `autoSignals: false`。
- **定时控制**：由 `fixedTimeState` 按 (t − 相位差) mod 周期给出当前相位和阶段（绿、黄、全红）。
- **灯色**：阶段变化时用 `movementLight` 重算这个路口每个流向的灯色，与渲染层用同一对函数。不受灯控的右转为 `LIGHT_NONE`。方案里没有掉头流向时，掉头跟随同一进口道的直行和左转：有一个绿就是绿，都不绿时有一个黄就是黄，否则红；进口只有右转时掉头不受灯控。
- **感应控制**（`plan.actuated`）的状态由 `signals/actuated.ts` 推进，见下文。
- 换图时 `inherit` 按节点 id 继承感应控制的状态；定时控制只取决于时间，不用继承。

## 信号路口的放行规则

`junction/signalRules.ts` 和 `junction/control.ts`：

- **红灯、黄灯不获准**：连接边是红灯或黄灯（`SignalController.held`）时，还没获准的车在停止线前等待（`J_WAIT_CONTROL`）。黄灯时已获准、按舒适减速度停不下的车算已承诺、继续通过，停得下的收回放行。
- **红黄灯时只有已获准的车能承诺**：没获准的车即使按 `junctionCommitDecel` 停不下也不算已承诺，急刹也要停住。
- **绿灯时同时放行的冲突**按信号路口的优先方（`conflictSignalWinner`，`conflictControl` 把它写进生效的 `winner`）：掉头让所有方向；不受灯控的让受灯控的；再按直行 > 左转 > 右转，不看道路等级。不按先到先走；不同进口之间的合流不交替，同一进口道的合流（车道减少）照常交替。
- 对方是红灯或黄灯时，它还没承诺的车不计入时间窗口。
- 出口没有空位时不进入（不堵路口）照常生效。
- **等红灯不计入 `junctionWait`**，启用的信号路口停止线前不做防死锁兜底；路口里的兜底照常。
- 关掉信号（`autoSignals: false` 且没有玩家设的灯）时以上分支都不生效，路口规则与没有信号时逐位相同。

**不变量**：承诺通过时不是红灯的车带 `FLAG_SIGNAL_CLEARED`，红灯时驶入连接边而没有这个标志的计入 `redLightEntries`，应为 0。

## 寻路里的路口等待

`SignalController.routeDelays` 给每条连接边一个等待（秒），A* 加到对应的转向上：启用的信号路口里受灯控的连接边加平均红灯等待 (C − g)² / (2C)，C 是周期，g 是这个流向一个周期里亮绿灯的总时长（掉头按它跟随的灯）；不受灯控的为 0；停车让行的进口加 `stopSignRouteDelay`。

## 感应控制

`signals/actuated.ts` 的 `ActuatedJunction`：

- **请求按流向算**：进口车道上停止线前 `DETECT_RANGE` 米内的车，按它路线上的下一条连接边记到所属流向。只看紧接停止线的那条进口车道边，上游车道上的车不算。已驶入待转区、直行待行区（`FLAG_ZONE`）的车也算它的流向的请求。不受灯控的右转呼叫同一进口其他流向亮绿灯的相位（只呼叫，不延长绿灯）。有人在等的横道呼叫放行它的相位（[行人过街](pedestrians.md#起步)）；停止线前下一步沿横道掉头的自行车同样呼叫，起步窗口已过且相位会一直亮绿灯时重开窗口（[横道掉头](bikes-ride.md)）。
- **绿灯**：至少最短绿灯；之后这个相位的流向里有行驶中（车速 ≥ `waitSpeed`）的车 `EXTEND_TIME` 秒内会到达停止线就延长，最长到方案的 `green`。方案没有最短绿灯时取 `SIGNAL_GREEN_MIN`，不超过 `green`。
- **切换只看当前相位不放行的流向的请求**：有这样的请求时经黄灯、全红切到下一个能放行它的相位，没有请求的相位跳过；全红结束时找不到就找任何有请求的相位，都没有回到第一个相位。别的相位没有这样的请求时继续亮绿灯（超过最长绿灯也不切）；任何请求都没有、又不在第一个相位时回到第一个相位。
- **没有流向的相位**（行人专用相位）没有车辆请求，按一直有请求处理（`walkOnly`），每个周期都放行，否则永远被跳过；它没有来车延长，按最短绿灯结束。其他相位只因有人在等的横道和等沿横道掉头的自行车被呼叫。
- 感应控制不用相位差。阶段时长比较留 1e-6 s 容差。

## 路口里等待

`junction/holds.ts` 的 `Holds`：车获准驶过停止线，停在连接边上的等待点前（`FLAG_HOLD`；待转区、待行区再加 `FLAG_ZONE`），车头停在等待点前 0.5 m。车道图里没有等待点时 `Holds.any` 为假，这些分支都不走。

**许可左转**：左转与同一相位亮绿灯、优先于它的对向直行有交叉冲突时，等待点在第一个这样的冲突点加宽范围之前，机动车再留 `junctionGuardBuffer` 加 `HOLD_EXTRA`（0.3 m，停下的车最多越过停车点约 0.13 m），自行车再留 `junctionGuardBuffer` 加 s0。离停止线不到 2 m 时不设。机动车留得少是为了车尾尽量让出本进口横道，又不进入避让判定"已在冲突区里"的范围（车头离加宽起点不到 `junctionGuardBuffer`）；路口避让对这条连接上等待点之后的冲突按同一位置停车（`guardHoldStop`），不会把等待的车往回推。

- 车长放不下、停好后车尾压在本进口横道上的机动车，只在这条横道行人红灯时驶向等待点（`tailClear`）；行人绿灯时在停止线前等。本进口横道的行人一般与横向车流同一相位，本车绿灯时是红灯，等待的车在自己的灯结束时清尾。

- 绿灯时停止线前的车因冲突不能走、出口有空位、到等待点之前的冲突点空着时，获准驶向等待点。每条左转连接最多 `permissiveHoldMax`（2）辆机动车、1 辆自行车在等；同一进口车道接出的另一条连接边上有车在等、车尾还没到两条路径分开的位置时，后车在停止线前等（`laneBlocked`）。
- 等待的车每步先于停止线前的车判定（`decideHolders`）：自己的灯是绿灯时，从当前位置起冲突点的时间窗口空着就放行（机动车余量取 `permissiveHoldMargin`，离开时间按正常加速度估）；不是绿灯（黄灯、全红或已到别的相位）时直接放行，按已承诺的车驶离（清尾），由路口里的避让按实际位置让行。
- 别的车判断冲突时（`holdsShort`）：等待的车绿灯时不算会越过等待点；黄灯、全红时算已承诺。等待点之前的冲突点照常算已承诺。

**左转待转区**（左转连接边有 `edgeWaitStop`）：左转红灯、同一进口道直行绿灯时，左转车可以驶入待转区，停在 waitStop 前。能停几辆：已有的和已获准的车从等待点往回按各自的车长 + s0 依次排开（`zoneUsed`），新来的车车头停车位置不在待行区起点 `edgeZoneStart`（人行横道远边加 0.5 m）之前就驶入，与车长无关（`zoneFits`）；车尾可以压在人行横道上，或者还在停止线后，大型车同样驶入。车头停不进待行区的车在停止线前等。已获准驶向待行区的车每步重新判定时不再查放不放得下（`tryZone` 的 `granted`），否则 `zoneUsed` 里排在它后面的长车会把它挤掉。左转绿灯亮起后清掉 `FLAG_ZONE`，按许可左转的方式放行。打开它的流向黄灯、全红时不再驶入。驶入待转区不算闯红灯；左转红灯时车头越过 waitStop 计入 `Holds.zoneOverruns`，应为 0。

**直行待行区**（直行连接边有 `edgeWaitStop`）：与待转区同一套机制，打开它的流向（`zoneOpener`）是直行第一次亮绿灯的前一个相位里别的进口道的左转：那个左转绿灯、本直行红灯时直行车驶入，直行绿灯后按正常放行条件走。

**自行车二次过街的待行区**（自行车连接边有 `edgeFirstMovement`）：同一套机制，打开它的流向是本进口的直行（`edgeFirstMovement`），驶出跟横向进口的直行（`edgeMovement`）；停止线前的车在自己的灯绿灯时也不能直接驶入，只能经待行区（`signalRules.ts`）。不按许可左转在路口里等空档。见 [bikes](bikes.md#路口规则)。

换车道、改走别的连接、换图时清掉等待。在等待点前等空档的车不参与路口里的防死锁兜底。

## 绿波

绿波只改各路口的相位差（core 的 `planGreenWave`），模拟按定时控制运行，不另做处理。`corridor` 场景沿主干路单向的车流，绿波后每辆车经过 5 个路口的平均停车次数（车速从高于 15 km/h 降到 1 m/s 以下算一次）至少比所有相位差为 0 时减少一半（`signals/greenWave.test.ts`）。

## 快照

快照在车辆记录之后给每个启用的信号路口写节点 id、相位、阶段、绿灯以来的秒数，格式见 [sim-engine](sim-engine.md)"快照"。

## 测试

`signals/` 下：`controller`（与 `fixedTimeState`、`movementLight` 逐步一致）、`crossing`（十字路口两相位、四相位：红灯驶入、冲突点、车身相交为 0，四相位左转只在左转相位驶入，不受灯控的右转，黄灯急刹，许可左转，许可左转等待时相邻进口清尾的左转车不擦到它，许可左转通过率，掉头）、`mainMinor`（信号灯与先到先走对比，减速让行、停车让行）、`actuated`、`waitingZone`、`straightWaitingZone`、`greenWave`、`routeDelay`、`snapshot`。共用工具在 `signals/testing.ts`。

## 决策记录

[信号灯和让行标志的模拟](../../.agents/notes/implemented/architecture/2026-10-30-信号灯和让行标志的模拟.md)、[许可左转、待转区与感应控制的模拟](../../.agents/notes/implemented/architecture/2026-10-30-许可左转待转区与感应控制的模拟.md)、[让行线、待转区、导向线与绿波](../../.agents/notes/implemented/architecture/2026-10-30-让行线待转区导向线与绿波.md)、[直行待行区](../../.agents/notes/implemented/feature/2026-10-30-直行待行区.md)、[路口控制的数据与默认配时](../../.agents/notes/implemented/architecture/2026-10-29-路口控制的数据与默认配时.md)。

**已知现象**：示例城市 (−200, 200) 东进口的许可左转队列增长（M5.7-P18 之前测得每绿灯 1～2 辆）；感应不为许可左转加绿（M5.7-P4）。
