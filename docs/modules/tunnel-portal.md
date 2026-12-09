# 隧道洞口规范（CJJ 221）

[network](network.md) 的子页。洞口 = 敞开段与暗埋段的分界（`tunnel.ts` 的 `TunnelPiece` 的 `startPortal`、`endPortal`）；接地点 = 路面回到离地 −0.5 m 处。

普通隧道（修路工具修的下穿、`underpassSite` 的长隧道）的暗埋段按路面离地低于 −`COVER_MIN_DEPTH`（4.7 m）推出。主路下穿链路（主辅路的主幅从被交路口下面穿过）另加可盖范围（`src/core/network/coverRanges.ts`）：暗埋段 = 深度够 ∩ 被下穿路口两条辅路臂端口线之间、各自再往外 `COVER_PAST_PORTAL`（22.2 m，盖住 20 m 掉头段和洞门）的范围，再往外深度再深也是敞开槽（决策记录"主路下穿暗埋段盖住路口和掉头段"）。端口线在辅路臂的退让处，离人行横道外缘 `CROSSWALK_OFFSET`（0.7 m）；洞口在端口线外 22.2 m，离横道外缘 22.9 m；`tunnelRules.ts` 的 `coveredRanges` 把两者取交，洞口、纵坡表和 GB 55011 的长度上限都按它。

## 规划提示（只警告）

`portalRules.ts` 的 `portalWarnings(view, run)`，由 `checkPlannedChange`（`planBase.ts`）对 `checkTunnels` 给出的每条隧道（`tunnelRules.ts` 的 `tunnelRun`）调用。沿线用路段两端节点高程线性插值（不含竖曲线）。新路段接在分合流节点上（匝道）时，主线所在的隧道也查。

- **线形一致**（第 5.2.6 条）：洞口前后各 3 s 设计速度行程内，相邻两段的纵坡差超过 2%、且变坡点没有达到一般值的竖曲线，或平面一侧是直线（半径 ≥ 2000 m）另一侧是弯道、两侧都是弯道但半径比超过 2 或转向相反，就警告。按条文说明，"一致"指线形指标不出现突变，一般值竖曲线过渡的坡差不算突变，不计；竖曲线低于一般值时由竖曲线提示照样报。规范只说"一致"没有数值，阈值是游戏取值（`PORTAL_GRADE_DIFF`、`STRAIGHT_RADIUS`、`PORTAL_RADIUS_RATIO`）。
- **汇流鼻端离洞口**（表 6.3.5）：`alignment.ts` 的 `portalMergeDistance`（80/60/50/≤40 km/h：165/85/60/35 m）；只查进洞方向（汇流点前的主线路段朝洞里有机动车道）。
- **接地点离路口**（第 6.5.1 条条文说明表 17）：信号路口 1 倍停车视距，无信号路口 2 倍（视线好可降到 1.5 倍，不单独判断）；`stoppingDistance` 取 CJJ 37 表 6.2.7。距离量到路口节点。路口是否信号控制：玩家设定的，没设定时按 `defaultControlKindBy`。

## 检查顺序

隧道里的平面路口（`TUNNEL_JUNCTION_MESSAGE`）在 `operations.ts` 的 `finishPlan` 里先于接缝合并报出。

## 洞口前后实线

洞口前后各 50 m（`PORTAL_SOLID_LENGTH`，第 7.3.1 条）同向车道分界线画实线，范围在 `SegmentGeometry.portalSolids`（路段弧长，`portalSolidRanges`）。车道图换成车道边的 `edgeNoChangeFrom`、`edgeNoChangeTo`（路网里没有洞口时字段不存在），范围内禁止变道（`laneChanger.ts` 的 `consider`、`evaluate`）。变宽点新增的车道照常记（范围按中心线长度比例换算）；有掉头段的车道按整条车道算范围，再分到上游段和掉头段两条车道边上。限制：加速车道和变宽点收掉的车道不记；一个路段有几个洞口范围时每条车道边只记弧长最小的一个，且截到实线区起点；只取本路段内的部分，洞口离路段端点不足 50 m 时不延伸到相邻路段；变道窗口、强制变道的期限仍按实线区起点算，不计这段范围。

## 隧道外缘

`segment.ts` 的 `tunnelOf` 按采样点取最外侧条带作为隧道外缘（含只覆盖一段采样点的变速车道），匝道在敞开段里分合流时挡墙贴着变速车道外缘；被三角区截短的条带在三角区内不参与，外缘退回内侧条带。

## 画面

`src/render/roads/tunnelPieces.ts`、`RoadRenderer`、`palette.ts`。

- **网格**：敞开段的挡墙、洞门、暗埋段内壁和顶板进结构网格；隧道里有人行道、非机动车道时画隔离护栏，没有人行道时画检修道。洞门端墙按实体画正面、背面、顶面和左右两侧的端面（两侧端面不画时洞口直角处会露出一个缺口）。
- **结构层材质**：结构层用自己的材质、不加 `polygonOffset`。竖直的隧道挡墙贴着草地时，按深度斜率放大的偏移会在掠射角度下把墙顶边拉到草地前面，草地上出现一条从洞口连到洞口的细线。
- **挖开层**：敞开段、地面路面和边坡（[terrain](terrain.md)）的挖开范围是道路网格的第四层，先于草地画、只写模板缓冲，草地在这些像素上不画（`Ground.ts` 的 `GROUND_CUTOUT_STENCIL`，渲染器开了 `stencil`）；暗埋段上方的地面不画任何标记。
- **分隔带**：路面低于地面的段落里，路面上的绿化分隔带画成实体分隔带（`palette.ts` 的 `SOLID_MEDIAN`，混凝土色、同样高出路缘），不画草、不种树。主辅路组合路段中间包着主幅的那条宽分隔带按主幅的层处理（[显示](road-planning-combine-main-cross.md#显示)）：主幅在地面、敞开段不画；暗埋段（端口线到洞口 22.2 m）上照常画绿化分隔带（`coveredStrips`），洞口外是敞开槽，不画；[行道树](trees.md#行道树)在不画的范围和盖板顶上都不种乔木、灌木。

## 测试入口

`portalRules.test.ts`、`tunnel.test.ts`（检查顺序、`portalSolids` 与标线）、`src/sim/graph/compile.test.ts` 的"洞口前后禁止变道"。
