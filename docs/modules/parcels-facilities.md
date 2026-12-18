# parcels：放设施和沿街底商

位置：`src/core/parcels/`；上级页：[parcels](parcels.md)。玩法规则见[区域规划](../design/zoning.md#三种放法)，决策理由见[放设施和沿街底商](../../.agents/notes/implemented/feature/2026-12-17-放设施和沿街底商.md)。

- **设施**：`facilities.ts` 的 `FACILITIES` 列六种设施和各自的规模档（小学、初中 24/36 班，医院 社区/综合，政务中心 街道/区级，派出所，消防站），每档有用地面积、容积率、限高。社区医院、街道级政务、派出所的用地面积和容积率取 GB 50180-2018 表 C.0.1（`source` 写出处）；小学、初中（表中规模栏为"—"）、综合医院、区级政务、消防站和所有限高是暂定值（`source` 为 null）。
- **数据**：设施地块的标记点 `use` 为 `public`（08 公共管理与公共服务），`facility: { kind, scale }` 记种类和规模档 id，容积率、限高取规模档的值；读档校验 `facility` 与 `public` 同时出现。`parcels` 查询每行有 `facility`（不是设施为 null）、`commercialFloorArea`、`shops`，`markers` 里有 `facility`、`shops`。**#590 按设施种类找目的地：`items.filter((p) => p.facility?.kind === 'primary')`，面积 `area`、建筑面积 `floorArea`，门位置用 `parcelDoors` 查询。**
- **放设施**：`facilityPlacement.ts` 的 `planPlaceFacility(parcels, 点, facility)`：地块面积小于用地面积的 90% 报错；不超过 115% 时整块变设施；否则沿离点最近的临街边切一条 U 形切分线（宽进深比按 1.6、1.2、2.2、0.9、3 依次试，以点在边上的投影为中心，离边两端至少 3 m），切出面积与用地面积相差不超过 3% 的子地块，写成设施地块，其余部分保持原性质和标记点；原标记点落进设施地块时挪到剩下的部分。切分线、新标记点在同一个变更集里，一次撤销。放不下时报错，提示点靠近红线、够宽的位置或先切分。游戏接口 `placeFacility`，刷用地（`zoneParcels`）不能刷 `public`。
- **沿街底商**：标记点的 `shops: true`，只有居住、商住混合、办公能开（`SHOP_USES`），接口 `setParcelShops`、`planSetParcelShops`。商店面积 = `DoorPlanner.shopFrontage(地块)`（临次干路、支路的红线总长）× `SHOP_DEPTH`（12 m，暂定），不超过地上建筑面积的 40%；`floorArea(标记点, 面积, 临街长度)` 把它从住宅（办公地块从办公）划进商业。体块：`DoorPlanner.of` 在开了底商时给出 `shopEdges`（临次干路、支路的红线线段），`planMassing(…, shopEdges)` 把离每条够长的临街线段最近的一排主楼（非配套、非商业楼，比最近一栋再远 12 m 以内、不超过 45 m）标为 `shop`；`BuildingLayer` 给这些楼画一层比楼身大一圈的商业色台。设施地块的体块暂用办公参数（`massing.ts` 的 `PARAMS.public`）。
- **消防站的门**：`DoorPlanner` 允许消防站在主干路上开车行门，见 [地块的门](parcels-doors.md)。设施地块默认有地下车库，车行门画成坡道入口。
- **设施地块都有楼**：设施地块用 `PARAMS.public`（层高 4 m、条楼进深 20 m、点式 36×30 m、退线 8 m 等）排体块；常规围合式/行列式排不出楼时，`planMassing` 的 `addFallback` 在临路边退线和密度上限内把一栋楼缩小（最多 36×30 m、密度不超过上限 98%），在可用范围内按网格找第一个放得下的位置。这修掉了小设施地块（派出所、街道政务、社区医院、消防站）退线加大后排出空列表的问题；缩小后的楼面积可能低于目标，单栋取整也可能略超目标，但每块设施地至少有一栋楼。

## 测试

`facilities.test.ts`：放设施切出符合面积的子地块、剩余保持原性质、撤销还原、存档往返；整块变设施和面积不够；消防站主干路车行门、派出所不行；沿街底商的面积划分和性质限制。`massing.test.ts`：全部六种设施、每个规模档的用地都能排出楼且不超密度上限、不出地块。
