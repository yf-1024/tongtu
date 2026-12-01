# core：进口道展宽

[network](network.md) 的子页。玩家在路段一端的进口道上不改红线宽度，多出一条左转或右转专用车道（CJJ 152-2010 第 4.2.8 条）。本页写数据、做法选择、合法性、几何、车道连接、标线和车道图。

## 数据

- `RoadSegment.startApproach` / `endApproach`（`ApproachWidening`）：这一端驶入路口的方向多一条专用车道。`turn` 是 `'left'` 或 `'right'`；`length` 是展宽段长度（从路口端口往上游、进口道满宽的一段）；`taper` 是渐变段长度（展宽段上游，从路段布置过渡到进口道布置的一段）。
- `method`（可选）：玩家选的做法 `'median'`、`'shift'`、`'narrow'`；没有值时由横断面按下面的顺序推导（`src/core/network/approachLayout.ts` 的 `chooseWidening(elements, newLane, method?)`），默认值不存。`taper` 玩家可调，范围 `taperRange`：下限同 `defaultTaper` 的最小值，上限 `TAPER_MAX` = 80 m，步长 `TAPER_STEP` = 5 m；设置时默认按当时限速算好存下，之后改限速不改几何。
- 存档：可选键，没有值时不写；`NETWORK_JSON_VERSION` 不变；读档在 `RoadNetwork.ts` 的 `parseApproach` 校验。

## 做法

三种不占地的做法按顺序取第一种放得下的（`chooseWidening`，常数在同一文件）：

| 做法 | 让出的宽度 | 进口车道宽度下限 | 其他要求 |
|---|---|---|---|
| 压缩中央分隔带 | 只压实体分隔带（绿化带、护栏），路缘带不动 | 3.25 m | 压缩后分隔带（含路缘带）≥ 2.0 m |
| 中线偏移 | 从同一端的出口道让出，中央分隔带或中心线整体平移 | 3.25 m | 出口车道 ≥ 3.25 m；放不下时出口道减少一条（靠中线的一条），至少留 1 条 |
| 缩窄进口车道 | 不让出，n + 1 条平分原进口车道宽度 | 3.0 m | 无 |

- 进口车道（含新车道）等宽，不超过原车道宽。压缩分隔带时分隔带只压到够用为止。
- 新车道一律长在最左一条驶入车道的左侧，左转、右转的路面几何相同，可行性也相同。加右转时原来最右一条驶入车道改成右转专用。
- 每个进口最多加一条。按现有预设：两种 `arterial-4board` 用压缩中央分隔带；次干路两种和 `arterial-3board-6-barrier` 用中线偏移、出口道少一条；支路和单行道都放不下。缩窄进口车道在现有预设上都放不下，只按顺序留在判断里。

## 长度

`src/core/network/approachRules.ts`（CJJ 152-2010 第 4.2.13 条）：

- 渐变段 `defaultTaper` = max(7 / 12 × 限速（km/h），最小值)，向上取整到 1 m；最小值支路 20、次干路 25、主干路 30 m。
- 展宽段范围 `lengthRange`：支路 30～40、次干路 50～70、主干路 70～90 m。默认值 `defaultLength` 按相交道路最高等级取：支路取下限、次干路取中值、主干路取上限。
- 玩家按 `APPROACH_STEP`（10 m）一档调；下限是规范下限，上限是路段放得下的长度。
- 长度从路口端口（路段退让处）量起。放得下的长度 `approachRoom` = 路段长 − 两端节点占用 − 另一端的展宽（展宽段 + 渐变段）。

## 合法性

`approachProblems` 由 `validateNetwork` 和规划共用：

- 这一端的节点是平面路口；路段没有附加车道和端点偏移。
- 按横断面能取到一种做法；路口有这个转向的出口（`turnExits`）。
- 展宽段不短于规范下限，渐变段大于 0，展宽段 + 渐变段不超过放得下的长度。

界面用 `approachOptions` 取每端两个选项、放不下的原因、默认长度和可调范围；这一端不能设（不是平面路口、没有驶入车道等）时返回 null。

## 规划和联动

- `laneOperations.ts` 的 `planApproachWidening(net, segmentId, end, w)`：w 为 null 时取消。节点有 `laneLinks`、并且车道变了（增删展宽或换转向，只改长度不算）时，这条臂驶入的连接换成新布置下的默认连接，去掉连向已不存在的出口车道的连接，其他臂不动，并给出提示。起点一端增删展宽时，改写终点节点 `laneLinks` 里对终点一端新车道编号的引用。
- 组合路段（[自动合幅](road-planning-combine.md#进口道展宽)）另一端是合幅点时，展宽放不下就先把合幅点往外推，取消或缩短后缩回；`approachOptions` 的可调上限算上能外推的长度。
- 路网修改之后，`approachFixes` 清掉不再合法的展宽（节点不再是平面路口、转向出口没了、长度放不下）并给出提示，有展宽被清掉的节点车道连接恢复默认。它在 `operations.ts` 的规划收尾和删路里调用。
- 路段被切开或合并时，节点 `laneLinks` 里的新车道按"这个节点上的新车道"重新取编号（`laneLinks.ts` 的 `carryLaneLinks`、`approachLaneAt`）。
- 路段被切开时，展宽跟着靠路口的那一段；切点落在展宽段或渐变段内时由 `approachFixes` 清掉并提示。放掉头开口离展宽太近时拒绝。接缝合并时保留。

- 自动配时选模板时，进口车道数不含左转展宽新增的车道（`junctionControl.ts` 的 `approachLanes` 按 `ControlBasis.widenedLanes` 排除）：三车道进口加左转后仍用两相位；右转展宽新增的车道照常计入。

## 有效横断面和车道编号

- `segmentProfile` 在有展宽的路段上把新车道作为车道元素插在最左一条驶入车道的左侧（起点一端插在最后一条 backward 机动车道之后），满宽处宽度为 0。`profile.approaches` 给出每端的展宽、布置、新车道和减掉的出口车道的元素序号。
- 新车道的 laneIndex 排在基本车道之后：起点一端 = 基本车道数，终点一端 = 基本车道数 + （起点一端有展宽 ? 1 : 0）。基本车道编号、`laneLinks`、车道图稳定键都不变。
- laneIndex 不等于从左到右的顺序。按位置排车道一律用 `segmentProfile.ts` 的 `endLanes`（这一端的车道，按元素序号排，去掉宽度为 0 的）；路口按臂取车道用 `laneConnections.ts` 的 `armLaneTable`。
- 同一文件的 `endWidths`、`endSpans` 给出这一端的元素宽度和位置；`endElements` 在有展宽时按端部宽度给出元素。

## 几何

- `segmentAux.ts` 的 `taperSpanEdge`：离端口 hold（退让 + 展宽段长度）以内取端部布置，hold 到 hold + 渐变段之间线性过渡，再往外取路段布置。变宽点没有 hold，结果不变。
- 新车道和减掉的出口车道的路径铺满整条路段（宽度为 0 处也保留），车道图里按弧长比例换道时位置对得上。
- 路口臂的端口位置、车道连接端点、导向箭头、停止线都读端部布置。展宽段内的导向箭头不越出展宽段（`laneArrows.ts` 的 `approachLaneTurns`）。
- 有展宽的一端照样设掉头段（[uturn-zone](uturn-zone.md)）：掉头段整个落在满宽的展宽段里，车道位置取端部布置，掉头从最左一条驶入车道（新车道）出发。另一端的展宽段和渐变段算进那一端掉头段的另一端占用。有展宽的路段不进进口道链（`approachChain.ts`）。

## 车道连接

`laneConnections.ts` 的 `defaultPairs` 分配转向时：加左转的一端，最左一条（新车道）只走左转（兼掉头）；加右转的一端，最右一条只走右转。其余车道按现有规则分配，并去掉这个转向。例：`collector-4` 加左转为 左 | 直 | 直右，加右转为 左直 | 直 | 右。流向、冲突、控制方式、待转区由 `junctionLaneRules` 按同一结果算。

## 标线

- 新车道的分界线只画在新车道的范围内：中线偏移时只画展宽段（渐变段里是导流线），其他做法画展宽段和渐变段。进口道实线区照常画实线。中线偏移减掉的出口车道，分界线只画在展宽段以外。
- 中线偏移时，渐变段内对向之间画黄色导流线（`MarkingKind` 的 `'diversion-line'`，GB 5768.3-2025 第 6.3 条：轮廓单实线，斜纹线宽 0.4 m、间距 1 m），由 `segment.ts` 的 `diversionStripes` 生成。压缩中央分隔带时分隔带随边缘收窄，不画导流线。
- 鱼肚形标线（第 4.7.9 条）不画。

## 车道图

- 新车道在几何层的 `transitionLanes` 里登记为 kind `'approach'`、toward `'right'`。车道图里它只能从右侧相邻车道换入（单向邻接），车上不再换出（`src/sim/graph/segmentPart.ts` 的 `canChange`）。
- 换入起点 `changeFrom`：中线偏移时在展宽段上游端（渐变段里是导流线）；其他做法在渐变段宽度到一半处。
- 中线偏移减掉的出口车道登记为 kind `'add'`，从渐变段一半处起可换入。
- 进口道展宽的新车道不作为出入口的驶出车道（`src/sim/engine/demand/gateways.ts`：只能从旁边车道换入、又不是附加车道的车道）。出入口放车时，没有驶出车道能直接接上下一个转向的，放宽为沿相邻车道换道能到达（`src/sim/engine/spawning.ts` 的 `fitsNext`）。

## 界面

交通面板"路段设置"组的"进口道加车道"页（[traffic-edit](traffic-edit.md#禁止变道限速车型限行进口道加车道页)）：点一段路，两端各一行（只在能设的一端显示），选"无 / 加左转专用车道 / 加右转专用车道"。选中后显示做法按钮（自动 / 压缩中央分隔带 / 中线偏移 / 缩窄进口车道，`approachOptions` 给出每种做法放不放得下和原因，放不下的置灰）、渐变段长度（± 5 m）、出口道减少的条数，展宽段按 ± 10 m 调。换做法使车道位置变化时，这个进口的车道连接恢复默认并提示。

## 测试入口

- `src/core/network/approachRules.test.ts`：可行性表、拒绝原因、起点一端与终点一端镜像、默认长度、规划和撤销、存档往返、删路和接路时清除。
- `src/sim/graph/approachWidening.test.ts`：新车道的换入起点和单向邻接。
- 测试场景 `approachWidening`：主干路东西 × 次干路南北，东、北进口加左转，西进口加右转。
