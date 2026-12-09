# 交叉方式：下穿 / 上跨

[network](network.md) 的子页，规划规则见 [road-planning](road-planning.md)。

修路工具的 `settings.crossing`（平交 / 下穿 / 上跨，按 3 切换，跨笔保留）。选下穿或上跨时，`planCrossingRoad`（`crossingRoad.ts`）先找这一笔与已有道路的交点，只处理按基准线高差不足 `MIN_CLEARANCE` 的；每个交点给一个约束区间（被交路路面在笔线上的投影，下穿加挡墙，两头各加竖曲线切线长），`crossingProfile`（`crossingProfile.ts`，纯函数）求包络：区间内路面低于（下穿）或高于（上跨）被交路 5.5 m，区间两侧按坡度升起或降下，与基准线取下（上）包络，折点就是变坡点。下穿时单独一个交点、区间半长小于坡底竖曲线切线长（`crossingDesign` 的 `vertexTangent`，坡度差 2 倍坡度的凹形竖曲线一般值）时，坡底不做平底、不外扩切线长，改成交点处一个变坡点（V 形），深度只由"竖曲线不把区间端点抬进 5.5 m 净空"决定（[主路下穿暗埋段盖住路口和掉头段](../../.agents/notes/implemented/feature/2026-12-08-主路下穿暗埋段盖住路口和掉头段.md)），暗埋段只比被交路长出爬回洞口深度的一段（[主路下穿暗埋段缩短](../../.agents/notes/implemented/feature/2026-12-06-主路下穿暗埋段缩短.md)）；几个交点并成一段时仍是平底。坡度：下穿 CJJ 221 表 5.2.2 一般值，上跨 CJJ 37 表 6.3.1，G 输入过的坡度优先。笔线按变坡点切段，经 `planAlongRoad`（带 `elevations`、逐段的 `profiles`）逐段规划成一个变更集，一步撤销；生成的是普通路段和节点，存档里没有标记。没有要处理的交点时 `planCrossingRoad` 返回 null，按平交规划。包络回不到端点高程时报"放不下"，写明差多少米、至少再延长多少米，不自动延长笔线。靠得很近的两个交点区间合并成一段连续下穿。
选主辅路卡片修路时只作用于主幅（`planSingle`（`roadPenPlan.ts`）调 `withMainCrossings`），辅路与已有道路平交（[主路单独下穿、上跨](road-planning-combine-main-cross.md)）。不支持：匝道类横断面、平行修成几条独立的路、沿已有道路修（双层）、变宽相接对齐的端点；这些情况设置不生效。平交模式因净空不足、高速公路禁止平交被拒时，提示后面加"用 PageUp/PageDown 调两端高度做立体交叉，或按 3 用下穿/上跨"（`withCrossingHint`）。预览标签写"下穿 / 上跨 本路 … 对方 … 净空"。限制：被交路路口里的交点按交点处宽度算区间，进口道展宽处可能偏短，会报与敞开段重叠，由玩家改。

## 逐点定高度（默认）

默认的平交模式下，玩家用 PageUp/PageDown 逐点定高度（可为负，下限 −20 m），`planAddRoad` 对每个交点按两路实际高差决定：不超过 1 m 生成路口，不少于 5 m 立体交叉，中间拒绝。拒绝提示写明高差和还差多少米（位置由交叉点标签和纵断面图标出）；平交被拒后追加 `CROSSING_HINT`，指向 PageUp/PageDown 和按 3 的快捷方式。下穿、上跨只是整笔自动算纵断面的快捷方式，放不下时的提示也指向逐点定高度。不自动退让、不改玩家定的高度。

## 测试入口

`crossingProfile.test.ts`（包络纯函数）、`crossingRoad.test.ts`（规划、变更集、撤销、逐点定高度）、`src/tools/RoadTool.test.ts` 的"交叉方式"组（按键、标签、提示）。

## 纵断面图

`longitudinalProfile.ts` 的 `buildProfile(view, chain, queryOthers)` 给一条路段链（`RoadChain`；规划结果用 `chainFromSegments(view, newSegmentIds)`，视图用 `OverlayView(路网, 变更集)`）算纵断面数据 `ProfileData`：沿路采样（地面、含竖曲线的路面）、变坡点、逐段纵坡及其档位（`ok` / `warn` 超一般值 / `bad` 超最大值；限值与规划的纵坡警告同一组函数：地下道路 `tunnelMaxGrade`、匝道 `climbGradeLimit` / `rampMaxGrade`、其余 `urbanMaxGrade`）、分层区间（`surfaceLayer`）、洞口、与其他道路的交点净空（`MIN_CLEARANCE`）、竖曲线及其警告（`verticalCurveWarnings`）、隧道检查警告（`checkTunnels`）。`profileOffGround` 判断这一笔是否不全在地面上。

显示：`EditorContext.showProfile(ProfileUi | null)` → `useUiStore().profile` → `src/ui/ProfilePanel.tsx`（SVG；收起状态存本地存储 `tongtu.profileCollapsed`）。点选编辑选中一条路时 `RoadEditorProfile.publish`（`roadEditorProfile.ts`） 发布（可编辑）；修路工具 `RoadTool.publishProfile` 在这一笔规划通过且 `profileOffGround` 时发布只读图，平行笔和匝道笔不发布。图上竖直拖变坡点：`RoadEditor.previewProfileNode`（`planMoveNode` 预览，三维和图同时更新，不通过时图上写原因）→ 松手 `commitProfileNode`（与 PageUp / PageDown 同一个 `planMoveNode`）。点变坡点用 `selectProfileNode`，与三维里的节点手柄是同一个选中（路链中间的节点选中后也画手柄）。

测试：`longitudinalProfile.test.ts`；`RoadTool.test.ts` 的"交叉方式"组里有发布纵断面的用例。

起伏地形：这一笔用贴地纵断面且两端在地面带内时，基准线取沿笔线平顺的地形，包络跟随基线的地面一侧写 `profile: 'terrain'`、贴地，下穿 / 上跨段按包络直线，交叉处净空照常；直线纵断面仍按两端高程连线。见 [terrain](terrain.md)。
