# 模块页：core/geometry

位置：`src/core/geometry/`。与 [network 页](network.md)的界线：network 管权威数据（路段、节点、横断面、控制设置），本页管从这些数据推出的形状和标线。坐标、单位、右侧通行的约定见 [architecture.md](../architecture.md) 第 3 节。

## 子页

- [路口的车道连接与控制](junction-control.md)：默认车道连接和掉头、流向和冲突、默认控制方式、配时模板和自动配时、配时方案检查、灯态。
- [路口掉头段与分隔带端面](uturn-zone.md)：停止线前 20 m 掉头段，分隔带端面（掉头段上游端、掉头开口两端、路口端口处）。
- [路口标线](junction-markings.md)：停止线和让行线、人行横道、待转区和直行待行区、导向箭头。
- [附加车道、分合流与变宽](ramp-geometry.md)：附加车道的路段几何和出入口标线、分合流节点和分幅点、变宽点。
- [几何的缓存](geometry-cache.md)：各项缓存和它们的键。

## 职责

纯函数把路网（`NetworkView`）推成可直接渲染、可编译成车道图的几何：路段车道路径、路面条带、标线，路口多边形、车道连接、流向、控制，以及桥墩。`GeometryCache` 订阅路网变更事件，按依赖关系增量重算。

## 对外契约

输出类型都在 `src/core/geometry/types.ts`，全部是缓存，可随时丢弃重算；点一律是带高程的 `Vec3`，渲染层不再做几何计算。

| 入口 | 文件 | 说明 |
|---|---|---|
| `GeometryCache` | `GeometryCache.ts` | `getSegment`、`getJunction`、`getSegmentPiers`、`getJunctionPiers`；`change` 事件只带 id 集合；`rebuildAll` 全量重算 |
| `buildSegmentGeometry` | `segment.ts` | 单条路段几何，输入见 `SegmentGeometryInput`（两端的 `SegmentEndCap`、附加车道、进口道链等） |
| `computeJunctionLayout`、`buildJunctionGeometry` | `junctionLayout.ts`、`junction.ts` | 节点类型、各臂退让、完整路口几何；规划校验只需前者 |
| `isIntersection` | `types.ts` | 是否有冲突车流的平面路口；只有它有停止线、控制方式、流向、导向箭头 |
| `checkGeometryInvariants`、`checkPierPlacement` | `invariants.ts` | 几何不变量检查，返回问题列表 |
| `signalPlanProblems`、`reconcilePlan` | `signalPlanCheck.ts` | 配时方案相对路口几何是否合法；修改拒绝不合法方案，界面同函数置灰 |
| `fixedTimeState`、`movementLight` | `signalState.ts` | 某时刻的灯态和各流向灯色；模拟与渲染共用 |

调用方：`src/render/`、`src/sim/graph/`（车道图编译）、`src/tools/`、`src/core/network/`（规划校验）、`src/core/blocks/`（街坊边界）。

## 语义

- **横向偏移**：以中心线为 0，向右为正（面向 start → end）。路口各臂的端口则按"离开节点方向"看左右。
- **退让（cutback）**：路段表面在离节点多远处结束。路口每条臂的退让 = 必需部分（路面不重叠、圆角不打结）与期望部分（人行横道位置、渐变段）的较大者，受上限约束；上限看路段另一端是路口、延续还是断头，常数在 `constants.ts`。超限时 `JunctionArm.capped` 为真，规划拒绝产生这种路口。理由见[路口退让上限看路段另一端](../../.agents/notes/implemented/architecture/2026-10-29-路口退让上限看路段另一端.md)。
- **路口端口与转角**（`junctionLayout.ts`、`corners.ts`，≥ 3 条臂的普通路口；2 条臂用 `cornerRadiusForSpeed`）：
  - 转角路缘弧（`cornerCurbs`）：半径 `curbRadius` 按 GB 50647-2011 表 3.5.2-2，右转设计速度取相邻两臂限速较大者的 50%；60 km/h 主干路相交（有非机动车道）20 m。两臂这一侧有一条没有人行道、边缘在节点前方不相交、或夹角不小于 π − `CORNER_STRAIGHT_ANGLE` 时没有弧。
  - 人行横道（`crosswalkSetbacks`、`widenCorners`）：横道带靠路口一侧的边离相交道路路缘石延长线 `CROSSWALK_SETBACK`（2 m）；锐角转角退到弧离节点最近处；相邻横道之间沿路缘不足 `CORNER_MIN_LENGTH`（6 m）时两臂同时每轮加 0.25 m，最多 10 m。中央分隔带端部的规则不做。
  - 端口 = max(路面不重叠所需的退让, 后退距离 + 人行横道宽 + `CROSSWALK_OFFSET`)，截到上限。
  - 弧起点在端口外时路段这一侧人行道从弧起点开始（`SegmentEndCap.sidewalkClip`、`JunctionArm.sidewalkStartLeft`）。转角外缘 `JunctionGeometry.cornerEdges` 就是街坊红线；沿臂的边界按路段采样点取（`edgeRun`）。
  - `capped` 只看路面不重叠所需的退让和弧起点；反推的端口超过上限时截断，横道交给逐级让。
- **曲线采样**：按弧长参数化，间距不超过 2 m，弯道加密。
- **端点逐位相同**：路口端口与路段端点只能通过 `frames.ts` 的 `endFrame`、`lateralPoint` 计算，两边才严丝合缝。延续节点处路段端点用 `Miter` 斜接。
- **节点类型 `JunctionKind`**：`dead-end`、`continuation`、`diverge`、`merge`、`transition`、`dual-split`、`junction`，由 `nodeType.ts` 的 `nodeType` 判定。`junction` 里 2 条臂、横断面接得上、折角不小于 10° 的是转弯，画成逐元素沿圆弧接续（`bend.ts`，`JunctionGeometry.bend`），见[同一条路的转弯按弯道画](../../.agents/notes/implemented/architecture/2026-10-31-同一条路的转弯按弯道画.md)。带 `uturnOpening` 的节点（掉头开口，[junction-settings](junction-settings.md)"掉头开口"）也是 2 条臂的 `junction`：两臂各退让 `UTURN_OPENING_HALF`，两端口之间按直线的元素条带画，对向机动车道之间的分隔带换成路面（`BendGeometry.openedMedians` 记下原来的元素，渲染画端面）；每条机动车道直通，`from` 里的臂各一条掉头连接（`uturnRoute`，放得下的范围是开口内机动车道的多边形）。分界线画法见[车道与标线](../design/lanes.md)。
- **高程**：路面在两端退让之间线性过渡，路口范围内保持节点高程；延续、变宽节点另有竖曲线（`verticalCurve.ts`），见[纵断面与竖曲线](../../.agents/notes/implemented/feature/2026-11-18-纵断面与竖曲线.md)；分合流节点的平坡段取主线坡度（`SegmentEndCap.flat`）。规划时的净空检查、几何不变量和渲染都以这个路面高程为准。桥墩只按离地高度（`Ground`）算，见[地面高程抽象](../../.agents/notes/implemented/architecture/2026-10-30-地面高程抽象.md)。
- **分合流**（`gore.ts`）：三角区多边形、鼻端、路肩加宽、出入口纵向标线、V 形线；主线与匝道在节点处零长度直连。背景见[双幅快速路与匝道](../../.agents/notes/implemented/architecture/2026-10-30-双幅快速路与匝道.md)。
- **变宽点**（`transition.ts`、`segment.ts`）：2 条臂、横断面不同、折角小于 10°；渐变段画在较宽的路段里，较窄一条可按中心或左右红线对齐，长度按 GB 5768.3-2025 第 7.1.2 条；收掉的车道有车道尽头和换道线。见[变宽相接](../../.agents/notes/implemented/architecture/2026-10-30-变宽相接.md)。
- **附加车道**（`segmentAux.ts`）：角色（加速、减速、辅助）按整条车道两头接什么推导，经满宽的延续节点贯通的几段路段共用一个角色。双车道时外侧一条（`AuxMarkingInput.outer`）并入内侧一条，车道尽头提前到渐变段起点；出入口粗实线、粗虚线只画在内侧一条与主线之间。
- **进口道链**（`approachChain.ts`）：进口道实线、导向箭头、车道数变少标志、换道线可沿延续节点跨到上游路段，范围 `CHAIN_REACH`。见[进口道标线和车道数变少标志跨接缝](../../.agents/notes/implemented/feature/2026-10-31-进口道标线和车道数变少标志跨接缝.md)。
- **车道连接**（`laneConnections.ts`）：没有节点覆盖值时按规则自动生成；有 `laneLinks` 时机动车道按它生成。导向箭头由实际连接推导，见[路口导向箭头](../../.agents/notes/implemented/feature/2026-10-30-路口导向箭头.md)；覆盖与掉头见[车道连接覆盖与掉头](../../.agents/notes/implemented/architecture/2026-10-29-车道连接覆盖与掉头.md)。
- **路口标线与横道**：`junctionMarkings.ts`、`controlMarkings.ts`、`crossings.ts`、`waitingZones.ts`；形状尺寸按 GB 5768.3-2025，修正见[路口标线按国标修正](../../.agents/notes/implemented/feature/2026-10-30-路口标线按国标修正.md)、[路口里的人行横道和非机动车横道](../../.agents/notes/implemented/feature/2026-10-31-路口里的人行横道和非机动车横道.md)。
- **隧道**（`tunnel.ts`）：按离地高度分敞开段、暗埋段（`surfaceLayer`）；`SegmentGeometry.tunnel` 只在有隧道部分时出现。洞口（敞开段与暗埋段的分界）前后各 50 m（`PORTAL_SOLID_LENGTH`，CJJ 221 第 7.3.1 条）同向车道分界线画实线，范围在 `SegmentGeometry.portalSolids`（路段弧长，`portalSolidRanges`）；只取本路段内的部分，洞口离路段端点不足 50 m 时不延伸到相邻路段。车道图把它换成车道边的 `edgeNoChangeFrom/To`，范围内禁止变道（`laneChanger.ts` 的 `consider`、`evaluate`）；只管变道决策，变道窗口、强制变道的期限仍按实线区起点算。
- **桥墩**（`piers.ts`）：`SegmentGeometry.piers`、`JunctionGeometry.pier` 是理想桥墩，不看桥下的路；实际立墩由 `GeometryCache` 的桥墩层决定，规则见[桥墩立墩规则](../../.agents/notes/implemented/architecture/2026-10-30-桥墩立墩规则.md)。
- **重算依赖**：路段增删改、节点移动或改高程、节点类型或折角变化、延续链上 `CHAIN_REACH` 以内的路段变化，都会传导到相邻路口和路段；完整规则写在 `GeometryCache.ts` 类注释，改依赖时同步改。

## 限制

- 路口放不下（`capped`）或圆角形状不合法（`degraded`）时，几何仍会产出但可能重叠或退化为直线转角，人行道仍按弧起点裁剪，可能留缺口；规划拒绝新产生，旧存档和删路后可能留下，界面只能提示。
- 变宽渐变段放不下时 `TaperGeometry.length` 小于 `required`，同样只出现在旧存档。
- 地面恒为平地（`NetworkView.ground`）。
- 所有标线几何已拆成折线，虚线已拆成段；改线宽颜色在渲染层，不在这里。

## 扩展点

- **新标线种类**：在 `types.ts` 的 `MarkingKind` 加值；在产生它的推导文件（路段 `segment.ts`，路口 `junctionMarkings.ts`、`controlMarkings.ts`）里生成；渲染层读 `Marking`。尺寸常数放 `constants.ts`。
- **新节点类型**：`JunctionKind` 加值；`nodeType` 判定；`computeJunctionLayout` 的臂和退让；`laneConnections.ts` 连接规则；`SegmentEndCap` 给路段端的要求；`GeometryCache` 依赖传播；`invariants.ts` 检查；同步 [network 页](network.md)里路段端点的规则和 `src/sim/graph/` 的编译。
- **新横断面元素种类**：元素宽度和位置在 network 的 `crossSections.ts`；本页要改路面条带（`segment.ts`）、桥墩可立判断（`piers.ts` 的 `standable`）和变宽对应（`transition.ts`）。
- **新信号模板**：`junctionControl.ts` 的 `SignalTemplateKind`、`signalTemplate`；合法性检查加到 `signalPlanCheck.ts`。

## 测试入口

- `geometry.test.ts`、`geometryScenarios.test.ts`：对每个预置场景检查路网合法、几何不变量全部满足、同输入两次计算相同、增量更新与全量重算逐位相同；示例城市、双层道路只在验收档跑（`src/core/testing/tier.ts`）。
- `invariants.ts` 是不变量的唯一实现，新增几何规则先加到这里。路段上同一套采样的相邻条带宽度不为负、中心黄线两两不相交（`checkSegmentOrder`）。
- 其余测试与源文件同名（如 `gore.test.ts`），只在最低一层锁精确值。
- 几何逐位不变的重构用 `node scripts/scenario-hash.mjs` 比较，不要另写脚本。
