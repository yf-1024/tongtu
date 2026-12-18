# 术语表

一个概念一个词。每条一句话定义，链到定义所在的页或代码；展开的解释在被链接处。"别名"是不再使用的叫法，列出来便于检索。新词在引入它的同一次提交里加一条。写法规则见 [docs/AGENTS.md](AGENTS.md)。

## 路网数据

提示给玩家看时不写节点、路段的编号：用方位（"东进口"）、"这条路"、"这个路口"、"相连的路"，需要时用路名。下表是内部词与玩家说法的对照。

| 内部词 | 玩家说法 |
| --- | --- |
| 节点 | 路口（3 条及以上的路相接）、这个点（分合流点、分幅点等）、路的端点 |
| 路段 | 这条路、相连的路、东进口 |
| 路名（`RoadSegment.name`） | 人民路、建设大道；见[道路命名](design/road-names.md) |
| 臂 | 这个方向的路、进口 |
| 对外出入口（面板标题里的编号） | 对外出入口 |

- **节点**：路网里的点，有位置、高程和关联路段。类型由几何层判定。见 [network](modules/network.md)、[architecture.md §7](architecture.md#7-路网模型)。
- **路段**：连接两个节点的三次贝塞尔曲线，方向 start → end，带一个横断面。别名：道路段、segment。见 [network](modules/network.md)。
- **横断面**：路段垂直于行车方向的元素列表（车道、路肩、分隔带等），从左到右（面向 start → end）排列。别名：断面、剖面。见 [network](modules/network.md)。
- **默认道路**：修路面板列出的内置横断面预设（`PANEL_CROSS_SECTIONS`），每个预设对应一种修路需求。别名：内置预设。见 [road-presets](design/road-presets.md)。
- **红线宽度**：横断面总宽度，必须是格（`CELL_SIZE` = 8 m）的整数倍；单幅快速路、高速公路和匝道可以是半格。别名：路幅宽。见 [network](modules/network.md)。
- **自定义横断面**：玩家自己组合的横断面，id 为 `custom-N`，注册后内容不变，只存在当前存档里；只能是支路、次干路、主干路。别名：我的预设。见 [cross-sections](modules/cross-sections.md#自定义横断面)、[横断面编辑器](modules/section-editor.md)。
- **格**：规划长度单位，8 m（`src/core/units.ts` 的 `CELL_SIZE`）。别名：格子、网格单位。
- **改横断面、套用**：编辑模式选中一条路后把一份横断面（通常是存好的自定义预设）换到已建道路上；范围可选整条路、只这一段、所有用了同一横断面的路，预览后一次变更集、一步撤销。见 [横断面编辑器](modules/section-editor.md#套用到已建道路)。
- **有效横断面**：基本横断面加附加车道和进口道展宽的新车道，路段的车道、条带、宽度一律用它（`segmentProfile`）。见 [network](modules/network.md)。
- **变更集**：对路网的一次修改，由新增、删除、修改三部分组成，可求逆；路网只能通过它修改。别名：Changeset、命令。见 [network](modules/network.md)、[architecture.md §6](architecture.md#6-修改与撤销规则)。
- **规划函数**：读路网、返回变更集或错误的纯函数（`planAddRoad` 等），不改路网。见 [network](modules/network.md)。
- **接缝**：只连两段路的节点；拆路、续画时跨接缝合成一段，路段 id 会变，由变更集的 `splits`、`merges` 记录去向。见 [network](modules/network.md)。
- **车道连接**：路口里进口车道到出口车道的对应关系；节点上的 `laneLinks` 是玩家的覆盖，没有覆盖时自动生成。别名：车道链接、流向。见 [geometry](modules/geometry.md)、[network](modules/network.md)。
- **路链**：度数为 2、横断面相同、切向连续的连续路段，重画和拖动以它为单位。见 [plan-blocker](modules/plan-blocker.md)。
- **一条路、分段点**：玩家眼里的一条路是两个路口（含断头、分合流点、合幅点、分幅点、分段点）之间横断面一致的一串路段，点一下选中整条；分段点是玩家在路上放的 2 臂节点（`RoadNode.splitPoint`），把一条路分成两条分别设置。见 [road-rules](design/road-rules.md)、[split-point](modules/split-point.md)。
- **环岛、环道**：平面无信号环岛由一圈单向环道路段组成，路段带 `RoadSegment.ring`，臂在环上接成 T 形路口、进口让行；环岛 id 是第一条环道路段的 id。画面（中心岛、导流线、横道位置）见 [roundabout-render](modules/roundabout-render.md)。数据和规划见 [roundabout](modules/roundabout.md)。
- **分向岛导流线**：环岛进口臂上两个方向车道之间的三角形标线区（边缘线加 V 形线），第一版代替实体分向岛。见 [roundabout-render](modules/roundabout-render.md)。
- **弯点**：重画路链时玩家在路链中间指定的经过点，相邻弯点之间按相切圆弧求线形。见 [road-planning](modules/road-planning.md)、[tools](modules/tools.md)。
- **线形数据**：修路、修匝道时浮动标签给出的长度、方向、转角、圆心角、最小半径、坡度、净空；普通路由 `measureRoad` 算，匝道由 `planRamp` 结果的 `shape` 给出。见 [snapping](modules/snapping.md)、[tools](modules/tools.md)。
- **规范对照**：线形数据与国内规范的一般值、极限值比较的档位（不低于一般值、低于一般值、低于极限值）和提示句子，阈值只有 `alignment.ts` 一份，规划与标签共用。见 [network](modules/network.md)。
- **变坡点、竖曲线**：节点高程是变坡点高程；2 条臂的延续或变宽节点处两侧坡度不同时自动加竖曲线（抛物线），长度取 CJJ 37 表 6.3.6 / JTG/T D21 表 8.3.3 的规范值，放不下就缩短，不存数据。见 [network](modules/network.md)、[geometry](modules/geometry.md)。
- **净空**：立体交叉处两条道路的高差；规划里不小于 `MIN_CLEARANCE`，浮动标签给出与已有道路的最小净空。见 [snapping](modules/snapping.md)。
- **道路快照**：玩家手动存下的一份现场：路网加交通设置和镜头，存在本地存储或导出为 `.json` 文件，不含车辆；与模拟发给渲染层的车辆快照不是一回事。见 [save](modules/save.md)。

## 几何

- **节点类型**：几何层按关联路段数、横断面和折角给节点判定的类型（`JunctionKind`）：断头、延续、变宽点、分流、合流、分幅点、匝道分岔节点、路口。见 [geometry](modules/geometry.md)、`src/core/geometry/types.ts`。
- **路口**：`kind` 为 `junction` 且至少 3 条臂的节点，只有它才有路口路面、停止线、控制方式和车道连接覆盖；判断一律用 `isIntersection`。别名：平面路口、交叉口。见 [architecture.md §7](architecture.md#7-路网模型)。
- **掉头开口**：路段中间带 `uturnOpening` 的 2 臂节点，车辆在这里掉头、让对向来车，中央分隔带断开。见 [junction-settings](modules/junction-settings.md#掉头开口)。
- **掉头段**：允许掉头的进口道在停止线上游 20 m 的一段，车在这里掉头、不进路口、不受信号灯控制。见 [uturn-zone](modules/uturn-zone.md)。
- **路口细项**：玩家在选中路口后在地图上点、拖标记对一个路口设的掉头方式、掉头段长度、人行横道删除和挪动，存在节点上，默认值不存。见 [junction-settings](modules/junction-detail.md)。
- **横穿区**：掉头段里的掉头横穿或汇入的对向车道上，汇入点前 6 m 到后 7 m 的一段；有掉头车在等时，排队车停在它之前、不停进去。见 [uturn-zone](modules/uturn-zone.md#引擎)。
- **路段人行横道**：路段中间带 `midCrossing` 的 2 臂节点，斑马线或行人按钮信号，由玩家放置。见 [mid-crossing](modules/mid-crossing.md)。
- **主辅路进出口**：组合路段（主辅路）中间带 `sideOpening` 的 2 臂节点，车辆在相邻两幅之间横移；出口从主路驶向辅路，入口反过来。分隔带在开口里斜切成平行四边形。别名：出口、入口、进出口。见 [side-opening](modules/side-opening.md)。
- **加长开口**：主辅路进出口所在分隔带窄（绿化宽 < 4.0 m）时没有变速车道的开口，长度 9 ×（分隔带净距 + 3.5 m），两块导流线三角地带围出 3.5 m 宽、1:9 的斜通道，出口辅路上和入口通道里画让行线。别名：窄分隔带开口。见 [side-opening](modules/side-opening.md)。
- **辅路接入口**：横路从一侧丁字接上、或从两侧各接一条（十字）时只接同侧辅路的节点，主路和两侧辅路的车道、分隔带连续通过（横路那一侧辅路在开口处合流），横路进口让行，十字两条横路互不相通；满足条件就默认这样接，不看横路等级，`joinMode = 'full'` 可以强制平交。别名：接入口。见 [side-join](modules/side-join.md)。
- **分隔带端面**：高出路面的分隔带条带在掉头段上游端、掉头开口两端、路口和尽头路端口处的收口，一般半圆。见 [uturn-zone](modules/uturn-zone.md#分隔带端面)。
- **延续节点**：两条路段横断面一致、接近直线的节点，退让为 0，车道一对一相连，没有路口多边形。见 [geometry](modules/geometry.md)。
- **臂**：路口或节点上一条路段的一端（`JunctionArm`）。
- **退让**：路段表面在离节点多远处结束（cutback）。见 [geometry](modules/geometry.md)。
- **对外出入口**：落在地图边界（±4 km）上的断头节点，车流进出地图的地方，起终点权重比内部断头高（[交通模拟](design/traffic.md)）。别名：边界出入口。见 [demand](modules/demand.md)。
- **出口预告标志**：快速路分流节点上游、以减速车道渐变段起点为基准 2000、1000、500、0 m 的绿底指路牌。见 [junction-signs](modules/junction-signs.md#出入口标志)。
- **地点方向标志**：主辅路出口分岔起始点、主辅分隔带里写"辅路"加斜向下箭头的蓝底指路牌（GB 51038-2015 第 8.6 节），主幅不是快速路时立。见 [junction-signs](modules/junction-signs.md#主辅路进出口标志)。
- **合流导向箭头**：加速车道里的向左合流导向箭头，形状同路口的左转箭头。见 [ramp-geometry](modules/ramp-geometry.md#出入口导向箭头)。
- **进口道展宽**：路段一端的进口道不改红线宽度多出左转或右转专用车道（`ApproachWidening`，左转可多条），做法按压缩中央分隔带、中线偏移、缩窄进口车道的顺序取第一种放得下的。见 [approach-widening](modules/approach-widening.md)。
- **出口道展宽**：进口道展宽的同一端，驶离路口方向在出口道靠中央分隔带一侧多出的车道（`ApproachWidening.exitLanes`），离开路口后在渐变段里并入右侧车道。见 [approach-widening](modules/approach-widening.md)。
- **展宽段、渐变段（进口道）**：展宽段是从路口端口往上游、进口道满宽的一段；渐变段在它上游，从路段布置过渡到进口道布置。见 [approach-widening](modules/approach-widening.md#长度)。
- **进口道链**：进口道实线、导向箭头、车道数变少标志、换道线沿延续节点跨到上游路段的范围。见 [geometry](modules/geometry.md)。
- **桥墩**：高架路段的支撑；理想位置由几何层给出，实际立墩由 `GeometryCache` 的桥墩层按"只立在路外或实体分隔带里"决定。见 [geometry](modules/geometry.md)。
- **隧道**：路面离地高度低于 −0.5 m 的路段部分，分敞开段和暗埋段，不存数据，由离地高度推出（`src/core/geometry/tunnel.ts`）；主路下穿链路的暗埋段另按可盖范围判定。别名：下穿、地道。见 [geometry](modules/geometry.md)。
- **敞开段**：隧道里离地 −0.5 m 到 −4.7 m 的部分，以及主路下穿链路出了洞口的敞开槽：地面挖开，两侧挡墙（U 形槽），上面不能有地面道路、路口、路段人行横道或掉头开口。主路单独下穿时槽只容主路机动车道和中央分隔带，槽内缘离最外侧车道边缘一个侧向净宽，两侧绿化带留在地面给辅路加车道。别名：U 形槽、引道。见 [geometry](modules/geometry.md)、[下穿槽](modules/road-planning-combine-main-cross.md#下穿槽)。
- **暗埋段**：隧道里离地 −4.7 m 以下的部分：上面有顶板，地面照常，地面道路可以从上面跨过。主路下穿链路（主辅路的主幅从被交路口下面穿过）还要在被下穿路口两条辅路臂的端口线之间、各自再往外 22.2 m 的范围内（盖住路口和两侧 20 m 掉头段），再往外深度再深也是敞开槽。见 [geometry](modules/geometry.md)。
- **洞口**：敞开段与暗埋段的分界，画洞门：普通隧道在离地 −4.7 m 处，主路下穿链路在端口线外 22.2 m 处（离人行横道外缘 22.9 m）。见 [geometry](modules/geometry.md)。
- **端口线**：路口在一条臂上的退让处垂直于路段的横线，人行横道画在它靠路口一侧；主路下穿链路的暗埋段从端口线起再往外 22.2 m 为界（洞口）。见 [road-planning-combine-main-cross](modules/road-planning-combine-main-cross.md)。
- **接地点**：隧道与地面道路的分界（离地 −0.5 m 处），敞开段从这里开始挖开。见 [geometry](modules/geometry.md)。
- **绿化窄条**：主路下穿处不画分隔带的范围里，主幅绿化带边缘（主幅在地下时是槽墙外缘）到辅路车道内缘之间的绿化面，免得露出地形草地。见 [显示](modules/road-planning-combine-main-cross.md#显示)。
- **交叉方式**：修路时一笔与已有道路某个交点或某个水段的处理方式：道路交点是平交、下穿、上跨，水段是桥、隧道（默认桥）；预览里每个交点、水段一个标签，点标签或按 3 只切换当前这一个，下穿、上跨、桥、隧道自动改这一笔的纵断面。匝道笔的水段标签同样切换桥 / 隧道；平行路按笔线交点整组切换；主辅路只改主幅，辅路保持平交。见 [crossing-road](modules/crossing-road.md)、[roads](design/roads.md)。
- **纵断面图**：沿一条路画地面线、路面高程、坡度和交点净空的图，修路和点选编辑选中一条路时显示。见 [roads](design/roads.md)。
- **地下视图**：把透视范围里地面以上的东西改成网点、露出隧道的显示方式。别名：地下模式。见 [roads](design/roads.md)。
- **原始地形**：由地形类型和种子生成的地面高度，一张地图里不变，修路和建筑都不改写它；`Ground` 取的就是它。别名：自然地面。见 [terrain](design/terrain.md)。
- **地形字段**：存档里路网 JSON 的 `terrain`，记录地形来源、类型、种子和生成器版本；没有它就是平地。见 [network](modules/network.md)。
- **贴地路段**：纵断面方式为贴地（`profile: 'terrain'`）、两端节点都在地面带内（离地高度绝对值 ≤ 0.5 m）的路段，路面沿平顺后的原始地形起伏，一律算地面道路。见 [terrain](design/terrain.md)。
- **路基边坡**：地面道路、路口与原始地形的高差画成的 1 : 1.5 土坡，由几何推出、不存数据。别名：边坡。见 [terrain](design/terrain.md)。
- **河床**：水体下面的地面。水系里 `Ground.heightAt` 在水中返回河床 / 湖底的高度，离地高度、桥墩、隧道覆土都从它算。见 [terrain](design/terrain.md)。
- **水面**：水体的高程，`Ground.waterLevelAt` 返回，没有水为 `-Infinity`；桥下净空从它算。别名：水位。见 [terrain](design/terrain.md)。
- **水乡平原**：新建地图的地形类型，整张图是缓坡平原，开局就有河和湖。见 [terrain](design/terrain.md)。

- **横道带**：路口一条臂上人行横道占的一条区域，画在端口内侧。见 [junction-markings](modules/junction-markings.md)。
- **主连接**：路口里按默认规则或玩家的 `laneLinks` 生成的车道连接，每条都是完整的连接；流向、冲突、配时只按主连接算，`laneLinks` 只存主连接。见 [junction-control](modules/junction-control.md)。
- **左转的额外落点**：一个进口驶向某个出口的左转只有一条主连接时，这条车道除默认落点（最靠左的那条）外还能驶入的同一出口的其他车道，`LaneConnection.alternate` 为真，只由规则产生；车按再下一个转向选。见 [junction-control](modules/junction-control.md)。
- **路口导向线**：路口里引导车辆行驶轨迹的虚线（GB 5768.3-2025 第 5.6 条），画在被引导车道左侧：两条及以上左转车道的进口画白色，跨过宽于 6 m 的中央分隔带的掉头画黄色；中央分隔带只算两条车道之间方向发生变化处的间隙，两侧机非分隔带不算。见 [junction-markings](modules/junction-markings.md)。
- **左转待转区**：信号路口里，左转车在本方向直行绿灯时越过停止线进入、等左转绿灯的区域。见 [junction-markings](modules/junction-markings.md)。
- **直行待行区**：横向道路左转放行时，本方向直行车越过停止线进入、等直行绿灯的区域；按路口开关。见 [junction-markings](modules/junction-markings.md)。
- **放车阶段**：斑马线上车等行人满 30 s 后，新到的行人暂停起步、让车成串通过的阶段，至多约 15 s。见 [pedestrians](modules/pedestrians-give-way.md)。
- **过街流量**：每条人行横道两个方向合计的行人过街人数（人/h），默认按横道两侧道路等级估，乘路口的**行人档位**（低、中、高，节点上的 `pedestrianLevel`，只从存档读入）的系数；决定哪些横道参与信号配时，步行倍数为 0 时也是横道上随机到达的人数。见 [junctions](design/junctions.md#行人过街流量)、[junction-settings](modules/junction-settings.md)。
- **步行网络**：行人走的图：路段人行道、路口转角、人行横道和断头连成的边，随车道图编译生成（`LaneGraph.walk`），关闭行人时没有。见 [sim-graph](modules/walk-network.md)。
- **步行出行**：行人从人行道上的起点按步行网络走到终点的一次出行，过街时进入过街时刻序列。见 [walk-trips](modules/walk-trips.md)。
- **步行倍数**：步行出行率与机动车出行率之比，0～5，游戏默认 2；为 0 时横道上的人按过街流量随机到达。见 [walk-trips](modules/walk-trips.md#参数与-url)。
- **步态**：行人腿和手臂的摆动：相位按已走的距离算（一个周期 1.4 m），摆幅随步速加大，站着为 0。见 [pedestrians](modules/pedestrians.md#画面)。
- **绕行系数**：一次步行出行实际走过的路程 ÷ 起终点直线距离。见 [walk-trips](modules/walk-trips.md#统计)。
- **过街时刻序列**：模拟里每条人行横道上过街的人：到达、起步时刻和方向，位置按本人步速由起步时刻算出；转弯车让行和画行人都读它。见 [pedestrians](modules/pedestrians.md#过街时刻序列)。
- **起步窗口**：行人绿灯开始后行人可以起步的一段时间，之后到达的人等下一次行人绿灯；步行倍数大于 0 时行人绿灯（不含绿闪）期间都能起步。见 [pedestrians](modules/pedestrians.md#起步)。
- **起步额度**：步行倍数大于 0 时一条横道此刻还能起步的人数，上限一排人（横道宽 ÷ 0.75 m），按每秒 宽度 × 0.6 人恢复。见 [walk-trips](modules/walk-trips.md#通行能力)。
- **人行道服务水平**：按人均面积把人行道分为一至四级（CJJ 37 表 4.5.2），游戏里按近 60 s 的平均人数算，人越挤走得越慢。见 [walk-trips](modules/walk-trips.md#通行能力)。
- **画线方框**：长于 16 m 的人行横道在每条实体分隔带（两侧都是机动车道）对应位置画的白线方框，行人可在里面停留、分几次过街；横道在每个方框处拆开。见 [junction-markings](modules/junction-markings.md#横道线)。
- **行人最短绿灯**：一条人行横道的行人绿灯（含绿闪）至少要有的秒数，起步时间（`PED_START_TIME`，5 s）+ 横道长度（有画线方框时取最长的一段）÷ 1.0 m/s（GB 50647 第 7.1.6 条第 2 款）。见 [junctions](design/junctions.md#行人信号)、[junction-control](modules/junction-control.md#行人信号)。
- **行人专用相位**：没有机动车流向的相位，各方向行人同时过街（GB 50647 第 7.1.6 条第 3 款）；只在信号编辑器里由玩家加。见 [junctions](design/junctions.md#行人信号)。

## 快速路与匝道

- **单幅**：双幅快速路或高速公路里的一个行车方向，一条单向路段。别名：半幅。见 [ramp-data](modules/ramp-data.md)。
- **高速公路**：公路体系的道路类别 `highway`，单幅预设带硬路肩，规则上与快速路同类。见 [默认道路](design/road-presets.md#高速公路)。
- **硬路肩**：高速公路最右车道外侧的铺装带，含 0.5 m 右侧路缘带，车辆不在上面行驶。见 [默认道路](design/road-presets.md#高速公路)。
- **双幅路**：两条反向单幅路并排、中间隔开的道路；用平行开关（两条、间距 0）一次修出，由 `planParallelRoads` 规划。别名：分幅路。见 [network](modules/network.md)。
- **分幅点**：一条不带偏移的路（双向路或组合路段）分成 2～4 幅（或合回）的节点，节点类型 `dual-split`，不是路口。见 [ramp-geometry](modules/ramp-geometry.md#分合流节点和分幅点)。
- **合幅点**：一组平行路（主辅路）接组合路段的分幅点。见 [ramp-data](modules/ramp-data.md#合法性规则)。
- **组合横断面、组合路段**：几幅平行的路拼成一个横断面，相邻两幅的边缘元素加间距合成分隔带，id 以 `combo:` 开头；用这种横断面的路段叫组合路段。主辅路平时就存成组合路段；旧存档里的平行路组只在路口前后合成组合路段。见 [ramp-data](modules/ramp-data.md#合法性规则)。
- **主辅路预设**：修路面板次干路、主干路、快速路标签下"主辅路"一组卡片，每种主路横断面一张，横断面是组合横断面（主路两侧各一条单行 2 车道辅路）；单条修路笔一笔修成一条组合路段（`MAIN_SIDE_PRESETS`）。见 [road-presets](design/road-presets.md#主辅路)。
- **主幅、主路**：主辅路组合路段里道路等级最高的幅（等级相同取离中线最近的；双幅快速路加辅路时两幅快速路都是主幅），进出口方向和整条路的选中范围按它定；不存，按横断面推出。见 [roads](design/roads.md#主辅路)。
- **分开段**：主辅路在一段范围里拆成几条路段（某一幅高程不同、接立交匝道、玩家分出一幅），两端是合幅点；每件是一幅或几幅合成的组合路段。见 [roads](design/roads.md#主辅路)。
- **主辅路进出口**：主辅路组合路段中间带开口设定的 2 臂节点，主路与同侧辅路之间的分隔带断开成平行四边形开口，车辆单向从主路驶出（出口）或驶入主路（入口）。见 [roads](design/roads.md#主辅路)。
- **分幅限速、分幅限行、分幅禁止变道、分幅换横断面**：组合路段（主辅路合幅）的各幅可单独设限速（`partSpeedsKmh`）、限行（`partBannedVehicleTypes`）、整段禁止变道（`partNoLaneChange`）和横断面。见 [road-planning-combine-part](modules/road-planning-combine-part.md)。
- **幅选择**：编辑模式选中主辅路后圆盘中心的一排按钮"整条 | 各幅"，选一幅后限速、限行、变道只改这一幅。见 [road-planning-combine-part](modules/road-planning-combine-part.md)。
- **主路单独下穿、主路单独上跨、辅路组合路段**：主辅路与横路的路口，主幅在路口前后单独下穿或上跨，两侧辅路合成一条组合路段（辅路组合路段，中间分隔带里是主幅）与横路平交；路口圆盘在这里切到平交、仅辅路，或在下穿、上跨之间切换。见 [road-planning-combine-main-cross](modules/road-planning-combine-main-cross.md)。
- **自动合幅**：一组平行路与别的路平交时，规划在交点两侧把这组路换成组合路段，交点是普通路口；拆掉相交的路后拆回。见 [road-planning-combine](modules/road-planning-combine.md)。
- **匝道**：连接快速路主线与其他道路的单向路段，一端接分流或合流节点，端点相对节点有横向偏移（`startShift`、`endShift`）。别名：ramp、出入口连接线。见 [network](modules/network.md)、[sim/engine](modules/sim-engine.md)。
- **笔、中间点**：修匝道时从分合流点往远端一段一段画，每一段叫一笔（曲线或圆弧，与上一笔末端相切），笔与笔之间的点叫中间点；笔只在规划请求里（`RampRequest.strokes`），修好后每一笔（圆弧的每 45°）是一条匝道路段。见 [ramp-data](modules/ramp-data.md)、[tools](modules/tools.md)。
- **分流点、合流点**：匝道离开、驶入主线的节点（`diverge`、`merge`）；主线直通，主线、附加车道与匝道车道在节点处零长度直连，没有停止线和控制方式。别名：出口、入口（指节点时）。见 [geometry](modules/geometry.md)。
- **附加车道**：贴在路段最右侧机动车道外侧（左侧出入口在最左侧机动车道外侧）、贯穿整条路段的变速车道或辅助车道，两端可渐变（`AuxLane`）；角色（加速、减速、辅助）由两头接什么推导。别名：变速车道、辅助车道（统称时）。带 `part` 时贴在组合横断面某一幅的一侧、占用分隔带（主辅路进出口的变速车道和辅路新增车道，见 [side-opening](modules/side-opening.md)）。见 [network](modules/network.md)、[geometry](modules/geometry.md)。
- **变速车道放不下**：变速车道放不下规范长度时拒绝，报错写还差多少、分合流点往上游还是下游挪；工具里用绿（够长）、红（放不下）标出。见 [ramp-data](modules/ramp-data.md)。
- **三角区**：分合流点附近主线与匝道之间画导流线的区域，尖端叫鼻端。别名：导流区、渐变区、gore。见 [geometry](modules/geometry.md)。
- **主线车道数增减**：入口的附加车道满宽延伸到下游车道数加一的变宽点、成为新增的车道，或变宽点收掉的车道满宽延续成下游出口的减速车道（左红线对齐的单幅快速路之间）。见 [ramp-data](modules/ramp-data.md#匝道操作)、`src/core/network/rampStage.ts` 的 `laneChangeSite`。
- **父匝道**：上面修了分流点或合流点的单向匝道，从它分出一条匝道或有一条匝道汇入它（匝道之间的分合流）。见 [ramp-data](modules/ramp-data.md#匝道操作)。
- **匝道分岔、匝道分岔节点**：双车道匝道（主干）在一个节点直接分成两条单车道匝道（分支），或两条单车道匝道直接汇成双车道匝道；这个节点叫匝道分岔节点（节点类型 `ramp-fork`），两条分支带端点偏移、车道对齐主干对应的车道，之间画三角区，不是路口。见 [ramp-data](modules/ramp-data.md#合法性规则)、[ramp-geometry](modules/ramp-geometry.md#分合流节点和分幅点)。
- **左侧出入口**：分合流点在单幅主线或父匝道左侧的出入口，附加车道加在最左侧车道的左边（`AuxLane.left`）。见 [roads](design/roads.md#立交与匝道)、[ramp-data](modules/ramp-data.md)。
- **集散车道**：与主线平行、中间隔分隔带、两端按变速车道接主线的单向车道，匝道从它上面分出和汇入；游戏里用集散车道横断面（`cd-1`、`cd-2`）在主线同侧点两点修出。别名：集散道。见 [roads](design/roads.md#立交与匝道)。
- **折角节点**：只连两条路段、按路口编译（车道之间用连接边）的节点，例如折角不小于 10° 的同一条路的转弯；不是接缝。见 [lane-change](modules/lane-change.md)。
- **变宽点**：两条路段横断面不同、折角小于 10° 的节点；渐变段画在较宽的路段里，较窄一条可按中心或左右红线对齐。别名：变宽相接、断面过渡。见 [geometry](modules/geometry.md)、`src/core/geometry/transition.ts`。
- **换成主辅路、还原**：编辑模式选中一条普通路，把整条路换成两侧各一条辅路的主辅路（主幅由原横断面派生、主路车道不动、两端路口一起重建），或把这样换出来的路换回原来的路型。见 [分幅编辑](modules/road-planning-combine-part.md#换成主辅路还原)。
- **派生主幅横断面**：换成主辅路时，两侧最外的路缘带、机非分隔带、非机动车道、人行道换成主路横断面边缘的半条两侧分隔带，得到主幅的横断面，按 id（`mainside:` 前缀）现生成，记着原来的横断面。见 [横断面预设](modules/cross-sections.md#派生主幅横断面)。
- **分段换幅**：组合路段在分段点换其中一幅的横断面，节点判成这一幅的变宽点，其余幅直通（宽度、车道数不变）。别名：分段换断面。见 [分幅编辑](modules/road-planning-combine-part.md)、[变宽点](modules/ramp-geometry.md#变宽点)。
- **车型**：机动车的类别（小客车、小货车、大货车、大客车），决定车长、车宽、最大加速度、最高车速和模型。尺寸表在 `src/core/vehicleTypes.ts`，行为参数在 `src/sim/engine/vehicleTypes.ts`。见 [sim/engine](modules/sim-engine.md)、[render](modules/render.md)。
- **车型掩码**：位 i 为车型 i 的整数。车道图每条边的 `edgeVehicleTypes` 表示能走它的车型；路段的 `bannedVehicleTypes` 表示禁止驶入的车型。见 [sim/graph](modules/sim-graph.md)。
- **限行**：路段禁止某些车型驶入（交通工具的限行模式），被禁的车型绕行。别名：禁行（车型）。见 [traffic-edit](modules/traffic-edit.md)、[vehicles](modules/vehicles.md)。
- **分车型限速**：路段上小客车以外车型的限速（"除小客车外"，`otherSpeedLimitKmh`），不高于路段限速。见 [traffic-edit](modules/traffic-edit.md)。
- **逐级限速**：限速相差超过 30 km/h 的两段路之间自动切出的中间限速段（GB 5768.5-2017 第 6.13 条）：出口匝道从分流节点起（`rampPlan.ts`），高速公路接快速路时在衔接点上游（过渡段，`seamSpeedSteps.ts`）。见 [ramp-data](modules/ramp-data.md)、[road-planning](modules/road-planning.md)。
- **交通组成**：新生成的出行里四种车型的比例（`SimConfig.vehicleMix`），交通面板可调。见 [sim/engine](modules/sim-engine.md)。
- **车道尽头**：收掉的车道或加速车道渐变到 0 处之前、没有后继的位置。见 [sim/graph](modules/sim-graph.md)、[sim/engine](modules/sim-engine.md)。

## 车道图与模拟

- **车道图**：模拟用的有向图，节点是车道边和连接边，由路网和几何层编译得到。别名：lane graph。见 [sim/graph](modules/sim-graph.md)。
- **舒适车速**：车道边上沿路径每约 10 m 一个采样点的车速上限，急弯按侧向加速度、陡上坡按超过最大纵坡的比例算；车辆提前减速到它，不是硬性封顶。选中路段显示为"急弯限速 / 陡坡限速"。见 [sim/graph](modules/sim-graph.md)。
- **车道边**：一条路段的一条车道（机动车道或非机动车道），沿行驶方向。见 [sim/graph](modules/sim-graph.md)。
- **连接边**：路口内从进口车道到出口车道的一条路径，对应一个车道连接。见 [sim/graph](modules/sim-graph.md)。
- **自行车边**：车道图里只有自行车能走的边：非机动车道边和一端是非机动车道的自行车连接边，编号排在全部机动车边之后（`bikeEdgeStart`）。见 [bikes](modules/bikes.md#车道图)。
- **骑行边**：自行车沿进口的人行横道骑到同一路段对向非机动车道的连接边（转向为掉头，只有自行车能走），自行车的掉头方式；跟行人灯，3 m/s。见 [bikes-ride](modules/bikes-ride.md)。
- **混行车道**：路段某一侧没有非机动车道时，这一侧最右侧的机动车道，自行车与机动车在上面混行。见 [bikes](modules/bikes.md#车道图)。
- **自行车出行**：自行车从自行车能骑的车道上的起点按自己的路线图骑到终点的一次出行。见 [bikes](modules/bikes.md#自行车出行)。
- **主自行车路网**：自行车路网里彼此互通的车道：第 0 列车道边组成的图里，所在强连通分量至少有两条边；断头路末端等只能进或只能出的方向不算。见 [bikes](modules/bikes.md#自行车出行)。
- **自行车倍数**：自行车出行率与机动车出行率之比，0～5，游戏默认 0.5。见 [bikes](modules/bikes.md#自行车出行)。
- **混行惩罚**：自行车寻路时在混行车道上多算的代价，按混行车道长度的 0.5 倍折成时间。见 [bikes](modules/bikes.md#自行车出行)。
- **相邻车道**：同一路段内紧挨着、同方向的两条机动车道，关系可以是单向的（加速车道只能并入主线）。见 [sim/graph](modules/sim-graph.md)。
- **变道窗口**：附加车道等处允许变道的弧长范围，实线段以外。进口道实线区内禁止变道。见 [sim/graph](modules/sim-graph.md)。
- **冲突对象**：规划被拒时挡住它的那个路口或路段（`PlanBlocker`），带一行短句 `text` 和悬停说明 `detail`（差多少米、往哪挪、办法和条文）；预览在地图上用红圈标出。见 [plan-blocker](modules/plan-blocker.md)。
- **冲突点**：同一路口两条连接边的轨迹交汇处。见 [sim/graph](modules/sim-graph.md)。
- **优先方**：冲突点上先走的一方，按固定规则排序决定（掉头 → 让行标志 → 道路等级 → 转向 → 右方来车 → 边编号）。见 [sim/graph](modules/sim-graph.md)。
- **增量编译**：车道图按路段和按节点缓存中间结果，只重算几何变更事件涉及的部分。见 [sim/graph](modules/sim-graph.md)。
- **快进**：不按真实时间限速地推进模拟，每帧发一次最大步数的推进请求（`TrafficSim.fastForward`，`src/app/fastForward.ts`），试玩和调试用，不改模拟结果。见 [试玩清单](process/playtest.md#页面脚本速查)。

- **先到先走**：无信号路口的默认放行规则：按到达先后放行，先后差小时再按让行规则。见 [junction-yield](modules/junction-yield.md)。
- **依次交替通行**：两股车流合到一处时轮流各走一辆，用于合流冲突、让行标志和加速车道停等过久的汇入。见 [junction-yield](modules/junction-yield.md)、[ramp-driving](modules/ramp-driving.md)。
- **感应控制**：绿灯时长随车流在最短和最长绿灯之间变化的信号控制。见 [junction-signals](modules/junction-signals.md)。
- **短进口道**：变道窗口短于跨 1 条车道的强制变道起点的有向路段；寻路给经过它还要跨车道的路线加惩罚。见 [routing](modules/routing.md)。
- **下界表**：按终点（出入口）算的、每个有向路段到这个终点的最小寻路代价下界，用作 A* 的启发值，沿用一段时间后重算（`routing/goalBounds.ts`）。见 [routing](modules/routing.md)。
- **分析图层**：信息视图的流量、拥堵页打开的图层，按机动车道给路面上色，同时只开一个。别名：交通图层、热力图。见 [vehicles](modules/vehicles.md#分析图层)。
- **路段用车**：点一条路段，列出现在剩余路线经过它的机动车，按起终点出入口分组，并画出各组路线。见 [vehicles](modules/vehicles.md#路段用车与路口统计)。
- **路口统计**：点一个路口，列出各进口的排队、延误（估算）和各转向流量。见 [vehicles](modules/vehicles.md#路段用车与路口统计)。
- **车速比**：车道边的平均车速 ÷ 限速，拥堵图层按它分档。见 [vehicles](modules/vehicles.md#分析图层)。
- **出行序列**：出行生成专用的随机数序列，与车辆行为用的车辆序列分开，车辆怎么跑不影响出行的时间、起点、终点。见 [demand](modules/demand.md)。

## 吸附与工具

- **吸附**：把光标位置对齐到格点、已有节点、路段、引导线等，按固定优先级取一个。见 [snapping](modules/snapping.md)。
- **偏移线**：沿已有道路（可跨路段、含曲线）按固定间距求出的平行线，输出为三次贝塞尔分段；光标靠近弯曲的路时作为引导线出现，起点、终点都吸到同一条偏移线时新路沿它修。见 [snapping](modules/snapping.md)。
- **引导线**：吸附时给出的辅助线，有垂线、延长线、平行线三种。见 [snapping](modules/snapping.md)。
- **路口对位**：新路端靠近"一侧有路、另一侧空着"的节点时，对准已有路的车道位置。见 [snapping](modules/snapping.md)。
- **工具**：处理指针和键盘输入、规划并提交变更集的编辑模式（`Tool`），预览放在覆盖层。别名：Tool。见 [tools](modules/tools.md)。
- **交通面板**（交通管理）：交通工具在屏幕右侧的面板，管全路网：地图按管制方式着色、路口清单、绿波列表、批量规则；路口、路段的编辑在道路编辑模式里点选后出现（见 点选编辑），进口道加车道也在路段圆盘里。每个交通模式（`TrafficMode`）对应一个子编辑器，绿波是信号模式里的子模式。旧页名与现名：信号与让行（信号）、车道功能（车道连接）、禁止变道（实线）、车型限行（限行）、进口道加车道（展宽）、路段掉头（掉头开口）、路段人行横道（路段横道）、交通统计（统计）。别名：交通子面板。见 [交通面板](design/traffic.md#交通面板)、[traffic-edit](modules/traffic-edit.md)。
- **批量规则**：按道路等级一次作用于全路网的规则：各等级的默认限速（只覆盖没单独设过限速的路段，不设时用横断面预设）和自动装灯门槛（次干路及以上或主干路及以上）。存在 `NetworkSettings.rules`，修改走变更集、可撤销，随存档保存。见 [路口设定与路段交通属性](modules/junction-settings.md)。
- **绿波记录**：生成绿波时存下的一条记录：编号、路口顺序、车速、各路口生成时的配时指纹。交通管理面板按它列出绿波、重新打开编辑或删除；路口被拆、配时被单独改过时记录保留，列表里标"失效"或"配时已改"。见 [green-wave](modules/green-wave.md#绿波记录和列表)。
- **车道连接点**：编辑模式里选"车道连接"后，每条进口车道停止线处（进口连接点，蓝色实心方块）和每条出口车道起点（出口连接点，白色方框）的标记；点进口连接点选中它，再点出口连接点加一条车道连接，点连线删除。见 [junction-detail](modules/junction-detail.md#车道连接)。
- **主路优先**：信号与让行里的一种控制方式：主路进口不设标志，其余进口减速让行；core 里是无信号路口加部分进口的让行标志。见 [traffic-edit](modules/traffic-edit.md#信号与让行页)。
- **放置状态**：编辑模式里路段圆盘点"掉头开口""人行横道""出口""入口"后，虚影跟着鼠标沿路滑动，点击放下、可连续放，右键回圆盘的状态。见 [ui](design/ui.md#点选编辑)。
- **道路编辑模式**：底栏"编辑"（快捷键 E）进入，工具 id 为 `edit`（`EditTool`）；只有这个模式里点路、路口、点才选中并出编辑面板，节点等把手也只在这里显示。不拿工具（`browse`）时只能点车，信息视图打开时还能点路口、路段看统计。见 [ui](design/ui.md#点选编辑)。
- **点选编辑**：道路编辑模式里点地图上的路、路口、点就是编辑它，点中路段在点击处弹出圆盘菜单，点中路口出右侧路口面板；Shift 多选一起改。取代原来的调整工具和升级工具。见 [ui](design/ui.md#点选编辑)。
- **两端相切连接**：已知起点、终点的位置和方向和最小半径，求一条两端都相切的平曲线（圆弧加直线，或反向的 S 形），`src/core/math/tangentPath.ts`。修路工具的曲线模式用它。`tangentCandidates` 在此基础上两端方向可有可无、可锁定半径，返回按总转角排序的候选，默认候选用 `pickTangentCandidate` 取（不取环形和绕圈）。候选种类里**环形**是总转角不超过 360°、朝一个方向连续转过 180° 以上（如苜蓿叶 270° 的环形匝道），**绕圈**是总转角超过 360°，**绕行**是用给定半径的三段圆弧贴着已有匝道绕过去的线形（外侧匝道、右转匝道用，排在一般值候选最后，不当默认候选）。修路笔在全部候选之后还有**极限值候选**：圆弧半径锁定为规范极限值，给受限场合用，低于一般值只提示琥珀色。见 [roads](design/roads.md#绘制)、[tools](modules/tools.md)。
- **反向曲线**：两段转向相反的圆弧（中间可夹直线）组成的 S 形平曲线；两端相切连接的 S 形候选（`'reverse'`）就是它。见 [tools](modules/tools.md)。
- **平行偏移**：沿一条已有路（含曲线）按给定间距生成平行的新路。见 [roads](design/roads.md#绘制)。
- **path 笔**：`rampPath` 的一种笔，直接给定贝塞尔分段（修路笔用 `tangentCandidates` 解出的两端相切的线），原样成为匝道路段。见 [ramp-data](modules/ramp-data.md)。
- **立交模板**：在两条已立体交叉的道路的交点一次规划、放下整座立交（菱形、单点菱形、部分苜蓿叶、紧凑苜蓿叶），合成一条撤销记录。见 [interchange-template](modules/interchange-template.md)。
- **连接匝道**：修路笔（选匝道类横断面时）一次修出从一条主线的分流点到另一条主线的合流点、两端相切的整条匝道（环形或外侧），数据与一条出口加一条入口相同。见 [roads](design/roads.md#立交与匝道)。
- **匝道重画**：保留一条已修匝道的两端节点和连接，重新求中间线形。见 [roads](design/roads.md#立交与匝道)。
- **覆盖层**：工具放预览对象的场景组（`ToolContext.overlay`），工具停用时必须清空。别名：overlay。见 [tools](modules/tools.md)、[render](modules/render.md)。

- **时距图**：绿波面板里的图，横轴是时间、纵轴是沿线距离，画出各路口的绿灯时段和按设定车速行驶的线。见 [green-wave](modules/green-wave.md)。
- **地下视图**：把透视范围里离地 −0.5 m 以上的草地、路面、标线、桥体改成稀疏网点、露出隧道的显示方式。范围是光标圆、选中隧道路链的沿线，或手动打开时整个画面；快捷键 U。见 [render](modules/render.md)。
- **开发者模式**：菜单开关或 URL 加 `?dev=1` 打开，只在这个模式里显示坐标、帧率、模拟耗时、版本号、性能页和调参滑杆。见 [ui-components](design/ui-components.md#开发者模式)。
- **路况色**：面板里的路况圆点、排队条和地图拥堵着色共用的五档颜色（畅通到严重拥堵）。见 [ui-style](design/ui-style.md#路况色)。
- **路口延误分级**：路口平均延误（秒/车）按 HCM 信号交叉口服务水平的界线分五档，名称和颜色与路况色相同；概览页最堵路口列表和右侧路口面板共用。见 [ui-components](modules/ui-components.md#路口面板)。
- **规范页**：组件库自带的 `ui-kit.html`，在开发服务器上展示全部界面组件和状态，界面规范以它为准。见 [ui-components](design/ui-components.md)、[界面组件库](modules/ui-components.md)。

## 渲染

- **半影**：阴影边缘从全暗到全亮的过渡带，宽度由阴影图纹素大小和 PCF 采样半径决定，约三四像素宽。见 [render](modules/render.md)。
- **接触阴影**：物体落地处一圈贴地的暗部，补太阳阴影图在物体根部的亮缝；朝太阳水平方向的相反数偏出，按到相机的距离淡出。见 [render](modules/render.md)。
- **地面网格**：画在草地上的对位网格，细线每格、粗线每 10 格；默认隐藏，只在建造工具（道路、立交、替换）下显示。见 [render](modules/render.md)。
- **卡顿帧**：帧间隔超过 33 ms 的帧；卡顿帧占比是性能基线的指标之一。见 [performance](performance.md)。
- **帧外耗时**：帧间隔减去 `App.frame()` 总耗时的部分，含 React 渲染、垃圾回收、GPU 执行和等垂直同步。见 [performance](performance.md)。

## 地块

- **街坊**：地面道路围合出的封闭区域，边界取道路红线；默认一个街坊就是一个地块。见 [区域规划](design/zoning.md#街坊和地块)，识别见 [blocks](modules/blocks.md)。
- **地块**：设置用地性质和指标的单位，是街坊或街坊被切分线切出的一部分。见 [区域规划](design/zoning.md#街坊和地块)。
- **子地块**：街坊被切分线切出的地块。见 [区域规划](design/zoning.md#街坊和地块)。
- **切分线**：玩家在街坊里画的线，两端落在街坊红线或别的切分线上，把街坊切成子地块；存档存它。别名：用地红线。见 [区域规划](design/zoning.md#街坊和地块)。
- **标记点**：存档里每个子地块的一个点，记这块地的用地性质、指标、排法和门；没有标记点的地块是未规划地块。见 [区域规划](design/zoning.md#街坊和地块)。
- **道路投影禁排区**：不参与街坊围合的道路（高架、一端在地面的坡道、下穿路、隧道）在地面上的投影加退让，以及没有地面臂的非地面路口多边形和人行道转角；地块排法的楼栋、内部路、花园和门都不放进去。见 [体块建筑和排法](modules/parcels-massing.md)、[地块的门](modules/parcels-doors.md)。
- **用地性质**：地块的用途：居住、商业、办公、工业、绿地、商住混合，或某种设施。见 [区域规划](design/zoning.md#三种放法)。
- **设施地块**：用地性质为公共服务（08 类）的地块，标记点上记设施种类（小学、初中、医院、政务中心、派出所、消防站）和规模档；用"放设施"沿临街边切出。见 [parcels](modules/parcels.md#放设施和沿街底商)。
- **沿街底商**：地块面板里的开关，打开后临次干路、支路一侧的楼栋底层是商店，面积计入商业建筑面积；地块出行的部分单独算一项（`shops`），出行率按 CJJ/T 141 专营店 T021 取。见 [parcels](modules/parcels.md#放设施和沿街底商)、[地块出行生成](modules/parcel-trips.md#出行量)。
- **强度档**：地块开发强度的低、中、高三档，每档一组容积率、建筑密度、绿地率和限高。见 [区域规划](design/zoning.md#指标和建筑)。
- **容积率**：地块地上建筑面积与地块面积之比；地块面板里显示的建筑面积按它算。见 [区域规划](design/zoning.md#指标和建筑)。
- **刷用地**：在区划工具里选一种用地性质和强度档，点地块或拖过几个地块，给它们设上性质和档的默认指标。见 [区域规划](design/zoning.md#三种放法)。
- **排法**：地块里楼栋、内部路、绿化和配套的生成方式：行列式、围合式、点式。见 [区域规划](design/zoning.md#指标和建筑)，规则见 [体块建筑和排法](modules/parcels-massing.md)。
- **退线**：楼离临路边的最小距离，按道路等级（主干路、次干路、支路）和楼高（多层、高层）分档；不临路的切分线、洞边按用地性质退让，详见 [体块建筑和排法](modules/parcels-massing.md)。别名：建筑退线。
- **楼间距**：楼与楼之间的距离，住宅按日照间距（系数 × 楼高，且不小于 1 倍实际楼高），非住宅按防火间距和系数取、最大 45 m；规则见 [体块建筑和排法](modules/parcels-massing.md)。
- **车行门**：地块上车辆进出路网的门，是路边车道上的一个出发和到达点；玩家修断头路伸进地块时就是那个断头。有地下车库的地块，车行门就是车库出入口。另有人行门。见 [区域规划](design/zoning.md#门)，模拟见 [doors](modules/doors.md)。
- **人行门**：地块上行人和自行车进出的门，开在临路的红线上；人走上人行道，自行车从门前的非机动车道出发。见 [区域规划](design/zoning.md#门)，位置规则见 [地块的门](modules/parcels-doors.md)。
- **经营数据**：给以后经营玩法用的只读统计：地块的可达性（15、30 分钟内的岗位和商业面积）、通勤用时、起点出行结果、门口排队、地块事件。面板点选地块能看，接口查询 `parcelStats`。见 [地块经营数据](modules/parcel-stats.md)。
- **出行目的**：一次出行的用途：通勤、上学、购物、就医、办事、回家，决定去哪类地块。见 [地块出行](design/trips.md#目的地)。
- **出行倍数**：交通面板上乘在全部出行上的倍数，0.1～2，默认 1。见 [交通模拟](design/traffic.md)。
- **右进右出**：车只从同方向最右车道汇入、驶离，不穿过对向车道左转进出；车行门都这样。见 [doors](modules/doors.md)。
- **门内等待**：车辆总数达到上限时留在地块门内、还没进入路网的出行。见 [地块出行](design/trips.md#规模)。
- **时刻**：一天里的钟点，按时段表变速前进，可锁定、跳转；与只往前走的模拟秒分开。见 [一天和时刻](design/sim-time.md)。
- **模拟秒**：车辆运动用的物理时间，每步 0.1 s，只会往前走，不受时刻锁定和跳转影响。见 [一天和时刻](design/sim-time.md#两个时间)。
- **重力模型**：按"吸引量 × 随用时衰减的系数"给候选目的地算权重，再按权重抽目的地；用时取路网用时表里的路上用时。见 [地块出行生成](modules/parcel-trips.md#目的地和方式)。
- **路网用时表**：每对地块之间步行、骑车、开车的路上用时（秒），按路网最短用时分批算出，出行生成查它选目的地和方式。见 [地块出行生成](modules/parcel-trips.md#路网用时)。
- **出行倍数**：交通面板的滑块（0.1～2，默认 1），乘在全部地块出行、货运和过境车流上。见 [地块出行生成](modules/parcel-trips.md)。
- **时段曲线**：某类出行在一天里各时刻的相对出行量，随时刻连续插值。见 [地块出行](design/trips.md#出行量)。

## 开发流程

- **探针**：给 `scripts/measure.mjs --probe` 用的一个文件，默认导出 `(ctx) => 可 JSON 序列化的值`，读几何量或自定义统计；示例在 `src/sim/probes/`。
- **任务说明**：旧流程里大任务开工时 worker 写在任务分支 `docs/tasks/` 下、交付时删除的文件；已取消，由 issue 正文代替，见[取消任务说明文件](../.agents/notes/implemented/process/2026-12-08-取消任务说明文件.md)。旧决策记录和提交说明里的"任务说明"指它。别名：规格、spec。

- **行道树**：种在路段绿化带和宽人行道里的树，由路段几何决定位置（`streetPlantingFor`），与按哈希散布在路外的树分开画；绿化带里另有沿中线连续的灌木。见 [trees](modules/trees.md)。
