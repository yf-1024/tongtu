# 生成目录

本文由 `node scripts/gen-doc-catalog.mjs` 从代码生成，不要手改；`npm run verify-catalog` 检查它与代码一致。改了下列源文件后重新运行该命令并一起提交。

## 测试场景（`?scene=<名称>`）

出处：`src/core/testing/scenarios.ts` 的 `SCENARIOS`、`RAMP_SCENARIOS`，分档见 `src/core/testing/tier.ts`。共 52 个。

| 名称 | 说明 | 标记 |
|---|---|---|
| `continuation` | 直线延续：两条相同横断面的路段首尾相接（带 5° 折角，检查斜接） |  |
| `cross` | 十字路口：次干路 × 次干路，垂直相交（第二条路穿过第一条） |  |
| `roundabout` | 环岛：两条次干路十字相交处建 2 车道环岛（中心岛半径 20 m），4 条臂进口让行 |  |
| `roundabout1` | 环岛，1 车道环道（测量环岛通行量用，参数同 roundabout） |  |
| `tee` | T 形：支路接入主干路中间 |  |
| `wye` | Y 形：两条路段夹角 30° |  |
| `skew` | 斜交：60° 相交 |  |
| `fiveWay` | 五路路口 |  |
| `curved` | 弯道路口：关联路段都是曲线 |  |
| `mixedClass` | 不同等级：主干路（6 车道 · 中央分隔）× 支路 |  |
| `transition` | 断面过渡：主干路直线接次干路 |  |
| `laneDropAfterJunction` | 路口下游车道变少：主干路（每向 3 车道）× 次干路的十字路口，东出口 200 m 后中心对齐接次干路 （每向 2 车道），东行最右一条车道收掉 |  |
| `overpass` | 立体交叉：高架快速路跨过地面道路，不生成节点 |  |
| `ramp` | 坡道：地面路口接上高架 |  |
| `threeBoard` | 三块板十字（含非机动车道） |  |
| `oneway` | 单行道 T 形接入次干路 |  |
| `corridor` | 绿波走廊：4 车道主干路东西向穿过 5 个与次干路相交的十字路口 |  |
| `rampPair` | 一进一出：单幅快速路（3 车道，向东）上先出口、后入口，匝道远端是出入口 | 匝道 |
| `leftRamp` | 左侧出入口：单幅快速路（3 车道，向东）的左侧（中央分隔带一侧）先出口、后入口 | 匝道 |
| `weave` | 交织：入口的加速车道与下游出口的减速车道重叠，自动贯通成辅助车道 | 匝道 |
| `laneBalance` | 主线车道数增减（M5-P28）：单幅快速路向东，x = 0 处 3 → 4 车道、入口的加速车道延伸成新增车道 | 匝道 |
| `dualExpressway` | 双幅快速路：地面起步爬上高架、跨过一条主干路、弯道后落地 | 匝道 |
| `rampLoop` | 环形匝道（M5-P66）：东行高架单幅快速路跨过北行地面单幅快速路，东行左转北行走东南象限的环形匝道（出口约 270°）， 出口终点就是北行入口的起点，入口在那里与出口相切 | 匝道 |
| `rampBranch` | 匝道之间的分合流（M5-P30）：一条出口匝道分成两条、两条匝道汇成一条再进主线、一条出口匝道上先汇入再分出（交织） | 匝道 |
| `rampDouble` | 双车道变速车道（M5-P22）：单幅快速路向东，x = 900 处 2 车道出口（两条减速车道 270 m），x = 2400 处 2 车道入口 （两条加速车道 760 m，外侧一条先并入内侧） | 匝道 |
| `rampFork` | 匝道分岔节点（M5-P133）：单幅快速路向东，x = −1200 处双车道出口，匝道终点断头分成两条单车道匝道 | 匝道 |
| `doubleDeck` | 双层道路：高架沿主干路（中央绿化带）正上方走，墩在分隔带里 | 验收档 |
| `underpass` | 下穿隧道（M5.7-T1）：两条次干路在原点十字相交（信号路口） |  |
| `uturnOpening` | 掉头开口（M5-P31）：东西向 4 车道中央分隔主干路，x = −100 处南侧支路的 T 形路口禁止左转，x = 100 处一个开口 |  |
| `midCrossing` | 路段人行横道（M5-P216）：东西向 800 m 的主干路（三块板，两侧人行道），x = −100 一条斑马线，x = 100 一条行人按钮信号 |  |
| `approachWidening` | 进口道展宽（M5-P119）：东西向主干路（中央绿化带）× 南北向次干路（无分隔带）十字路口 |  |
| `cloverleafCD` | 立交样例（M5-P136）：用修路笔的连接匝道、集散车道修出，见 interchanges.ts | 匝道、验收档 |
| `turbine` |  | 匝道、验收档 |
| `directionalY` |  | 匝道、验收档 |
| `spui` | 单点菱形（M5-P189）：高架快速路与地面主干路相交，四条匝道各接单行路，合幅后汇到一个三相位信号路口，见 interchanges.ts | 匝道 |
| `parcloA` | 部分苜蓿叶 A 型（M5-P189）：出口斜匝道、入口环形匝道，被交路上两个丁字信号路口，见 interchanges.ts | 匝道 |
| `combinedCross` | 主辅路平交（M5-P159）：东西向一组（次干路加两侧单行辅路，红线间距 3 m）与南北向同样一组十字相交，交点两侧自动合幅、只有一个路口 | 匝道 |
| `mainSideRoad` | 主辅路一条路（#176）：东西向主干路加两侧单向辅路，平行开关一笔修成一条组合路段（主路 arterial-main-6，红线间距 0，分隔带 5.5 m），x = −200、300 处各一条支路横穿，各成一个路口 | 匝道 |
| `sideJoin` | 辅路接入口（#296）：东西向主辅路，北侧一条支路在 x = 0 丁字接上来，只接这一侧辅路 |  |
| `sideJoinCross` | 十字辅路接入口（#347）：东西向主辅路，一条支路从南北方向在 x = 0 穿过，两侧各一个接入口 |  |
| `sideRoadOpening` |  | 匝道 |
| `sideRoadLanes` | 主辅路进出口的变速车道（#137、#361）：快速路主路加两侧单向辅路，分隔带 6 m | 匝道 |
| `sideRoadMedian45` | 窄分隔带的进出口（#387）：位置同 sideRoadLanes | 匝道 |
| `sideRoadMedian20` |  | 匝道 |
| `expresswayAtGrade` | 快速路平交（#177）：东西向快速路主路加两侧单向辅路，修成一条组合路段（红线间距 3 m） | 匝道 |
| `mainSideUnderpass` | 主路下穿辅路平交（#179）：东西向主干路加两侧单向辅路一条组合路段，x = 150 处一条次干路横穿 | 匝道 |
| `mainSideConvert` | 已有路换成主辅路（#245）：东西向主干路（6 车道）在两个次干路路口之间整条换成两侧主辅路，主路车道不动，两端路口一起重建 |  |
| `interchangeSites` | 立交模板的选址（M5-P192）：东西向双幅快速路高 9 m，在 x = −2400、−800 跨过两条地面主干路，在 x = 1600 跨过地面上的南北向双幅快速路 |  |
| `underpassSite` | 下穿式立交的选址（M5.7-T6）：东西向双幅快速路在 x = −700 起以约 2.5% 降到 −7 m、从 x = 0 的地面主干路下面穿过、在 x = 700 升回地面 |  |
| `demo` | 示例城市（开局默认的路网）：读仓库里的快照文件，不逐条修路 | 匝道、验收档 |
| `hills` | 丘陵地形上的一条贴地路：两端按各自位置的地面高度 |  |
| `river` | 水乡平原上的一条河：沿 y = 0 从左岸、右岸各修一条贴地的路，停在离岸 40 m 处，两条路之间隔着河 |  |

## 内置横断面预设

出处：`src/core/network/crossSections.ts` 的 `BUILTIN_CROSS_SECTIONS`，顺序与修路面板一致。宽度单位米；元素从左到右，→ 为 forward，← 为 backward，数字是宽度。共 32 个。

| id | 分类 | 名称 | 总宽 | 限速 km/h | 机动车道数 | 标记 | 元素 |
|---|---|---|---|---|---|---|---|
| `local-oneway-1` | local | 单行 1 车道 · 机非混行 | 8 | 20 | 1 |  | 人行道2 机动车道→4 人行道2 |
| `local-2` | local | 2 车道 | 16 | 30 | 2 |  | 人行道2 非机动车道←2.5 机动车道←3.5 机动车道→3.5 非机动车道→2.5 人行道2 |
| `local-oneway-2` | local | 单行 2 车道 | 16 | 40 | 2 |  | 人行道3 机动车道→3.5 机动车道→3.5 非机动车道→3 人行道3 |
| `collector-4` | collector | 4 车道 | 24 | 40 | 4 |  | 人行道2.5 非机动车道←2.5 机动车道←3.5 机动车道←3.5 机动车道→3.5 机动车道→3.5 非机动车道→2.5 人行道2.5 |
| `collector-3board-4` | collector | 4 车道 · 机非分隔 | 32 | 50 | 4 |  | 人行道3.5 非机动车道←3.5 路肩/缘带0.25 绿化带1.5 路肩/缘带0.25 机动车道←3.5 机动车道←3.5 机动车道→3.5 机动车道→3.5 路肩/缘带0.25 绿化带1.5 路肩/缘带0.25 非机动车道→3.5 人行道3.5 |
| `arterial-3board-6-barrier` | arterial | 6 车道 · 中央护栏 + 机非分隔 | 40 | 50 | 6 |  | 人行道3.5 非机动车道←3.5 路肩/缘带0.25 绿化带1.5 路肩/缘带0.25 机动车道←3.5 机动车道←3.5 机动车道←3.5 路肩/缘带0.25 隔离墩0.5 路肩/缘带0.25 机动车道→3.5 机动车道→3.5 机动车道→3.5 路肩/缘带0.25 绿化带1.5 路肩/缘带0.25 非机动车道→3.5 人行道3.5 |
| `arterial-4board-6` | arterial | 6 车道 · 中央分隔 + 机非分隔 | 48 | 60 | 6 |  | 人行道5 非机动车道←3.5 路肩/缘带0.5 绿化带1.5 路肩/缘带0.5 机动车道←3.5 机动车道←3.5 机动车道←3.5 路肩/缘带0.5 绿化带4 路肩/缘带0.5 机动车道→3.5 机动车道→3.5 机动车道→3.5 路肩/缘带0.5 绿化带1.5 路肩/缘带0.5 非机动车道→3.5 人行道5 |
| `arterial-4board-8` | arterial | 8 车道 · 中央分隔 + 机非分隔 | 56 | 60 | 8 |  | 人行道5 非机动车道←3.5 路肩/缘带0.5 绿化带1.5 路肩/缘带0.5 机动车道←3.5 机动车道←3.5 机动车道←3.5 机动车道←3.5 路肩/缘带0.5 绿化带5 路肩/缘带0.5 机动车道→3.5 机动车道→3.5 机动车道→3.5 机动车道→3.5 路肩/缘带0.5 绿化带1.5 路肩/缘带0.5 非机动车道→3.5 人行道5 |
| `expressway-1way-2-12m` | expressway | 单幅 2 车道 | 12 | 80 | 2 |  | 隔离墩0.5 路肩/缘带0.5 机动车道→3.75 机动车道→3.75 路肩/缘带3 隔离墩0.5 |
| `expressway-1way-3` | expressway | 单幅 3 车道 | 16 | 80 | 3 |  | 隔离墩0.5 路肩/缘带0.75 机动车道→3.75 机动车道→3.75 机动车道→3.75 路肩/缘带3 隔离墩0.5 |
| `expressway-1way-4-20m` | expressway | 单幅 4 车道 | 20 | 80 | 4 |  | 隔离墩0.5 路肩/缘带1 机动车道→3.75 机动车道→3.75 机动车道→3.75 机动车道→3.75 路肩/缘带3 隔离墩0.5 |
| `highway-1way-2` | highway | 单幅 2 车道 | 12 | 120 | 2 |  | 隔离墩0.5 路肩/缘带0.75 机动车道→3.75 机动车道→3.75 路肩/缘带2.5 隔离墩0.75 |
| `highway-1way-3` | highway | 单幅 3 车道 | 16 | 120 | 3 |  | 隔离墩0.5 路肩/缘带0.75 机动车道→3.75 机动车道→3.75 机动车道→3.75 路肩/缘带2.75 隔离墩0.75 |
| `highway-1way-4` | highway | 单幅 4 车道 | 20 | 120 | 4 |  | 隔离墩0.5 路肩/缘带0.75 机动车道→3.75 机动车道→3.75 机动车道→3.75 机动车道→3.75 路肩/缘带3 隔离墩0.75 |
| `ramp-1-8m` | ramp | 1 车道 | 8 | 40 | 1 |  | 隔离墩0.5 路肩/缘带1.625 机动车道→3.75 路肩/缘带1.625 隔离墩0.5 |
| `ramp-2-12m` | ramp | 2 车道 | 12 | 50 | 2 |  | 隔离墩0.5 路肩/缘带1.75 机动车道→3.75 机动车道→3.75 路肩/缘带1.75 隔离墩0.5 |
| `cd-1` | ramp | 集散 1 车道 | 8 | 50 | 1 |  | 隔离墩0.5 路肩/缘带1.625 机动车道→3.75 路肩/缘带1.625 隔离墩0.5 |
| `cd-2` | ramp | 集散 2 车道 | 12 | 50 | 2 |  | 隔离墩0.5 路肩/缘带1.75 机动车道→3.75 机动车道→3.75 路肩/缘带1.75 隔离墩0.5 |
| `arterial-main-6` | arterial | 主路 6 车道 | 32 | 60 | 6 |  | 绿化带2.5 路肩/缘带0.5 机动车道←3.5 机动车道←3.5 机动车道←3.5 路肩/缘带0.5 绿化带4 路肩/缘带0.5 机动车道→3.5 机动车道→3.5 机动车道→3.5 路肩/缘带0.5 绿化带2.5 |
| `collector-main-4` | collector | 主路 4 车道 | 24 | 40 | 4 |  | 绿化带4.75 路肩/缘带0.25 机动车道←3.5 机动车道←3.5 机动车道→3.5 机动车道→3.5 路肩/缘带0.25 绿化带4.75 |
| `arterial-main-6-barrier` | arterial | 主路 6 车道 · 中央护栏 | 32 | 50 | 6 |  | 绿化带4.75 路肩/缘带0.25 机动车道←3.5 机动车道←3.5 机动车道←3.5 路肩/缘带0.25 隔离墩0.5 路肩/缘带0.25 机动车道→3.5 机动车道→3.5 机动车道→3.5 路肩/缘带0.25 绿化带4.75 |
| `arterial-main-8` | arterial | 主路 8 车道 | 40 | 60 | 8 |  | 绿化带2.5 路肩/缘带0.5 机动车道←3.5 机动车道←3.5 机动车道←3.5 机动车道←3.5 路肩/缘带0.5 绿化带5 路肩/缘带0.5 机动车道→3.5 机动车道→3.5 机动车道→3.5 机动车道→3.5 路肩/缘带0.5 绿化带2.5 |
| `expressway-main-6` | expressway | 主路 6 车道 | 32 | 80 | 6 |  | 绿化带3 路肩/缘带0.5 机动车道←3.75 机动车道←3.75 机动车道←3.75 路肩/缘带0.75 隔离墩1 路肩/缘带0.75 机动车道→3.75 机动车道→3.75 机动车道→3.75 路肩/缘带0.5 绿化带3 |
| `expressway-6` | expressway | 6 车道 | 32 | 80 | 6 | 旧存档专用 | 隔离墩0.5 路肩/缘带3 机动车道←3.75 机动车道←3.75 机动车道←3.75 路肩/缘带0.75 隔离墩1 路肩/缘带0.75 机动车道→3.75 机动车道→3.75 机动车道→3.75 路肩/缘带3 隔离墩0.5 |
| `expressway-1way-2` | expressway | 单幅 2 车道 | 16 | 80 | 2 | 旧存档专用 | 隔离墩0.5 路肩/缘带4.5 机动车道→3.75 机动车道→3.75 路肩/缘带3 隔离墩0.5 |
| `expressway-1way-4` | expressway | 单幅 4 车道 | 24 | 80 | 4 | 旧存档专用 | 隔离墩0.5 路肩/缘带5 机动车道→3.75 机动车道→3.75 机动车道→3.75 机动车道→3.75 路肩/缘带3 隔离墩0.5 |
| `ramp-2` | ramp | 2 车道 | 16 | 50 | 2 | 旧存档专用 | 隔离墩0.5 路肩/缘带3.75 机动车道→3.75 机动车道→3.75 路肩/缘带3.75 隔离墩0.5 |
| `ramp-1` | ramp | 1 车道 | 8 | 40 | 1 | 旧存档专用 | 隔离墩0.5 路肩/缘带1.5 机动车道→4 路肩/缘带1.5 隔离墩0.5 |
| `ring-1` | local | 环道 1 车道 | 8 | 30 | 1 | 不进面板 | 绿化带0.3 机动车道→4.5 人行道3.2 |
| `ring-2` | local | 环道 2 车道 | 12 | 30 | 2 | 不进面板 | 绿化带0.3 机动车道→4.2 机动车道→4.2 人行道3.3 |
| `collector-4-32m` | collector | 4 车道 | 32 | 40 | 4 | 旧存档专用 | 人行道3 绿化带3.5 非机动车道←2.5 机动车道←3.5 机动车道←3.5 机动车道→3.5 机动车道→3.5 非机动车道→2.5 绿化带3.5 人行道3 |
| `arterial-3board-6` | arterial | 6 车道 · 机非分隔 | 40 | 50 | 6 | 旧存档专用 | 人行道4 非机动车道←3.5 路肩/缘带0.25 绿化带1.5 路肩/缘带0.25 机动车道←3.5 机动车道←3.5 机动车道←3.5 机动车道→3.5 机动车道→3.5 机动车道→3.5 路肩/缘带0.25 绿化带1.5 路肩/缘带0.25 非机动车道→3.5 人行道4 |

## 模拟配置默认值

出处：`src/sim/engine/config.ts` 的 `DEFAULT_CONFIG`（字段含义见 `SimConfig`）。固定步长 `STEP_SECONDS` = 0.1 s。共 101 项。

| 字段 | 默认值 | 说明 |
|---|---|---|
| `demandPerMinute` | `60` | 总出行率（每分钟出行次数） |
| `vehicleMix` | `[1,0,0,0]` | 交通组成：小客车、小货车、大货车、大客车的比例（按总和归一化） |
| `uturnShare` | `0` | 掉头出行占小客车出行的比例（0～1）：这类出行从起点先开到某个有掉头连接的路口或掉头开口、掉头，再去终点（routing/viaRoute.ts） |
| `walkMultiplier` | `0` | 步行倍数：步行出行率 = 它 × demandPerMinute（docs/modules/walk-trips.md），只在模拟行人（pedestrians）时有效 |
| `bikeMultiplier` | `0` | 自行车倍数：自行车出行率 = 它 × demandPerMinute（docs/modules/bikes.md"自行车出行"），只在车道图有自行车能骑的车道时有效 |
| `uturnMaxLegSegments` | `10` | 掉头出行里，起点到掉头点这一段最多经过的有向路段数 |
| `idmDecel` | `2` | IDM：舒适减速度（m/s²）、最小间距（米）、加速度指数 |
| `idmMinGap` | `2` | IDM：舒适减速度（m/s²）、最小间距（米）、加速度指数 |
| `idmDelta` | `4` | IDM：舒适减速度（m/s²）、最小间距（米）、加速度指数 |
| `idmHeadway` | `1.2` | IDM 车头时距（秒）的基准值 |
| `headwaySpread` | `0.1` | IDM 车头时距（秒）的基准值 |
| `speedFactorMin` | `0.9` | 期望速度系数的范围：v0 = 边限速 × 系数 |
| `speedFactorMax` | `1.1` | 期望速度系数的范围：v0 = 边限速 × 系数 |
| `leaderRangeMin` | `150` | 找前车的最小查找距离（米）和按车速计算的查找时间（秒） |
| `leaderRangeTime` | `6` | 找前车的最小查找距离（米）和按车速计算的查找时间（秒） |
| `routeFactorSpread` | `0.15` | 寻路：每辆车对每条有向路段的代价系数在 1 ± routeFactorSpread 内（routing/astar.ts 的 routeCostFactor） |
| `routeMinSpeed` | `0.2` | 寻路：代价里使用的最低车速（m/s） |
| `turnPenaltyLeft` | `6` | 寻路：转向惩罚（秒） |
| `turnPenaltyStraight` | `3` | 寻路：转向惩罚（秒） |
| `turnPenaltyRight` | `2` | 寻路：转向惩罚（秒） |
| `turnPenaltyUturn` | `10` | 掉头的惩罚最大：只有终点在身后、或走错车道后，掉头才比绕行便宜 |
| `turnPenaltyShortLane` | `10` | 寻路：短进口道惩罚（秒，每条来不及换完的车道 |
| `rerouteInterval` | `180` | 定期重新寻路的间隔（秒） |
| `rerouteJitter` | `0.2` | 定期重新寻路的间隔（秒） |
| `waitSpeed` | `0.5` | 车速低于 waitSpeed 持续 waitReroute 秒时重新寻路 |
| `waitReroute` | `120` | 车速低于 waitSpeed 持续 waitReroute 秒时重新寻路 |
| `rerouteMinGain` | `20` | 换路阈值：途中重新寻路时，新路线比原路线剩下部分的代价至少省 max(rerouteMinGainRatio × 原代价, rerouteMinGain 秒) 才换， 否则沿原路线走，免得为几秒钟在两条路之间来回换 |
| `rerouteMinGainRatio` | `0.1` | 换路阈值：途中重新寻路时，新路线比原路线剩下部分的代价至少省 max(rerouteMinGainRatio × 原代价, rerouteMinGain 秒) 才换， 否则沿原路线走，免得为几秒钟在两条路之间来回换 |
| `routeBoundRefresh` | `10` | 寻路启发值用的按终点下界表（routing/goalBounds.ts）沿用多少秒，过期后用到时按当时的通行时间重算 |
| `routeBudget` | `50` | 每步最多计算的路线数 |
| `gatewayQueueLimit` | `500` | 每个出入口排队的出行数上限，超出的出行丢弃并计数 |
| `doorExitSpeed` | `4` | 从门驶出的车汇入最右车道时的车速（m/s，右转出门） |
| `vehicleLimit` | `6000` | 路网里的机动车数上限：到了以后从门出发的出行留在门内排队（docs/design/trips.md"规模"，按满图约 5800 辆高峰车辆取整） |
| `tripMultiplier` | `1` | 出行倍数：乘在全部地块出行、货运和过境车流上（交通面板"出行倍数"，docs/design/trips.md"出行量"） |
| `edgeStatsTau` | `30` | 边统计：车速、流量滑动平均的时间常数（秒）和更新间隔（秒） |
| `edgeStatsInterval` | `1` | 边统计：车速、流量滑动平均的时间常数（秒）和更新间隔（秒） |
| `junctionRule` | `"firstCome"` | 无信号路口的交叉冲突怎样决定先后（junction/arrival.ts）： 'firstCome' 先到先走，预计到达冲突点的时间相差不到 junctionTieTime 时才按让行规则 |
| `autoSignals` | `true` | 按道路等级自动装的信号灯（JunctionGeometry.control 的 auto 为真）是否启用（docs/modules/junction-signals.md） |
| `pedestrians` | `true` | 是否模拟行人过街（docs/modules/pedestrians.md）：启用的信号路口里的人行横道按过街流量生成过街的人，穿过横道的车辆让行 |
| `pedestrianClearance` | `1.5` | 行人占用的横向范围：连接边路径在横道上经过的横向区间两侧各加这么宽（米），约为半个车身宽加行人与车的间隔 |
| `pedestrianTimeMargin` | `1` | 停止线前判定放行时，车辆驶过横道的时间窗口前后各加的余量（秒） |
| `stopSignRouteDelay` | `3` | 寻路：停车让行的进口多算的等待（秒） |
| `junctionTieTime` | `2` | 先到先走：两车预计到达同一冲突点的时间相差不到此值（秒）时按让行规则决定先后 |
| `junctionTimeMargin` | `2` | 路口：放行条件里到达冲突点时间前后的余量（秒） |
| `junctionRequestMargin` | `20` | 路口：距停止线不到"制动距离 v²/(2b) + 此值"（米）时申请进入 |
| `junctionLookahead` | `8` | 路口：距停止线不到"车速 × 此值"（秒）时登记为将要到达的车，供其他进口判断 |
| `junctionCommitDecel` | `3` | 路口：没有获准的车按此减速度（m/s²）也来不及在停止线前停下时视为已承诺 |
| `junctionSlowAccel` | `0.7` | 路口：估计最晚离开冲突点的时间时，加速度按 a × 此系数计算 |
| `junctionGuardBuffer` | `1.5` | 路口里的避让：在冲突点前多远（米）停下 |
| `permissiveHoldMax` | `2` | 许可左转：每条机动车左转连接最多几辆车驶入路口、在等待点前等对向空档（holds.ts） |
| `permissiveHoldMargin` | `1` | 许可左转：路口里在等待点前等着的车，放行条件里的时间余量（秒），代替 junctionTimeMargin |
| `deadlockWait` | `20` | 防死锁兜底：路口里没有车在移动、连续因冲突等待超过此时间（秒）的车先走（排队、等出口腾位的时间不算） |
| `gridlockWait` | `120` | 等出口太久的车离开（gridlock.ts）：停在停止线前等出口、junctionWait（不含等灯、等行人）超过此时间（秒）的车移除 |
| `bikeSpacing` | `40` | 路网里自行车总数上限的车道长度（米/辆）：上限 = 非机动车道各列总长 ÷ 此值（biking.ts） |
| `uturnForceWait` | `15` | 掉头开口处的掉头车在开口前等待超过此时间（秒）后强行插入：上游的直行车不再驶入开口，让掉头车过去（M5.7-P19a） |
| `gridlockCheckInterval` | `5` | 等出口太久的车离开：每隔多少秒检查一次（模拟秒） |
| `junctionSlowSpeed` | `4.166666666666667` | 依次交替通行：连接边上有车速低于此值（m/s）的车，视为这个方向在排队或缓慢通过 |
| `junctionTurnWait` | `5` | 依次交替通行（合流冲突）：不按道路等级分主次的合流里，一侧的车等待超过此时间（秒）时两侧交替放行 |
| `junctionMarginShrinkStart` | `10` | 主干路优先时，等待超过 junctionMarginShrinkStart 秒后，时间余量从 junctionTimeMargin 线性减小， 到 junctionMarginShrinkEnd 秒时减到 junctionMarginMin（秒） |
| `junctionMarginShrinkEnd` | `40` | 主干路优先时，等待超过 junctionMarginShrinkStart 秒后，时间余量从 junctionTimeMargin 线性减小， 到 junctionMarginShrinkEnd 秒时减到 junctionMarginMin（秒） |
| `junctionMarginMin` | `1` | 主干路优先时，等待超过 junctionMarginShrinkStart 秒后，时间余量从 junctionTimeMargin 线性减小， 到 junctionMarginShrinkEnd 秒时减到 junctionMarginMin（秒） |
| `junctionSignShrinkStart` | `10` | 让行标志决定的冲突里，让行一方的时间余量随等待时间减小（两种 junctionRule 都生效）：等待超过 junctionSignShrinkStart 秒后 从 junctionTimeMargin 线性减小，到 junctionSignShrinkEnd 秒时减到 junctionSignMarginMin（秒） |
| `junctionSignShrinkEnd` | `40` | 让行标志决定的冲突里，让行一方的时间余量随等待时间减小（两种 junctionRule 都生效）：等待超过 junctionSignShrinkStart 秒后 从 junctionTimeMargin 线性减小，到 junctionSignShrinkEnd 秒时减到 junctionSignMarginMin（秒） |
| `junctionSignMarginMin` | `1` | 让行标志决定的冲突里，让行一方的时间余量随等待时间减小（两种 junctionRule 都生效）：等待超过 junctionSignShrinkStart 秒后 从 junctionTimeMargin 线性减小，到 junctionSignShrinkEnd 秒时减到 junctionSignMarginMin（秒） |
| `junctionSignTurnWait` | `30` | 让行标志决定的冲突里，优先一方在冲突点上游有车速低于 junctionSlowSpeed 的车（慢行或排队）、让行一方等待超过此时间（秒）时， 两侧依次交替通过（junction/alternate.ts） |
| `junctionSignMaxWait` | `90` | 让行一方等待超过此时间（秒，计法同 junctionSignTurnWait）时，优先一方不慢也交替一辆：主路转弯车流比 junctionSlowSpeed 稍快且连续不断时，支路车找不到空档又等不到交替 |
| `junctionBikeWait` | `30` | 无信号路口里机动车为冲突在停止线前累计等待超过此时间（秒）后，不再避让还没承诺的自行车，只避让已承诺的（M5-124）： 自行车流连续时先到先走下机动车找不到空档 |
| `junctionBikeHold` | `10` | 同一进口车道上有车等满 junctionBikeWait 后，这条车道的车在此时间内（秒）也要求自行车让行，让排队的车一起通过 |
| `junctionBodyWidth` | `1.8` | 变道时车身横向余量用的车宽（米，laneChanger.ts，不分车型） |
| `junctionMinSin` | `0.3` | 交叉冲突点占用范围 (wo/2 + (ws/2)\|cos θ\|) / sin θ（junction/bodyWidth.ts）里 sin θ 的下限 |
| `mobilPoliteness` | `0.2` | 自由变道（MOBIL）：礼让系数、加速度增益阈值（m/s²）、安全减速度（m/s²） |
| `mobilThreshold` | `0.1` | 自由变道（MOBIL）：礼让系数、加速度增益阈值（m/s²）、安全减速度（m/s²） |
| `mobilSafeDecel` | `4` | 自由变道（MOBIL）：礼让系数、加速度增益阈值（m/s²）、安全减速度（m/s²） |
| `keepRightBias` | `0.3` | 靠右行驶：自由变道向左时收益要大于 mobilThreshold + 此值，向右时大于 mobilThreshold − 此值（m/s²） |
| `truckKeepRightBias` | `1.6` | 货车（小货车、大货车）的靠右偏好，取代 keepRightBias（《道路交通安全法实施条例》第四十四条，GB 5768.2-2022 第 6.30 条 "货车靠右行驶"）：向左只在被前车明显拖慢时（必要的超车），向右在略有损失时也换 |
| `noRightPassSpeed` | `8.333333333333334` | 不从右侧超车：左前车比本车慢、且车速高于此值（m/s）时，本车的加速度不超过以左前车为前车算出的 IDM 加速度 |
| `freeLaneChangeInterval` | `0.5` | 自由变道（MOBIL）每辆车每隔这么久（秒）判定一次，按槽位错开 |
| `mandatorySafeDecel` | `6` | 强制变道：越接近实线区，安全减速度从 mobilSafeDecel 逐渐放宽到这个值（m/s²） |
| `mandatoryDistance` | `100` | 强制变道从实线区之前"此值 + mandatoryPerLane × 需要跨越的车道数"（米）处开始 |
| `mandatoryPerLane` | `60` | 强制变道从实线区之前"此值 + mandatoryPerLane × 需要跨越的车道数"（米）处开始 |
| `mandatoryGiveUpTime` | `60` | 普通强制变道的车车速低于 mandatoryStillSpeed 连续找不到间隙超过这个时长（秒）时放弃这条路段上的变道， 沿当前车道开到路口，按走错车道改路线 |
| `mandatoryStillSpeed` | `0.5` | 判定"近乎静止"的车速上限（m/s），用于 mandatoryGiveUpTime |
| `laneChangeCooldown` | `3` | 变道后的冷却时间（秒） |
| `bikeTurnColumnRange` | `100` | 自行车按转向换列：离车道末端不到这个距离（米）时，右转的车向右、左转的车向左换列 |
| `bikeTurnColumnBias` | `1.5` | 自行车按转向换列的收益加成（m/s²）：加在往转向一侧换列的收益上、从另一侧换列的收益里减去 |
| `rampYieldDecel` | `1.5` | 加速车道汇入（docs/modules/ramp-driving.md"加速车道汇入"）：判定换入主线时，主线后车按 IDM 的减速度不得超过此值（m/s²） |
| `zipperSpeed` | `5` | 依次交替汇入（实施条例第五十三条）：主线后车车速低于 zipperSpeed（m/s）、汇入车在加速车道上停等超过 zipperWait 秒时， 主线上汇入位置后方最近的一辆车把汇入车当作前车让行 |
| `zipperWait` | `3` | 依次交替汇入（实施条例第五十三条）：主线后车车速低于 zipperSpeed（m/s）、汇入车在加速车道上停等超过 zipperWait 秒时， 主线上汇入位置后方最近的一辆车把汇入车当作前车让行 |
| `laneDropYieldDecel` | `3` | 变宽点收掉的车道等车道尽头（不是加速车道）上的强制变道（docs/modules/ramp-driving.md"车道变少"）：除 IDM 外也接受运动学条件， 其中后车的减速度随紧急程度从 rampYieldDecel 放宽到此值（m/s²），换过去后新后车按它减速 |
| `laneDropZipperSpeed` | `8.333333333333334` | 变宽点收掉的车道等车道尽头上的依次交替：车在尽头停等超过 zipperWait、旁边车道上的后车车速低于此值（m/s）、按 laneDropYieldDecel 停得下时，后车让它（实施条例第五十三条"车道减少的路段…缓慢行驶时，依次交替通行"） |
| `exitYieldMinSpeed` | `8.333333333333334` | 快速路主线上分流前的强制变道（docs/modules/ramp-driving.md"出口排队"）：为了换到另一条主线车道而主动减速（让到目标车道某辆车后方、 按目标车道上的前车减速）时，车速不降到此值（m/s）以下 |
| `weaveYieldDecel` | `0.5` | 交织段（docs/modules/ramp-driving.md"交织"）上分流前要换道的车，为换道主动减速（让到目标车道某辆车后方、按目标车道前车减速）时 车速不低于 max(weaveMinSpeed, √(2 × weaveYieldDecel × 离变道期限的距离))：越接近期限越慢，不在强制变道起点停等 |
| `weaveMinSpeed` | `2` | 交织段（docs/modules/ramp-driving.md"交织"）上分流前要换道的车，为换道主动减速（让到目标车道某辆车后方、按目标车道前车减速）时 车速不低于 max(weaveMinSpeed, √(2 × weaveYieldDecel × 离变道期限的距离))：越接近期限越慢，不在强制变道起点停等 |
| `exitEarlyDistance` | `2200` | 快速路、高速公路分流前提早靠向出口一侧（docs/modules/ramp-driving.md"驶出"）：要跨 2 条以上车道才接得上分流后路线的车， 离变道期限（减速车道变道窗口终点）不到此值（米）、还没到强制变道起点时，就按交织段的安全条件往出口一侧换，不为此减速 |
| `turnEarlyDistance` | `300` | 城市道路要转弯的车提前往目标车道换（docs/modules/lane-change.md）：离变道期限不到"turnEarlyDistance + turnEarlyPerLane × 要跨越的车道数"（米）、 还没到强制变道起点时，有舒适的空档就换，一次一条、不减速 |
| `turnEarlyPerLane` | `100` | 城市道路要转弯的车提前往目标车道换（docs/modules/lane-change.md）：离变道期限不到"turnEarlyDistance + turnEarlyPerLane × 要跨越的车道数"（米）、 还没到强制变道起点时，有舒适的空档就换，一次一条、不减速 |
| `exitQueueSpeed` | `4.166666666666667` | 出口排队：减速车道和它上游的最右车道上车速低于此值（m/s）、首尾相接的车算排队，要下匝道的车提前到排队车尾之前变道 |
| `laneChangeOffsetDistance` | `30` | 变道后的横向偏移（只用于显示）按"行驶 laneChangeOffsetDistance 米"和"经过 laneChangeOffsetTime 秒"中先到的一个线性衰减到 0： 每步取两种衰减量的较大者 |
| `laneChangeOffsetTime` | `3.5` | 变道后的横向偏移（只用于显示）按"行驶 laneChangeOffsetDistance 米"和"经过 laneChangeOffsetTime 秒"中先到的一个线性衰减到 0： 每步取两种衰减量的较大者 |
| `recentTripWindow` | `300` | 统计里的平均出行时间只算最近这么长的模拟时间（秒）内完成的出行 |
| `debugInvariants` | `false` | 调试：每一步检查不变量并计数（invariants.ts），测试里打开 |
