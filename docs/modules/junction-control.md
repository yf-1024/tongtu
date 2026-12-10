# 模块页：core/geometry 路口的车道连接与控制

[geometry 主页](geometry.md)的子页。本页写路口里的车道连接、流向、默认控制方式和配时规则；路口里的标线见[路口标线](junction-markings.md)。中国右侧通行，左右都按面向行驶方向看。

## 车道连接

`laneRules.ts` 的 `junctionLaneRules` 按顺序一次算出路口的连接（主连接加额外落点）、流向和控制方式（只按主连接）、生效的待行区和 `waitStop`（`placeWaitingZones`，见[路口标线](junction-markings.md)），其他模块只读 `JunctionGeometry`。主连接是默认规则或玩家 `laneLinks` 生成的完整连接。连接生成在 `src/core/geometry/laneConnections.ts` 的 `buildLaneConnections`。只有普通路口（`kind` 为 `junction`、≥ 3 条臂）按转向生成连接；延续节点、变宽点、分合流节点、分幅点都是零长度直连（驶入的第 k 条接驶出的第 min(k, m − 1) 条），见[匝道与变宽](ramp-geometry.md)。掉头开口（2 条臂的 `junction`）每条机动车道一条直通连接，加 `from` 里每条臂一条掉头连接，没有控制方式，掉头让对向直行（`RULE_UTURN`），见 [junction-settings](junction-settings.md#掉头开口)。

### 默认规则

- **用途匹配**：机动车道（含公交道）只连机动车道，非机动车道只连非机动车道。两组各自按下面的规则分配。
- **转向分类**（`turnBetween`）：以驶入方向为基准，到驶出方向的有符号夹角大于 `TURN_THRESHOLD`（30°，逆时针为正）是左转，小于 −30° 是右转，其余直行；同一条臂驶入又驶出是掉头。
- **每条进口车道负责哪些转向**（`assignTurns`，进口车道从左到右排）：
  - 只有 1 条：去往所有出口。
  - 左、直、右都有：最左一条左转，最右一条右转，中间的直行；车道数 ≤ 3 时最右一条兼直行，= 2 时最左一条也兼直行。
  - 没有左转出口：全部直行，最右一条兼右转；没有右转出口：全部直行，最左一条兼左转。
  - 没有直行出口：左半部分左转、右半部分右转，奇数时左转多一条。
- **去向车道**：左转从出口最左一条起依次进入，右转从出口最右一条起依次进入；直行按顺序对齐，尽量保持与进口车道相同的横向位置，出口车道不够时多出的并入最右一条。
- **主辅路的幅**（`mainSideArm`、`laneSide`）：组合横断面里等级最高、离中线最近的幅是主幅，其余全部机动车道同向的幅是辅幅；车道按中线落在哪一幅的红线范围里归类。平交按幅分配（`defaultPairs`、`mainSideExits`、`crossStraightPairs`），转向和落点见[主辅路平交的车道连接](../../.agents/notes/implemented/feature/2026-12-09-主辅路平交的车道连接.md)；辅路接入口和两条臂的节点用旧规则（`sideJoinAllows`，见[辅路接入口](side-join.md)）。没有可走转向的车道退回不按幅限制；非机动车道不按幅限制。
- **左转的额外落点**（`leftAlternates`，只在路口，默认规则和 `laneLinks` 同样适用）：一个进口驶向某个出口的左转只有一条主连接时，这条车道还接默认落点右侧的出口车道（`alternate`）；别的进口右转、生效的直行待行区所在进口直行驶入的除外，左转待转区放不下它时也不加。右转、直行没有。
- **连接路径**（`connectionPath`）：三次贝塞尔，从进口车道终点沿进口切线出发，到出口车道起点沿出口切线进入；控制点长度 = 弦长 × `arcHandleRatio`（夹角趋于 0 时为 1/3，近似圆弧）。两条切线交于前方、控制点长度超过近端到交点的距离时（停止线退后很远的臂），远端先沿切线直行到控制点长度等于这个距离，再接贝塞尔，不向转弯反方向鼓出。

### 掉头

- 默认掉头：普通路口的每条双向臂（同时有驶入和驶出的机动车道）能掉头时生成一条，快速路的臂不生成（组合路段按最左驶入、驶出车道所在幅的等级判断）。路段放得下掉头段的臂在掉头段里掉头（见[掉头段](uturn-zone.md)），不进路口；放不下的臂在路口里掉头（`defaultUturn`），从最左一条驶入机动车道到同一条臂最左一条驶出机动车道。开关是 `constants.ts` 的 `uturnSetting`，全局只有这一个。
- 路口里的掉头路径（`uturn.ts`）的半径、形状和车型限制见[掉头段](uturn-zone.md#路口里的掉头路径)。

### 玩家的覆盖值

节点有 `laneLinks` 时（只在 ≥ 3 条臂的路口生效），机动车道的主连接只按它生成，路径和转向仍由几何算出（同一条臂往回的就是掉头）。`laneLinks` 只存主连接，额外落点按规则加在上面。编辑时检查过掉头放得下；之后路口形状变了放不下时用不检查的路径（`uturnRouteUnchecked`，半径记最小候选 3 m）保留这条连接。非机动车道始终按默认规则。

默认规则下某进口有左转（掉头）、当前连接里一条都没有时，`ApproachBan` 的 `noLeft`（`noUturn`）为真，渲染层据此画禁行标志。

## 流向、相对的臂、流向冲突

实现在 `src/core/geometry/movements.ts`，结果放在 `JunctionGeometry` 的 `movements`、`oppositePairs`、`movementConflicts`；只有普通路口有。

- **流向**（`buildMovements`）：机动车道连接按（驶入路段，驶出路段）归组，记下属于它的连接序号和占用的驶入车道（`fromLanes`）；按两条臂在 `arms` 里的顺序排列。掉头连接归到 `from === to` 的流向。非机动车道不归入流向。
- **相对的臂**（`findOppositePairs`）：方位角之差与 180° 相差不超过 `OPPOSITE_TOLERANCE`（30°）的臂对，按偏差从小到大贪心配对，每条臂最多一对。首尾都在这个节点的路段（环）不参与配对。
- **流向冲突**（`computeMovementConflicts`）：两个流向的任意两条连接路径在平面上相交（含共线重叠），或驶入同一条出口车道，就算冲突。只比较驶入臂不同、都不是掉头的流向；左转的额外落点不参与，配时不因它变。模拟有自己更细的冲突计算（`src/sim/graph/conflicts.ts`），两者用途不同。

## 默认控制方式

实现在 `src/core/geometry/junctionControl.ts`。生效的控制方式 `JunctionGeometry.control`（`effectiveControlBy`）：节点有 `control` 时用它（信号灯没有 `plan` 时补上自动配时），没有时按道路等级自动决定，`auto` 为真。模拟、渲染、界面都只读这里。

- **装不装灯**（`defaultControlKindBy`）：全是快速路、高速公路和匝道且有高速公路或匝道臂的节点（主线与匝道的连接点）不装灯。臂 ≥ 3 条且有快速路臂的路口装信号灯（快速路平交，主路车要停车等灯）。其余数道路等级为次干路、主干路、快速路、高速公路、匝道的臂：≥ 3 条，或正好 2 条且不是相对的臂，装信号灯；否则是无信号路口。
- **默认让行标志**（`defaultApproachSigns`）：自动方式的无信号路口有次干路以上的臂时，每条支路的进口道设停车让行；同等级道路相交时没有标志，先到先走。
- **停止线**（`capControl`）：信号路口和没有标志的无信号路口每个进口道画停止线；无信号路口里有进口道设了让行标志时，设了的画让行线，没设的是优先方向，不画停止线。

要装灯但自动配时生成不出方案（例如每个进口道只有右转）时，按无信号、没有标志处理。

## 配时模板和自动配时

信号相位的术语：相位是同时亮绿灯的一组流向，每个相位依次是绿灯、黄灯 `SIGNAL_YELLOW`（3 s）、全红 `SIGNAL_ALL_RED`（2 s）；周期是所有相位之和；相位差是第一个相位绿灯开始时刻相对全局模拟时钟的偏移（`src/core/network/signals.ts`）。

模板（`signalTemplate`，`templateApplies` 判断适用）：

| 模板 | 适用 | 相位 |
|---|---|---|
| `twoPhase` | 四条臂、两对相对的臂 | 第一对臂的左转和直行；第二对臂的左转和直行。左转与对向直行同一相位，左转让行 |
| `fourPhase` | 四条臂、两对相对的臂 | 第一对直行；第一对左转；第二对直行；第二对左转 |
| `tee` | 三条臂、一对相对的臂 | 主路双向直行；主路有左转的进口的左转和直行；支路的左转和直行 |
| `rotation` | 任何路口 | 每个有驶入流向的进口道一个相位，按臂的顺序 |

- `twoPhase`、`fourPhase` 里进口车道数之和多的那对臂排在前面。
- 模板只放左转、直行，掉头不进相位。不受灯控的右转不放进相位；受灯控的右转（`controlledRight`）挂到同一进口道直行所在的每个相位，没有直行时跟左转，都没有时跟这个进口道任何流向所在的相位，仍没有时单独一个相位。
- 去掉空相位后不到 2 个相位时模板返回 `null`。

自动配时（`defaultSignalPlan`）：

- 四条臂、两对相对的臂时，有左转流向的进口里车道数最多的 ≤ 3 条用 `twoPhase`，否则 `fourPhase`（进口道展宽新增的车道不计入，见[进口道展宽](approach-widening.md#规划和联动)）；没有左转流向的进口不算，主辅路臂的辅幅车道也不算（`ControlBasis.sideLanes`）。三条臂、一对相对的臂用 `tee`；其余用 `rotation`。选中的模板生成不出方案时退回 `rotation`。
- 每个相位绿灯 = clamp(10 + 4 × L, 15, 40) 秒（`autoGreen`），L 是这个相位里单个流向占用的进口车道数的最大值，再按行人最短绿灯加长。
- 感应控制：上面的绿灯是最长绿灯，最短绿灯 10 s（不超过最长），再按行人加长；相位差 0；右转不受灯控。
- `fourPhase` 时放得下左转待转区（`waitingZoneStops` 不为空）的进口道都设待转区；其余模板没有待转区；自动方案不开直行待行区。

## 行人信号

实现在 `src/core/geometry/pedestrianSignal.ts`，配时、编辑器、模拟、渲染层共用；规格见[路口设计](../design/junctions.md#行人信号)。

- `crosswalkReleased`：相位是否放行一条横道；有来自这条臂的驶入、驶出到这条臂的直行、或驶出到这条臂的保护左转（同相位没有别的进口道的直行）时不放行；`pedestrianLight`：由 `SignalState` 给出行人灯色。
- `pedestrianGreenNeed`：行人最短绿灯 = `PED_START_TIME`（5 s）+ 横道长度 ÷ `PED_WALK_SPEED`（有画线方框的横道取相邻两个方框中点之间最长的一段，即 `walkLength`）；模拟的起步窗口（`SignalController.walkOpen`）、编辑器的不足提示都从它或 `runWalkTime` 取值。
- `raiseForPedestrians`：按连续放行段（`pedestrianRuns`）把绿灯加长到行人最短绿灯；定时加在绿灯上（`pedestrianGreens`），感应加在最短绿灯上（`pedestrianMinGreens`）。只算 `timedCrosswalks`（行人开关 `pedestrianSetting` 打开、过街流量 > 0），开关要在创建 `GeometryCache` 前设好。
- `pedestrianTiming`：编辑器行人灯行和 `measure.mjs --what plans` 用。`signalPlanProblems` 不检查行人绿灯；`reconcilePlan` 保留原来就没有流向的相位。

## 配时方案检查

实现在 `src/core/geometry/signalPlanCheck.ts`。修改操作用 `signalPlanProblems` 拒绝不合法的方案，界面用同一组函数置灰和说明原因（原因文字里进口道叫"东进口"这类名字，见 `directions.ts` 的 `approachShortName`）。

- 相位里的流向在路口里存在；不受灯控的右转不能放进相位。
- 每个存在的受灯控流向至少在一个相位里亮绿灯（不受灯控的右转、掉头除外）。
- 同一相位里有冲突的两个流向必须来自相对的臂（`conflictReason`：由让行解决，左转让对向直行，右转让对向左转），其余冲突不允许。
- 左转待转区（`waitingZoneProblem`）：进口道有且只有一个左转流向；它第一次亮绿灯的相位，前一个相位（循环意义上）里同一进口道的直行亮绿灯、左转不亮。
- 直行待行区（`straightWaitingZoneProblem`）：进口道有直行流向；直行第一次亮绿灯的相位，前一个相位里这个进口道没有流向亮绿灯、有别的进口道的左转亮绿灯、没有任何直行亮绿灯。
- 受灯控右转（`controlledRightProblem`）：进口道有右转流向。

车道连接变了以后，`reconcilePlan` 整理已存方案（去掉不存在的流向和空相位、不再满足条件的待行区和受灯控右转，新出现的受灯控流向放进同一进口道直行所在的相位）；整理后不到 2 个相位或仍不合法时恢复自动配时。

## 灯态

实现在 `src/core/geometry/signalState.ts`，模拟的定时控制和渲染的灯色共用；感应控制的状态由模拟给出，灯色仍用 `movementLight`。

- `fixedTimeState`：(t − 相位差) 对周期取模为 0 时第一个相位的绿灯开始。
- `movementLight`：不受灯控的右转、不在任何相位里的流向是 `none`（不显示灯，让行通过）。方案里没有掉头时，掉头跟随同一进口道的直行和左转：其中有一个绿灯就是绿灯，否则有一个黄灯就是黄灯，否则红灯；直行和左转都不在任何相位里时掉头不受灯控。
- `straightZoneBoardLit`：直行待行区的可变信息牌在这个进口直行第一次亮绿灯的相位的前一个相位的绿灯阶段亮。
