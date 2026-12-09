# 辅路接入口

[junction-settings](junction-settings.md) 的子页，涉及 [geometry](geometry.md)、[road-planning-combine](road-planning-combine.md)、[side-opening](side-opening.md)。

横路从一侧丁字接到组合路段（主辅路）上时，节点只和这一侧的辅路相交：主路、对侧辅路、主辅分隔带和中央分隔带都从节点上连续通过；这一侧辅路的非机动车道和外侧人行道在横路口断开，横路从断开处接进来（`RoadNode.joinMode`）。判断条件和布局在 `src/core/geometry/sideJoin.ts`。依据：CJJ 152-2010 第 3.1.2 条（平 B1 类：干路中心隔离封闭、支路只准右转通行）、GB 50647-2011 第 3.2.2 条第 6 款、第 4.3.1 条。

- **默认和玩家选择**（`sideJoinChosen`）：满足生效条件就默认是接入口，不看横路等级。`RoadNode.joinMode = 'full'` 强制平交（完整路口），没有值按默认；`'side'` 与没有值相同，只在读旧存档时接受、读入后丢弃。只对满足生效条件的节点起作用，条件不满足时仍是完整路口。
- **生效条件**（`sideJoinSite`）：3 条臂；两条是同一个组合横断面、方向一致、在节点处直通（`throughBend` 与直线的偏差小于 `CONTINUATION_MAX_DEVIATION`），一条以 end 端驶入、一条以 start 端驶出；第三条是普通道路（不是组合路段、匝道、快速路、高速公路），整个在组合路段的一侧，交角不小于 45°（CJJ 37-2012（2016 年版）第 7.2.3 条第 1 款）；这一侧最外一幅是单向辅幅；两条组合臂没有端点偏移、附加车道和进口道展宽；不在桥上或隧道里。主路下穿、上跨时各幅都是主幅，不满足"最外一幅是单向辅幅"。
- **布局**（`computeJunctionLayout` 的 `JunctionLayout.sideJoin`）：两条组合臂的退让（`clip`）是开口沿路伸进路段的长度，横路端口离节点的距离（`port`）按横路和组合臂两侧外缘留 `PORT_CLEARANCE`（0.2 m）余量求出，两者互相依赖，迭代取最大值。退让超过路段能给的极限时按完整路口处理。
- **几何**（`sideJoinPlan`）：两条组合臂之间照 2 条臂弯道的画法画一条弯道（`buildBend` 传 `drop`，只画没断开的元素），主路、对侧辅路的车道、分隔带条带连续画过去；`outerSide` 定这一侧最外机动车道边缘、外缘、外侧人行道内缘和要断开的元素。开口路面（`JunctionGeometry.polygon`）从这一侧最外机动车道边缘到横路车行道边缘，转角人行道（`sidewalkCorners`）占掉的部分不算路面、路面边界沿它的路缘；两侧转角人行道把路段人行道的端头接到横路人行道的端头。直通臂的端帽带 `SegmentEndCap.sideJoinPass`：不画停止线、进口道实线和导向箭头，`GeometryCache` 不为它算 `laneTurns`。
- **标线**：横路进口画减速让行线（`capControl` 给横路端帽 `sign`，默认 `yield`；驶离主辅路的单向横路没有进口道，不设让行标志），横路口画横穿横路的人行横道（含非机动车道，`crossings.ts` 只给横路臂横道带），主路和对侧辅路没有停止线、让行线和横道。弯道上没断开的车道线、分隔带分界照常，与断开元素相邻的分界线不画（开口路面里没有标线）。
- **控制**（`junctionControlData`）：无信号，横路进口减速让行，玩家改过的让行标志保留；没有进口道的单向横路没有让行标志。
- **车道连接**（`laneConnections.ts`）：这一侧辅路的直行、横路右进、这一侧辅路右出是连接边；横路只有右进右出，不生成左转和默认掉头。主路、对侧辅路的直行改成零长度直连（`SideJoinRoles`、`LaneConnectionInput.sideJoin`），车道对记在 `SideJoinGeometry.throughLinks`、`throughBikeLinks`，由节点结构生成，玩家保存的连接里没有它们也照常生成。
- **车道连接编辑**：接入口照常可以增删连接，但只在开口这一侧辅路和横路之间：主路、对侧辅路的直通车道没有连接点（`laneLinkEdit.ts` 的 `junctionLaneDots`），横路连到主路、对侧辅路的连接不生成。想让横路左转进主路要先改回完整路口。
- **车道图**（`nodePart.ts`）：直通车道对写成节点上的零长度直连（同延续节点），不生成连接边：主路、对侧辅路没有冲突点，也不进无信号路口的请求、让行和出口空位判定，车经过接入口不减速。这一侧辅路直行和横路右进驶入同一条出口车道，是合流冲突，横路进口的让行标志让辅路直行车。主路、对侧辅路的直行也计入路口统计（[vehicles](vehicles.md)"路段用车与路口统计"）。
- **自行车**：只有这一侧辅路的直行、右进、右出和横路横道上的掉头；对侧辅路的自行车直行零长度直连，横路与对侧辅路之间不生成连接边。
- **步行网络**（`walkPart.ts`）：横道只横穿横路；对侧人行道在节点处连续通过一条转角边，这一侧人行道在开口两侧各接横路一条转角边（[walk-network](walk-network.md)）。
- **间距和重叠**（`src/core/network/sideJoinRules.ts`）：与相邻路口不到 `SIDE_JOIN_JUNCTION_SPACING`（150 m，CJJ 193-2012 第 9.2.3 条）、与同一条分隔带上的进出口不到 `SIDE_JOIN_OPENING_SPACING`（80 m，类比 GB 50647-2011 第 4.2.4 条第 3 款）时照建并给建议。进出口在接入口旁放置或拖动时按接入口的开口范围（两条组合臂的退让）拒绝重叠；接入口开在进出口旁时，进出口在这一端放不下开口退让就拒绝（`junctionShapeProblem`），接入口自己的退让放不下时按完整路口处理（见 `sideJoinPlan` 的退让上限）。
- **存档**：`joinMode` 只接受 `'full'`、`'side'`（`RoadNetwork.fromJSON`），`'side'` 读入时丢掉、存回去没有，只有 `'full'` 会存；节点的臂变了清掉，恢复按默认（`controlLinkage.ts` 的 `carryJunctionSettings`）。旧存档里主路、对侧辅路幅上的连接（如掉头）在接入口上不合法，不生成。
- **界面**（`EditTool` 的 `joinChoice`、`setJoinMode`，`AppActions.setJoinMode`，圆盘的 `joinSide`、`joinFull` 两项）：
  - 现在是接入口时圆盘显示"完整路口"，现在是完整路口时显示"只接辅路"；能做接入口才显示（`junctionLayout.ts` 的 `sideJoinSwitchOf`：`sideJoinSite` 条件满足、开口画得出、退让不超过路段能给的极限）。
  - 点一下经 `planSetJoinMode`（`src/core/network/joinMode.ts`）改 `joinMode`：切到仅辅路时清掉值（默认就是仅辅路），切到平交时写 `'full'`；同一变更集里清掉这个节点的车道连接、控制方式（含让行标志）、掉头方式、掉头段长度、路口人行横道设定，原来有这些设定时提示已恢复默认。目标接法排出的完整路口放不下或与旁边的路段重叠时拒绝并说明原因。进撤销栈，可撤销、重做。
  - 接入口上主路和对侧辅路连续通过，圆盘不显示"主路下穿""主路上跨"。
- **设定保护**：臂没变的规划（拖动节点、换横断面、拉长路段）让一个没有 `joinMode` 的节点从平交变成接入口时，节点上有玩家设定（车道连接、控制方式或让行标志、掉头方式、掉头段长度、路口人行横道设定）就在同一个变更集里写 `joinMode = 'full'`，保持平交；没有设定就按默认变成接入口，状态栏提示"路口改为仅辅路，点路口可切换接法"。`checkPlannedChange` 比较规划前后的布局判断，臂变了（接上新路、拆掉一条臂）不在此列，按"存档"的规则清设定、按默认。
- **条件失效**：拖动节点、换横断面等臂没变的规划后 `sideJoinSite` 不再满足时，`checkPlannedChange` 在变更集里清掉 `joinMode`（`'full'`）；设定不清，按平交设的车道连接、控制方式等仍然适用。接上新路等臂变化的操作由 `carryJunctionSettings` 清掉，不提示（见"存档"）。开口放不下（退让超过上限）不算失效，仍存着值，路段拉长后恢复接入口。
- **修路预览**：新修、续画的横路接到主辅路上时，规划出的节点没有 `joinMode`，布局按默认画，预览里直接是接入口或完整路口。
- **和主辅路进出口的区别**：进出口是组合路段中间分隔带上的开口，2 条臂，车辆在相邻两幅之间横移；接入口是横路接到辅路上的路口，3 条臂，不开分隔带，主路和对侧辅路直通。

## 测试入口

`src/core/geometry/sideJoin.test.ts`（判断、默认和 `joinMode`、圆盘切换和撤销、切换时清设定、条件失效清值、间距和重叠、开口几何、标线和端帽、交角限制、存档、臂数变化、车道连接编辑器保存后直通不变）、`src/sim/graph/sideJoin.test.ts`（车道图的直通和连接边、混行横路不连对侧、步行网络、模拟进出横路和车身相交）、`src/core/samples/demoCity.test.ts`（示例城市外环南侧两处支路丁字和 8 处次干路丁字都是接入口）、场景 `sideJoin`（`src/core/testing/scenarios.ts`）。
