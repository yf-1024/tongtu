# parcels：地块、切分线和标记点

位置：`src/core/parcels/`；子页：[地块的门](parcels-doors.md)、[体块建筑和排法](parcels-massing.md)、[地块出行生成](parcel-trips.md)。[街坊](blocks.md)被切分线切成[地块](../glossary.md)；存档只存切分线和标记点，地块形状每次由街坊和切分线算出。玩法规则见[区域规划](../design/zoning.md#街坊和地块)，决策理由见[地块制区域规划](../../.agents/notes/proposed/feature/2026-10-28-地块制区域规划.md)。

## 数据放在哪

- **切分线、标记点**是权威数据，放在路网里：`RoadNetwork.parcelData`（`ParcelStore`）。随路网 JSON 存档（`splitLines`、`parcelMarkers`、`nextSplitLineId`、`nextParcelMarkerId`，没有时不写），修改走[变更集](network.md)的 `splitLines`、`parcelMarkers` 两组，id 永不复用。
- 只改切分线、标记点的变更集不发路网的 `change` 事件（几何、车道图、模拟不重建），发 `parcels` 事件；`World` 收到后 `revision` 加一、写自动存档。
- **地块**是缓存：`ParcelCache` 按街坊对象和切分线版本（`ParcelStore.lineRevision`）缓存每个街坊的切分结果，街坊变了就删。
- 标记点记位置、用地性质 `use`、强度档 `intensity`、容积率 `far`、限高 `height`，商住混合还有商业占比 `commercialShare`，玩家拖过门时还有门 `doors`（见[地块的门](parcels-doors.md)），玩家选过排法时还有 `layout`（见[体块建筑和排法](parcels-massing.md)）。复制标记点用 `{ ...marker, id, position }`，新字段自动跟着复制。没有标记点的地块是未规划地块。存档里每个标记点是 `{ id, x, y, use, intensity, far, height, commercialShare?, doors?, layout? }`，读档时校验性质、档、门种类和排法的取值。

## 对外接口

| 符号 | 文件 | 作用 |
| --- | --- | --- |
| `SplitLine`、`ParcelMarker`、`Parcel` | `types.ts` | 切分线（id、折线）、标记点（id、位置）、地块（所在街坊 key、街坊内序号、外轮廓、洞、面积、包围盒、内部一点） |
| `ParcelStore` | `ParcelStore.ts` | 切分线、标记点的存取和变更集应用（`RoadNetwork` 调）；`splitLines()`、`markers()`、`splitLinesIn(包围盒)`、读档入口校验 `load` |
| `ParcelCache` | `ParcelCache.ts` | `parcelsOf(街坊)`、`cutsOf(街坊)`（起作用的切分线段，画线和吸附用）、`all()`、`parcelAt(点)`、`markersIn(地块)`（按 id 升序，第一个生效）、`execute(变更集)` |
| `splitRegion`、`interiorPoint` | `splitBlock.ts` | 纯几何：用切分线把一个带洞的多边形切成若干块 |
| `planAddSplitLine`、`planRemoveSplitLine`、`planZoneParcels`、`planSetParcelIndicators`、`planRemoveMarker` | `operations.ts` | 规划一次修改，返回变更集或中文错误（改指标超出档上限时带警告）；`snapToBoundary`（吸附到红线、洞边、切分线）、`splitLineNear`（光标附近的切分线） |
| `LAND_USES`、`intensitySpec`、`zoningOf`、`floorArea`、`indicatorWarnings` | `landUse.ts` | 用地性质和名称、分类代码；各性质各档的指标（居住取 GB 50180-2018 表 4.0.2，其余暂定）；选档的默认指标（容积率取档的上限）；建筑面积；超出档上限的提示 |

持有方：`src/app/World.ts` 的 `World.parcels`（经 `App.parcels`、`EditorContext.parcels` 读）、`src/api/headless.ts` 的 `HeadlessGame.parcels`。游戏接口的 `parcels` 查询和地块操作读它（[game-api](game-api.md)）。`parcels` 查询返回 `count`、`totalArea`（米²）、`items`（每项 `block` 街坊 key、`index` 街坊内序号、`area`、`marker` 生效的标记点 id 或 null、`use`、`floorArea`、`point` 内部一点、`bounds`）、`splitLines`、`markers`（标记点的全部字段）。

## 切分规则

- 切分线两端各延长 0.05 m 再求交，端点落在红线上时也能切开；在街坊外的部分、伸进路面的部分不起作用。
- 红线环和切分线构成平面图，追踪出的面（面在边的左侧）里正面积的是地块；两侧是同一个面的切分线边（悬空的一截、只连到洞的桥）去掉，不切出地块。
- 洞挂到包含它的最小地块；面积小于 0.01 m² 的面丢掉。
- 地块在街坊里按包围盒左下角（minX、再 minY）排序，`index` 是这个顺序；内部点取 5 条水平扫描线里最宽一段的中点。

## 画切分线的检查（`planAddSplitLine`）

两端在 `SPLIT_SNAP`（1 m）内吸附到红线、洞边或已有切分线；不满足时返回错误原文：至少两个点、相邻两点太近、两端要落在红线或切分线上、两端要在同一个街坊里、不能跨出街坊、没有切出新地块。切开已规划的地块时，新的一块按下一节的规则复制标记点。

## 修路、拆路和画切分线后的修正

`ParcelCache.execute` 是 `UndoStack` 的执行函数，每次修改都经过它：先应用变更集，再补一份切分线、标记点的修改合进同一条撤销记录。撤销、重做整体应用合成后的变更集，不再推算，所以逐字还原。

- **标记点修正**（修路、画切分线切开地块）：应用后一块里有几个标记点时只留 id 最小的；没有标记点、内部点落在修改前某个已标记地块里的，复制那个标记点放到自己的内部点（这次删掉的标记点不算）。不在任何地块里的标记点：原地块切出了别的地块（已复制过去，比如被新路压住）时删掉，否则保留（比如拆路让街坊不再围合），路修回来后重新生效。
- **拆路合并街坊**：被删或被修改的路段，修改前两侧是不同街坊、修改后两侧的点落在同一个街坊里，就把这条路段修改前的中线加为切分线，两边地块不变。拆十字路口时四段中线都加，四块仍是四块。

## 刷用地和指标

- `planZoneParcels(points, zoning)`：每个点所在的地块（同一地块只算一次）写入性质、档和档的默认指标；未规划的地块在这个点新建标记点，已规划的改生效的标记点（位置和其他字段不动，不是商住混合时去掉商业占比）；`zoning` 为 null 时删掉标记点。一次拖动刷几个地块是一个变更集、一条撤销记录。
- `planSetParcelIndicators`：改容积率、限高、商业占比，超出所在档上限时给警告、照常修改。
- 强度档：居住三档是 GB 50180-2018 表 4.0.2（Ⅲ、Ⅳ、Ⅴ 气候区）的多层Ⅰ类、高层Ⅰ类、高层Ⅱ类；商住混合的容积率、限高、绿地率沿用居住的档，建筑密度放宽；商业、办公、工业、绿地是暂定值，都在 `landUse.ts`。

## 放设施和沿街底商

设施地块（`use` 为 `public`，标记点的 `facility` 记种类和规模档）、`planPlaceFacility`、沿街底商（标记点的 `shops`）见 [放设施和沿街底商](parcels-facilities.md)；#590 按设施种类找目的地也看那一页。

## 区划工具

`src/tools/ZoningTool.ts`（id `zoning`，底栏"区划"，在拆除之前）。右侧面板 `src/ui/ZoningPanel.tsx`（数据经 `zoningPanel.ts` 的 `ZoningPanelInfo` 推进 `useUiStore` 的 `zoning`）：上面是画笔（六种性质加"未规划"、强度档、商住混合的商业占比），下面是选中地块的面积、性质、档、容积率、限高、建筑面积、建筑密度上限、绿地率下限和超限提示。

拿着画笔时点地块或按住拖过几个地块刷用地，松手时提交并选中最后一块；Esc 或再点一次所选性质放下画笔。不拿画笔时点红线或切分线开始画，在街坊里点加折点，再点红线或切分线结束，失败时通知错误原文；不在画时点地块选中，状态栏显示面积和是否已规划；Backspace 退回折点，光标指着切分线时 Delete / Backspace 删除；Esc 逐级退回。画面是 `src/render/ParcelOverlay.ts`，只在区划工具里显示：街坊红线（红）、切分线（白）、已规划地块按性质着色（`LAND_USE_COLORS`：居住黄、商业红、办公紫、工业褐、绿地绿、商住混合橙）、选中地块描蓝边、光标所在地块（淡白）、画笔经过的地块用画笔颜色预览，线宽按屏幕像素（`CameraController.worldPerPixel`）定，贴地画。

## 测试

`parcels.test.ts`：纯几何切分（伸出、悬空、交叉、洞）；切分线吸附、接在切分线上、撤销；错误原文；修路切开复制标记点、压在路上的标记点删掉、撤销重做逐字相同；删掉的标记点不被复制回来、街坊不再围合时标记点保留；拆路补中线切分线、读档后地块相同；拆十字路口四块不变；删切分线只留 id 小的标记点；拖过几个地块刷用地、重刷、清除、撤销和存档往返；修路切开时性质和指标跟着复制；超出档上限的提示原文。`src/api/headless.test.ts` 的街坊测试带 `parcels` 查询的接线。

## 限制

- 环岛的中心岛、平行路之间 2 m 以上的长条、道路围住的水面都是街坊，也都能作地块（区划工具里能切、能标记）；楼放不下（太窄、太小）时这块地只有草坪，不生成楼。
- 地块着色只在区划工具里显示；离开区划工具后用地由体块建筑显示（见[体块建筑和排法](parcels-massing.md)）。
- 切分线是折线，没有曲线。
- 修路后标记点的复制按"新地块的内部点在哪个旧地块里"判断，一条路斜着把地块切成三块以上时，各块都从内部点所在的旧地块复制。
