# #239 掉头段的导向线修到停止线前

## 背景

掉头有三种（[lanes.md](../design/lanes.md) 第 17 条）：在进口道停止线前的掉头段里掉头（默认）、路口内掉头、禁止掉头。掉头段是路口上的设定，每条臂的路段扣掉两端退让后放得下才有；放不下的臂按设计退回路口里掉头。

项目负责人把路口设成"路段掉头段"，画面上路口中部仍有黄色掉头导向线，看着像车还在路口里掉头（issue #239 截图）。查到的原因（`?scene=demo` 的中心路口 240、东侧路口 188 和 207）：这些臂所在路段的两端路口只隔 60 m，扣掉两端退让放不下掉头段（要 47.4 m），这条臂按设计退回路口里掉头。退回只有改设定那一下的状态栏提示；路口"掉头"标记页里看不出来，面板仍写"掉头段长 20 m"，路口中部的黄色导向线和"路口内掉头"方式一模一样。所以看起来像掉头段没生效。

## 要做的

1. 核对并补测试：放得下掉头段的臂，掉头路径和黄色导向线都在停止线前的路段（掉头段）里，不进路口。
2. 放不下、退回路口里掉头的臂：在路口标记"掉头"页里看得出来是退回的（地图上标记 + 面板提示），不能和"路口内掉头"方式一样。
3. "路口内掉头""禁止掉头"的进口和路口几何、`?look=off` 都不变。
4. PR 附改动前后截图和读数据的验证。

## 文件范围

- `src/tools/JunctionMarkEditor.ts`：掉头标记页里给退回的臂加红色虚线圈，点一下说明原因。
- `src/tools/trafficEditTypes.ts`：`JunctionMarkInfo` 加退回的臂和名字。
- 新增 `src/tools/uturnFallback.ts`（判断哪些臂退回路口里掉头、带"东进口"这类名字）和测试。
- `src/ui/TrafficEditPanels.tsx`：掉头小面板列出退回的进口。
- `src/core/network/junctionDetail.ts`：`planSetUturn` 的提示改用进口道名字（只改文字）。
- 新增 `src/core/geometry/junctionMarkings.test.ts`：导向线在掉头段里 / 在路口里的位置。
- `docs/modules/junction-detail.md`、`docs/modules/uturn-zone.md`；`docs/design/lanes.md` 第 17 条补一句退回时在标记页里看得出来。
- 不动 core 几何和模拟。

## 同时在做的任务

- #236 下穿绿化/洞口（`src/core/geometry` 下的 `mainCrossMedian.ts`、`tunnel.ts`、`piers.ts`，和本任务的掉头文件不同，交付前都合最新 `main`）。
- #235、#237、#238、#240 在别的目录。

依赖：无。

## 验收

- 测试：`npx vitest run src/tools/uturnFallback.test.ts src/core/geometry/junctionMarkings.test.ts`；`npm run check:quick`。
- 场景哈希：不改几何、车道图和模拟，`scenario-hash` 应当逐位不变；不跑（改动文件都在 `src/tools/`、`src/ui/`、文档和测试，几何不读它们）。
- 浏览器：
  - `?scene=demo`：路口 240（`?camera=0,0,60`）在"编辑 → 路口 → 掉头"里看得到两条退回的进口（地图红虚线圈 + 面板提示），并有两条有掉头段的臂照旧有拖长度的方块；188、207 各一条。
  - `?scene=mainSideUnderpass`：宽分隔带、放得下掉头段的臂，黄色导向线仍在停止线前的路段上（`?camera=150,0,60` 看得到路口两侧的 U 形黄虚线）。
  - `?look=off`：同样的两张图与改动前逐像素相同（改动只加编辑模式的标记和面板文字，不进画面标记和调色）。
- 读数据：`tongtu.geometry.getJunction(240).connections` 里退回的掉头连接 `uturnZone` 为假；`node scripts/measure.mjs --scene mainSideUnderpass --demand 120 --minutes 4 --config uturnShare=1 --fields uturnSites,uturnTrips --no-checks` 的掉头全部记在"掉头段@"，`--scene demo` 的记在"路口内@"的正是这些退回的臂。

### 试玩要点

- 场景：`?scene=demo&camera=0,0,60`（改动前后各截一张"编辑 → 点路口 → 掉头"）；`?scene=mainSideUnderpass&camera=150,0,60`。
- 脚本：`tongtu.setActiveTool('edit')` 后按下面的屏幕坐标点路口（或直接点地图上的路口：先按 E），再点圆盘里的"掉头"。
- 检查点（只能看图确认，末尾没有记号的用读数据验证）：
  1. `?scene=demo`，拉到路口 240，点路口 240 → 圆盘出现；点"掉头" → 底部面板写"掉头方式"，选中的是"路段掉头段"；地图上北、南两条臂各有一个紫色掉头段条和一个绿色方块 → 通过；错了是面板不出现或方块不在。
  2. 同一面板下面出现一行琥珀色提示，列出"东进口、西进口"（路口 240 的两条短路段），地图上这两条臂各有一个红色虚线圈 → 通过；错了是没有提示或圈画在不该有的臂上（只能看图确认）。
  3. 点红色虚线圈 → 状态栏出现一行说明"路段太短，放不下掉头段，在路口里掉头" → 通过；错了是没有任何反应。
  4. 面板上点"路口内掉头" → 红色虚线圈和提示消失；点回"路段掉头段" → 又出现 → 通过。
  5. `?scene=mainSideUnderpass`：路口两侧的进口道各有一条 U 形黄色虚线的掉头导向线，位置在停止线前的路段上（路口外面），与改动前一样 → 通过；错了是导向线没了或跑进路口（只能看图确认）。
