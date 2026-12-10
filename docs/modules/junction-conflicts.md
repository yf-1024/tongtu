# sim/graph：冲突点与优先方

车道图里同一路口内两条连接边之间的冲突点怎么取、冲突时谁优先。模块的对外契约和其他语义见 [sim/graph 主页](sim-graph.md)；引擎怎么用这些数据放行车辆见 [sim/engine](sim-engine.md)。

## 冲突点

检测在 `src/sim/graph/conflicts.ts` 的 `findJunctionConflicts`，由 `src/sim/graph/nodePart.ts` 的 `buildNodePart` 按路口调用。只比较同一路口的连接边，路口外、两个路口之间都没有冲突。每个冲突记两条边（`conflictA < conflictB`）、冲突点在各自路径上的弧长、类型（`CONFLICT_*`）、优先方和决定优先方的规则（`RULE_*`）。

两条连接边按进口车道、出口车道分三种情况：

- **出口车道相同：合流冲突**（`CONFLICT_MERGE`）。两条路径终点重合，冲突点不取终点，而是在每条边上分别取第一次离对方路径不超过 `MERGE_CONFLICT_DISTANCE`（2.5 m）的位置。
- **进口车道相同：分流**，一般不算冲突。其中一条是掉头时，掉头路径离开另一条路径超过 `SPLIT_DISTANCE`（0.1 m）之后的第一个交点算交叉冲突（先向右摆再左转的掉头会横穿同一车道驶出的路径）。
- **进口、出口车道都不同：交叉冲突**（`CONFLICT_CROSSING`），冲突点取两条路径（平面）的第一个交点，按编号较小那条边上的弧长取最小。平行或共线重叠的线段不算相交。
- **进口、出口车道都不同、不相交但靠近**：靠近到 `NEAR_PASS_DISTANCE`（2.5 m）以内时也记一个交叉冲突，冲突点取各自路径第一次靠近到这个距离的位置。两条路径是否相交只取决于细微形状，几乎相切的两条路径可能不相交却相距不到 1 m。

掉头有额外的冲突：

- **掉头与横穿路径相交两次**：进口车道不同、一方是掉头时，沿掉头路径相隔 `SECOND_CROSSING_GAP`（1 m）以上的第二个交点也记一个交叉冲突，同一对连接边可能有两个冲突。没有掉头的一对路径每个交点都记（相隔 `SECOND_CROSSING_GAP` 以上）：中间分隔带很宽的路口（主路单独下穿、上跨后的辅路路口）里，对向两个左转先沿进口方向直行、再转弯横穿对方的直行段，相交两次。

冲突点的弧长由逐段精确求解得出（`src/sim/graph/pathMath.ts` 的 `firstCrossing`、`firstApproach`），不依赖采样间距。

## 优先方（无信号路口）

`conflictWinner` 和 `conflictRule`。按下面的顺序，前一条分出胜负就不再往下看：

1. **让行标志**（`RULE_SIGN`，`nodePart.ts` 的 `withSigns`）：一方的进口有让行标志（`edgeSign` 不是 `SIGN_NONE`）、另一方没有时，有标志的一方让行，不论道路等级、转向，也先于掉头规则。两方都有或都没有标志时按下面的规则。只有无信号路口有标志。
2. **掉头让所有方向**（`RULE_UTURN`）：一方掉头时掉头一方让行；两条都是掉头时按下面的规则。
3. **道路等级**（`RULE_ROAD_CLASS`）：`ROAD_CLASS_RANK` 大的优先，高速公路 > 快速路 > 主干路 > 次干路 > 支路 > 匝道。连接边的等级取进口车道所在路段的等级；主干路上左转的车相对支路直行的车仍然优先。
4. **转向**（`RULE_TURN`，`priority.ts` 的 `TURN_RANK`）：直行 > 左转 > 右转。
5. **右方来车**（`RULE_RIGHT_SIDE`，`rightSide`）：用两条进口臂离开节点的方位角判定，从 a 的臂逆时针转 (0°, 180°) 到达的臂在驶入 a 的司机右手边。方位角之差在 180° ± `OPPOSITE_TOLERANCE`（10°）以内视为正对面，分不出右方；同一条臂的两条车道，靠右的车道算右方。
6. **对向左转**（`RULE_LEFT_ARC`，`priority.ts` 的 `leftArcWinner`）：正对面两个进口的左转路径相交（例如主辅路平交里横路左转进辅幅的大弧线和对向左转进主幅的弧线）时，路径长的让路径短的；长度差小于 1 m 时分不出。
7. **兜底**（`RULE_FALLBACK`）：前面都分不出时（正对面两个进口的车流相交，例如 Y 形路口里从贯通道路两端驶入的车流），边编号小的优先。只保证结果确定，没有对应的交规。

## 优先方（信号路口）

`conflictSignalWinner`：两条连接边在信号路口里同时放行时谁优先，由 `priority.ts` 的 `decideSignalPriority` 算出。顺序：

1. 掉头让所有方向。
2. 不受灯控的连接边（`controlPart.ts` 的 `edgeFree`：几何层 `movementLight` 为 `'none'`，即不受灯控的右转、没有可跟随灯色的掉头）让受灯控的。没有可跟随灯色的自行车连接边（例如机动车禁止左转）也让受灯控的机动车流：路口避让（`junction/guard.ts`）里机动车不等已经停住、还没压到冲突点的这类自行车（停住的在让本车），否则两车在宽路口里交错两次时会各停在另一个冲突点上互相等成环；行驶中的这类自行车仍照常避让。
3. 转向：直行 > 左转 > 右转。不看道路等级。
4. 右方来车，再对向左转（`RULE_LEFT_ARC`），再兜底，与无信号路口相同。

不在信号路口的冲突，`conflictSignalWinner` 等于 `conflictWinner`。

## 测试入口

- `src/sim/graph/conflicts.test.ts`：冲突点的位置、掉头的两个交点和靠近判断。
- `src/sim/graph/priority.test.ts`：各条规则和 `conflictRule`（用 `src/sim/graph/testing.ts` 的 `withoutDefaultSigns` 去掉默认让行标志）。
- `src/sim/graph/control.test.ts`：让行标志改写优先方、信号路口的优先方。
