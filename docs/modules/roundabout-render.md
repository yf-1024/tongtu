# 环岛的画面

[roundabout](roundabout.md) 的子页，涉及 [geometry](geometry.md)、[junction-markings](junction-markings.md)、[render](render.md)。环岛（一圈带 `RoadSegment.ring` 的单向环道路段，臂在环上接成 T 形路口）的画面：中心岛、环道标线、进口标线、分向岛导流线、人行横道位置。依据见[决策记录](../../.agents/notes/implemented/feature/2026-12-10-环岛的画面.md)。

## 中心岛

- 草地是没被道路盖住的地面。环道横断面最左侧是 0.3 m 绿化带（高出路面、周边立缘石），中心岛边缘半径 = `RingInfo.islandRadius`。
- 环道路段在路口端口处结束，路口里没有这条绿化带。`ringIslandStrip`（`src/core/geometry/ringIsland.ts`）给环道穿过的路口补一段同样的绿化带（`JunctionGeometry.islandStrip`：外弧 `islandRadius + 0.3` 与内弧 `islandRadius` 围成的扇环，两条径向边与路段的绿化带相接，不画立面），渲染在 `roadPieces.ts` 的 `addIslandStrip`，外观取绿化分隔带的 `elementLook`。
- 中心岛里的树按普通地面规则种，不设专门的规则。

## 环道标线

- 环道路段（`SegmentGeometryInput.ring`，由 `GeometryCache` 按 `seg.ring` 传入）不画进口道实线和导向箭头：环上没有"进口车道"，2 车道环道的同向车道分界全程是虚线。
- 环道进口（臂接环处）：减速让行线和倒三角沿用[停止线和让行线](junction-markings.md#停止线和让行线)，由臂端口处的 `armSign` 决定；环道一侧没有停止线。让行线在人行横道上游 1.5 m 处，不是 GB 51038-2015 第 13.6.6 条第 4 款的"距环岛 2 m"（同条第 2 款：设人行横道时让行线距横道 1～3 m，两条不能同时满足，取第 2 款）。

## 人行横道位置

环岛进口臂的人行横道靠环道一侧的边，离环道车行道边缘（路缘石延长线）`RING_CROSSWALK_SETBACK`（6 m），普通路口是 `CROSSWALK_SETBACK`（2 m）。实现在 `corners.ts` 的 `crosswalkSetbacks`：相交道路是环道路段、本臂不是环道路段时用 6 m；端口由横道位置反推，所以整个路口随之放大。环道路段自己的端口按普通路口处理。

## 分向岛导流线

第一版不做实体岛，只画标线（`ringIslandMarkings`，`ringIsland.ts`）：

- 范围：双向臂（两个方向都有机动车道）在人行横道远边和环道车行道边缘之间画一个三角形，尖端离横道远边 `RING_ISLAND_TIP_GAP`（0.8 m），底边离环道边缘 `RING_ISLAND_BASE_GAP`（0.3 m），底边宽 `RING_ISLAND_WIDTH`（3 m），最长 `RING_ISLAND_MAX_LENGTH`（8 m）；放不下（短于 `RING_ISLAND_MIN_LENGTH`）时不画。
- 画法：边缘线（`gore-outline`）加 V 形线（`goreChevrons`，`gore-chevron`），与分合流三角区同一套画法和渲染。
- 环道边缘位置：`JunctionLayout.ringEdges`（臂上环道路缘石延长线交点离节点的距离，只有环岛进口臂有值）。

## 测试

`src/core/geometry/ringRender.test.ts`：横道离环道边缘 ≥ 6 m、每臂一个导流线三角和每个环岛路口一段绿化带、环道路段没有箭头和实线。画面用 `?scene=roundabout` 看。

## 限制

- 导流线只是标线，车辆路径不避开它。
- 车辆在让行线停车后要先穿过人行横道才进环，让行线到环道边缘约 9 m；车头停在让行线下游边，见[模拟适配](roundabout.md#模拟适配)。
