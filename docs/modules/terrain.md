# core/terrain：地形数据、生成和存档

[network](network.md) 的子页：原始地形的数据、生成器和存档字段。玩法规则见 [terrain 设计](../design/terrain.md)，所有"与地面比"的判断通过 `Ground`（`src/core/ground.ts`）。

## 数据与存档

- 地面是 `Ground` 接口，归路网所有：`RoadNetwork` 构造时带 `Ground` 和可选的 `terrain`（`TerrainJSON`）；`toJSON` 有 `terrain` 才写这个字段，`fromJSON` 由它建出 `Ground`（`groundFromTerrain`），不再接收 `ground` 参数。没有 `terrain` 字段的存档读成 `FLAT_GROUND`，结果与改动前逐位相同。
- 地形模块在 `src/core/terrain/`：`heightmap.ts` 的 `HeightmapGround`（格距 16 m、626 × 626 个高度值、以原点为中心覆盖 10 km，格子沿左下—右上对角线分两个三角形线性插值，网格外取边缘值）；`generate.ts` 的生成器（版本 `CURRENT_GENERATOR`，只用整数哈希和加减乘除，各浏览器逐位相同，改动结果必须新增版本、保留旧版本）；`terrain.ts` 的 `TerrainJSON`（`source: 'generated'`、`preset`、`seed`、`generator`）、`parseTerrain`（不认识的 `source`、类型、版本报错）和 `groundFromTerrain`（`preset` 为平地返回 `FLAT_GROUND`，其余按参数缓存）。丘陵高度 0～30 m、坡度不超过 8%；山地 0～120 m，约 5% 的格边坡度超过 12%。
- 新建地图选地形：菜单"新建空地图"的确认面板选类型（平地、丘陵、山地）和种子（32 位无符号整数，可点"随机"），`newTerrain` 按当前生成器版本组出参数，`AppApi.newMap('empty', terrain)` 用它建路网；选平地不写 `terrain` 字段。示例城市始终是平地。入口：`src/ui/ActionBar.tsx` 的 `NewMapConfirm`、`src/app/AppActions.ts` 的 `newMap`。
- 测试场景 `hills`（`SCENARIO_TERRAIN`）带丘陵地形，`buildScenario` 按它建路网。
- 立交规划 Worker 随路网 JSON 的 `terrain` 字段拿到同一份地形。

## 测试

`src/core/terrain/terrain.test.ts`：锁定若干格点高度、高差和坡度分布、插值、存档往返、不认识的来源报错、没有 `terrain` 字段读成平地。

## 渲染

起伏地面（`Ground.flat` 为假）的画法见 [render](render.md)：`src/render/terrainMesh.ts` 按同样的对角线划分建分块网格（每块 32 格 = 512 m，按到相机的距离取 1/2/4/8/16 格的精度，块边加向下 30 m 的裙边盖缝，法线按高度图中心差分）；最细精度的顶点高度等于 `heightAt`。不是 `HeightmapGround` 的起伏地面（测试替身）由 `terrainHeights` 按 `heightAt` 采样成同样大小的数组。
