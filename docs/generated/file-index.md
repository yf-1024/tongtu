# 大文件索引

本文由 `node scripts/gen-file-index.mjs` 从代码生成，不要手改；`npm run verify-file-index` 检查它与代码一致（行号变化也算不一致）。改了下列源文件后重新运行该命令并一起提交。

覆盖 `src/` 下超过 600 行的非测试源文件，共 33 个。每个导出一行：起始行号是声明语句本身的行（不含上方注释），说明取自上方文档注释的第一句，没有注释的留空。读这些文件先查本页，再按行号读相关段落。

## `src/app/AppActions.ts`（731 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `ToolMeta` | 接口 | 72 |  |
| `HistoryHandlers` | 接口 | 80 | 撤销 / 重做的实际实现 |
| `AppActions` | 类 | 89 |  |

## `src/app/TrafficSim.ts`（786 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `DEFAULT_UTURN_SHARE` | 常量 | 48 | 掉头出行占小客车出行的比例（SimConfig.uturnShare） |
| `TrafficSimOptions` | 接口 | 50 |  |
| `TrafficSim` | 类 | 82 |  |
| `readTrafficParams` | 函数 | 741 | URL 参数 ?seed=N（随机种子，默认 1）、?demand=N（本次的初始出行率，不写入本地存储）、&walk=倍数（本次的初始步行倍数，0～5，不写入本地存储）、&bike=倍数（本次的初始自行车倍数，0～5，不写入本地存储）、 ?checkInvariants=1（每步检查不变量，默认关闭）、?junction=priority（无信号路口主干路优先，用于和默认的先到先走对比）、 ?signals=off（自动装的信号灯不生效，见 autoSignals）、?pedestrians=off（不考虑行人，见 pedestrians）、?bikes=off（不考虑自行车，见 bikes）、 ?overlay=bikes（调试叠加层画自行车能走的边）、?clock=7:30（开局时刻） |

## `src/core/geometry/bend.ts`（715 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `BendShape` | 接口 | 35 | 转弯的平面形状 |
| `OpenedMedian` | 接口 | 61 |  |
| `BendOpening` | 接口 | 69 | 掉头开口哪个方向的车流能掉头（按 arms[0] → arms[1] 的行驶方向）：forward 是从 arms[0] 驶来的车流，backward 是从 arms[1] 驶来的 |
| `MarkingGap` | 接口 | 77 | 纵向分界线断开的弧长区间（从 arms[0] 的端口量起） |
| `buildBend` | 函数 | 103 | 两条臂之间的转弯 |
| `armElementCentre` | 函数 | 174 | 弯道的第 index 条臂（0 = arms[0]、1 = arms[1]）的第 e 个元素（臂自己的元素顺序）中心在行驶方向坐标系里的横向偏移，向右为正 |
| `travelIndex` | 函数 | 181 | 臂自己顺序的第 e 个元素，在行驶方向（从左到右）顺序里的序号 |

## `src/core/geometry/invariants.ts`（690 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `segmentOutline` | 函数 | 37 | 路段整个路面的外轮廓（最左元素的左边缘 + 最右元素的右边缘倒序） |
| `InvariantOptions` | 接口 | 148 |  |
| `checkGeometryInvariants` | 函数 | 216 | 检查全部几何不变量，返回违反项（空数组表示通过） |
| `PierSource` | 接口 | 598 | 要检查的桥墩：默认是几何缓存的桥墩层 |
| `checkPierPlacement` | 函数 | 610 | 桥墩不在不能立的地方：每根柱子（半径 + 安全带）不碰到别的对象比桥面底部低的车道、人行道、画线分隔带、路口多边形、三角区 |

## `src/core/geometry/laneConnections.ts`（935 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `LaneEnd` | 接口 | 20 |  |
| `ArmLanes` | 接口 | 26 |  |
| `RampRoles` | 接口 | 51 | 分合流节点各臂在 arms 里的序号 |
| `ForkRoles` | 接口 | 61 | 匝道分岔节点各臂在 arms 里的序号：主干、偏左和偏右的分支（左分支接主干左边的车道） |
| `SplitRoles` | 接口 | 72 | 分幅点（合幅点）各臂在 arms 里的序号：不带偏移的主干（双向路或组合路段），带偏移的 2～4 幅， 幅按在主干上的横向位置从左到右排（主干坐标系：面向主干 start → end，向右为正） |
| `partSign` | 函数 | 78 | 分幅点上一幅的方向与主干相同时为 1，相反时为 −1（同向时幅的横向坐标与主干坐标系一致，反向时取相反数） |
| `partExtent` | 函数 | 83 | 分幅点上一幅的路面在主干坐标系里的横向范围 [左, 右]（按这一端的元素，含端点偏移） |
| `partLaneSpans` | 函数 | 91 | 分幅点上一件各条车道在主干坐标系里的横向范围 [左, 右]（按这一端的车道，含端点偏移） |
| `armLaneTable` | 函数 | 104 | 臂在端口处按 laneIndex 查车道的表（稀疏数组） |
| `leadingMotorLanes` | 函数 | 113 | 臂上最左侧的驶入、驶出机动车道（默认掉头的起终车道，顺序同 laneConnections.ts 的 armLanes） |
| `armLanes` | 函数 | 126 | 臂在端口处的车道：有效横断面这一端的车道（segmentProfile.ts 的 endLanes：位置取端部布置，去掉在这一端宽度为 0 的车道）， 按元素从左到右排（进口道展宽的新车道编号排在最后，但位置在最左） |
| `classify` | 函数 | 142 |  |
| `turnBetween` | 函数 | 149 | 从 src 臂驶入、从 dst 臂驶出的转向 |
| `assignTurns` | 函数 | 158 | 每条进口车道（从左到右）负责哪些转向 |
| `PATH_SPACING` | 常量 | 197 |  |
| `PATH_TURN` | 常量 | 198 |  |
| `connectionPath` | 函数 | 207 | 路口里（非掉头）连接路径的采样点 |
| `mainSideArm` | 函数 | 274 | 臂是主辅路时返回主幅、辅幅的幅序 |
| `lanePart` | 函数 | 295 | 车道的横向位置落在主辅路臂的哪一幅 |
| `SideJoinRoles` | 接口 | 322 | 辅路接入口：直通的两条组合臂，以及每条横路和它接的这一侧辅幅（面向组合路段 start → end） |
| `LaneConnectionInput` | 接口 | 669 |  |
| `LaneConnectionResult` | 接口 | 697 |  |
| `buildLaneConnections` | 函数 | 706 |  |

## `src/core/geometry/piers.ts`（923 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `PIER_MAX_SPAN` | 常量 | 22 | 相邻两墩的最大跨径（米）：理想位置不能立、挪位之后允许的上限 |
| `PIER_COLUMN_RADIUS` | 常量 | 24 | 墩柱半径（米） |
| `PIER_SIDE_CLEARANCE` | 常量 | 26 | 柱子边缘到车道、人行道等不能立墩的路面至少留的宽度：CJJ 37-2012（2016 年版）表 5.3.5 的安全带宽度 0.25 m |
| `PIER_TWIN_WIDTH` | 常量 | 28 | 桥面宽于此值时普通墩用两根柱子（横向 ±0.25 × 桥宽） |
| `PIER_GANTRY_MAX_SPAN` | 常量 | 30 | 门式墩横梁的最大跨度（两根柱子中心之间，米） |
| `PIER_REACH` | 常量 | 32 | 柱子中心离高架中心线（路口桥墩是节点）的最远距离：附近路面的变化只影响这个范围内的高架 |
| `standardColumns` | 函数 | 50 | 普通墩柱子的横向偏移（向右为正，从左到右） |
| `idealSegmentPiers` | 函数 | 58 | 路段的理想桥墩：离地高度按两端线性近似，高于 PIER_MIN_ELEVATION 的连续区间按 ≤ PIER_MAX_SPACING 均分，每份中点一根 （相邻间距 ≤ 40 m，离区间两端 ≤ 20 m，跨过延续节点时间距也不超过 40 m） |
| `idealJunctionPier` | 函数 | 93 | 高架路口中心的理想桥墩 |
| `standable` | 函数 | 107 | 能立墩的横断面元素：实体分隔带（绿化带、护栏带） |
| `PierObstacle` | 接口 | 112 | 一块不能立墩的路面（平面多边形）及其最低高程 |
| `segmentObstacles` | 函数 | 143 | 路段上不能立墩的路面：除实体分隔带以外每个元素条带的每个采样区间 |
| `junctionObstacles` | 函数 | 162 | 路口上不能立墩的路面：路口多边形（分合流节点是三角区）、人行道转角 |
| `circleHits` | 函数 | 170 | 半径 r 的圆（圆心 c）是否碰到这块路面 |
| `columnPoint` | 函数 | 247 | 柱子中心的平面位置 |
| `PierWorld` | 接口 | 253 | 桥墩层读取的世界：路网、路面空间索引、已经算好的路段和路口几何 |
| `sameSegmentObstacles` | 函数 | 438 | 重算前后路段的不能立路面是否相同 |
| `sameJunctionObstacles` | 函数 | 443 | 重算前后路口的不能立路面是否相同，用法同 sameSegmentObstacles |
| `PierLayout` | 接口 | 458 | 一个高架对象（路段或路口）的实际桥墩 |
| `segmentBounds` | 函数 | 651 | 几何的平面包围盒（路面条带、路口多边形和端口） |
| `junctionBounds` | 函数 | 661 |  |
| `PierChange` | 接口 | 701 | 一次路面变化：重算过和删掉的路段、路口，以及它们变化前后的包围盒 |
| `PierUpdate` | 接口 | 711 | 重算了桥墩的高架对象（包括刚变得不是高架、桥墩被清掉的），id 升序 |
| `PierLayer` | 类 | 727 | 桥墩层：每个高架对象（有理想桥墩的路段、路口）一份实际桥墩，按空间索引增量重算 |
| `newMissingPiers` | 函数 | 839 | 一次规划会不会产生新的"桥墩无处落地"：数出变化附近的高架（变化前后的路面 PIER_REACH 范围内）规划后缺墩的数目， 减去同一批对象规划前就缺的数目（只报这次修改新产生的问题） |

## `src/core/geometry/segment.ts`（1509 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `SegmentGeometryInput` | 接口 | 61 |  |
| `FREE_END` | 常量 | 117 |  |
| `ElevationFlats` | 接口 | 120 | 分合流节点一端的平坡段（SegmentEndCap.flat）：离节点 length 米以内，高程 = 节点高程 + grade × 离节点的弧长 |
| `profileElevation` | 函数 | 133 | 路面高程剖面：在裁剪区间 [s0, s1] 内从 z0 线性过渡到 z1，区间外（路口内）等于节点高程 |
| `sampleStations` | 函数 | 167 | 区间 [s0, s1] 内的采样弧长：在 breaks（渐变段端点、三角区裁剪点、平坡段端点）处分段采样， 这些位置本身就是采样点，宽度和高程的折点、条带的起止都落在采样点上 |
| `buildSegmentGeometry` | 函数 | 199 | 路段几何：在两端退让之间裁剪中心线，生成车道路径、表面条带、标线、理想桥墩（实际立墩见 piers.ts） |
| `shoulderWidth` | 函数 | 951 | 路肩加宽 w 在离节点 d 米处的加宽量 |
| `shoulderElements` | 函数 | 961 | 两侧加宽的路肩元素：车行道外侧、从外往里第一个不是护栏的元素（护栏贴在它外面） |
| `edgeColor` | 函数 | 1446 | 车行道边缘线的颜色：车道在行车方向左侧的边缘线黄色，右侧白色（GB 5768.3-2025 第 5.4.3 条） |

## `src/core/geometry/types.ts`（765 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `Polyline3` | 接口 | 21 | 折线 + 累计长度（三维长度，lengths[0] = 0） |
| `JunctionKind` | 类型 | 26 |  |
| `isIntersection` | 函数 | 66 | 有冲突车流的平面路口：画停止线和进口道实线，可以装信号灯、设让行标志、编辑车道连接 |
| `SegmentEnd` | 类型 | 70 |  |
| `Miter` | 接口 | 73 | 延续节点处路段端点的斜接：端点处的横向点沿 normal 方向偏移 offset × scale |
| `ShoulderWidening` | 接口 | 85 | 路段一端 side 一侧的路肩加宽（docs/modules/ramp-geometry.md"路肩加宽"）：离节点 hold 米以内加宽 width， 再经 taper 米线性收到 0（距离都沿中心线弧长从节点量起） |
| `SegmentEndCap` | 接口 | 93 | 路口对路段一端的要求：路段表面从离节点 cutback 米处开始 |
| `TransitionCap` | 接口 | 160 | 变宽点对路段一端的要求（docs/modules/ramp-geometry.md"变宽点"） |
| `TransitionLane` | 接口 | 181 | 变宽点上较宽路段的一条收掉或新增的车道 |
| `JunctionArm` | 接口 | 191 | 路口的一条"臂"：一条关联路段在这个节点一侧的端口 |
| `TurnType` | 类型 | 233 | 左转、直行、右转按进出方向的夹角判断 |
| `LaneConnection` | 接口 | 236 | 路口内的车道连接：节点没有 laneLinks 时是按规则生成的默认值，有时机动车道按 laneLinks 生成 |
| `Pier` | 接口 | 268 |  |
| `PierSpan` | 接口 | 287 | 路段上离地高度超过桥墩下限的弧长区间（理想桥墩在这个区间里均分） |
| `StraightZoneIssue` | 类型 | 293 | 直行待行区放不出来的原因：没有专用直行车道、路口太小、与同一路口其他待行区的标线交叉（GB 51038-2015 第 12.6.4、12.6.6 条） |
| `StraightZoneIssueEntry` | 接口 | 295 |  |
| `RingIslandStrip` | 接口 | 301 | 中心岛边缘绿化带在一个路口里的一段 |
| `JunctionGeometry` | 接口 | 308 |  |
| `ThroughLink` | 类型 | 379 | 零长度直连的车道对：进口、出口所在的路段和车道号 |
| `SideJoinGeometry` | 接口 | 382 | 辅路接入口的直通臂和横路 |
| `BendGeometry` | 接口 | 396 | 转弯的元素条带：元素按从 arms[0] 走向 arms[1] 的方向从左到右，点从 arms[0] 的端口排到 arms[1] 的端口，端点与路段条带的端点逐位相同 |
| `GoreGeometry` | 接口 | 414 | 分合流节点的三角区（导流线区域），尖端叫鼻端 |
| `JunctionMovement` | 接口 | 428 | 路口的一个流向：机动车从 from 臂驶入、从 to 臂驶出的全部车道连接 |
| `OppositePair` | 类型 | 438 |  |
| `EffectiveSignal` | 接口 | 441 | 生效的信号控制 |
| `EffectiveUnsignalized` | 接口 | 451 | 生效的无信号控制：没有标志的进口先到先走 |
| `EffectiveControl` | 类型 | 458 |  |
| `ApproachBan` | 接口 | 464 | 进口道的禁行标志（渲染层据此画"禁止左转""禁止掉头"标志牌） |
| `LaneGeometry` | 接口 | 471 |  |
| `SurfaceStrip` | 接口 | 483 | 一个横断面元素的路面条带 |
| `MarkingColor` | 类型 | 490 |  |
| `MarkingKind` | 类型 | 492 |  |
| `Marking` | 接口 | 532 | 一段标线：一条已经拆好的折线（虚线已拆成一段段），渲染层沿折线挤出成宽为 width 的带子 |
| `SegmentGeometry` | 接口 | 540 |  |
| `StripSpan` | 接口 | 606 | 一条分隔带条带在 stations 序号 from 到 to − 1 之间的四边形的一种处理（不画，或暗埋段顶上照常画绿化带但不种乔木、灌木，见 SegmentGeometry 的 hiddenStrips、coveredStrips） |
| `StripMargin` | 接口 | 618 | 分隔带两侧的绿化窄条：内缘到条带边缘之间的地面 |
| `StripEnd` | 接口 | 635 | 分隔带条带在一处收口：stations 序号 base 到 tip 之间这条条带不按原样画，换成 polygon |
| `SegmentUturnZone` | 接口 | 648 | 路段一端的掉头段 |
| `ApproachLink` | 接口 | 659 | 路段一端经延续节点通向的路口进口道 |
| `LaneReductionSign` | 接口 | 669 | 立在这条路段上、属于下游变宽点的"注意车道数变少"标志 |
| `TaperGeometry` | 接口 | 679 | 变宽点在较宽路段里的渐变段（docs/modules/ramp-geometry.md"变宽点"） |
| `TransitionLaneGeometry` | 接口 | 695 | 渐变段里收掉或新增的车道 |
| `LaneTurns` | 接口 | 711 | 一条驶入车道在路口的转向，按 掉头、左转、直行、右转 的顺序，不重复 |
| `LaneArrowShape` | 类型 | 717 | 导向箭头的形状：GB 5768.3-2025 第 5.13.3 条表 1 里路口进口道用到的九种 |
| `LaneArrow` | 接口 | 729 | 一个导向箭头：白色填充多边形，点在路面上（z = 路面高程），渲染层自己加 2 cm |
| `AuxLaneRole` | 类型 | 750 | 附加车道的角色 |
| `AuxLaneGeometry` | 接口 | 753 | 附加车道的行驶规则 |

## `src/core/math/tangentPath.ts`（895 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `MAX_ARC_PIECE` | 常量 | 13 | 圆弧每段的最大圆心角 |
| `arcBeziers` | 函数 | 19 | 从 p 出发、切向 d、半径 radius、转向 turn（1 左转，−1 右转）、圆心角 angle 的圆弧，拆成每段不大于 MAX_ARC_PIECE 的 三次贝塞尔（n 段等分） |
| `TangentElement` | 类型 | 46 | 线形的一个元素：直线或圆弧，按行进顺序 |
| `TangentShape` | 类型 | 65 | 线形的种类：直线 |
| `TANGENT_SHAPE_NAMES` | 常量 | 67 |  |
| `TangentPathInput` | 接口 | 77 |  |
| `TangentPathResult` | 类型 | 99 |  |
| `tangentPath` | 函数 | 150 | 求两端相切的平曲线 |
| `elementEnd` | 函数 | 313 | 元素的终点 |
| `TangentCandidatesInput` | 接口 | 457 |  |
| `TangentAvoid` | 接口 | 480 | 绕行候选不能进入的圆：线形上每一点离 center 不小于 radius |
| `TangentCandidate` | 类型 | 485 |  |
| `tangentCandidates` | 函数 | 503 | 求候选线形，按总转角升序（转角相同取半径大的），已去重 |
| `pickTangentCandidate` | 函数 | 536 | 默认候选：不含绕行（只有它时才选）、环形、绕圈（只有它们时才选） |
| `VertexArcInput` | 接口 | 547 |  |
| `vertexArc` | 函数 | 565 | 交点法圆弧：两条切线 start → vertex、vertex → end 中间一段与两者都相切的圆弧，前后可带直线（lineArcLine） |

## `src/core/network/autoCombine.ts`（1081 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `COMBINE_MAX_GAP` | 常量 | 27 | 一组平行路里相邻两条红线间距的上限、下限（米） |
| `COMBINE_REACH` | 常量 | 32 | 合幅点离对方道路外侧红线的距离：进口道实线默认长度加 10 m 余量 |
| `COMBINE_MIN_RUN` | 常量 | 34 | 两段合幅范围之间剩下的分开段短于它时不再分开，整段保持组合路段 |
| `GroupMember` | 接口 | 45 | 组里的一条路 |
| `GroupRun` | 接口 | 54 | 识别出的一组平行路，以其中一条路段为参考：方向、弧长坐标都按参考路段 |
| `groupAt` | 函数 | 87 | 路段 sid 上点 p 处所在的一组平行路：沿 p 处的法向找方向平行、高程相同的普通道路，按横向位置排成一串， 相邻红线间距在 [0, COMBINE_MAX_GAP] |
| `runParts` | 函数 | 127 | 组合横断面的各条（面向参考方向从左到右） |
| `hermite` | 函数 | 132 | 三次曲线从 p0 以切向 t0 出发、到 p3 时切向 t3（圆弧近似：控制点距离按弦长和转角取） |
| `CombineResult` | 类型 | 256 |  |
| `combineRun` | 函数 | 284 | 把一组平行路在参考路链弧长 [u0, u1] 之间合成一条组合路段 |
| `CombineSpan` | 接口 | 554 | 要合幅的组和范围（参考路链上的弧长） |
| `spanAgainst` | 函数 | 587 | 一条曲线（新路中线，半宽 halfWidth，高程 z(s)）与组 run 的路面带平面相交的范围，换成参考路链上的弧长区间， 两侧各加上新路红线在组方向上的投影长度和 COMBINE_REACH |
| `combineForRoad` | 函数 | 625 | 修一条路之前的合幅：新路（曲线 curve、半宽 halfWidth、高程 z）平面穿过、或端点落在一组已有平行路上时，返回把这组路合幅的变更集 |
| `PartEnd` | 接口 | 671 | 合幅点上的一幅：路段、在组合路段坐标系里的横向位置、在这一幅上的端点位置 |
| `partEnds` | 函数 | 681 |  |
| `uncombineRange` | 函数 | 742 | 组合路段 trunk 上弧长 [s0, s1] 这一截拆回各条平行路 |
| `splitBackRun` | 函数 | 909 | 组合路段 trunk 两端都是只接这条组合路段和各幅的合幅点（或一端是组合路段的断头）时，拆回各条平行路： 每条路补上中间一截，与两端的路在新的接缝上接上，能无损合成的合成一段 |
| `trunkEndKind` | 函数 | 918 | 组合路段一端的节点：以它为主干的合幅点、断头、路口，或别的（不能接缝合并的接缝等） |
| `APPROACH_MARGIN` | 常量 | 957 | 合幅点离进口道展宽上游端（渐变段起点）的余量，与离对方红线时"进口道实线 + 10 m"的余量相同 |
| `junctionReach` | 函数 | 965 | 组合路段 trunk 在 end 一端的路口需要它有多长（从路口节点量起的弧长）：与合幅时相同， 相交道路红线在组合路段方向上的投影加 COMBINE_REACH |
| `fitTrunk` | 函数 | 996 | 组合路段 trunk 按两端的路口重新定长度（拆路、改进口道展宽之后调用）： - 两端都不是路口（合幅点或断头，至少一端是合幅点）：整段拆回 |
| `trunkGrowRoom` | 函数 | 1028 | 把合幅点往外推、组合路段加长，大约还能加长多少（米）：对面合幅点上各幅的路链至少留 COMBINE_MIN_RUN，并扣掉展宽时多推的 APPROACH_MARGIN |
| `growTrunk` | 函数 | 1036 | 把组合路段 trunk 在 end 一端对面的合幅点往外推 by 米（接长组合路段） |
| `splitBackAfter` | 函数 | 1053 | 变更集里臂变少的节点上的组合路段按路口重新定长度：没有路口的拆回，路口少了的缩短（拆路、拆路后合接缝之后调用） |

## `src/core/network/crossSections.ts`（686 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `BUILTIN_CROSS_SECTIONS` | 常量 | 28 |  |
| `OLD_CROSS_SECTION_IDS` | 常量 | 425 | 旧存档里的预设 id → 现在的 id |
| `BUILTIN_CROSS_SECTION_IDS` | 常量 | 436 |  |
| `LEGACY_CROSS_SECTION_IDS` | 常量 | 446 | 只为读旧存档保留的预设：仍在注册表里（旧路段照常显示和模拟），修路面板不显示 |
| `RING_CROSS_SECTION_IDS` | 常量 | 457 | 环岛环道的横断面：只由环岛工具使用（roundabout.ts），修路面板不显示 |
| `isRingSection` | 函数 | 459 |  |
| `PANEL_CROSS_SECTIONS` | 常量 | 464 | 修路面板显示的预设，顺序同 BUILTIN_CROSS_SECTIONS |
| `COLLECTOR_CROSS_SECTION_IDS` | 常量 | 469 | 集散车道的横断面：匝道等级，修路笔在同一主线同侧点两点时修集散车道（collectorLane.ts） |
| `isCollectorSection` | 函数 | 471 |  |
| `HALF_CELL` | 常量 | 476 | 半格（米）：单幅快速路、匝道的宽度单位 |
| `widthCells` | 函数 | 479 | 红线宽度占几格：整格宽度是整数，半格宽度（单幅快速路、匝道）是 x.5 |
| `isWholeCells` | 函数 | 484 | 总宽度是否为格子边长的正整数倍（容许浮点误差） |
| `isHalfCellWidth` | 函数 | 489 | 总宽度是否为半格的奇数倍（例如 12 m、20 m）：红线只有一侧能落在格线上 |
| `isExpresswayOrHighway` | 函数 | 499 | 快速路或高速公路：不设掉头，在规则上按同一类处理 |
| `MAIN_SIDE_PREFIX` | 常量 | 504 | 「换成主辅路」派生的主幅横断面 id 的前缀：`mainside:<原横断面>`（combinedSection.ts 生成和解析它） |
| `isMainSection` | 函数 | 510 | 主路横断面：主路预设（id 为 `分类-main-车道数`，中央护栏的加 `-barrier`），或「换成主辅路」派生的主幅 （`mainside:*`） |
| `HIGHWAY_OTHER_SPEED_KMH` | 常量 | 515 | 高速公路"除小客车外"的默认限速（km/h，《道路交通安全法实施条例》第七十八条）：修路时写进路段的 otherSpeedLimitKmh |
| `defaultOtherSpeedLimit` | 函数 | 518 | 修路时写进新路段的"除小客车外"限速 |
| `isSingleCarriageway` | 函数 | 526 | 单幅快速路：快速路或高速公路、全部车道同向（双幅的一个行车方向） |
| `isOneWay` | 函数 | 533 | 机动车道全部同向（单行道、单幅快速路、匝道、单向辅幅） |
| `isValidWidth` | 函数 | 542 | 横断面的总宽度（红线宽度）是否合规：单幅快速路和匝道是半格（4 m）的整数倍，其他是整格的整数倍 |
| `allowsHalfCell` | 函数 | 548 | 允许半格宽度的横断面：单幅快速路、匝道、环岛环道 |
| `totalWidth` | 函数 | 552 |  |
| `ElementSpan` | 接口 | 562 | 横向偏移约定（全项目通用）：offset 以中心线为 0，向右为正（右侧法向 = (d.y, -d.x)）， 所以从左到右排列的元素偏移单调递增，范围 [-总宽/2, +总宽/2] |
| `elementSpans` | 函数 | 571 |  |
| `LaneInfo` | 接口 | 585 |  |
| `laneInfos` | 函数 | 598 |  |
| `isMotorUse` | 函数 | 618 | 机动车道（含公交道） |
| `sameElements` | 函数 | 623 | 两个横断面元素序列是否完全相同 |
| `sameElement` | 函数 | 629 |  |
| `mirroredElements` | 函数 | 637 | 掉头看（面向 end → start）时的横断面：顺序反转、方向互换 |
| `openedMedianRuns` | 函数 | 648 | 对向机动车道之间连续的一串分隔带：两侧最近的车道是方向相反的机动车道，其中至少一条是实体（绿化带、护栏）， 两侧的路缘带也算在内 |
| `solidSeparatorRuns` | 函数 | 670 | 两侧都是机动车道、连续的一串实体分隔带（绿化带、护栏），不管两侧车道方向是否相反：行人在横道上可以站上去过街 |

## `src/core/network/interchangeTemplate.ts`（1066 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `InterchangeForm` | 类型 | 30 |  |
| `InterchangeTier` | 类型 | 33 | 规格档：标准用半径一般值，紧凑用极限值（修路笔的极限值候选） |
| `INTERCHANGE_FORM_NAMES` | 常量 | 35 |  |
| `INTERCHANGE_TIER_NAMES` | 常量 | 42 |  |
| `TIERED_FORMS` | 常量 | 48 | 分两档的形式：环形匝道和绕行的外侧匝道由半径控制，紧凑档才能缩小 |
| `CROSSING_SNAP_RADIUS` | 常量 | 51 | 光标离交点多远以内吸附到交点（米） |
| `CrossingRoad` | 接口 | 57 | 交叉处的一条道路 |
| `Crossing` | 接口 | 73 | 两条道路的立体交叉：上层是主线（main），下层是被交路（cross） |
| `CrossPath` | 接口 | 91 | 被交路的中线：点列沿 w 方向排列，s0 是交点在其上的弧长 |
| `findCrossing` | 函数 | 178 | 点 p 附近（CROSSING_SNAP_RADIUS 内）最近的两条道路的交点：两条路在平面上相交、没有共享节点 |
| `crossingProblem` | 函数 | 281 | 这种形式能不能放在这个交点上 |
| `bendProblem` | 函数 | 332 | 被交路弯曲时，端部路口处被交路与主线的交角也要满足 MAX_SKEW_DEG（与交点处相同）：端部路口的单行路、匝道按主线方向布置， 交角再小时路口交角低于 70°，弯得更急时单行路接不到被交路上 |
| `TemplateStep` | 接口 | 404 | 模板的一步：label 是这一步修的是什么 |
| `SPUI_GREEN` | 常量 | 543 | 单点菱形三相位的绿灯（秒，感应控制时是最长绿灯）：被交路直行、被交路左转上匝道、下匝道左转 |
| `spuiPlan` | 函数 | 602 | 单点菱形三相位（感应控制）：被交路双向直行 |
| `templateSteps` | 函数 | 758 | 这种形式、规格档在交点上的全部步骤 |
| `TemplatePlan` | 类型 | 771 |  |
| `TemplateRun` | 类 | 934 | 逐步规划（预览每帧走一步）：step 返回后看 finished，结果在 result() |
| `planInterchange` | 函数 | 1062 | 一次规划整座立交 |

## `src/core/network/mainCross.ts`（724 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `MainCrossSite` | 接口 | 38 | 主路下穿、上跨能做的路口：一条组合路段穿过路口（驶入、驶出各一段，横断面相同），主幅两侧都有辅路 |
| `MainCrossResult` | 类型 | 48 |  |
| `approachDegradeTexts` | 函数 | 57 | 路口 nid 建成时记下的、仍然有效的"辅路没设进口道展宽"说明：那条路段还在路口上，并且这一端仍没有展宽 |
| `mainCrossSite` | 函数 | 72 | 路口 nid 能做主路下穿、上跨时返回它 |
| `planMainCross` | 函数 | 218 | 主路下穿或上跨路口 nid（路口圆盘"主路下穿""主路上跨"）：主幅在路口前后单独成路段，按交叉方式的默认坡度和净空 （crossingDesign，与修路的下穿、上跨相同）下穿或上跨路口，两端合幅点放在主幅离开地面处（第一个变坡点再往外一个竖曲线切线长） |
| `planMainAtGrade` | 函数 | 550 | 主路回到地面（切到平交、仅辅路或换一种分开方式时的一步）：去掉主幅单独的一段和两端合幅点，路口两侧接回组合路段穿过路口 |
| `withMainCrossings` | 函数 | 645 | 修主辅路或平行路时的交叉方式（下穿、上跨）只作用于主幅：整笔按平交修，这一笔新成的主辅路路口（主幅两侧都有辅路）逐个做主路下穿或上跨 |
| `withMainCrossChoices` | 函数 | 654 | 按交点标签选的交叉方式：新成的主辅路路口取离它最近的非平交标签（2 m 内），没标或平交的路口保持平交 |

## `src/core/network/operations.ts`（1420 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `SnapTarget` | 类型 | 58 | 道路端点的吸附目标 |
| `AddRoadRequest` | 接口 | 64 |  |
| `alignedEndPoint` | 函数 | 125 | 新路一端按对齐方式接到已有路端（断头节点 nodeId）时，新路这一端中心线端点的位置（T12b 的吸附点据此给出新路的起点或终点） |
| `PlanResult` | 类型 | 159 |  |
| `RemovePlanResult` | 类型 | 181 |  |
| `SnapResult` | 接口 | 195 |  |
| `findSnap` | 函数 | 206 | 最近的吸附目标：节点优先，其次路段上的投影点 |
| `planAddRoad` | 函数 | 408 | 规划修一条路 |
| `finishPlannedChange` | 函数 | 1195 | 分段规划（AddRoadRequest.deferCheck）拼好的整个变更集做 finishPlan：接缝合并、进口道展宽善后、完整校验 |
| `planRemoveSegment` | 函数 | 1247 | 规划删除一条路段，同时删除因此变成孤立的节点 |
| `removalGroup` | 函数 | 1314 | 拆路工具点路段 sid 时一起拆的路段：出口匝道的逐级限速段和它们降到的那一段（M5-P183），其余只有 sid 自己 |
| `planRemoveRoad` | 函数 | 1319 | 拆路工具：拆掉 removalGroup 的各段，合成一个变更集（一步撤销） |
| `planRemoveRoads` | 函数 | 1347 | 拖选拆除：把几段路（各自带 removalGroup）一次拆掉，合成一个变更集（一步撤销） |
| `RoadPreviewRequest` | 接口 | 1376 |  |
| `computeRoadPreview` | 函数 | 1394 | 不依赖路网，直接根据曲线、横断面和两端高程算出路段几何（不做路口退让），供绘制工具显示虚影 |

## `src/core/network/parallelRoad.ts`（641 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `PARALLEL_MIN` | 常量 | 31 | 一组平行路最少、最多几条 |
| `PARALLEL_MAX` | 常量 | 32 |  |
| `GROUP_MAX_GAP` | 常量 | 34 | 识别一组路端时，相邻两条路红线之间允许的最大间距（米）和最小间距（负值：红线可以有这么多重叠，容误差） |
| `isOneWay` | 函数 | 46 | 全部车道同向：单向路 |
| `ParallelRoadSpec` | 接口 | 51 |  |
| `layoutParallel` | 函数 | 66 | 整组的布局：横断面从左到右，相邻红线间距 gap，整组关于笔线居中 |
| `ParallelRequest` | 接口 | 77 |  |
| `ParallelRoadResult` | 接口 | 102 |  |
| `ParallelPlanResult` | 类型 | 112 |  |
| `ParallelLine` | 接口 | 124 |  |
| `parallelLines` | 函数 | 131 | 各条路的偏移线 |
| `planParallelRoads` | 函数 | 148 | 规划一组平行路 |
| `ParallelGroupEnd` | 接口 | 436 |  |
| `ParallelGroup` | 接口 | 445 |  |
| `findParallelGroup` | 函数 | 487 | 以断头节点 nodeId 为起点，找同一组平行路的路端：高程相同、方向一致、沿路方向位置相同、 沿横向排成一串，相邻红线间距在 [0, GROUP_MAX_GAP] |
| `findParallelGroupNear` | 函数 | 553 | point 附近 radius 内（按整组中心算）最近的一组平行路的路端，续画用 |
| `groupRoads` | 函数 | 581 | 组的整组起点转成规划请求里的各条路（起点接各自的路端） |
| `DualCarriagewayRequest` | 接口 | 587 |  |
| `CarriagewayResult` | 接口 | 599 |  |
| `DualCarriagewayResult` | 类型 | 606 |  |
| `planDualCarriageway` | 函数 | 617 | 单幅快速路开平行、两条、间距 0 |

## `src/core/network/planBase.ts`（1299 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `PlanBase` | 接口 | 66 | 规划时读取的路网状态 |
| `cachedLayout` | 函数 | 82 |  |
| `networkBase` | 函数 | 136 | 路网本身作为规划基座（同一个路网总是返回同一个对象） |
| `extendBase` | 函数 | 259 | 在基座上叠加一个尚未应用的变更集（正向），得到新的基座 |
| `toPlanBase` | 函数 | 264 | 规划函数的参数：路网本身或已经叠加了变更集的基座 |
| `forbidsAtGrade` | 函数 | 273 | 不允许平面相交的道路：高速公路（全部控制出入） |
| `advisesAgainstAtGrade` | 函数 | 278 | 平交时给建议的道路：快速路等级的横断面，包括单幅、双向的 expressway-6 和含快速路幅的组合横断面 |
| `urbanRunWarnings` | 函数 | 310 | 新路的线形与规范对照：只提示、不拦（M5-P58 调查问题 5 定 (a)） |
| `expresswayAtGradeProblem` | 函数 | 348 | 快速路平交的检查：这次修改让节点的臂数增加到 ≥ 3、其中有高速公路或快速路、并且不是分合流节点或分幅点时， 有高速公路返回错误（拒绝），只有快速路返回建议 |
| `OUTSIDE_MAP_MESSAGE` | 常量 | 370 | 路超出地图范围时的提示 |
| `SIDE_JOIN_DEFAULT_WARNING` | 常量 | 373 | 规划让一个节点按默认变成仅辅路时给玩家的提示 |
| `checkPlannedChange` | 函数 | 381 | 校验一个规划好的变更集，问题写进 errors、warnings |
| `BAND_MARGIN` | 常量 | 749 | 路面带外扩的余量：两条同层道路之间至少留出这么宽的空隙，也覆盖路口圆角略微超出路面带的部分 |
| `TRENCH_OVERLAP_MESSAGE` | 常量 | 810 | 主路下穿链路的敞开槽上方修地面道路、路口、路段人行横道或掉头开口时的拒绝说明（决策记录"主路下穿暗埋段盖住路口和掉头段"） |
| `TRENCH_OVERLAP_DETAIL` | 常量 | 811 |  |
| `surfaceProfile` | 函数 | 1203 | 路段的路面高程剖面（弧长 → 高程），与几何层相同：裁剪区间内线性、路口内等于节点高程，平坡段（SegmentEndCap.flat）按几何层的规则 |
| `tangentAt` | 函数 | 1272 | 曲线在参数 t 处的单位切向 |

## `src/core/network/rampPlan.ts`（683 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `planRamp` | 函数 | 54 | 规划修一个出口或入口 |
| `rampShapeOf` | 函数 | 404 | 匝道的线形数据（M5-P65）：curves、pieces 按行车顺序，多段时按整条匝道算，纵坡逐段对照 |
| `resolveFar` | 函数 | 631 | 解析匝道远端：已有节点、在已有路段上切出的节点或空地新节点 |
| `farAlignDirection` | 函数 | 674 | 远端接已有匝道的端头（只连着这一条匝道路段，车流接得上：出口接从这里驶出的匝道，入口接驶入这里的匝道）时， 到达远端后接着走的方向（绘制方向）：最后一笔曲线的终点切向与它一致，两条匝道在端头处不折 |

## `src/core/network/RoadNetwork.ts`（793 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `NetworkChangeEvent` | 接口 | 40 | 路网变更事件：只携带 id，接收方自己查最新数据 |
| `NetworkEvents` | 接口 | 50 |  |
| `NETWORK_JSON_VERSION` | 常量 | 57 |  |
| `NetworkContentJSON` | 接口 | 60 | 路网内容：节点、路段、横断面（不含 id 计数器） |
| `NetworkJSON` | 接口 | 122 | 存档格式：路网内容 + id 计数器 |
| `RoadNetwork` | 类 | 135 | 路网：权威数据的唯一持有者 |

## `src/core/network/roundabout.ts`（656 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `ROUNDABOUT_MIN_ISLAND_RADIUS` | 常量 | 20 | 中心岛半径下限（米）：再小环道放不下路口，也不是环岛 |
| `ROUNDABOUT_ADVISED_RADIUS_MIN` | 常量 | 22 | GB 50647-2011 第 4.4.1 条：中心岛半径宜为 15～20 m |
| `ROUNDABOUT_ADVISED_RADIUS_MAX` | 常量 | 23 |  |
| `ROUNDABOUT_MAX_ARMS` | 常量 | 25 | 新建环岛的臂数上限（JTG/T 3322-2026 第 5.1.3 条：新建不宜多于 4，改建不宜多于 5 |
| `ROUNDABOUT_ADVISED_ARMS` | 常量 | 27 | 臂数超过此值给警告 |
| `ringSpeedKmh` | 函数 | 48 | 中心岛半径能支持的环道设计速度（km/h）：表里中心岛最小半径不超过它的最大速度 |
| `minWeavingLength` | 函数 | 55 | 环道设计速度对应的最小交织长度（米） |
| `RingLanes` | 类型 | 59 |  |
| `RingLayout` | 接口 | 61 |  |
| `ringLayout` | 函数 | 71 |  |
| `RoundaboutRequest` | 接口 | 78 |  |
| `RoundaboutPlanResult` | 类型 | 87 |  |
| `RoundaboutRemovePlan` | 类型 | 105 |  |
| `RoundaboutInfo` | 接口 | 112 | 路网里的环岛：圆心、半径、环道路段和臂接环处的节点 |
| `roundaboutIdOf` | 函数 | 124 | 路段所属环岛的 id |
| `findRoundabout` | 函数 | 129 | 读环岛 id 对应的环岛 |
| `planAddRoundabout` | 函数 | 220 |  |
| `planRemoveRoundabout` | 函数 | 589 | 拆掉环岛的环道：环道路段和只连环道的分段点删掉，臂接环处的节点留下，变成断头（原来的臂保持原样） |
| `RoundaboutChange` | 接口 | 623 |  |
| `planChangeRoundabout` | 函数 | 630 | 改中心岛半径、车道数：先拆环道，再按新参数在同一个圆心重建 |

## `src/core/parcels/massing.ts`（1142 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `BuildingKind` | 类型 | 12 |  |
| `ServiceKind` | 类型 | 15 | 配套设施的种类（GB 50180-2018 第 5 章、附录 C 的配套类别，规模是暂定值） |
| `MassBuilding` | 接口 | 17 |  |
| `MassRoad` | 接口 | 33 |  |
| `MassStats` | 接口 | 41 |  |
| `Massing` | 接口 | 52 |  |
| `MassDoor` | 接口 | 62 | 排法用到的门：位置和从地块指向道路的单位向量，来自 DoorPlanner |
| `FrontageEdge` | 接口 | 69 | 临路边：地块的一段红线（或洞边）和所临道路的等级，由 DoorPlanner 按临路边给出 |
| `roadKeepOutMargin` | 函数 | 98 | 楼离其他道路投影的退让（米）：给了临路道路等级就按该等级和楼高分档，没给取该楼高下最高一档（多层 10、高层 15） |
| `planMassing` | 函数 | 195 | shopEdges：临次干路、支路的红线线段，标记点开了沿街底商时由 DoorPlanner 给出 |

## `src/core/snapping/snap.ts`（953 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `JUNCTION_ALIGN_DISTANCE` | 常量 | 32 | 路口对位的搜索距离（沿道路）：3 格 |
| `GUIDE_RANGE_FACTOR` | 常量 | 34 | 引导线的搜索范围 = 对象吸附半径 × 此值，但不超过 GUIDE_RANGE_MAX |
| `GUIDE_RANGE_MAX` | 常量 | 36 | 引导线搜索范围的上限（米）：拉得很远时吸附半径变大，范围不能跟着无限变大 |
| `ANGLE_STEP_DEG` | 常量 | 38 | 角度锁定的步长与容差（度） |
| `ANGLE_TOLERANCE_DEG` | 常量 | 39 |  |
| `computeSnap` | 函数 | 105 |  |
| `snapToGrid` | 函数 | 884 | 偶数格宽吸附到格点，奇数格宽吸附到格子中心：两种情况下红线都落在格线上 |
| `gridPoint` | 函数 | 915 | 按新路宽度吸附到格点上的中心点 |
| `alignHalfCellStart` | 函数 | 937 | 单独修一幅半格宽的路、起点吸在格点上（gridPoint 不知道方向）时：画线方向定下来后， 起点横向挪半格，让外侧红线落在格线上 |

## `src/core/testing/scenarios.ts`（859 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `RoadOpts` | 接口 | 30 |  |
| `targetAt` | 函数 | 44 | 坐标附近 0.5 m 内有节点 / 路段就吸附上去，否则是空地 |
| `roadRequest` | 函数 | 49 |  |
| `planRoad` | 函数 | 65 |  |
| `addRoad` | 函数 | 70 | 规划并应用 |
| `v` | 函数 | 77 |  |
| `DualOpts` | 接口 | 79 |  |
| `addDualRoad` | 函数 | 89 | 规划并应用一条双幅快速路（右幅沿 a → b） |
| `RampOpts` | 接口 | 110 |  |
| `addRampAt` | 函数 | 123 | 在单幅快速路上 at 处（2 m 内）修出口（far 是匝道终点）或入口（far 是匝道起点），用匝道操作，直接应用 |
| `ScenarioName` | 类型 | 148 |  |
| `SCENARIOS` | 常量 | 203 | 测试场景 |
| `SCENARIO_TERRAIN` | 常量 | 429 | 带地形的场景：buildScenario 建出的路网用这里的地形 |
| `RAMP_SCENARIOS` | 常量 | 437 | 有匝道（附加车道、端点偏移、分合流节点）的场景，M5-T9 加入 |
| `CORRIDOR_ARTERIAL` | 常量 | 440 | corridor 场景的主干路横断面：内置预设里没有 4 车道主干路，场景自己注册一个（红线 32 m） |
| `CORRIDOR_SPACING` | 常量 | 459 | corridor 场景的路口间距（米）和路口数 |
| `CORRIDOR_JUNCTIONS` | 常量 | 460 |  |
| `mainSideOverpass` | 函数 | 596 | mainSideUnderpass 改成主路上跨（只给测试用）：上跨、下穿都按腾出的宽度自动展宽（两条新车道、两条出口道展宽 |
| `buildUnderpassSite` | 函数 | 694 | 东西向双幅快速路下穿南北向地面主干路：地面 → 降到 −7 m（280 m）→ 平 840 m → 升回地面，每段一次修路笔 |
| `pointOnRamp` | 函数 | 786 | 匝道路段串（行车方向）上离起点 s 米处的中心线点 |
| `buildScenario` | 函数 | 818 |  |
| `buildGrid` | 函数 | 829 | n × n 的网格（间距 spacing），先修全部横向路，再修纵向路（每条纵向路穿过所有横向路） |

## `src/render/roads/roadPieces.ts`（1192 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `RoadPiece` | 接口 | 17 | 一个对象的网格片段：地面路面、高架结构（投射阴影）、标线、挖开地面的范围（隧道敞开段） |
| `SegmentNeighbors` | 接口 | 64 | 路段两端的相邻对象 |
| `buildSegmentPiece` | 函数 | 91 | 路段的网格片段 |
| `stripRanges` | 函数 | 465 | 每条条带覆盖的采样点序号范围 [i0, i1] |
| `buildJunctionPiece` | 函数 | 762 | 路口的网格片段 |
| `simplifyIndices` | 函数 | 1100 | 几条平行折线（点数相同）共同保留的采样点下标：去掉所有折线上都与弦的距离 ≤ tol 的中间点 |

## `src/sim/engine/laneChange/laneChanger.ts`（1160 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `LaneChanger` | 类 | 69 |  |

## `src/sim/engine/pedestrians/pedestrians.ts`（757 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `WALK_SPEED` | 常量 | 28 | 行人设计步速（m/s），GB 50647-2011 第 3.5.7 条 |
| `PERSON_SPEED_MIN` | 常量 | 30 | 每人的步速（m/s）在这个范围内均匀抽：CJJ 37 表 4.5.2 一级服务水平 > 1.1 m/s |
| `PERSON_SPEED_MAX` | 常量 | 31 |  |
| `START_RATE_PER_M` | 常量 | 36 | 横道起步率（人/(s·m)，按横道宽）：CJJ 37-2012（2016 年版）表 4.5.1 人行横道设计通行能力 2000～2400 人/(h绿·m) 取中值约 2200 |
| `START_ROW_SPACING` | 常量 | 38 | 并肩起步的人的横向间距（米），表 4.5.2 三级服务水平 0.7～0.8 m：一排并肩起步的人数 = ⌊宽 ÷ 它⌋ |
| `ROW_INTERVAL` | 常量 | 40 | 同一方向相邻两排起步相隔的秒数：前后约隔一个人距（按 WALK_SPEED 0.8 m），取步长的整数倍 |
| `AROUND_PARKED_AFTER` | 常量 | 46 | 被停在横道带上的车连续挡住这么多秒后从车后起步 |
| `VEHICLE_WAIT_LIMIT` | 常量 | 51 | 斑马线上车和行人轮流放行（只在有步行出行时）：一辆车在横道前为行人连续静止这么多秒后，新到的人暂停起步，横道上已有的人走完后放车 |
| `RELEASE_LIMIT` | 常量 | 53 | 放车阶段里没有车被横道上的人挡住后最长这么多秒：约 15 s 能放过一队车（饱和流量约 0.5 辆/s），之后回到行人阶段 |
| `Walker` | 接口 | 62 | 一个过街的人 |
| `CrosswalkPeople` | 接口 | 75 | 一条横道上的人：在走的按起步时刻先后排列，在等的按到达先后排列 |
| `CrosswalkStats` | 接口 | 125 | 一条横道累计的统计 |
| `CrosswalkReading` | 接口 | 137 | 选中路口一条横道的统计（Simulation.crosswalkStats），横道用节点 id + 横穿的臂标识 |
| `Pedestrians` | 类 | 149 |  |
| `personLook` | 函数 | 742 | 步行出行的人的外观编号：人的编号的散列，过街前后（人行道记录和横道记录里）相同 |

## `src/sim/engine/routing/astar.ts`（629 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `routeCostFactor` | 函数 | 25 | 车辆对一条有向路段的寻路代价系数，在 [min, max) 内，由车辆的种子和有向路段的身份 key（directedSegmentKey）确定 |
| `directedSegmentKey` | 函数 | 37 | 有向路段 d 在路网里的身份：路段 id × 2 + 方向 |
| `RouteTimes` | 接口 | 66 | 寻路用的通行时间（EdgeStats） |
| `RouteCosts` | 接口 | 71 |  |
| `RouteSearch` | 类 | 92 |  |

## `src/sim/engine/Simulation.ts`（696 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `OpCounts` | 接口 | 37 |  |
| `SimStats` | 接口 | 54 |  |
| `ModeTripStats` | 接口 | 126 | 一种出行方式的出行统计（ParcelTripStats） |
| `ParcelTripStats` | 接口 | 138 | 地块出行的统计（Simulation.tripStats） |
| `BorderTraffic` | 接口 | 151 | 一个对外出入口的累计车数（Simulation.borderTraffic） |
| `Simulation` | 类 | 160 |  |

## `src/sim/engine/trips/parcelTrips.ts`（1046 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `ModeCounts` | 接口 | 85 | 一种出行方式的累计计数（出行生成这一侧 |
| `ParcelTripCounts` | 接口 | 95 | 地块出行的累计统计（Simulation.tripStats 补上完成数等） |
| `ParcelTrips` | 类 | 138 |  |

## `src/sim/graph/nodePart.ts`（719 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `CONNECTION_LATERAL_ACCEL` | 常量 | 28 | 连接边限速公式里的侧向加速度上限（m/s²）：v = √(a × 最小半径) |
| `NodePart` | 接口 | 43 | 一个节点的连接边（几何层的连接顺序）和它们之间的冲突，打包时整段写进车道图 |
| `CrosswalkPart` | 接口 | 90 | 节点的人行横道和每条连接边穿过的横道（LaneGraph 的 crosswalk*、crossing*） |
| `SegmentPartOf` | 类型 | 111 | 路段 id → 路段的车道边数据 |
| `buildNodePart` | 函数 | 113 |  |

## `src/sim/measure.ts`（1585 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `MeasureWhat` | 类型 | 33 |  |
| `MeasureOptions` | 接口 | 35 |  |
| `CheckpointFile` | 接口 | 82 | 检查点文件内容：头部用来核对能不能续跑，state 是 captureState 的产物 |
| `CheckpointIO` | 接口 | 95 | 检查点的文件读写（v8 序列化、fs）由调用方给，本模块不依赖 Node |
| `Row` | 类型 | 101 |  |
| `RawOptions` | 类型 | 104 | 脚本传来的原始参数：`--键 值` 是字符串，不带值的开关是 true |
| `sceneNames` | 函数 | 120 |  |
| `normalizeOptions` | 函数 | 125 | 校验并转换脚本传来的参数 |
| `buildNetwork` | 函数 | 256 |  |
| `measure` | 函数 | 1553 | 按选项跑全部场景，每行调用一次 emit |

## `src/tools/RoadEditor.ts`（786 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `RoadEditor` | 类 | 56 |  |

## `src/tools/RoadTool.ts`（899 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `RoadTool` | 类 | 44 | 修路工具：直线（起点、终点）或曲线（线形自动求解，或自由子模式手放控制点），连续绘制 |

## `src/ui/store.ts`（631 行）

| 名称 | 种类 | 行号 | 说明 |
|---|---|---|---|
| `InfoPage` | 类型 | 25 | 信息视图的分页：概览是交通统计和出行率，流量和拥堵各开一个分析图层，路线说明怎么看车的路线，性能显示 App.perf() 的当前值 |
| `MenuView` | 类型 | 28 | 右上角菜单的页 |
| `ToolInfo` | 接口 | 30 |  |
| `HistoryInfo` | 接口 | 38 |  |
| `StripPart` | 接口 | 47 | 横断面示意条的一段：一个横断面元素 |
| `CrossSectionInfo` | 接口 | 56 |  |
| `RoadModeUi` | 类型 | 73 |  |
| `RoadPanelInfo` | 接口 | 75 |  |
| `JunctionLanesUi` | 类型 | 94 |  |
| `NoticeTone` | 类型 | 96 |  |
| `Notice` | 接口 | 98 |  |
| `SaveStatus` | 类型 | 108 | 自动保存状态 |
| `SimSpeedUi` | 类型 | 111 | 模拟速度档位：0 为暂停 |
| `TrafficDevStats` | 接口 | 114 | 交通子面板"开发者数据"里的数字 |
| `TrafficInfo` | 接口 | 140 | 状态栏和交通子面板用到的交通统计 |
| `BikeTrafficInfo` | 接口 | 168 | 交通面板的自行车出行一组（Simulation.bikeStats） |
| `WalkTrafficInfo` | 接口 | 187 | 交通面板的步行出行一组（Simulation.walkStats） |
| `BorderTrafficRow` | 接口 | 209 | 交通面板里一个对外出入口的一行（双幅路的两幅合成一行） |
| `CrosswalkReadingInfo` | 接口 | 219 | 一条横道的行人统计（模拟实测，Simulation.crosswalkStats），横道用横穿的臂标识 |
| `CrosswalkReadings` | 接口 | 233 | 一个路口有行人的横道的统计 |
| `VehiclePanelInfo` | 接口 | 239 | 车辆信息面板的数据（点一辆车） |
| `VehicleDetails` | 接口 | 262 | 车辆面板里的详情（VehicleInfo 的 wait 等字段折成界面用的形式） |
| `SimLoadInfo` | 接口 | 279 | 最近约 1 秒的模拟负载（SimClient.load） |
| `UiState` | 接口 | 290 |  |
| `wheelDeviceForHints` | 函数 | 396 | 操作说明按哪种设备写：手动指定的设备，自动时用最近一次识别的结果，还没识别过时按鼠标 |
| `loadSnapSettings` | 函数 | 404 | 吸附开关是玩家偏好，跨地图、跨会话记住 |
| `saveSnapSettings` | 函数 | 416 |  |
| `loadScrollMode` | 函数 | 427 | 滚动操作是玩家偏好，跨会话记住 |
| `saveScrollMode` | 函数 | 436 |  |
| `loadDevMode` | 函数 | 447 | 开发者模式记在本机 |
| `saveDevMode` | 函数 | 455 |  |
| `readDevParam` | 函数 | 464 | URL 参数 ?dev=1 打开开发者模式（并记在本机） |
| `DEMAND_STEPS` | 常量 | 469 | 交通子面板滑块的出行率档位（每分钟出行次数） |
| `DEFAULT_DEMAND` | 常量 | 470 |  |
| `loadDemandRate` | 函数 | 474 | 出行率是玩家偏好，跨会话记住 |
| `saveDemandRate` | 函数 | 483 |  |
| `MULTIPLIER_STEPS` | 常量 | 492 | 交通子面板步行倍数、自行车倍数滑块共用的档位 |
| `DEFAULT_WALK_MULTIPLIER` | 常量 | 493 |  |
| `DEFAULT_BIKE_MULTIPLIER` | 常量 | 494 |  |
| `WALK_KEY` | 常量 | 495 |  |
| `BIKE_KEY` | 常量 | 496 |  |
| `TRIP_MULTIPLIER_STEPS` | 常量 | 499 | 交通面板"出行倍数"滑块的档位（0.1～2，docs/design/trips.md"出行量"） |
| `DEFAULT_TRIP_MULTIPLIER` | 常量 | 500 |  |
| `TRIP_KEY` | 常量 | 501 |  |
| `isTripMultiplier` | 函数 | 504 | 外部读入的出行倍数是否合法：0.1～2 的数 |
| `loadTripMultiplier` | 函数 | 509 | 出行倍数是玩家偏好，跨会话记住 |
| `isMultiplier` | 函数 | 519 | 外部读入的步行倍数、自行车倍数是否合法：0～5 的数 |
| `loadMultiplier` | 函数 | 524 | 步行倍数、自行车倍数是玩家偏好，跨会话记住 |
| `saveMultiplier` | 函数 | 534 |  |
| `DEFAULT_MIX_PERCENT` | 常量 | 543 |  |
| `mixFromPercents` | 函数 | 546 | 交通组成的整数百分比换成模拟用的比例 |
| `isVehicleMixPercent` | 函数 | 551 | 外部读入的交通组成是否合法：每种车型一个非负整数百分比，和为 100 |
| `loadVehicleMix` | 函数 | 556 | 交通组成是玩家偏好，跨会话记住 |
| `saveVehicleMix` | 函数 | 566 |  |
| `useUiStore` | 常量 | 578 | UI 状态 |
