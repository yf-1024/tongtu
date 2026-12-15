# core/terrain：水系

[terrain](terrain.md) 的子页：河湖的生成、水面查询、画面。

玩法见 [terrain 设计](../design/terrain.md)"水系"。路网规则（落水检查、桥下净空、桥墩入水、隧道覆土）见本页"修路规则"。

- **数据**：`Ground.waterLevelAt?(x, y)` 返回水面高程，没有水时为 `-Infinity`；没有这个方法的地面（平地、版本 1～3、测试替身）处处无水。`waterDepthAt(ground, x, y)`（`ground.ts`）是水面减河床，没有水为 0。`heightAt` 仍是河床或湖底。`HeightmapGround` 多一个同尺寸的水面高程图 `water`，没有水的格子是 `NO_WATER`（−1000）；水体周围一圈岸坡里的格子也写水面高程（岸上地面高于它），所以三角形插值后"水面高于地面"的部分就是水。
- **生成**（`water.ts` 的 `addWater`，生成器版本 4）：在版本 3 的地形（水乡平原用 `riversideBase`：6～14 m 的低频缓坡）上加水，河湖之外的格子与版本 3 逐位相同；存档只多存版本号和类型，水由参数重算。只用整数哈希、加减乘除和 `Math.sqrt`。
  - 主河：从地图一侧较高处走向对边，路径每 40 m 一步，方向 = 朝路点（先朝离中心 300～1200 m 的中间路点，再出图）+ 低频摆动 + 朝较低一侧的牵引，与上一步方向平滑混合。水面取沿线平均地形压低 0.5 m，且逐点不高于上游 − 0.2 m/km（单调降低）。
  - 支流：主河 30%～70% 处两侧各试 5 个汇入点，取地形最不需要垫高的一条；水面 = 汇入点水面 + 0.8 m/km 往上游升高。
  - 湖：在离中心 1～3.2 km、离河和地图边有距离的位置试 16 个，取岸线 8 点高差最小的；水面取岸线最低点 − 0.2 m；岸线加噪声。
  - 河床 / 湖底按抛物线剖面下切；岸外 300 m（湖 200 m）从 4% 的岸坡渐变到原地形，原地形低于水面处垫高到水面 + 0.3 m，保证岸上不被水淹。多个水体重叠的格子取较低的高度。
  - 生成约 40～110 ms。
- **画面**（`src/render/terrainMesh.ts`、`Ground.ts`）：含水的分块（约 30 块）多一个水面网格（`waterGeometry`，16 m 格距，只含至少一个顶点有水的格子，顶点高度是水面，岸线靠深度测试），材质半透明（深 → 浅渐变），`aDepth` 是顶点水深；水下地面按顶点 `aWet` 偏沙土色；含水分块的地形精度上限为 4 格（64 m）。树不种在水里（`treePlan.ts` 的 `treesIn`）。
- 新建地图类型"水乡平原"（`preset: 'riverside'`，要求生成器版本 ≥ 4，`parseTerrain` 对版本 < 4 报错）；测试场景 `river`（水乡平原种子 1，沿 y = 0 的河两岸各一条停在离岸 40 m 的贴地路）。
- **中心线**：`generateTerrain` 同时返回河的中心线（`RiverLine`：折线加整条河的宽度，宽度取最大半宽的两倍；湖没有）。`HeightmapGround.riverAt(x, y)` 返回到最近中心线的距离和那条河的宽度，只给规则判断大河小河和通航孔；没有 `riverAt` 的地面里的水都当大河、没有通航孔。
- 测试：`src/core/terrain/water.test.ts`。

## 修路规则

取值和地面查询在 `src/core/water.ts`（`BIG_RIVER_WIDTH` 60 m、`CLEARANCE_BIG` 8 m、`CLEARANCE_SMALL` 2 m、`CHANNEL_HALF_WIDTH` 25 m、`PIER_MAX_WATER_DEPTH` 8 m、`TUNNEL_BELOW_BED` 6.7 m、`SHORE_MARGIN` 10 m）。净高、通航孔宽、隧道埋深已按 GB 50139-2014、CJJ 11-2011 核对（大河、湖按 Ⅳ 级航道），对照见 [桥梁与航道摘要](../standards/摘要/桥梁与航道.md)；桥墩水深、离岸线距离规范没有条文，是游戏取值。

- **路面在水里**（`src/core/network/waterRules.ts` 的 `segmentWaterProblems`，规划时由 `planWaterProblems` 在 `checkPlannedChange` 里调用）：沿路每 4 m 取点，横向取中线和两侧路缘；有水的点按路面离河床高度 h 分三种：
  - 隧道（h < −0.5 m）：路面低于河床要 ≥ 6.7 m，否则写还差多少；
  - 贴地或路面不高于水面：拒绝，提示改桥或改隧道；
  - 高架：桥底（路面减桥面厚 1 m）离水面要 ≥ 8 m（大河，湖按大河）或 ≥ 2 m（小河）。
- **离岸线**：没有水的点，路面离地高度在 −4.7～3 m（地面路、浅路堤、隧道敞开段）时，两侧路缘向外 10 m 内有水只警告；断头沿路方向同样；路口四周按占地半径 12 m 加 10 m 查。边坡脚用这 10 m 余量覆盖，不单独算。
- **水下隧道**：节点有掉头开口、路段人行横道且在水下隧道里时拒绝；隧道里的平面路口原有规则已拒绝。
- 切开或改动后的已有路段、节点也查；规划前就不合格的不因相邻编辑被拦。没有水系的地面（`waterLevelAt` 缺省）直接跳过。
- **桥墩**（`src/core/geometry/piers.ts`）：柱子中心立在水深 > 8 m 或大河通航孔（离中心线 < 25 m）里算被挡住（`pierBlockedByWater`），`Obstacles.clear` 和横向找柱位的 `blocked` 都按它处理，复用挪墩、门式墩、缺墩流程；跨径上限仍是 `PIER_MAX_SPAN`。缺墩只给"桥墩无处落地"警告，不拒绝。
- 测试：`src/core/network/waterRules.test.ts`（直河地面 `riverGround`，见 `src/core/testing/grounds.ts`）。

## 修路辅助

- **自动直线**：笔线路面带里有水时，`profileField`（`src/tools/roadPenQueries.ts`）不写贴地，纵断面按两端高程连直线；水段由 `pathWaterSpans`（`src/core/network/waterCrossing.ts`）沿笔线每 2 m 取中线和两侧路缘求出。
- **预览提示**：`penLabel` 的 `waterLines` 写"过水 x m · 最大水深 x m"；净空、覆土和放不下的提示由规划结果给出（`crossingRoad.ts`），不足时写原因和差多少；光标点在水里再写"此处水深"。
- **水段标签**（`RoadToolOverlay.setCrossingLabels`，预览过水时才出现，修完一笔复位）：每个水段一个标签，默认"桥"，点标签或按 3 在"桥"和"隧道"之间切换，只改这一段；普通路走 `RoadTool` 的 `waterChoices`，匝道笔走 `RampPen` 的 `waterChoices` 和 `waterMarks`（`rampPenPlan.ts` 的 `waterMarksFor`），两者共享 `WaterMode` / `WaterChoice` / `waterModeAt`（`waterCrossing.ts`）。`planCrossingRoad` 的 `waterDefault` / `waterChoices` 和匝道请求的 `waterDefault` / `waterChoices` 按水段序号把每个水段当成一个约束区间，桥按最高水面 + 净空 + 桥面厚（上跨），隧道按最深河床 − `TUNNEL_BELOW_BED`（6.7 m，下穿），区间两头各多留 13 m（离岸线 10 m 加 3 m），变坡点由 `crossingProfile` 的包络求；匝道放不下起坡时报"这一端放不下桥"或"这一端放不下隧道"，桥和隧道间距不足报"桥与隧道间距不足"；普通路另写要延长多少。水段的约束由 `waterCrossingConstraintList` 和 `waterModeAt`（`waterCrossing.ts`）统一给出，普通路和匝道共用。
- **平行路**：`planParallelRoads` 的 `water` 参数让每条普通平行路各自调用 `planCrossingRoad`，各按自己的水段求纵断面、各自满足净空或覆土，不和主线共用一条桥面；整组过水时传 `water: 'bridge'`，没有逐水段标签。与已有道路的交点由 `choices` 逐交点选择平交 / 下穿 / 上跨（[平行修路](road-planning-combine.md)）。匝道类的平行路走 `planParallelRamp`（`ParallelRampInput.water`），修成出口、入口、连接匝道时各自按水段求；集散车道不过水调整（不传 `water`）。
- **匝道**（面板不再有过水选项）：所有匝道请求默认传 `waterDefault: 'bridge'` 和 `waterChoices`，`waterAdjustedPath`（`rampWater.ts`）沿中心线按每个水段的 `WaterSelection` 求，坡度取匝道最大纵坡（`rampMaxGrade`，上下坡限值不同时取小的那个）、竖曲线取匝道一般值（`verticalCurveLimit`），变坡点由 `crossingProfile` 求，再在变坡点把线形切开逐段修；桥和隧道混合时分别按桥、隧道的坡度求上下界（与 `crossingRoad.ts` 相同取较小的坡度和较大的切线长）。出口、入口、连接匝道、分岔和不接主线的多笔都走它，连接匝道两半各自求并把 choices 按整条线水段序号翻转 / 换算到局部，中点落在水上时中点高程取整条线水段纵断面在该处的高程（`waterProfileAt`）。不过水时 `waterAdjustedPath` 原样返回。变坡点离按转角切出的段分界不到 8 m 时丢掉（理由见决策记录"水上修路规则"）。
- **拾取**：`rayGroundHit`（`ground.ts`）离地高度 0 时取水面；状态栏在光标处有水时显示"水深"（`cursorWaterDepth`，玩家可见，不属于坐标读数）。
- 测试：`crossingRoad.test.ts`、`parallelRoad.test.ts`、`rampWater.test.ts`、`RoadTool.test.ts`（逐段桥 / 隧道标签）、`RoadTool.ramp.test.ts`（过水默认桥、匝道水段标签切隧道）、`ground.test.ts`。

已知限制：山地和丘陵外围的河（尤其支流）水面逐点单调降低，遇到上坡会把河谷切深；河湖暂无涨落、波浪和反射；地下视图的透视范围里水面和草地一样整块丢掉。
