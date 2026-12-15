# 交叉方式：下穿 / 上跨

[network](network.md) 的子页，规划规则见 [road-planning](road-planning.md)。

修路工具不再有全局交叉方式：预览里每个与已有道路的交点（含平交）、每个水段是一个 `CrossingMark`（`crossingRoad.ts`），点标签或按 3 只切换当前这一个。逐交点选择存在 `RoadTool` 的 `crossingChoices`（`segmentId` 加同一条被交路沿笔线的 `index` 指向 `under` / `over`，循环 平交→下穿→上跨→平交），逐水段存在 `waterChoices`（水段 `index` 指向 `bridge` / `tunnel`，默认桥）；修完一笔清空。`WaterChoice`、`WaterMode`、`WaterSelection`、`waterModeAt` 和 `waterRequested` 在 `waterCrossing.ts`，普通路和匝道共用。`detectCrossingRoad(network, req)` 找出这一笔的全部交点和水段，返回 `{ marks, planned }`；`planned` 为 null 表示全平交且不过水，调用方按普通路规划。`planCrossingRoad` 是它的 wrapper，只返回 `planned`。

每个下穿 / 上跨交点、桥 / 隧道水段给一个约束区间（被交路路面在笔线上的投影，下穿加挡墙，两头各加竖曲线切线长；水段由 `waterCrossingConstraintList`（`waterCrossing.ts`）给出，桥按最高水面 + 净空 + 桥面厚，隧道按最深河床 − `TUNNEL_BELOW_BED`（6.7 m），两头各留 13 m），`crossingProfile`（`crossingProfile.ts`，纯函数）求包络：区间内路面低于（下穿、隧道）或高于（上跨、桥）被交路 5.5 m，区间两侧按坡度升起或降下，折点就是变坡点。约束都同向时走原来的单方向包络（下穿与上跨各自的结果与逐交点功能加入前逐位一致）；同一笔里既有下穿又有上跨时按实际高程求：下穿的约束是上限、上跨的约束是下限，默认沿基准线，取 `max(下限, min(基准线, 上限))`，上下限交叉时返回 `conflict: true`。下穿时单独一个交点、区间半长小于坡底竖曲线切线长（`crossingDesign` 的 `vertexTangent`，坡度差 2 倍坡度的凹形竖曲线一般值）时，坡底不做平底、不外扩切线长，改成交点处一个变坡点（V 形），深度只由净空决定（决策记录"主路下穿暗埋段盖住路口和掉头段"），暗埋段只比被交路长出爬回洞口深度的一段（决策记录"主路下穿暗埋段缩短"）；几个交点并成一段时仍是平底。坡度：下穿 CJJ 221 表 5.2.2 一般值，上跨 CJJ 37 表 6.3.1，G 输入过的坡度优先；混合时取两者较小的坡度、较大的切线长。笔线按变坡点切段，经 `planAlongRoad`（带 `elevations`、逐段的 `profiles`）逐段规划成一个变更集，一步撤销；生成的是普通路段和节点，存档里没有标记。包络回不到端点高程时报"放不下"，写明哪一端、差多少米、按当前坡度需延长多少米，不自动延长笔线；上下限交叉时报"上跨和下穿相距太近，坡度放不下"。靠得很近的两个交点区间合并成一段连续下穿。

主辅路卡片在修路工具里带交点标签：`planSingle`（`roadPenPlan.ts`）先按平交规划整笔，选了下穿 / 上跨的交点再经 `withMainCrossChoices`（`mainCross.ts`）把新成的主辅路路口按离节点最近的标签（2 m 内）调 `planMainCross` 换掉主幅，辅路留在地面平交（[主路单独下穿、上跨](road-planning-combine-main-cross.md)）；`withMainCrossings` 保留给旧调用和测试。平行开关修的一组路也带道路交点标签，标签按笔线中心线的交点识别（`penCrossSectionId`，缺省第一条路的横断面）；选择写进 `ParallelRequest.choices`，每条平行路按被交路段和位置对应到自己的交点，整组在这个被交路处按同一方式；选了立体交叉的已有道路不合幅，其余平交处仍自动合幅，纵断面由 `planCrossingRoad` 求（[平行修路](road-planning-combine.md)）。匝道笔的水段标签与普通路共用 `waterChoices`：`RampRequest` / `ConnectRampRequest` / `RampForkRequest` 使用 `waterDefault`（默认桥）和 `waterChoices`，出口、入口、连接匝道、分岔和 draft 都按整条线的水段序号换算，`rampWater.ts` 的 `waterAdjustedPath` 逐水段选桥或隧道，桥和隧道混合时同时求上下界。不支持：沿已有道路修（双层）、变宽相接对齐的端点、平行路里含匝道类横断面时没有道路交点标签、匝道与已有道路的交叉没有标签（匝道只支持水段标签）。平交被拒时提示后面加"（点交点标签或按 3 改为下穿、上跨）"（`withCrossingHint`，`CROSSING_HINT`）。预览里每个交点、水段的标签写 平交 / 下穿 / 上跨 / 桥 / 隧道，鼠标指向的那个高亮并加按键 3（`RoadToolOverlay.setCrossingLabels`、`setCrossingActive`，命中由 `RoadTool` 每帧用 `overlay.screenPoint` 投影按屏幕距离找最近标签；指针进入标签命中范围时先不更新悬停、保留上一次终点和标签，否则终点会跟着光标靠近交点让标签消失），点标签不落点。限制：被交路路口里的交点按交点处宽度算区间，进口道展宽处可能偏短，会报与敞开段重叠，由玩家改。

## 测试入口

`crossingProfile.test.ts`（包络纯函数、混合上下界与冲突）、`crossingRoad.test.ts`（规划、变更集、撤销、逐点定高度、逐交点与逐水段选择）、`parallelRoad.test.ts`（平行路逐交点选择与平交处合幅）、`rampWater.test.ts`（匝道逐水段桥 / 隧道、连接匝道）、`src/tools/RoadTool.test.ts` 的"交叉方式"和"过水"组（标签、按键、点击切换、提示、主辅路和平行路交点标签）、`src/tools/RoadTool.ramp.test.ts`（匝道水段标签切隧道）。

## 纵断面图

`longitudinalProfile.ts` 的 `buildProfile(view, chain, queryOthers)` 给一条路段链（`RoadChain`；规划结果用 `chainFromSegments(view, newSegmentIds)`，视图用 `OverlayView(路网, 变更集)`）算纵断面数据 `ProfileData`：沿路采样（地面、含竖曲线的路面）、变坡点、逐段纵坡及其档位（`ok` / `warn` 超一般值 / `bad` 超最大值；限值与规划的纵坡警告同一组函数：地下道路 `tunnelMaxGrade`、匝道 `climbGradeLimit` / `rampMaxGrade`、其余 `urbanMaxGrade`）、分层区间（`surfaceLayer`）、洞口、与其他道路的交点净空（`MIN_CLEARANCE`）、竖曲线及其警告（`verticalCurveWarnings`）、隧道检查警告（`checkTunnels`）。`profileOffGround` 判断这一笔是否不全在地面上。

显示：`EditorContext.showProfile(ProfileUi | null)` → `useUiStore().profile` → `src/ui/ProfilePanel.tsx`（SVG；收起状态存本地存储 `tongtu.profileCollapsed`）。点选编辑选中一条路时 `RoadEditorProfile.publish`（`roadEditorProfile.ts`） 发布（可编辑）；修路工具 `RoadTool.publishProfile` 在这一笔规划通过且 `profileOffGround` 时发布只读图，平行笔和匝道笔不发布。图上竖直拖变坡点：`RoadEditor.previewProfileNode`（`planMoveNode` 预览，三维和图同时更新，不通过时图上写原因）→ 松手 `commitProfileNode`（与 PageUp / PageDown 同一个 `planMoveNode`）。点变坡点用 `selectProfileNode`，与三维里的节点手柄是同一个选中（路链中间的节点选中后也画手柄）。

测试：`longitudinalProfile.test.ts`；`RoadTool.test.ts` 的"交叉方式"组里有发布纵断面的用例。

起伏地形：这一笔自动选贴地纵断面（两端在地面带内且不过水）时，基准线取沿笔线平顺的地形，包络跟随基线的地面一侧写 `profile: 'terrain'`、贴地，下穿 / 上跨段按包络直线，交叉处净空照常；直线纵断面仍按两端高程连线。贴地校验被拒时 `planAddRoad` 自动去掉 `profile` 按直线重试。见 [terrain](terrain.md)。
