# 几何的缓存

[geometry](geometry.md) 的子页。几何是只读视图的纯函数，缓存只省重复计算，不改算法和计算顺序，结果逐位不变（场景哈希验证）。

- 一次路口布局内：边缘线按（臂、偏移、上限）只算一次（`corners.ts` 的 `edgeLineMemo`）；`widenCorners` 每轮只算转角路缘，两条臂后退距离都没变的转角沿用上一轮的结果。
- 一次几何更新内（`GeometryCache` 的全量和增量）：掉头段要读另一端节点的核心布局，每个节点只算一次（`junctionLayout.ts` 的 `CoreLayouts`）。
- 掉头段（`uturnZone.ts` 的 `defaultZoneUturn`）按臂车道和多边形对象缓存，布局和车道连接共用一次结果；横道带形状按每条边的深度范围跳过不可能相交的边（`crossingShape.ts` 的 `edgeDepths`）。
- 规划时：路口布局跨规划按读到的内容复用，见 [road-planning](road-planning.md)"规划的缓存"；桥墩检查用的路段、路口几何按布局对象缓存（`GeometryCache.ts` 的 `planPierWorld`），每条路段留 4 份，因为改前、改后两个世界的布局对象不同。

- 点到曲线的最近点（`seamMerge.ts` 的 `nearestOnCurve`）：64 个采样点以上的曲线按对象缓存每 16 段的包围盒（`polyline.ts` 的 `polylineBlocks`），投影时跳过包围盒比当前最近距离还远的组（`projectOnBlocks`），结果与逐段投影相同。三角区沿匝道逐点投影到整条主线上，曾是规划和预览里最大的热点。
- 绕行候选（`tangentPath.ts` 的 `bypassTurning`）判断候选线形是否进入障碍时，先查上次挡住的障碍圆。

缓存的键必须覆盖计算读到的全部输入；新增读取时同步改键，否则会返回旧结果，场景哈希不一定测得出来。
