# 怎么加一种车型

适用：在小客车、小货车、大货车、大客车之外再加一种机动车（例如出租车、铰接公交）。自行车（编号 4）是第一种非机动车，不进交通组成，由自行车出行单独生成。引擎的模块划分、状态与快照格式见 [sim/engine 页](../modules/sim-engine.md)，渲染层的车辆绘制见 [render 页](../modules/render.md)，本篇不重复。

## 现状（决定了要改哪些地方）

| 方面 | 现在的做法 | 位置 |
|---|---|---|
| 车型编号和尺寸 | `VEHICLE_*` 编号常量、`VEHICLE_SPECS`（名称、车长、车宽、车高，按 CJJ 37-2012 表 3.3.1）、`DEFAULT_VEHICLE_MIX` | `src/core/vehicleTypes.ts` |
| 行为参数 | `VEHICLE_DYNAMICS`（最大加速度、最高车速），与上表按编号对应 | `src/sim/engine/vehicleTypes.ts` |
| 车辆状态 | `VehicleStore` 的 `type`、`length`、`accel`、`maxSpeed`；期望速度用 `desiredSpeed`（限速 × 个体系数，不超过最高车速） | `src/sim/engine/vehicles.ts` |
| 出行生成 | 每次出行取 1 个随机数按 `vehicleMix` 折成车型，`TripQueues` 存车型；放车时 `initVehicle` 写入各参数，`laneGap` 用该车车长 | `demand/demand.ts`、`spawning.ts` |
| 快照 | 每辆车 7 个数，最后一个是车型；`VehicleSnapshot.type(k)` | `src/sim/snapshot.ts`、`src/render/vehicles/VehicleSnapshot.ts` |
| 渲染 | 每种车型一个 `InstancedMesh` 和阴影网格，模型在 `createVehicleGeometry`，颜色表在 `PAINTS` | `src/render/vehicles/` |
| 界面 | 车辆面板的"车型"行、交通面板的"交通组成"滑块（按 `VEHICLE_SPECS` 逐行生成） | `src/ui/VehiclePanel.tsx`、`TrafficSubPanel.tsx` |

不分车型的参数：舒适减速度、最小间距、车头时距。路口冲突里的车宽、车长按 `VEHICLE_SPECS` 自动取（新车型尺寸与已有车型都不同时多一类，见 junction-yield.md"车身宽度"）。要分车型时，把读 `config.idmDecel`、`config.idmMinGap` 的地方改成读逐车数据，范围大，先开设计会话。

## 步骤

1. `src/core/vehicleTypes.ts`：加 `VEHICLE_*` 编号常量（接在最后，已有编号不能变，快照里存的就是它），`VEHICLE_TYPE_COUNT` 加一，`VEHICLE_SPECS` 加一行。新车型是机动车时还要进交通组成：交通组成按 `MOTOR_TYPE_COUNT` 取前几种车型，机动车编号必须排在自行车之前，所以要先把自行车的编号往后挪（快照、存档里的车型编号随之变，先开设计会话）；`DEFAULT_VEHICLE_MIX` 加一个比例（和为 1），车道图的 `MOTOR_TYPES` 掩码跟着变。
2. `src/sim/engine/vehicleTypes.ts`：`VEHICLE_DYNAMICS` 加一行。
3. `src/render/vehicles/vehicleModel.ts`：`createVehicleGeometry` 加一个分支建几何（尺寸取 `VEHICLE_SPECS`），`PAINTS` 加一组颜色；`VehicleRenderer` 和 `VehicleInterpolator` 按 `VEHICLE_TYPE_COUNT` 工作，不用改。
4. 交通面板的滑块、存档的比例（`src/ui/store.ts` 的 `loadVehicleMix` 要求个数等于 `MOTOR_TYPE_COUNT`，不符时回到默认值）自动跟着，不用改。
5. 补测试：`src/core/vehicleTypes.test.ts`（尺寸）、`src/sim/engine/vehicleTypes.test.ts`（参数、占比）、`src/render/vehicles/vehicleModel.test.ts`（模型包围盒，按 `VEHICLE_TYPE_COUNT` 自动覆盖）。

按车型的行为已有：路段限行（`bannedVehicleTypes`，限行面板按 `BANNABLE_VEHICLE_TYPES` 自动列出新车型）、"除小客车外"限速（新车型不是小客车就按它）、货车靠右（`TRUCK_TYPES`，新车型是货车时加进去）。公交专用道是按车道的限行，车道图的掩码在车道边上已能表达，但要另加车道级的数据和界面，开设计会话。

## 验证

1. 单元和模拟测试：

   ```bash
   npx vitest run src/core/vehicleTypes.test.ts src/sim src/render/vehicles
   ```

   预期：全部通过。混合车型的流量测试里 `src/sim/engine/invariants.ts` 的重叠计数必须为 0。

2. 类型检查、重复代码检查、文档检查和日常测试：

   ```bash
   npm run check
   npm test
   ```

3. 浏览器：`npx vite --port <端口> --strictPort`，打开 `http://localhost:<端口>/?scene=corridor`，交通面板把出行率调到 300 以上，把新车型的占比拖到 100%。预期：
   - 车流全是新车型，模型尺寸与车型表一致，同车道前后车间距不重叠；
   - 贴地阴影与车身大小一致；
   - 点选一辆车：高亮、路线显示正常，车辆面板"车型"一行是新车型的名称。

   验证完结束开发服务器进程。
