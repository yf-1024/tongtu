# render：Three.js 渲染层

目录 `src/render`。

子页：[树木](trees.md)、[车辆和选中车辆的路线](vehicle-render.md)、[标志、信号灯和路口着色](junction-signs.md)、[太阳阴影](sun-shadow.md)、[接触阴影](contact-shadow.md)。

## 职责

把几何层（`GeometryCache`）和车辆快照画成 Three.js 场景，并提供相机。只读世界状态，不修改路网，不依赖 sim（车辆快照的接口由渲染层自己定义，由 `src/app` 传入）。

## 对外契约

| 内容 | 位置 |
|---|---|
| 坐标转换（core ↔ Three.js），全项目唯一允许写这个换算的地方 | `src/render/coords.ts` |
| 场景、灯光、天空、场景分层 `SceneLayers`、相机跟随（`syncToCamera`） | `src/render/SceneRenderer.ts`、`Sky.ts` |
| 接触阴影：树、灯杆、标志立柱、桥墩落地处的软阴影 | `src/render/contactShadow.ts` |
| 地面网格（草地、网格线、低频明暗与远处淡出）、地图尺寸；起伏地形分块网格（细节见 [terrain](terrain.md)） | `src/render/Ground.ts`、`terrainMesh.ts` |
| 相机：轨道相机、键鼠、框选、射线、避让 | `src/render/CameraController.ts`、`orbitCamera.ts`、`cameraReveal.ts` |
| 树木 | `src/render/trees/` |
| 道路网格：按块合并的路面、高架结构、标线；拾取 | `src/render/roads/RoadRenderer.ts` |
| 单个对象的网格片段（路段、路口）与网格写入器 | `src/render/roads/roadPieces.ts`、`MeshBuilder.ts` |
| 工具预览用的路段、路口覆盖层网格 | `src/render/roads/overlayGeometry.ts` |
| 车辆：实例化网格、插值、贴地阴影、拾取、路线 | `src/render/vehicles/` |
| 横道上过街的人 | `src/render/pedestrians/`（见 [pedestrians](pedestrians.md#画面)） |
| 信号灯、行人灯、信息牌、信号模式下路口着色 | `src/render/signals/` |
| 进口道标志、变宽点标志、出入口标志、限速标志 | `src/render/signs/` |
| 工具覆盖层：车道连接曲线 | `src/render/LaneLinkOverlay.ts` |
| 调试叠加层：步行网络（TrafficSim 持有，放在 overlay 层） | `src/render/WalkNetworkOverlay.ts` |
| 地下视图：着色器网格透视补丁、透视范围（光标圆、选中路链隧道沿线、整片）、沿线采样、地下底面 | `src/render/xray.ts`（`XrayView`、`patchXray`、`corridorOf`）；底面在 `SceneRenderer.ts`；开关与自动规则在 `src/app/App.ts` 的 `updateXray`，工具需求接口 `src/tools/xrayDemand.ts` |
| 分析图层（拥堵、流量）：每条机动车道一条平放的带子，换图时重建几何，数据刷新只改顶点颜色（TrafficSim 持有，放在 overlay 层；颜色由 `src/app/trafficLayer.ts` 给出） | `src/render/TrafficLayerOverlay.ts` |
| 路段用车叠加层：经过选中路段的各组车的路线（每组一种颜色，起终点各一个圆环），选中的路段画白色粗线；Line2 按屏幕像素定宽（RoadAnalysis 持有，放在 overlay 层） | `src/render/RoadUseOverlay.ts` |

调用方与入口：

- `src/app/App.ts` 创建 `SceneRenderer`、`RoadRenderer`、`ApproachSigns`；`src/app/SignalDisplay.ts` 创建 `SignalLights`、`PedestrianLights`；`src/app/TrafficSim.ts` 创建 `VehicleRenderer`、`PedestrianRenderer`。
- `RoadRenderer.attach(cache, ground)` 绑定几何缓存并订阅其 `change` 事件；每帧调用一次 `flush()` 才会重建网格。`SignalLights.update`、`ApproachSigns.update`、`JunctionControlOverlay.update` 由调用方在路网变化后整体重建。
- `VehicleRenderer.update(previous, latest, alpha)` 每帧传入两份 `VehicleSnapshot`（`src/render/vehicles/VehicleSnapshot.ts`）和插值比例。
- `SceneRenderer.syncToCamera()` 在相机更新后、`render()` 前调用。

## 语义

- **坐标**：core 的 (x 东, y 北, z 上) 换到 Three.js 是 `(x, z, -y)`，是不含镜像的真旋转。其他文件通过 `coords.ts` 的函数转换（`toThree`、`toThreeXY`、`fromThree`、`headingToThreeYaw`、`layFlat` 等），不自己写符号。逐车热路径用 `toThreeComponents`。
- **高度**：地面高度来自 `Ground`（`src/core/ground.ts`）；路面在地面高度上，草地比它低一个固定偏移，不共面。桥面、桥墩按离地高度判断，阈值在 `roads/palette.ts`。
- **场景分层**：`SceneLayers` 的 `ground`、`segments`、`intersections`、`markings`、`vehicles`、`overlay` 六个组。渲染器只管 `ground`；其余组的增删与 geometry 释放由放入者负责，`overlay` 就是 `ToolContext.overlay`。
- **天空**：`Sky.ts` 是跟着相机走的球，顶点色按仰角从地平线色渐变到天顶色，渐变集中在低仰角（可见天空最多到 7.5°）；地平线以下与地平线同色。没有雾：远景层次只来自天空、草地明暗和网格淡出。
- **太阳阴影**：一张平行光阴影图（`PCFShadowMap`），范围跟随相机、按光源相机的纹素网格对齐；调色开启时用 4096 图和随距离缩放的 PCF 半径，关闭调色时保持旧参数（`?look=off` 逐像素不变）。`?shadows=off` 关闭太阳阴影。参数、`?look=off` 的旧值和实测开销见[太阳阴影](sun-shadow.md)。
- **接触阴影**：物体落地处一块贴地的软阴影，补太阳阴影图在物体根部的亮缝；范围、淡出、叠放顺序和绘制调用数见[接触阴影](contact-shadow.md)。`?look=off` 时不建。
- **道路网格**：
  - 每个路段、路口生成一个 `RoadPiece`（路面、结构、标线三份 `MeshData`）并按对象缓存；按 `CHUNK_SIZE`（256 m）分块，块内三层各合并成一个网格。
  - 几何变更只标脏；`flush()` 重建片段并拼接受影响的块。路段网格取决于两端节点类型和相邻路口几何，邻接对象一并标脏。
  - 每个顶点带 `objectId`（路段 id，路口为 `-(节点 id + 1)`，`decodeObjectId` 反解），`pick` 靠它反查对象。
  - 路段、路口归属于中点、节点所在的块；只有含高架内容的块才有结构网格。
  - 隧道（`roads/tunnelPieces.ts`）：敞开段的挡墙、洞门、暗埋段内壁和顶板进结构网格；暗埋段上方的地面不画任何标记；敞开段、地面路面和边坡（[terrain](terrain.md)）的挖开范围是第四层"挖开层"，先于草地画、只写模板缓冲，草地在这些像素上不画（`Ground.ts` 的 `GROUND_CUTOUT_STENCIL`，渲染器开了 `stencil`）。隧道里有人行道、非机动车道时画隔离护栏，没有人行道时画检修道。见[下穿隧道](../../.agents/notes/proposed/feature/2026-11-29-下穿隧道.md)。材质全局共享。
  - **地下视图**（`xray.ts`）：草地、路面、标线、结构四种材质共用一段着色器补丁（`patchXray`）；透视范围里世界高程高于 −0.5 m 的片元按 4×4 有序网点丢掉 75 %，范围边缘平滑过渡，绘制仍不透明。范围三种：光标圆（半径约屏幕高度的 1/5）、选中路链隧道沿线（最多 48 条线段，`corridorOf`）、手动整片。透视打开时地面以下铺一层深色底面（`SceneRenderer`）。`RoadRenderer.pick` 在透视范围里优先命中离地低于 −0.5 m 的路面和结构。自动规则：当前工具实现 `XrayDemandSource`（修路工具：离地高度为负、预览有隧道或交叉方式为下穿；点选编辑：选中一条路），App 每帧查询。离地高度 = 片元高程 − 高度图纹理（`XrayView.setGround` 上传，三角形插值同 `heightAt`）；草地（含裙边）范围内整块丢掉；起伏地面上底面跟随地形。限制：信号灯、标志、车辆、接触阴影不丢像素；隧道顶板法向朝下，从上往下看被背面剔除。
  - 路面与草地同在地面高度，用 `polygonOffset` 分先后；标线高出 `MARKING_LIFT`（2 cm）。道路网格里只有高架结构层投射太阳阴影。
  - **端面**（`roadPieces.ts`）：两段直接相接的地方（延续节点、分合流节点、分幅点、按弯道画的路口）各元素接着画下去，不画端面；路段最外侧人行道在路口端也不画，由路口的人行道转角接上，路口没有转角时由路口一侧补画端口立面；只有断头画端面。修路预览没有相邻路口几何时按普通路口画端面。
  - **路面材质**（`roads/pavementMaterial.ts`）：按世界坐标和顶点的路面坐标（`aRoad`）在着色器里算路面、标线细节，不用贴图、不加绘制调用和三角形；按像素足迹淡出，`?look=off` 不加。见[决策记录](../../.agents/notes/proposed/feature/2026-11-11-渲染美化技术方向.md)。
  - **护栏**（`roads/barriers.ts`）：护栏分隔带的条带只画成矮底座，护栏本体沿条带合并进同一份网格，不实例化。横断面有人行道的（城市道路）画金属隔离栏（立柱、上下横栏、竖向栅栏），没有的（快速路、匝道）画底宽顶窄的混凝土护栏，行车道外缘的是背面竖直的单面护栏。与相邻对象相接的一端接着画；露在外面的一端（断头、路口进口道、掉头段、收口、分幅点没有对面护栏时）混凝土护栏斜降到底座、金属隔离栏以端柱收口。
  - 网格片段以几何层的输出为准（`SegmentGeometry`、`JunctionGeometry`），渲染层不重新推导形状。
- **颜色与高度偏移**：调色板和各元素高出路面的高度集中在 `roads/palette.ts`，本页不列取值。
- **车辆**：实例化网格、插值、贴地阴影、拾取、选中车辆的路线，见 [vehicle-render](vehicle-render.md)。
- **信号灯、标志、信号模式的路口着色**：位置规则、显示条件、随镜头距离放大的规则，见 [junction-signs](junction-signs.md)。
- **相机**：`CameraController` 是围绕地面目标点的轨道相机，距离和俯仰有上下限，目标点可超出地图边界 1000 m（`SceneRenderer` 的 `CAMERA_OUTSIDE_MAP`），键鼠操作带阻尼。WASD / 方向键平移，Q/E 旋转，R/F 调俯仰，滚轮朝光标缩放；中键拖动旋转，右键拖动平移；右键单击（没有拖动）交给工具，作为取消。`orbitCamera.ts` 摆相机位姿；`cameraReveal.ts` 算选中对象被底部面板挡住时的平移与拉远（`reveal`）。射线与地面求交走 `Ground`（`src/core/ground.ts` 的 `rayGroundHit`）。起伏地面上相机不低于所在位置地面加 2 m 加近裁剪面距离（`applyToCamera` 抬高、仍朝向目标）；`groundViewRect` 按视线与地面交点算。

## 限制

- 路网变化后，信号灯、进口道标志、路口着色是整体重建（信号灯按几何对象缓存灯头矩阵，修一段路不重算全部）；道路网格是增量重建。
- 面板隐藏或后台时浏览器会降低帧率，渲染层不做帧率保证。
- **太阳阴影开销**：测量机 Intel Core i7-8700K / GTX 1080 Ti / Windows 11，窗口 1586 × 906 CSS 像素、dpr 1.25（测量时机器另有负载）：示例城市开 4.70 / 关 4.47 ms，`?stress=grid`（3120 条路段）开 4.89 / 关 2.70 ms，rAF 间隔中位数 8.1 / 16.7 ms，都没有掉出 60 fps。测量方法、绘制调用和三角形数见[太阳阴影](sun-shadow.md#开销)。
- **接触阴影开销**：绘制调用和三角形见[接触阴影](contact-shadow.md#开销)。

## 扩展点

- **加一种道路元素的外观**：几何层先给出形状；这里改 `roads/palette.ts`（颜色、高度）和 `roads/roadPieces.ts` 里对应元素的写入；`overlayGeometry.ts` 若要在预览里出现也要同步。
- **加标线种类**：几何层输出标线路径后，在 `roadPieces.ts` 的标线写入（`addMarking`）里加分支。
- **加一种标志或设施**：位置规则放一个不依赖 three 的纯函数文件（参照 `approachPost.ts`），网格和实例化放对应的 `Overlay`/`Signs` 类，大小曲线接入 `signScale.ts`，由 `src/app` 创建并在路网变化后调用 `update`。
- **加车型**：按[新增车型](../cookbook/add-vehicle-type.md)。
- **加覆盖层**：新类放进 `SceneLayers.overlay`（工具用）或自己的组；`dispose` 释放几何和材质。
- 新增坐标换算只能加在 `coords.ts`。

## 测试入口

- `src/render/coords.test.ts`：往返和方向。
- `src/render/roads/roadPieces.test.ts`、`crossingClearance.test.ts`、`barriers.test.ts`：网格片段的结构与几何不变量。
- `src/render/vehicles/interpolate.test.ts`、`vehicleModel.test.ts`、`shadowModel.test.ts`、`routePath.test.ts`。
- `src/render/signals/signalHeads.test.ts`、`infoBoards.test.ts`；`src/render/signs/ApproachSigns.test.ts`、`laneReductionSigns.test.ts`、`signScale.test.ts`。
- `src/render/CameraController.test.ts`、`Ground.test.ts`。
- 颜色、线宽、着色器等样式不进单元测试，在浏览器里看。
