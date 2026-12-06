# #253 主路下穿处的宽分隔带不再画成一整块实体板

## 背景

#236（PR #252）把主辅路组合路段中间包着主幅的那条宽分隔带，在主幅暗埋段上方（`bareStrips`）整条换成实体分隔带外观 `SOLID_MEDIAN`。这条分隔带宽 30～44 m（主幅整个横断面加间距），画出来是一大块米灰色、两端半圆头的实体板，像贴错材质的地面。

## 要做的

- issue 期望（router 整理的试玩反馈）："暗埋段的分隔带保持正常宽度、正常高度（路缘或窄实体带），不要变成横跨整个中间带的大板。"
- 敞开段和地面以上按 #236 的规则不变：敞开段不画（露出 U 形槽）、主幅上跨照常绿化；洞口和洞口上方不闪、不漏。
- 做法：`bareStrips` 范围里宽分隔带只沿两条边各画一条窄的实体分隔带（宽 1.5 m，CJJ 37 表 5.3.4 两侧带分隔带最小宽度；高度、路缘、颜色同 `SOLID_MEDIAN`），中间不画路面，露出地面（与其他暗埋段上方的地面一样，不种树）。
  - 分隔带宽度不到 4 × 1.5 m 的四边形仍整条画实体。
  - 端头（`stripEnds`，掉头段上游端沿掉头路径伸进去的轮廓、半圆头）：窄带沿端头轮廓向里偏 1.5 m 画一圈；端头外面原来压平的路面（掉头段）只画轮廓以外的部分，轮廓里面露出地面。
  - 窄带与不画的范围（敞开段）、整条实体或绿化的四边形相接处补端面。
  - 非平地（`ground.flat` 为假）时挖开层同样让出中间，地面照常画。
- 普通下穿（非主辅路）里主幅自己的绿化分隔带（`tunnelAt`，宽 2.5～4 m）仍画成实体，不变。

## 文件范围

- `src/render/roads/roadPieces.ts`（实体范围的四边形、端头、端面、挖开层）
- 新增 `src/render/roads/bareMedian.ts` 和测试（窄带内缘、端头窄带和端头外路面）
- `src/render/roads/roadPieces.test.ts`（主路下穿场景的网格断言）
- 模块页 `docs/modules/road-planning-combine-main-cross.md`、`docs/modules/tunnel-portal.md`、`docs/modules/render.md`；决策记录"下穿隧道"的"画面"一节

## 同时在做

#258：每晚 check:full 的 mainSideConvert 边数断言，碰 `src/sim/graph/compile.test.ts`、可能碰 `src/core/testing/scenarios.ts`。

## 验收

- 测试：`bareMedian.test.ts`（窄带内缘位置、太窄返回空、半圆和直角端头的窄带不自交、端头外路面不覆盖端头内部）；`roadPieces.test.ts` 新增"主路下穿：暗埋段上方的宽分隔带中间没有路面三角形，两边各有 1.5 m 的实体带"。
- 场景哈希：只改渲染，几何、车道图、模拟逐位不变（`scenario-hash --scenes mainSideUnderpass,underpass,underpassSite`）。
- 浏览器：`?scene=mainSideUnderpass` 路口两侧暗埋段、掉头段端头、两端洞口；`?scene=underpass` 普通下穿的洞口和隧道里的分隔带；`?look=off` 同一处；改动前后同机位截图。

### 试玩要点

- 场景：`?scene=mainSideUnderpass&demand=0&pedestrians=off&camera=150,0,120`。
- 看：路口两侧中间不再是米灰色大板，两边各一条窄实体带，中间是草地、没有树；掉头段端头的窄带沿黄色导向线内侧绕一圈，掉头路面不缺、不盖住草地；两端洞口处窄带收口有端面、不闪不漏；编辑模式"主路回到地面 ↔ 主路下穿"往返后画面跟着变。
- 普通下穿 `?scene=underpass` 和平地场景画面不变。
