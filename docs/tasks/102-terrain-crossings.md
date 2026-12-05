# 任务 #102：起伏地形上的下穿上跨、立交模板和修路预览

## 背景

#93（PR #101）让地面道路、并行路和匝道在起伏地形上贴地，留下三处仍按平地处理的：下穿 / 上跨的纵断面基线是两端高程的连线，会钻进山里或悬在谷上；立交模板按平地布置站点，坡地上各匝道的高程对不上地形；修路预览虚影按直线剖面画，与建成后的贴地路面高度不一致。三处都记在 `docs/modules/terrain.md` 第 25 行的"没做"一栏。

## 要做的

issue #102 的"期望"逐条：

1. **下穿、上跨的地面一侧贴地**：丘陵、山地上，玩家选"贴地"纵断面画一笔下穿或上跨时，纵断面基线取贴地平顺地形（`terrainSurface`），不按两端高程连直线；包络求出的下穿 / 上跨段仍按包络直线，交叉处净空照常满足。生成的路段里，包络之外的地面一侧写 `profile: 'terrain'`，其余按直线。平地和"直线"纵断面仍走原路径，逐位不变。
2. **立交模板放坡地上**：模板的高程取实际道路和地形的高程（端部路口接被交路的实际路面高程、单行路贴地、中间点按两端实际高程插值），缓坡上能建成；地形起伏让地面匝道钻进地形、或规划因此放不下时，明确拒绝并说明原因（这一带地形起伏多少米、换到坡缓处或逐条修匝道），不再产出匝道埋进地里的立交或看不出原因的报错。
3. **修路预览虚影跟随地形**：`computeRoadPreview` 在贴地时按与建成路段同一个 `terrainSurface` 取高程（沿已有道路的预览同样），虚影高度与建成后的路面一致。
4. **平地逐位不变**：平地不写 `profile`、不生成地形基线，场景哈希全部相同。

## 文件范围

- `src/core/geometry/terrainProfile.ts`：沿折线的平顺地形（下穿 / 上跨的贴地基线用）。
- `src/core/network/crossingProfile.ts`：可选地形基线，数值求变坡点。
- `src/core/network/crossingRoad.ts`：按贴地方式求基线、给各段写 `profile`。
- `src/core/snapping/alongRoad.ts`：逐段的纵断面方式（`profiles`）。
- `src/core/network/operations.ts`：`computeRoadPreview` 的 `profile` 与地形。
- `src/tools/RoadTool.ts`：预览和交叉方式请求传 `profile`。
- `src/core/network/interchangeTemplate.ts`、`src/core/network/interchangeBuild.ts`：模板高程与地形检查。
- 对应测试；`docs/modules/terrain.md`、`crossing-road.md`、`interchange-template.md`、`road-planning.md`。

不改 `src/render/`（#214 正在改 `SceneRenderer.ts`，另一份 worktree）。

## 同时在做的任务

- #214 柔和阴影：只改 `src/render/SceneRenderer.ts` 和新增 `src/render/sunShadow.ts`，是另一个 worktree；本任务不碰这两处和别的 `src/render` 文件。
- 同时在做 `src/sim/` 的：无。
- 依赖：无。

## 验收

- 测试（新增 / 修改，CI 跑全量）：
  - `crossingProfile.test.ts`：地形基线时变坡点落在坡线与基线交点，交叉点高程满足净空；平地（不给基线）结果与原来完全相同。
  - `crossingRoad.test.ts`：丘陵上贴地下穿 / 上跨——地面一侧各段 `profile === 'terrain'`、路面沿地形、交叉处净空仍不小于 `MIN_CLEARANCE`、路网合法；直线纵断面与平地行为不变。
  - `operations.test.ts`：丘陵上 `computeRoadPreview` 与建成路段（`GeometryCache`）的中心线高程逐点一致；平地与原来相同。
  - `interchangeTemplate.test.ts`：缓坡（2% 倾斜地面）上菱形能建成且新匝道没有一段钻进地形；起伏地形（正弦，6 m）上要么建成且不埋，要么拒绝并写明地形起伏和改法。
- 平地逐位不变：`node scripts/scenario-hash.mjs <主目录> <worktree> --demand 60,300` 全部相同（包括 `hills`；本任务不改场景路网）。
- 浏览器（场景 `http://localhost:5198/?scene=hills`，无头 Chrome）：用页面脚本读纵断面 / 预览高程做数值对比，截图看路面与地形的关系；不改 5173。

## 试玩要点

本会话没有浏览器面板工具（`tabs_create` / `read_page` / `computer` / `browser_batch` 都不可用），无法派试玩子代理；下面几条由 worker 用无头 Chrome + 页面脚本（`tongtu.screenshot()`）自己核对，交付说明写结果。

- 场景：`?scene=hills`，镜头拉到 (0, -200, 150) 一带俯看。
- 检查点（只能看图确认的标出来，数值进测试）：
  1. 修路工具选"贴地"，在坡地上画一笔跨过已有道路，按 3 切"下穿" → 地面一侧的路面贴着地形起伏，下穿段在地面以下、交叉处看得见净空；错了：地面一侧是直线，钻出地面或悬空。（只能看图确认）
  2. 同上切成"上跨" → 两端贴地、中间抬起跨过被交路；错了：两端不贴地。（只能看图确认）
  3. 修贴地路时看预览虚影 → 虚影与松手后的路面高度一致；错了：虚影是直线剖面。数值由 `computeRoadPreview` 与 `GeometryCache` 对比的测试保证，不在浏览器里量。
  4. 立交工具在坡地上的跨线处放菱形 → 建成时匝道不埋进地形；放不下时报错写明地形起伏多少米和换处 / 逐条修。（只能看图确认失败提示）
