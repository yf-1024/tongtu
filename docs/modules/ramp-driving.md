# 模块页：sim/engine 匝道（汇入、驶出、交织、出口排队）

本页是 [sim-engine](sim-engine.md) 的子页，写快速路匝道和车道变少处的变道规则。加速车道汇入是强制变道，不是路口连接边。代码在 `src/sim/engine/ramp/rampMerge.ts`，判定入口在 `src/sim/engine/laneChange/laneChanger.ts` 的 `LaneChanger.consider`，前瞻在 `src/sim/engine/navigator.ts`。参数取值见 [generated/catalog.md](../generated/catalog.md)。

附加车道、变道窗口起点（`edgeChangeFrom`）、车道尽头（`edgeLaneEnd`）、单向相邻由车道图给出，见 [sim-graph](sim-graph.md)。所有匝道判定只在这些特殊车道边或前方有分流节点时做，没有匝道的路网结果不变。

## 车道分类

- **附加车道**（`ramp/rampMerge.ts` 的 `auxLanes`）：从匝道车道沿零长度直连（前后两个方向，经过延续节点）只经过附加车道（车道图的 `edgeAux`）能走到的车道，即分合流节点的变速车道和贯通的辅助车道。主线车道数增减时附加车道在变宽点接较宽一条的基本车道，走到那里停下。
- **加速车道**（`RampMerging.accel`）：附加车道里朝主线一侧的相邻车道是主线车道、主线车道却不能换入的车道边；汇入时换过去的车道是 `RampMerging.mergeTo`（右侧入口是左邻，左侧入口是右邻）。双车道入口的外侧一条（`RampMerging.outer`）先并入内侧加速车道（`movedInside`，不计入汇入统计），再由内侧并入主线；外侧车道尽头在渐变段起点，内侧在渐变段起点 + `END_STOP_FRACTION` × 渐变段长。
- **快速路主线车道**（`LaneChanger` 的 `mainline`）：快速路等级、不是附加车道；路网里有分流节点时才算。
- **收掉的车道延续成的减速车道**（`LaneChanger` 的 `droppedMain`，主线车道数增减）：从主线车道沿零长度直连往下游走到的附加车道。上面的车换到主线车道时按主线车道上的车处理（"出口排队"一节的"不在车道内停车等并线"）；作为目标车道时仍是减速车道，出口车照常排队换入。理由见[主线车道数增减](../../.agents/notes/implemented/feature/2026-11-09-主线车道数增减.md)。
- **收掉的车道**：变宽点处有车道尽头、单向相邻，但不与匝道相连的车道（含双车道匝道 2→1 的过渡）。不是加速车道。
- **分流节点**：同一条有向路段的车道边在节点上零长度直连到两条以上不同的有向路段（`Navigator` 构造时识别）。

## 加速车道汇入

- 车一进入变道窗口就按强制变道找间隙并入主线，期限是车道尽头。路线已作废的车也朝主线一侧并（左侧入口向右）。
- 判定换入时，主线后车的减速度上限固定为 `rampYieldDecel`，不随紧急程度放宽；本车的安全减速度照常随紧急程度放宽。不调用 `seekGap` 减速让到主线车后方。
- 除 IDM 外也接受运动学条件（`ramp/rampMerge.ts` 的 `kinematicOk`）：后车按 `rampYieldDecel` 减速、汇入车按它在主线上的 IDM 加速度加速时，两车车速相同之前后车不进入汇入车后方 s0 + `SOFT_MARGIN` 以内。
- 汇入后 `SOFT_TIME` 秒内条件仍成立时，后车以汇入车为前车的减速度不超过 `rampYieldDecel`（`soften` 登记，`RampMerging.softFloor` 在计算加速度时施加）；条件不成立时照常按 IDM。
- **车道尽头**是静止前车（`src/sim/engine/leader.ts`），没并进去的车停在那里。驶过车道尽头走到车道末端计入 `laneEndRuns` 并移除车辆，不算完成出行，正常为 0。
- **依次交替**（实施条例第五十三条）：汇入车在加速车道上停等累计超过 `zipperWait`、主线上它投影位置后方最近的车车速低于 `zipperSpeed` 且按舒适减速度停得下时，那辆车把汇入车当前车，停在它后方让它并入（`RampMerging.blocked`、`afterAccelerations`）；停不下的不让，由下一辆让。
- 统计：`RampMerging.merges`；汇入后 `MERGE_WATCH` 秒内新后车的前车仍是汇入车、减速超过 `HARD_YIELD_DECEL` 的计入 `hardYields`；依次交替让行的车·步计入 `zipperSteps`。

## 车道变少

收掉的车道按普通强制变道（`laneChanger.ts`）：

- 离车道尽头不到"`mandatoryDistance` + `mandatoryPerLane` × 车道数"才强制，之前照常自由变道。可以减速让到旁边车道某辆车后方（`seekGap`）；安全减速度随紧急程度放宽。
- 判定也接受运动学条件，后车的减速度随紧急程度从 `rampYieldDecel` 放宽到 `laneDropYieldDecel`，换过去后新后车按这个值登记 `soften`。
- 自由变道不换进离车道尽头（含接缝下游收掉的车道）不到 `mandatoryDistance` + `mandatoryPerLane` 的车道（`laneChanger.ts` 的 `endsSoon`），否则换过去立刻又要强制并回来，找不到空当就停在尽头。
- 在尽头停等超过 `zipperWait`、旁边车道后车车速低于 `laneDropZipperSpeed` 且按 `laneDropYieldDecel` 停得下时依次交替，让行减速度上限也是它。

## 驶出

- **多段前瞻**（`navigator.ts` 的 `lookahead`）：沿本车道唯一的零长度直连后继往前，最多 3 条后续路段、离车头 2400 m，遇到连接边或车道尽头停下；找到分流节点时按总共要跨越的车道数决定强制变道：起点是"`mandatoryDistance` + `mandatoryPerLane` × 总车道数"，期限是本车道和目标车道在分流节点那条有向路段上变道窗口终点的较小者。目标车道在后面的路段上时先在本路段向那一侧靠。
- **提早靠边**：主线（高速公路、快速路）上要跨 2 条以上车道才接得上分流后路线的车，离期限不到 `exitEarlyDistance`（2200 m，GB 51038-2015 9.7.2）时按交织段的条件往出口一侧换，不减速；通往父匝道交织段的出口和已排队的出口同样提早。
- **换进减速车道不受换道冷却限制**（`consider` 的 `cooling`）：只换已有的空当。
- 前瞻启用时强制变道另有两条：紧挨着减速车道、还没换过去的车按减速车道上沿路线的前车减速（`followTarget`）；目标车道上的后车比本车慢不到 `AHEAD_PASS_SPEED` 时减速让它先过（`seekGap` 的 `passSpeed`）。
- 自由变道不换进回不来的车道（减速车道：外侧没有相邻车道），直行车不进减速车道。左侧出口与右侧镜像，从最左车道向左换入减速车道。
- 跨接缝前瞻（`lookaheadJunction`）遇到分流节点就停，分流前由 `lookahead` 管。
- 匝道分岔节点（`nodePart.ts` 的直连节点类型）与分流节点相同：要去另一条分支的车在主干上强制变道；汇合处两条分支各接主干一条车道，不用换道。

## 出口排队

快速路主线上分流前的强制变道（依据实施条例第八十二条、第八十五条，不在快速路车道内停车）：

- **不在车道内停车等并线**：快速路主线车道上的车要换到另一条主线车道时，为此主动减速（`seekGap`、`followTarget`）不低于 `exitYieldMinSpeed`；跟本车道前车照常。到期限没并进去按走错车道改路线。已在最右车道、等着换进减速车道的车就是排队，照常减速、停车；交织段辅助车道没排队时按"交织"的下限。
- 这种限速换道也接受运动学条件，换过去后新后车按 `rampYieldDecel` 登记 `soften`。
- **提前排到队尾**：要跨越 2 条以上车道、目标是减速车道时，排队车尾（`queueTail`）由减速车道和它上游最右车道上车速低于 `exitQueueSpeed`、前后相距不超过 `QUEUE_GAP` 的车接成，快车跳过，最远 `QUEUE_RANGE`；期限取"到减速车道变道窗口终点"和"到排队车尾"的较小者。
- **插进排队车道时把随后的减速算进去**：目标车道有排队时，`kinematicOk` 的 `braking` 为真，前车加速度可以为负（最低 −`idmDecel`）；`rampYieldDecel` 加前车加速度不大于 0 时只在两车车速相同、间距够时成立。

## 错过出口

错过出口的车按终点不可达处理，规则见[寻路](routing.md)\"终点不可达\"。

## 交织

入口到下游出口距离不够时，两段变速车道贯通成一条辅助车道（[network](network.md) 的匝道操作）。辅助车道两侧都能变道，不是加速车道，按普通强制变道和自由变道处理：从辅助车道并入主线、从主线换入辅助车道两个方向都发生。

父匝道（匝道上修了分合流的那条匝道）上的交织段：匝道等级上两侧都能换道的附加车道和它左侧的父匝道车道（`LaneChanger` 的 `weave`，`weaveLanes`）。上面分流前要换道的车：

- 离期限还超过强制变道起点时也按强制变道找空当换，不减速：本车 `mobilSafeDecel`，目标车道后车按 IDM 或运动学条件不超过 `rampYieldDecel`，换过去后登记 `soften`。
- 到强制变道起点后可以减速等空当，和"车道变少"一样接受运动学条件、停等久了依次交替；为车速相近的后车让行的 `AHEAD_PASS_SPEED` 乘以急迫程度。
- 为换道减速时车速不低于 max(`weaveMinSpeed`, √(2 × `weaveYieldDecel` × 离期限的距离))：越接近末端越慢；跟本车道前车照常。到期限没换过去的走错车道。
- 并排互换车道的两车由后车让：这条对所有强制变道都成立，见[变道](lane-change.md)"强制变道"的找间隙。

快速路主线上的交织段（`mainWeave`：其余等级上两侧都能换道的辅助车道和双向相邻的主线车道）按普通强制变道和出口排队规则，只有两条与父匝道相同：并排互换车道由后车让；两车道之间分流前的强制变道按上面的减速下限。

理由和数值见[交织段的换道](../../.agents/notes/implemented/feature/2026-11-09-交织段的换道.md)。

## 修改路网

换图规则见 [sim-engine](sim-engine.md)"寻路与换图"。匝道相关的结果：在附加车道所在路段中间切开主线、修下游出口贯通辅助车道时，车辆全部保留；拆匝道只移除匝道和附加车道上的车，主线上的车保留。`RampMerging.inherit` 沿用统计和按槽位的状态，观察中的汇入和本步的让行不跨图。

## 测试

`ramp/` 下：`entry`（入口，含左侧）、`exit`（出口：驶入匝道比例、提前靠右、直行车不进减速车道，含左侧）、`exitQueue`（排队回溢）、`weave`、`weaveSwap`（并排互换车道不互等）、`branch`（匝道之间的分合流和交织）、`double`（双车道变速车道）、`transition`（双车道匝道过渡）、`fork`（匝道分岔、汇合）、`edit`。样例立交的出口走错车道在 `src/sim/interchanges.test.ts`。车道变少在 `src/sim/engine/transitionMerge.test.ts`、`laneDropAfterJunction.test.ts`。共用工具在 `ramp/testing.ts`。

## 决策记录

[双幅快速路与匝道](../../.agents/notes/implemented/architecture/2026-10-30-双幅快速路与匝道.md)（"模拟"一节有各项取值的理由和放弃的做法）、[立交出口走错车道原因](../../.agents/notes/implemented/bug-fix/2026-11-19-立交出口走错车道原因.md)、[双车道变速车道](../../.agents/notes/implemented/feature/2026-11-04-双车道变速车道.md)、[变宽相接](../../.agents/notes/implemented/architecture/2026-10-30-变宽相接.md)。
