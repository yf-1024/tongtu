# 怎么加一种路面标线

适用：新增一种画在路面上的线形标线（例如禁止停车黄线），产生在路段里或路口里。导向箭头不是 `Marking`（是 `LaneArrow`，三角形网格），不在本篇范围。标线几何的职责、重算依赖和限制见 [geometry 页](../modules/geometry.md)，标线怎么变成网格、分块、材质见 [render 页](../modules/render.md)，本篇不重复。

## 前提

- 已读 geometry 页的"语义"和"扩展点"。
- 标线的形状、尺寸、颜色有规范依据时，先查 [docs/standards/](../standards/README.md) 对应条文；条文号和图号写进代码注释，只写"为什么是这个值"。
- 想好标线产生在哪一侧：路段内的纵向或横向线（`src/core/geometry/segment.ts` 的 `buildMarkings`），路口里的线（`junctionMarkings.ts`、`controlMarkings.ts`、`crossings.ts`、`gore.ts`）。

## 步骤

### 1. 在 `MarkingKind` 加种类

文件：`src/core/geometry/types.ts`。`MarkingKind` 末尾加一个值，上方写一行中文注释：这条线是什么、规范条文。颜色只有 `MarkingColor`（`white`、`yellow`）两种，需要新颜色时同时改这个类型和第 4 步的调色板。

### 2. 在几何层产生 `Marking`

`Marking` 的字段是 `kind`、`color`、`width` 和已经拆好的折线 `points`（虚线已拆成一段一段，点带路面高程）。线宽、虚线段长、间距等常数放 `src/core/geometry/constants.ts`，不在推导处写数字。

- **路段里的线**：在 `segment.ts` 的 `buildMarkings` 里加。函数内的 `add(kind, color, width, ranges, offset)` 沿路段给定弧长范围、按横向偏移函数产生标线；`mx.edge(元素序号, 'left' | 'right', s)` 给出某个元素左缘或右缘的横向偏移；`dashRanges`、`mergeRanges` 处理虚线。进口方向的纵向线要截到停止线上游边（`lo`、`hi`），照已有分支写。
- **路口里的线**：在 `junctionMarkings.ts`（待转区）、`controlMarkings.ts`（让行线、虚线辅助 `dashedMarkings`）、`crossings.ts`（横道）、`gore.ts`（三角区）里产生，最终汇入路口几何的 `markings`。
- **虚线或折线**：折线拆分用 `controlMarkings.ts` 的 `dashedMarkings`、`pointAt`，不要在渲染层拆。

几何层不得依赖 three 或颜色取值；样式在渲染层。

### 3. 不需要改的地方

- 缓存与增量更新：`GeometryCache` 缓存整个 `SegmentGeometry`、`JunctionGeometry`，`markings` 是其中的字段，新种类自动随路段、路口重算。
- 渲染：`src/render/roads/roadPieces.ts` 的 `addMarking` 对所有种类统一按折线挤出成带子（`gore-chevron` 有斜接特例），白色和黄色自动取 `palette.ts` 的 `COLORS`；材质 `RoadRenderer` 的 `markings` 层、按 256 m 分块合并都对新种类自动生效。只有新种类要特殊处理（斜接、不同高度、非带状）才改 `addMarking`。
- 车道图、模拟：不读标线。

### 4. 渲染侧需要改的情况

文件：`src/render/roads/palette.ts`、`roadPieces.ts`。

- 新颜色：`MarkingColor` 加值，`palette.ts` 的 `COLORS` 加色，`addMarking` 里的 `m.color === 'yellow' ? … : …` 改成按颜色取值。
- 折角处要斜接、或线端要特殊形状：在 `addMarking` 里按 `m.kind` 加分支（参照 `gore-chevron`）。
- 非带状（如箭头）：几何层不用 `Marking`，参照 `LaneArrow` 与 `addArrow`。
- 线高出路面的距离 `MARKING_LIFT` 和多边形偏移是全部标线共用的，不为单种标线改。

### 5. 测试

只写这种标线独有的断言，加在最低一层：

- 路段里的线：`src/core/geometry/geometry.test.ts`（标线位置、端点截断，按 `kind` 过滤 `g.markings`）；路口里的线放对应推导文件的同名测试（`controlGeometry.test.ts`、`gore.test.ts`、`crossings.test.ts`）。
- 不变量（"所有纵向标线截到停止线上游边"一类）：在 `geometry.test.ts` 顶部的 `LONGITUDINAL` 列表里加种类即可覆盖，不要另写。
- 渲染层不测线宽、颜色、透明度，交给浏览器检查。

## 验证

1. 几何与渲染相关测试：

   ```bash
   npx vitest run src/core/geometry src/render/roads
   ```

   预期：全部通过，并且新增的断言在故意改坏推导（例如把偏移写错）时失败。

2. 类型检查、重复代码检查、文档检查和日常测试：

   ```bash
   npm run check
   npm test
   ```

3. 浏览器：`npx vite --port <端口> --strictPort`，打开 `http://localhost:<端口>/?scene=<场景>`，拉近路段或路口。场景按线所在位置选（不要凭名称猜，名称与内容以 `src/core/testing/scenarios.ts` 为准）：普通路段和 T 形路口 `tee`、十字路口和横道 `cross`、`threeBoard`，进口道实线 `cross`，变宽点 `transition`，匝道三角区 `rampPair`、`weave`。预期：
   - 新标线出现在预期位置，端点截在停止线上游边或端口，不压在人行道、车道外；
   - 虚线的段长与间距和常数一致，路口边缘处不闪烁、不穿出路面；
   - 改折线、偏移等逻辑后，拖动镜头在不同角度看，标线始终贴在路面上；
   - 在有高程的路段（`overpass`、`ramp`）上线跟着路面起伏。

   验证完结束开发服务器进程。
