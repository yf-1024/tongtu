# render：车辆和选中车辆的路线

目录 `src/render/vehicles/`。[render 主页](render.md)的子页：车辆怎么画、怎么在两份快照之间插值、选中的车和它的路线怎么画。车型的尺寸和比例见[基础车型](../../.agents/notes/implemented/feature/2026-11-03-基础车型.md)，贴地阴影的理由见[车辆贴地阴影](../../.agents/notes/implemented/feature/2026-10-31-车辆贴地阴影.md)。

## 车身和颜色

- 每种车型一个 `InstancedMesh`，放在 `SceneLayers.vehicles`，容量不够时按两倍重建；关掉视锥剔除（车一直在动，整体包围球不会跟着更新）。实例矩阵直接写缓冲区，每帧不分配与车辆数成正比的对象。
- 模型（`vehicleModel.ts` 的 `createVehicleGeometry`，理由见[车辆、行人、自行车模型可辨](../../.agents/notes/implemented/feature/2026-11-24-车辆行人自行车模型可辨.md)）按车型表 `src/core/vehicleTypes.ts` 的长、宽、高建，用 `src/render/modelParts.ts` 的 `ModelBuilder` 拼六面体（可前后倾斜，不画底面）。原点在车底中心，车头朝本地 +x。车头一条浅黄前灯带、车尾一条红色尾灯带。小客车是低矮车身加偏后、前后倾斜的车厢（深色车窗、车身色车顶）；小货车、大货车是车身色驾驶室加浅色货箱，大货车三轴；大客车是车身加一排分开的侧窗、浅色车顶；自行车是车轮、车架和前倾的骑车人（浅色头盔）。
- 材质（`src/render/instancePaint.ts` 的 `createPaintMaterial`）：顶点属性 `paint`（0～1）决定顶点吃多少实例颜色，颜色 = 顶点色 × mix(1, 实例颜色, paint)。车窗、车灯、轮胎、货箱是固定色，车身（自行车是骑车人上衣）乘实例颜色。自行车和行人的材质另带最小显示尺寸：投影高度低于 11 像素（行人 9 像素）时在顶点着色器里以车底、脚底为中心放大，最多 3 倍；拾取仍按真实尺寸。
- 车身颜色按车辆编号散列（`paintOffset`、`writePaint`），同一辆车颜色不变；每种车型一组颜色和比例（`PAINT_WEIGHTS`），小客车是白、黑、银、灰、蓝、红、深绿、香槟，约 30 : 20 : 15 : 10 : 10 : 8 : 4 : 3；骑车人上衣不用红色和黑色（在红色非机动车道上看不清）。
- 位置和绕竖直轴的转角经 `src/render/coords.ts` 转换；车身不随坡度俯仰。快照里的位置已含变道的横向偏移，朝向已含横向偏移带来的转角。
- 车身不投射太阳阴影。车下的贴地阴影（`shadowModel.ts`）是同车型的第二个 `InstancedMesh`，与车身共用同一个实例矩阵缓冲区：比车身略大的圆角矩形（自行车按 0.2 m 宽算，不按车把宽），中间不透明度 `SHADOW_OPACITY`，边缘逐圈淡到 0，不受光照，不用贴图。不透明队列的绘制顺序是路面标线 → 阴影 → 车身。

## 插值

显示时间比模拟晚一步左右，在两份快照之间平滑移动（`interpolate.ts`，纯计算，不依赖 three）：

- **显示时间**（`nextDisplayTime`）：每帧加上真实时间 × 速度档位，再限制在 [previous 的时间, latest 的时间]；落后于 previous 时取 previous 的时间，追上 latest 时停在 latest，不倒退。只有一份快照时取 latest 的时间。
- **比例**（`interpolationAlpha`）：α = (t − previous 的时间) / (latest 的时间 − previous 的时间)，只有一份快照或两份时间相同时 α = 1。
- **对应**（`VehicleInterpolator`）：按车辆编号对应两份快照里的同一辆车，散列表和输出数组复用，previous 换了才重建散列表。位置线性插值，朝向沿较小的夹角插值（`lerpAngle`：从 179° 到 −179° 经过 180°）。
- **进出**：只在 latest 里的车（刚驶入）在 α < 1 时不画，α = 1 时画在 latest 的位置，免得它的最新位置压在还画在插值位置的前车身上；只在 previous 里的车（已离开或被删除）不画。
- 暂停并且快照没有变化时不重算实例矩阵。

## 拾取和选中

- `VehicleRenderer.pick` 先找射线打中的车身；没有正好打中时取离射线最近的车，容差是 8 像素对应的地面距离、至少 2.5 m（远看时车很小）。`poseOf(id)` 给出某辆车当前画出的位置。
- 光标下没有车时改找步行出行的人（见 [walk-trips](walk-trips.md#画面)）。
- 选中的车改成黄色。选中、查询车辆信息、跟随由 `src/app/VehicleSelection.ts` 负责：选中期间每 0.5 s（真实时间）以及车道图每次更新后查询一次；跟随时相机目标点每帧移到这辆车画出的位置，玩家手动平移相机时自动关闭跟随（缩放、旋转不关闭）。

## 选中车辆的路线

`RouteOverlay` 画选中车辆的剩余路线和起终点，折线由 `routePath.ts` 算（纯计算）：

- **画在行驶的半幅路面上**（`buildRoutePath`）：每条有向路段的中心线按"这个方向全部机动车道横向偏移的平均值"平移（`RouteLeg.offset`，面向 start → end 向右为正），方向为 1 的路段平移后反向取点；不压双向道路中间的黄线。
- **路口里用曲线接**：相邻两段之间是三次贝塞尔曲线，两端沿两段各自的切线方向，不经过路口节点；两段端点几乎重合（延续节点）时直接相接。
- **自行车不按路段平移**：模拟给出它实际要走的折线（`VehicleInfo.path`，`src/sim/engine/vehicleInfo.ts` 的 `bikePath`），沿所在的非机动车道列和自行车自己的路口连接边（二次过街先直行到待行区再转出，见[非机动车道的列](bikes-columns.md)），`app/VehicleSelection.ts` 直接画它；终点在路边，只画终点圆环。
- 路线从车辆当前位置开始（`trimRoutePath`），车辆移动超过 0.5 m 才重建折线。
- 线是按屏幕像素定宽的蓝色 `Line2`（4 像素，WebGL 普通线只有 1 像素宽），比路面高 0.3 m；起点出入口画绿色圆环，终点画红色圆环（外径 6 m）。

## 测试入口

- `interpolate.test.ts`：按编号对应、朝向跨过 ±180°、刚驶入和已离开的车、显示时间的推进和限制、α = 1 的情形。
- `routePath.test.ts`：方向为 0 的路段折线在中心线右侧、方向为 1 的在左侧，连接曲线两端与路段切线一致，转弯不经过路口节点。
- `vehicleModel.test.ts`、`shadowModel.test.ts`：模型尺寸、各模型（含行人）的顶点数上限、颜色比例、阴影尺寸。
- `src/render/modelParts.test.ts`：倾斜六面体的法线朝外、三角形绕向正确。

### 在等谁

`WaitOverlay` 画选中车在等的对象：挡住它的车画橙色圆环，每帧用 `VehicleRenderer.poseOfOther` 取位置跟着走；挡住它的斑马线画橙色轮廓线（`GeometryCache.getCrossingBands` 的轮廓，与 `getCrosswalks` 同序）。对象由 `VehicleInfo.wait` 给出，每次查询更新；车辆详情面板（`src/ui/VehiclePanel.tsx`）用中文写停车原因、在等的对象、起终点、限速、期望车速、累计停车和比畅通多用的时间。
