# core/network：主路单独下穿、上跨

[主辅路自动合幅](road-planning-combine.md)的子页：主辅路与横路的路口，主幅（主路）在路口前后单独下穿或上跨横路，两侧辅路留在地面合成一条组合路段，与横路成一个普通路口。代码在 `src/core/network/mainCross.ts`、`src/core/network/mainCrossSite.ts`，分隔带的显示在 `src/core/geometry/mainCrossMedian.ts`。

## 数据

没有新字段，全是普通节点、路段和合幅点：

- **辅路组合路段**：路口两侧靠路口的一截，横断面是两侧辅路合成的组合横断面（`combinedSectionId`），跨过主幅的间距 = 左间距 + 主幅宽 + 右间距，中间分隔带里是主幅。幅名都叫"辅路"（`partLabels`）。路口一端设[进口道展宽](approach-widening.md)（见下）。
- **合幅点** A、B：主幅离开地面处。一侧是整组的组合路段（主干，无偏移），另一侧两件：辅路组合路段和主幅，各带偏移（[分幅点](ramp-data.md#合法性规则)，车道按横向位置对齐，一件可以是中间夹着另一件的组合路段）。
- **主幅**：A 到 B 经各变坡点的普通路段，主幅只有一幅时是普通横断面，几幅时是组合路段。

识别：`mainCrossSite`（路口上一条组合路段驶入、一条同横断面的驶出，主幅两侧都有辅路，`mainParts` 判主幅）；`mainSplitSite`（路口两臂是辅路组合路段，两端合幅点上 `innerPart` 找到落在分隔带里的件，`walkPart` 沿它经 2 臂节点走到另一个合幅点）。

## 规划

- **主路下穿、上跨**（`planMainCross(net, nid, 'under' | 'over')`）：坡度、竖曲线、净空取修路交叉方式的默认值（`crossingDesign`，[crossing-road](crossing-road.md)），`crossingProfile` 按路口退让加展宽段和渐变段（下穿再加挡墙）给约束，展宽占用的分隔带下面主路在暗埋段或桥上；两端留给远端节点退让和 `MIN_SEGMENT_LENGTH`。合幅点放在第一个、最后一个变坡点外一个竖曲线切线长处。路口两侧的组合路段各切成两截：远端一截仍是整组（换新 id），靠路口一截换成辅路组合路段；主幅平面按组合路段切向用三次曲线（`hermite`）连接，合幅点一端带偏移。限速、限行、禁止变道按幅带过去（`carryPartFields`）。两条辅路组合路段在路口一端自动设进口道展宽（`autoWidening`）：左转、压缩中间分隔带，条数按 新车道 2 + 出口道展宽 2、2 + 1、1 + 1、1 + 0 取第一个放得下的，展宽段、渐变段取默认长度；带展宽的纵断面放不下时退回不展宽并提示；某一臂的展宽不合法（`approachProblems`，如丁字路口没有左转出口）时只这一臂不设并提示。路口车道连接恢复默认：辅路组合路段的最左进出车道都在辅路幅上，两条辅路臂有默认掉头（桥下掉头，从一侧辅路横穿分隔带回到另一侧辅路）；原来是信号路口（玩家设的或按等级默认的）时存成自动配时的信号灯，否则辅路按等级默认变成无信号路口。放不下时报"主路下穿放不下：路口驶入一侧是本次新修的（或已有的）主辅路（到节点 X，离路口 L m），这一段至少还要长 N m"；是否新修由 `withMainCrossings` 按远端节点是否本次新增判断，远端节点是进出口时加"分开段里不能有进出口"。校验走 `checkPlannedChange` 加 `rampProblems`。
- **主路回到地面**（`planMainAtGrade`）：去掉主幅单独的一段和两端合幅点，靠路口两截换回整组的组合路段，限速等按幅拼回（主幅取单独一段第一段的设定），合幅点处按接缝合掉。
- **修路交叉方式**（`withMainCrossings`）：选主辅路卡片修路、交叉方式选下穿或上跨时，`RoadTool.planSingle` 先按平交规划，再对这一笔新成的每个主辅路路口做 `planMainCross`，合成一个变更集；某个路口做不了时整笔报错。
- 生成后是普通节点和路段，玩家按纵断面逐点调高度；拖主幅高度时不自动拆开或合回。

## 检查的豁免

主幅整个落在辅路组合路段的中间分隔带里，同层不算重叠：规划的重叠检查（`planBase.ts` 的 `insideMedian`）、`validateNetwork` 的共线重叠（`medianHolds`）、几何不变量在宽于 3 m 的分隔带处断开路面带（`invariants.ts`）、路口问题检查（`junctionProblems.ts` 的 `inMedian`）。

## 显示

辅路组合路段上，主幅的层决定中间分隔带怎么画：`mainCrossStripRanges` 按每个采样点上主幅与组合路面的高差算出两段范围，写进 `SegmentGeometry.hiddenStrips`、`bareStrips`。

- **不画**（`hiddenStrips`）：主幅在地面、敞开段或接近地面（高差不到 `LAYER_DZ`）的范围，露出主幅或 U 形槽。
- **实体分隔带**（`bareStrips`）：主幅在暗埋段（路面比组合路面低 `COVER_MIN_DEPTH` 以上）的范围，分隔带下面是隧道结构，不画草、不种树。这条分隔带宽三四十米，只沿两边各画一条 1.5 m 宽的窄实体带（CJJ 37 表 5.3.4 两侧带分隔带最小宽度；`src/render/roads/bareMedian.ts` 的 `BARE_BAND`，高度、路缘同绿化带，顶面混凝土色 `palette.ts` 的 `SOLID_MEDIAN`），中间不画、露出地面，与其他暗埋段上方的地面一样（#253：整条画成实体是一整块米灰色大板）。不到 6 m（`BARE_SPLIT_WIDTH`）的四边形整条画实体。端头（`stripEnds`）的窄带沿轮廓向里偏 1.5 m 绕一圈（`bareEnd`），端头外压平的掉头段路面只铺轮廓以外；窄带挨着不画、压平的四边形时两条各画端面，挨着整条高出路面的四边形时中间一段对着它画端面；贴地路段在非平地上的挖开层让出中间。
- 其余范围（主幅上跨、从分隔带里出来到地面以上）照常画绿化带。

范围按组合路段的采样点给，洞口、接地点落在两个采样点之间时按四边形中点的高差归到一侧；`roadPieces.ts` 跳过不画的四边形、把实体的四边形换成实体外观，`streetTreePlan.ts` 在不画和实体的范围里都不种乔木、灌木。主幅路段变了时 `GeometryCache` 用 `mainCrossNeighbors` 把两端合幅点上的辅路组合路段标脏。

## 界面

编辑模式点路口，圆盘"路口"分组：能做时显示"主路下穿""主路上跨"，已分开时显示"主路回到地面"（`EditTool.mainCrossChoice`、`mainCross`，`AppActions.mainCross`）。

## 进出口

辅路组合路段两侧辅路方向相反，`sideOpeningLanes` 找不到出口、入口，不能设进出口；分开段的远端是进出口时规划报错（见上）。

## 测试入口

`src/core/network/mainCross.test.ts`（下穿、上跨、回到地面、撤销、存档往返、车道连接、自动展宽和主路暗埋段范围、导向线、丁字路口、幅名、进出口拒绝、修平行路选下穿）；`src/core/geometry/mainCrossMedian.test.ts`（分隔带的不画、实体范围与主幅分层一一对应）；场景 `mainSideUnderpass`。
