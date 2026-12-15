# core/terrain：地形数据、生成和存档

[network](network.md) 的子页：原始地形的数据、生成器和存档字段。玩法规则见 [terrain 设计](../design/terrain.md)，所有"与地面比"的判断通过 `Ground`（`src/core/ground.ts`）。

## 数据与存档

- 地面是 `Ground` 接口，归路网所有：`RoadNetwork` 构造时带 `Ground` 和可选的 `terrain`（`TerrainJSON`）；`toJSON` 有 `terrain` 才写这个字段，`fromJSON` 由它建出 `Ground`（`groundFromTerrain`），不再接收 `ground` 参数。没有 `terrain` 字段的存档读成 `FLAT_GROUND`，结果与改动前逐位相同。
- 地形模块在 `src/core/terrain/`：`heightmap.ts` 的 `HeightmapGround`（格距 16 m、626 × 626 个高度值、以原点为中心覆盖 10 km，格子沿左下—右上对角线分两个三角形线性插值，网格外取边缘值）；`generate.ts` 的生成器（版本 `CURRENT_GENERATOR`，只用整数哈希和加减乘除，各浏览器逐位相同，改动结果必须新增版本、保留旧版本）；`terrain.ts` 的 `TerrainJSON`（`source: 'generated'`、`preset`、`seed`、`generator`）、`parseTerrain`（不认识的 `source`、类型、版本报错）和 `groundFromTerrain`（`preset` 为平地返回 `FLAT_GROUND`，其余按参数缓存）。版本 1：丘陵 0～30 m、坡度不超过 8%；山地 0～120 m，约 5% 的格边坡度超过 12%。版本 2：噪声拉伸到 [0, 1] 后过平滑阶跃（山地再平方），谷地平缓、山体陡峭；丘陵 0～60 m（波长 800 m），山地 0～350 m（波长 2400 m）；坡度 ≤ 12% 的面积占比：丘陵约 66%～69%，山地约 44%～52%（种子 1～3）。版本 4（`CURRENT_GENERATOR`）在版本 3 上加河湖和水乡平原，见 [terrain-water](terrain-water.md)。版本 3（`generateV3`）：中心平原、外围起伏。外围高度取版本 2 的结果；有效距离 = 到地图中心距离 − 边界扰动（噪声，0～700 m，只向外推）− 山谷缩短量（另一层噪声等值线 0.5 附近，最多 1400 m），有效距离 < 2.5 km 是平原（高度 2～8 m 的缓坡，坡度 < 1%），2.5～3.5 km 过渡（权重 t² 从平原高度渐变到版本 2 高度），其外是外围；山谷处平原向外伸出，丘陵和山地只在外围高度上不同。核心平原（距中心 2.5 km 内）坡度 ≤ 2% 的面积占比 99.6% 以上、最大坡度约 0.5%；全图坡度 ≤ 2% / ≤ 12%：丘陵约 46%～50% / 83%～85%，山地约 46%～55% / 65%～74%（种子 1～4）。
- 新建地图选地形：右上角菜单"新建空地图"的确认面板选类型（平地、丘陵、山地）和种子（32 位无符号整数，可点"随机"），`newTerrain` 按当前生成器版本组出参数，`AppApi.newMap('empty', terrain)` 用它建路网；选平地不写 `terrain` 字段。示例城市始终是平地。入口：`src/ui/MenuButton.tsx` 的 `NewMapConfirm`、`src/app/AppActions.ts` 的 `newMap`。
- 测试场景 `hills`（`SCENARIO_TERRAIN`）带版本 1 的丘陵地形，`buildScenario` 按它建路网。
- 立交规划 Worker 随路网 JSON 的 `terrain` 字段拿到同一份地形。

## 贴地路段

- `RoadSegment.profile = 'terrain'`（存档字段 `profile`，没有字段是直线）。`isTerrainSegment`（`network/terrainSegment.ts`）判定：profile 为 terrain、地面不是平地、两端节点离地高度绝对值 ≤ 6 m（`TERRAIN_END_BAND`）。贴地路段中间切出的节点取路面高程，离原始地形可达数米，所以端点上限与路基高度上限同取 6 m；离地更高的端点（引桥、下穿坡道）按直线走，字段保留。
- 路面高程：`z(s) = 节点高程线性插值 + P(s) − P 在两端的线性插值`（`geometry/terrainProfile.ts` 的 `terrainSurface`）。P 是沿中心线、窗口 `terrainWindow(限速)`（限速 × 1.5 m，夹在 40～120 m）内原始地形的平均，间距 4 m，按曲线对象缓存。`segmentElevationAt`（区间 0..长度）、`surfaceProfile`（规划）和 `buildSegmentGeometry`（区间为路口裁剪后的 s0..s1，路口内保持节点高程）用同一个函数。
- 贴地路段：两端节点上不生成竖曲线；几何不立桥墩、没有隧道部分（`SegmentGeometry.onGround`）；接贴地路段的路口不立墩（`JunctionLayout.onGround`、`JunctionGeometry.onGround`）；渲染按地面画（`roadPieces.ts` 的 `onGround`）；纵断面图的层按地面。
- 规划（`checkPlannedChange`）：`terrainSegmentProblems` 平顺后最大坡度超过 `GRADE_MAX` 拒绝，路面（中心线和两侧路缘）与原始地形高差超过 `EMBANKMENT_MAX`（6 m）拒绝，提示调整高度改用高架或隧道（`isTerrainRuleError` 认出这两类错误）；修路时 `planAddRoad` 遇到贴地被这两条拒绝会自动去掉 `profile` 按直线重试一次，仍放不下才报错；坡度对照 CJJ 37 的警告沿用原有逻辑（取最大坡度）；`approachGradeWarnings` 对路口相连的贴地路段取靠路口 30 m 的坡度，2.5%～3% 提示，超过 3% 警告。
- 写入：`AddRoadRequest.profile`（修路工具 `profileField`（`roadPenQueries.ts`）按自动规则给：不在匝道、两端离地 ≤ `GROUND_BAND`（0.5 m）且这一笔不过水时给 `terrain`；面板没有纵断面开关；平地不写）；`planAlongRoad` 在贴地时把中间节点放在该处地面上；切分继承原路段的 `profile`。接缝合并要求两段 `profile` 相同。
- 节点连着贴地路段时不算隧道（`nodeOnTerrain`）：掉头开口、横道、平面路口按地面判断。
- 并行路和匝道：`ParallelRequest.profile`、匝道（`rampPlan`、`rampFork`、`RampPen`）在两端和中间点都离地 ≤ 0.5 m（`canHugTerrain`、`rampHugsTerrain`）时写 `terrain`，中间节点取地面高程；主线是贴地路段时匝道也按贴地。任一端抬高（跨线桥一类）按直线；过水改了高程（`waterAdjustedPath` 按桥或隧道返回了纵断面）时也按直线。
- 切分后检查：`checkPlannedChange` 对被切开或改动的已有贴地路段重新跑 `terrainSegmentProblems`，不满足时拒绝整个改动。
- 约定：规划区间（0..长度）与几何区间（路口裁剪后的 s0..s1）不同，这是全项目对所有路段的约定。贴地路段在路口附近两者的路面高程差约为"路段坡度 × 路口裁剪距离"，丘陵（坡度 ≤ 8%）下不超过数十厘米，不单独处理。
- 下穿、上跨：这一笔用贴地纵断面且两端在地面带内时，纵断面基线取沿笔线平顺的地形（`smoothedTerrainLine`、`terrainSurface`，与建成后的贴地路段同一个公式），包络跟着基线的地面一侧各段写 `profile: 'terrain'`，下穿 / 上跨段仍按包络直线；净空、坡度、放不下的检查不变。直线纵断面仍按两端高程连线，平地上逐位不变。
- 修路预览（`computeRoadPreview`）：带同一个 `profile` 时按建成路段的 `terrainSurface` 画虚影，平行修路按每条路自己的两端判断贴地，沿已有道路的预览按段贴地；平地上不写字段、结果与原来相同。
- 跨水面自动用直线、落水检查、桥净空、隧道覆土见 [terrain-water](terrain-water.md)。主动跨谷的桥没有自动规则：玩家在中间加一个点、调高高度修。

## 测试

`src/core/terrain/terrain.test.ts`：锁定若干格点高度、高差和坡度分布、插值、存档往返、不认识的来源报错、没有 `terrain` 字段读成平地。贴地路段的测试在 `src/core/network/terrainProfile.test.ts`：贴地与直线对比、端点高程、平地不写字段、存档往返、坡度拒绝、路基高度警告、坡上路口的进口道纵坡。
并行路、匝道贴地在 `network/terrainLimits.test.ts`。

## 渲染

起伏地面（`Ground.flat` 为假）的画法和路基边坡（贴地路段、地面路口的 1 : 1.5 斜坡与挖开层）见 [render](render.md)：`src/render/terrainMesh.ts` 按同样的对角线划分建分块网格（每块 32 格 = 512 m，按到相机的距离取 1/2/4/8/16 格的精度，块边加向下 30 m 的裙边盖缝，法线按高度图中心差分）；最细精度的顶点高度等于 `heightAt`。不是 `HeightmapGround` 的起伏地面（测试替身）由 `terrainHeights` 按 `heightAt` 采样成同样大小的数组。

- **草地画法**（`Ground.ts`）：起伏地面和平地同一种草地色，光照用地形网格的真实法线，不做高度着色、法线放大和陡坡岩石色（#103、#106 试过，近看发糊、像脏色斑，#110 去掉）。
- **草地明暗和网格线**（`Ground.ts`）：草地按顶点叠一层低频明暗：平地细分成 128 × 128，起伏地面的每个分块网格也按顶点写同一份 `aGrassTint`（线性 RGB 乘在草地色上）。明暗是两个波长的确定性值噪声（1700 m、530 m），暗处偏冷、亮处偏黄，幅度约 ±10%；按顶点给而不用逐片元噪声，远处不会闪。网格线照旧按像素宽画、格子小于几个像素时按 `fwidth` 淡出；粗线另外按到相机的水平距离 3000～6000 m 渐隐，不再一直画到地平线。天空（`Sky.ts`）的地平线渐变见 [render](render.md)。
- **地面网格只在建造工具下显示**（`src/app/groundGrid.ts` 的 `showsGroundGrid`：道路、立交、替换）：默认隐藏；`App.onToolsChanged` 调 `Ground.setGridVisible`，只改草地材质里网格线混色系数上的 float uniform `uGridOpacity`（0 或 1），不重编译材质、不加绘制调用和三角形。
- **太阳**（`SceneRenderer.ts`）：太阳高度角约 34°（`SUN_DIRECTION`），阴影较长。
- **路基边坡**（`roads/embankment.ts`）：起伏地面上，贴地路段（`SegmentGeometry.onGround`）和地面路口（`JunctionGeometry.onGround`）的路面外缘与原始地形之间画 1 : 1.5 的斜坡（填方向下、挖方向上）：沿外缘每 4 m 取点，沿水平外法向每 1 m 查找斜坡面与地形的交点并二分细化，宽度上限 30 m，高差小于 2 cm 不画；斜坡条带写进路面网格（颜色 `COLORS.embankment`）。路面范围和斜坡范围同时写进挖开层，草地在这些像素上不画（粗精度的地形网格盖不住路面）。路段取最外条带的两条外缘；普通路口取每个转角的 `cornerEdges`，弯道路口取最外条带的外缘；路口与路段相接的端口边由路段自己的斜坡接上。平地（`ground.flat`）不生成。限制：尽头路的路端不画边坡；分合流节点（三角区）不画边坡；折线急转弯内侧的斜坡条带可能互相重叠。
- **隧道洞门**：敞开段挡墙顶、洞门墙顶都取各自位置的地形（洞门顶左右各取自己位置，横向有坡时随地形倾斜）。
- 测试：`src/render/roads/embankment.test.ts`。

## 水系

河湖、水面查询、水面画法见 [terrain-water](terrain-water.md)。
