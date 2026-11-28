# 模块页：sim/engine 路口通行（无信号路口与让行标志）

本页是 [sim-engine](sim-engine.md) 的子页，写 `src/sim/engine/junction/` 里不依赖信号灯的通行规则：登记与承诺、放行条件、先到先走、车身宽度、依次交替通行、让行标志、兜底。信号灯在这套规则上加的约束见 [junction-signals](junction-signals.md)。参数都在 `src/sim/engine/config.ts`，取值见 [generated/catalog.md](../generated/catalog.md)，本页只写名字。

冲突（交叉、合流）、冲突点弧长和优先方（`conflictWinner`、`conflictRule`）由车道图编译给出，见 [sim-graph](sim-graph.md)。

## 登记与承诺

`junction/control.ts` 的 `JunctionControl.register` 每步重建登记表（`claims.ts` 的 `ConnectionClaims`）：

- 车头离停止线 d 不超过 `max(制动距离 + junctionRequestMargin, 车速 × junctionLookahead)` 时登记为将要到达（`J_APPROACH`）；d 不超过"制动距离 + `junctionRequestMargin`"时申请进入，参与判定。制动距离按 `idmDecel` 算。
- 已驶入连接边的车是已承诺（`J_COMMIT`），占用整条路径。还在进口车道上的车按 `junctionCommitDecel` 也停不下时算已承诺；已获准（`J_GO`）的车按舒适减速度 `idmDecel` 停不下就算已承诺。承诺不撤回。
- 车尾还在连接边上的车登记在刚驶出的连接边上，直到车尾离开。

## 放行条件

`JunctionControl.decideAll` 按进口车道从前往后判定：前车在等，后车排队等待（`J_WAIT_QUEUE`）。车道最前面申请进入的车依次检查：

1. **出口有空位**（实施条例第五十三条，`rules.ts` 的 `exitHasRoom`）：出口车道最后一辆车的车尾位置，加上它在本车到达前还会前进的距离（判定未获准的车时，它的前车慢于 `junctionSlowSpeed` 只算到跟上前车），要放得下"已获准、已承诺还没驶上出口车道的车数 + 1"个"车长 + s0"。参与合流冲突的连接再多留半个车头时距；已获准的车不留这段，只看当前车速前进的空位，免得放行来回翻转。否则等待（`J_WAIT_EXIT`）。
2. **冲突点的时间窗口空着**（`rules.ts` 的 `conflictsClear`）：对每个冲突，本车的窗口是 [最早到达 − 余量, 最晚离开 + 余量]，最早按最大加速度加速到期望速度，最晚按 `accel × junctionSlowAccel`。对方车辆的到达、离开窗口与它重叠就不能走（`J_WAIT_CONFLICT`）。余量默认 `junctionTimeMargin`；对方排队或车速低于 `junctionSlowSpeed` 时不减小。
3. 两条都满足时获准（`J_GO`），每步重新判定，直到承诺。

计入对方的车：已承诺的车总是计入（不论优先权）。其余由下面的先后规则决定：

| `junctionRule` | 对方还没承诺的车何时计入 |
|---|---|
| `'firstCome'`（默认） | 对方先到时计入（在停止线前等出口、等前车或等灯的不计；等冲突的只在它只被后到车挡住时计入）；本车先到时只计入对方按舒适减速度停不下的车 |
| `'priority'`（URL 参数 `?junction=priority`） | 对方优先时，已获准或将要到达的车计入；在停止线前等待的不计。本车等待超过 `junctionMarginShrinkStart` 后余量线性减小，到 `junctionMarginShrinkEnd` 时为 `junctionMarginMin`（`timeMargin`） |

## 先到先走

`junction/arrival.ts` 的 `ArrivalTimes`：

- 每辆车登记预计到达停止线的时刻。车被判定过（获准，或作为车道最前面的车在停止线前等冲突、等出口）以后，登记时刻不再变；之前每步按当前位置重估。停在停止线前等久的车因此比后来驶近的车先到。
- 到达冲突点的时刻 = 到达停止线的时刻 + 从停止线到加宽后冲突点起点按连接边期望速度行驶的时间。
- 两车到达同一冲突点相差不到 `junctionTieTime` 时按让行规则定先后，否则先到的先走。两车都停在停止线前时只按到达停止线的先后（相同时按车辆编号），不按让行规则，避免右方来车规则成环。
- 只有优先方由道路等级、转向、右方来车、兜底规则决定的冲突按先后；掉头、让行标志（`RULE_SIGN`）决定的冲突一直按优先方。
- 掉头段里的掉头不在路口里，不登记、不看冲突点，见[掉头段](uturn-zone.md#引擎)。
- 出口空位也按先后：几个进口都在等同一条出口车道的空位时，登记最早的车之外的车要多留一辆车的位置（`exitReserved`）。
- 出口空位的名额（`outClaims`）只数在出口车道起点处占位的车：汇入出口车道中间的掉头连接（`edgeEntryS` > 0）上的车不数。它在排满的出口车道上等不到汇入空档、一直停在连接上，若占着名额，从起点驶入的车每次都因空位不够让路（M5.7-P6）。
- `'priority'` 时不登记，`exitReserved` 为 0。

理由和测量见[无信号路口的让行规则](../../.agents/notes/implemented/feature/2026-10-29-无信号路口的让行规则.md)。

## 车身宽度

交叉冲突点在两条路径上的占用范围前后各加宽（`junction/bodyWidth.ts` 的 `conflictReach`，两条路径、冲突点前后分开存，`reachSide` 取下标）：

- 至少 `(w/2)(1 + |cos θ|) / sin θ`：w 是 `junctionBodyWidth`，θ 是两条路径在冲突点的夹角，由冲突点前后 0.5 m 的路径点算出，sin θ 不小于 `junctionMinSin`。这个公式把两条路径在冲突点附近当直线。
- 再按车身矩形（宽 w、长取小客车车长，量法同 `BodyOverlapCounter`）逐位置检查，与对方冲突点前后 10 m 内的车身相交的连续一段也算进去，不超过 sin θ 取下限时的公式值；两条路径都是直线时不检查。冲突点后（离开）所有路口都检查：车尾已过、车身仍斜着压着对方路径的车不算离开。冲突点前（进入）只在启用的信号路口检查（cross 相邻进口的两条左转：2.04 → 2.84 m）。

车头到本车路径上的加宽起点算到达，车尾离开加宽终点算离开。合流冲突不加宽（冲突点已按路径靠近到 2.5 m 取）。

分流：同一条进口车道接出的几条连接边起点重合。`junction/diverge.ts` 的 `divergeTable` 给每对这样的连接边算出各自路径上最后一个离对方路径不到 `DIVERGE_NEAR` 的位置；前车驶上另一条连接边、车尾还没到这个位置时，路口里的避让把它当前车跟随。

路口里的避让（`junction/guard.ts` 的 `JunctionGuard`）在计算加速度时按实际位置再查一次：交叉冲突对方先到时在冲突点前 `junctionGuardBuffer` 处停车；合流冲突：两车最早到达合流点的时间相差超过 `junctionTimeMargin`、且后到的车还能在冲突区起点前舒适停下时，先到的车当前车（先到的车离出口车道更远时，后到的车停在冲突区起点前）；否则离出口车道更近的车当前车。分流按上一段；另外，同一进口车道分出的另一条连接上、在本车后面且正按分流跟着本车的车，本车不再因交叉冲突让它（`followsMe`），否则前面的掉头车和后面的左转车互相等。结果作为虚拟前车交给 IDM。

## 依次交替通行

依据《道路交通安全法》第四十五条、实施条例第五十三条。`junction/alternate.ts` 的 `AlternateTurns`：

- **合流冲突**：两侧都有车速低于 `junctionSlowSpeed` 的车，或不按道路等级分主次的合流（如车道减少）一侧等待超过 `junctionTurnWait` 时交替：轮到上一辆承诺通过的车不来自的一侧；没有记录时等得久的先。轮到的一侧不让对方还能舒适停下的车。
- **严格按轮次**（`rules.ts` 的 `fullTurn`）：没轮到的一侧也让停止线前等它的车。用于按右侧来车分主次的合流，和没有任何进口装让行标志的路口里按转向分主次的合流（`AlternateTurns.signedJunction`）。
- **交叉冲突不交替**：先到先走时按先后，主干路优先时按优先方加随等待减小的余量。

## 让行标志

有让行标志（减速让行、停车让行）的进口让没有标志的进口的所有冲突车流，不论等级、转向；这在车道图编译时写进 `conflictWinner`，规则为 `RULE_SIGN`。标志来自玩家设定，或自动方式下支路接次干路以上的无信号路口按道路等级默认的停车让行（几何层给出，见[无信号路口的让行规则](../../.agents/notes/implemented/feature/2026-10-29-无信号路口的让行规则.md)"默认让行"）。

- 让行标志决定的冲突不按先后。让行一方的余量随等待减小（`rules.ts` 的 `signMargin`：`junctionSignShrinkStart` 到 `junctionSignShrinkEnd` 之间减到 `junctionSignMarginMin`），两种 `junctionRule` 都生效。
- 优先一方在冲突点上游有车速低于 `junctionSlowSpeed` 的车、让行一方连续等待超过 `junctionSignTurnWait` 时两侧交替（`AlternateTurns` 的 `signTurn`）。等待从车开始等待或同一进口车道上一辆车承诺通过时算起（取晚的），一条进口车道最多每 `junctionSignTurnWait` 秒插一辆。等待超过 `junctionSignMaxWait` 时优先一方不慢也交替。
- **停车让行**：车速低于 `waitSpeed`、车头离停止线不到 `STOP_SIGN_REACH` 时记为停住过（`FLAG_SIGN_STOPPED`，`junction/signalRules.ts` 的 `entryHeld`），之后才能按放行条件申请；没停住时等待（`J_WAIT_CONTROL`）。
- 寻路时停车让行的连接边多算 `stopSignRouteDelay`；有标志的进口之间、没有标志的进口之间按原规则。

## 兜底

- **停止线前**（`junction/deadlock.ts` 的 `DeadlockWatch`）：路口里没车在动、有车因冲突等待超过 `deadlockWait` 时，等待最久的车标 `FLAG_JUNCTION_FORCED`，只避让已承诺的车。等出口空位的车、等灯和停车让行的车不选；启用的信号路口停止线前不兜底。
- **路口里**（`junction/stuck.ts` 的 `StuckRelease`）：连接边上没有车在动、有车连续低速超过 `deadlockWait` 时，停得最久的一辆不再避让还没压到冲突点的车。在等待点前等空档的车（见 [junction-signals](junction-signals.md)"路口里等待"）不参与。等行人的车和等它的车不选（M5-P204）。直接挡住它的车在动（车速不低于 `waitSpeed`）时不选（M5-P244）。等出口的链尾车不选。自行车见 [bikes](bikes.md)。
- **出口排满的环**（`junction/gridlock.ts` 的 `GridlockBreaker`）：每 `gridlockCheckInterval` 秒，从等出口超过 `gridlockWait` 的车沿“在等谁”找环；环上全部静止时移除环里等得最久的机动车。计入 `gridlockRemovals`；没成环的长队不处理。
- 前两项计入 `deadlockBreaks`([分类](pedestrians-give-way.md#兜底分类))

## 统计与不变量

`junction/stats.ts` 的 `JunctionStats`：按进口道路等级累计延误和通过次数；`redLightEntries`、`stopSignSkips` 应为 0。两车车身（车头往后一个车长）不同时覆盖同一交叉冲突点，由 `src/sim/engine/invariants.ts` 检查。`junction/testing.ts` 的 `BodyOverlapCounter` 只给测试用，按车身矩形（车长 × 1.8 m）查路口里的相交。

## 测试

`junction/` 下：`firstCome`（与 `'priority'` 对比）、`yield`（两车同时接近）、`alternate`（合流交替、余量随等待减小）、`bodyWidth`（加宽量、分流跟随）、`stopSign`（停车让行路口的驾驶行为）、`uturnBodyOverlap`（掉头与相邻连接的车身相交）、`stuckPedestrians`。

## 决策记录

[无信号路口的让行规则](../../.agents/notes/implemented/feature/2026-10-29-无信号路口的让行规则.md)、[交叉冲突的占用范围按车身矩形加宽](../../.agents/notes/implemented/bug-fix/2026-11-12-冲突区按车身矩形加宽.md)、[信号灯和让行标志的模拟](../../.agents/notes/implemented/architecture/2026-10-30-信号灯和让行标志的模拟.md)、[车道连接覆盖与掉头](../../.agents/notes/implemented/architecture/2026-10-29-车道连接覆盖与掉头.md)。
