# core/snapping：吸附与对齐

目录 `src/core/snapping`。

## 职责

给修路工具计算"光标应该落在哪个点"：把光标位置按固定优先级吸到已有道路、对位点、引导线、角度、格点上，并给出引导线、说明文字和测量值。纯函数，不带状态，不依赖 three、react、DOM；显示由 `src/tools` 负责。

## 对外契约

- 类型：`src/core/snapping/types.ts`（`SnapQuery`、`SnapResult`、`SnapKind`、`SnapSettings`、`PlacedPoint`、`GuideLine`、`AlongPoint`、`MeasureInput`、`RoadMeasure`）。字段含义以该文件注释为准，本页不抄。修改该文件属于契约变更。
- 吸附入口（`src/core/snapping/snap.ts`）：
  - `computeSnap(net, query)`：返回一个 `SnapResult`；`result.target` 可直接作为 `planAddRoad` 的端点。
  - `gridPoint`、`snapToGrid`：格点位置，修路工具在没有走 `computeSnap` 的地方也会用。
  - `alignHalfCellStart`：半格宽的路画线方向确定后，把吸在格点上的起点横向挪到外侧（右侧）红线落在格线上的位置。
  - 常量 `JUNCTION_ALIGN_DISTANCE`、`GUIDE_RANGE_FACTOR`、`GUIDE_RANGE_MAX`、`ANGLE_STEP_DEG`、`ANGLE_TOLERANCE_DEG`。
- 测量（`src/core/snapping/measure.ts`）：`measureRoad(net, input)` 返回弧长、起终点方位角、最小转弯半径、与起终点路口的交角、转角、圆心角、坡度、立体交叉的最小净空和每个交叉点的两路高程（`crossings`），供浮动标签使用；曲线与 `planAddRoad` 用同一份，半径判定一致。直线不采样：圆心角为 0，净空只按两端点与已有道路求交。
- 从路端延长（`src/core/snapping/extend.ts`）：`extendFromRoadEnd(net, start, toward)`，满足条件时返回换成断头节点的起点，否则 `null`。
- 变宽路端对齐（`src/core/snapping/roadEndAlign.ts`）：`roadEndAlignPoints`（一个断头上中心、左、右红线三个点）、`ALIGN_NOTES`；`computeSnap` 内部用 `findRoadEndAlign`。
- 沿已有道路正上方修路（`src/core/snapping/alongRoad.ts`）：`alongRoadPath(view, from, to)` 给出沿下层道路依次相接的曲线，`planAlongRoad(net, request)` 逐段经过 `planAddRoad` 校验并合成一个变更集。
- 平行偏移求解（`src/core/snapping/offsetLine.ts`）：`roadChainPieces` 沿延续节点串出整条道路的曲线链，`offsetPathLine(line, d)` 求偏移线（右侧为正，接缝斜接；折角超 45° 或内侧半径小于 1 m 返回 `null`），`locateOnLine` 按点定位，`sliceLine`、`sliceLineBetween` 截取一段（带起终点和切向，`pieces` 可作 `planAlongRoad` 的 `path`），`parallelRefLine`、`mergeShortPieces`（并掉短分段）。
- 沿路行走（`src/core/snapping/roadWalk.ts`）：`walkRoad`、`outgoingTangent`、`isJunctionNode`，供路口对位和"距相邻路口"计算。
- 不变量：
  - 同样的路网和查询得到同样的结果；平局按固定次序打破（来源 id、生成顺序）。
  - 绘制工具每帧都调用，候选路段只从空间索引（`net.querySegments`）取，不遍历整个路网；性能阈值见 `src/core/perf.test.ts`。
  - 只读路网，不产生变更集（`planAlongRoad` 除外，它返回变更集由调用方执行）。

## 语义

- **优先级**：`computeSnap` 按下表取第一个命中的结果。依据和放弃的方案见[吸附与对齐](../../.agents/notes/implemented/feature/2026-10-29-吸附与对齐.md)。

  | 顺序 | `SnapKind` | 说明 |
  |---|---|---|
  | 0 | `node`（带 `align`） | 宽度不同的断头的中心、左红线、右红线三个点，吸到哪个就按哪种方式对齐（[变宽相接](../../.agents/notes/implemented/architecture/2026-10-30-变宽相接.md)） |
  | 1 | `node`、`segment` | 已有道路，节点优先，其次路段；连通性永远优先 |
  | 1' | `along-segment` | 已有路段中心线正上方或正下方的空地点（双层道路），不与它相连 |
  | 2 | `junction-align` | 路口对位，对准已有道路对面的支路，形成十字 |
  | 3 | `guide-intersection` | 两条引导线的交点 |
  | 4 | `extension`、`perpendicular`、`parallel` | 单条引导线 |
  | 5 | `angle` | 角度锁定 |
  | 6 | `grid` | 格点 |
  | 7 | `free` | 光标原位 |

- **开关**：`SnapSettings` 的 `align` 控制第 2～4 级的引导线与对位，`angle` 控制角度锁定和沿线取整，`grid` 控制格点。`free`（按住 Alt）只保留第 0、1 级，关闭 1' 及以下。
- **已有道路按路面判断**：光标离路面不超过 `radius` 就命中；路面是中心线两侧各半个路宽的条带（有附加车道时取光标一侧的外缘宽度），两端在端点处平齐。几条都命中时依次比离路面的距离、离中心线的距离、路段 id。只吸高差不超过 `AT_GRADE_MAX_DZ` 的对象。
- **路口范围与 8 m 范围**：光标落在路口节点的端口退让距离以内，或离延续节点、断头不到 `MIN_SEGMENT_LENGTH` 时，吸到那个节点而不是路段上的点，否则修路必然失败。判断用的弧长与 `planAddRoad` 相同，由结果的 `t` 经 `lengthAtT` 求出。
- **路口对位**：只对准沿路 `JUNCTION_ALIGN_DISTANCE` 以内、"一侧有路、新路这一侧还空着"的节点；两侧都有路的已经是十字，不再对位。
- **引导线**：垂线（过起点、垂直于起点所在道路）、延长线（路端沿切线向外；端点处另有路段在 5° 以内延伸时不给）、平行线（接近直线的路段，红线到红线的间距取整格，只给光标所在一侧）、偏移线（弯曲的路段，规则同平行线，不求交点，带 `GuideLine.path`）；两者给出 `SnapResult.parallelTo`。搜索范围 `min(radius × GUIDE_RANGE_FACTOR, GUIDE_RANGE_MAX)`，平行线按红线量。
- **引导线选择**：单条线得分 = 光标到线的距离 + 偏置 × `radius`，平行线偏置 0.25，其余 0，取最小。两条线夹角小于 10° 不求交点；同一来源的线不求交点；交点落在起点上的不取。
- **角度锁定**：参考方向依次取曲线起点切线（曲线终点）、上一段末端方向、起点所在道路、正东；方向取 15° 的倍数，容差 4°，长度取整格。曲线控制点有上一段方向时是硬约束：锁在切线射线上，单条引导线不能把它拉离。角度射线作为一条引导线参与第 3 级求交。
- **吸附到路段后沿路再对齐**：有起点且开了角度时，取"角度方向与这条路的交点"和"起点到这条路的垂足"中离光标最近且在半径内的一个；没有时开了格点则按格点（只对与坐标轴平行的直路）。对齐后重新判断路口范围。
- **格点**：偶数格宽的路吸到格点，奇数格宽的吸到格子中心，使红线落在格线上。宽度取新路横断面总宽；平行修路（`SnapQuery.width`）按整组总宽算。半格宽的单幅路见 `gridPoint` 注释和[双幅快速路与匝道](../../.agents/notes/implemented/architecture/2026-10-30-双幅快速路与匝道.md)。
- **高程**：吸到对象时取对象高程；吸到空地点时保持光标处的离地高度（`heightAboveGround`），地面起伏时高程随地面变。
- **双层道路**：绘制高程与路段路面高差不小于 `MIN_CLEARANCE`、光标离中心线不超过半径时，吸到中心线正上方或正下方，`SnapResult.along` 给出下层路段和参数；离路段端点不到 `MIN_SEGMENT_LENGTH` 时挪到端点正上方。起点、终点都在正上方时，修路工具用 `alongRoadPath` 取曲线（跨路段按弧长最短路径在节点处分段），用 `planAlongRoad` 规划，高程按弧长线性插值。放控制点时不吸。理由见吸附与对齐的决策记录和[桥墩立墩规则](../../.agents/notes/implemented/architecture/2026-10-30-桥墩立墩规则.md)。
- **从路端延长**：起点在路段上、沿路离该路段某个断头不超过 `EXTEND_MAX_DISTANCE`，且新路方向与路在断头处向外的方向夹角不超过 `EXTEND_MAX_ANGLE_DEG` 时，起点换成断头节点。只看起点所在的这条路段；每帧重新判断，不写回已放下的起点；Alt 时不换。
- **交角**：新路的臂与已有各臂的最小夹角，不折算成锐角，接上后成为路口（至少 3 条臂）才有值；`planAddRoad` 的"交角偏小"警告与 `measureRoad` 用同一个量。
- **圆心角、净空**：圆心角是切向沿整条曲线转过的角（直线为 0）；净空是与已有道路立体交叉处的最小高差，平交和两端接上的路段不算，没有立体交叉时为 `null`；`crossings` 按弧长排序列出每个立体交叉点（位置、新路高程、已有路高程、高差），新路高程按两端线性插值。两者都只给标签一个可读的数，判定仍由 `planBase` 的路面剖面和重叠检查做。

## 限制

- `computeSnap` 无状态，引导线之间没有滞后（不记上一帧选了哪条），光标位置唯一决定结果。要加滞后需要改 `SnapQuery` 契约。
- 吸附半径随相机距离变化（最大约 30 m）；半径很大时紧贴路边的前一两条平行线落在路面吸附范围内选不到。
- 格点对齐只用于与坐标轴平行的直路；斜路上的格点不在中心线上。
- 沿路正上方修路要求起点、终点都吸在下层道路上；只有一端在正上方时按普通直线或曲线修。此时直线、曲线模式和控制点不起作用。
- 断头附近按格点对齐时，可能把接点拉到离断头太近、丁字路口放不下的位置。
- 路口对位和"距相邻路口"沿道路行走最多经过 64 条路段、2000 m。
- `findSnap`（`src/core/network/operations.ts`）按中心线判断对象，是另一套较简单的查询，测试场景靠它按坐标取目标；工具里不要用它代替 `computeSnap`。

## 扩展点

- **新增吸附种类**：`types.ts` 的 `SnapKind` 加值；在 `snap.ts` 的 `computeSnap` 里按优先级插入检查；同一次提交更新上面的优先级表，并检查 `src/tools/RoadTool.ts` 对各 `kind` 的显示（标记颜色、说明）。
- **新增引导线种类**：`GuideLine['kind']` 加值，在 `collectGuides` 生成，`GUIDE_BIAS` 补偏置；引导线的画法在 `src/tools/guideLine.ts`。
- **新增路端的对齐方式**：`roadEndAlign.ts`，对齐规则本身在几何层 `src/core/geometry/transition.ts`。
- **给其他对象复用**（地块、站点等）：`computeSnap` 只认路网和修路的 `SnapQuery`；复用时先把与道路无关的格点、引导线部分拆成独立函数，再在新工具里组合。
- 修改 `types.ts` 的字段含义，`src/tools`、`src/ui` 和 `src/core/network/operations.ts` 的 `planAddRoad` 都要同步检查。

## 测试入口

- `src/core/snapping/snap.test.ts`：优先级、格点奇偶、平行线、路口对位、引导线交点、角度锁定、沿路对齐、已有道路命中范围、测量、交角警告。
- `src/core/snapping/extend.test.ts`：从路端延长。
- `src/core/snapping/roadEndAlign.test.ts`：变宽路端的三个对齐点。
- `src/core/snapping/alongRoad.test.ts`：正上方吸附、曲线重合、跨路段分段、净空提示。
- `src/core/snapping/offsetLine.test.ts`：偏移精度、斜接、内侧自交、定位与截取。
- `src/tools/RoadTool.test.ts`、`src/tools/guideLine.test.ts`：工具对吸附结果的使用与引导线画法。
- `src/core/perf.test.ts`：吸附单次耗时（性能测试）。
