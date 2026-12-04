# #180 交接（worker 会话 issue-180c 接手）

## 状态

分支 `issue-180-add-remove-aux`，最新提交 `8e01c93`（已推）。上一个会话跑了约 20 分钟，**加辅路还差最后一个节点**。

## 做完的（都在 8e01c93）

- 合入最新 main（dce8ca0）。
- `src/core/network/sidePart.ts`：加辅路三截、左侧/右侧、去辅路、记下原曲线。
- `src/core/network/sidePart.test.ts`：10 个测试，**8 个过、2 个不过**（`去掉这一幅：回到原来的三截合成一段`、`左侧加辅路再去掉`），
  还有 4 个加辅路的测试也挂在同一个原因上（见下）。
- 变宽点上收掉的车道左右（`transition.ts` 的 `toward`）改成按路段坐标系。
- 派生主幅横断面只在被引用时进存档（`RoadNetwork.contentJSON`）。
- `RoadSegment.originalCurve` 记原曲线控制点，去辅路照着放回去。
- 规划基座的路口布局走 `plannedLayout`。

## 卡住的地方

`planAddSidePart` 里 `computeJunctionLayout(view, nid)` 对**终点**那个幅数增减点（节点 4，节点 3 正常）判成 `junction`，不是 `transition`。
我怀疑 `plannedLayout` 的复用缓存拿"同一组顶层路段、读取顺序不同"的结果当同一个（`planLayouts.ts` 的 `RecordingView` 只记第一次读的每一项内容，
车道连接计算里还有缓存），于是终点节点复用了起点节点算了一半的布局。**下一步就在 `planLayouts.ts` 的 `memo` 命中处打日志**，
看节点 3、4 的 `reads` 列表是不是同一组、顺序是否不同。

## 还没做

- `sidePart.test.ts` 剩下 2 个失败 + 4 个连带。
- 文档：`docs/modules/road-planning-combine-part.md`、`cross-sections.md`、`ramp-geometry.md`、`side-opening.md`、术语表、决策记录。
- 浏览器验证（harness 没有浏览器工具，PR 里写明）。
- SVG 示意图 → `pr-assets/180/`。
- PR。

## 注意

- `src/core/network/sidePart.ts` 里 `cutTs`、`subCurve`、`mapToCurve`、`subCurve` 是这次新加的，注释里写了为什么。
- 别退回用 `splitSegmentAt` 切出来的控制点：先割后面再按比例割前面，控制点差 1e-14，合出来的曲线就不是逐位相同的。
