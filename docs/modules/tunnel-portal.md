# 隧道洞口规范（CJJ 221）

[network](network.md) 的子页。洞口 = 敞开段与暗埋段的分界（`tunnel.ts` 的 `TunnelPiece` 的 `startPortal`、`endPortal`）；接地点 = 路面回到离地 −0.5 m 处。

## 规划提示（只警告）

`portalRules.ts` 的 `portalWarnings(view, run)`，由 `checkPlannedChange`（`planBase.ts`）对 `checkTunnels` 给出的每条隧道（`tunnelRules.ts` 的 `tunnelRun`）调用。沿线用路段两端节点高程线性插值（不含竖曲线）；长度只与行程距离比较，误差可以忽略。新路段接在分合流节点上（匝道）时，主线所在的隧道也查。

- **线形一致**（第 5.2.6 条）：洞口前后各 3 s 设计速度行程内，纵坡最大最小之差超过 2%，或平面一侧是直线（半径 ≥ 2000 m）另一侧是弯道、两侧都是弯道但半径比超过 2 或转向相反，就警告。规范只说"一致"没有数值，阈值是游戏取值（`PORTAL_GRADE_DIFF`、`STRAIGHT_RADIUS`、`PORTAL_RADIUS_RATIO`）。T5 自动下穿的洞口离坡底只有约 16 m，会报纵坡不一致。
- **汇流鼻端离洞口**（表 6.3.5）：`alignment.ts` 的 `portalMergeDistance`（80/60/50/≤40 km/h：165/85/60/35 m）；只查进洞方向（汇流点前的主线路段朝洞里有机动车道）。
- **接地点离路口**（第 6.5.1 条条文说明表 17）：信号路口 1 倍停车视距，无信号路口 2 倍（视线好可降到 1.5 倍，不单独判断）；`stoppingDistance` 取 CJJ 37 表 6.2.7。距离量到路口节点。路口是否信号控制：玩家设定的，没设定时按 `defaultControlKindBy`。

## 检查顺序

隧道里的平面路口（`TUNNEL_JUNCTION_MESSAGE`）在 `operations.ts` 的 `finishPlan` 里先于接缝合并报出；否则暗埋段端点接路口会先报"接缝合不成一段"。

## 洞口前后实线

洞口前后各 50 m（`PORTAL_SOLID_LENGTH`，第 7.3.1 条）同向车道分界线画实线，范围在 `SegmentGeometry.portalSolids`（路段弧长，`portalSolidRanges`）。车道图换成车道边的 `edgeNoChangeFrom`、`edgeNoChangeTo`（路网里没有洞口时字段不存在），范围内禁止变道（`laneChanger.ts` 的 `consider`、`evaluate`）。变宽点新增的车道照常记（范围按中心线长度比例换算）；有掉头段的车道按整条车道算范围，再分到上游段和掉头段两条车道边上。限制：加速车道和变宽点收掉的车道不记（它们只靠自己的变道窗口并入主线，记了会并不进去）；一个路段有几个洞口范围时每条车道边只记弧长最小的一个，且截到实线区起点；只取本路段内的部分，洞口离路段端点不足 50 m 时不延伸到相邻路段；变道窗口、强制变道的期限仍按实线区起点算，不计这段范围。

## 隧道外缘

`segment.ts` 的 `tunnelOf` 按采样点取最外侧条带作为隧道外缘（含只覆盖一段采样点的变速车道），匝道在敞开段里分合流时挡墙贴着变速车道外缘；被三角区截短的条带在三角区内不参与，外缘退回内侧条带。

## 测试入口

`portalRules.test.ts`、`tunnel.test.ts`（检查顺序、`portalSolids` 与标线）、`src/sim/graph/compile.test.ts` 的"洞口前后禁止变道"。
