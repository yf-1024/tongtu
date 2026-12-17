# 存档与道路快照（app）

路网的持久化都在 `src/app/`：一份自动存档、玩家手动存的多份道路快照、仓库里的示例城市文件。三者都只含路网和界面设置，不含车辆和信号相位，读入后车流从零开始。

路网 JSON 带可选的 `terrain` 字段（地形类型、种子、生成器版本，见 [network](network.md)），自动存档、快照和示例城市都经 `RoadNetwork.toJSON`/`fromJSON`，所以自动带上；没有这个字段的存档读成平地。路段有可选的 `profile`（`terrain` 为贴地，见 [terrain](terrain.md#贴地路段)），没有就是直线。切分线和地块标记点（`splitLines`、`parcelMarkers` 及两个 id 计数器，见 [parcels](parcels.md)）也在路网 JSON 里，没有时不写。

## 自动存档

- 本地存储的 `tongtu.save`，内容是 `RoadNetwork.toJSON()`。`src/app/AutoSave.ts` 的 `AutoSave` 在路网变化 1 秒后写入，关闭页面前补写；测试场景、压力场景不读写。
- 时刻和锁定状态另存在 `tongtu.clock`（`{ time, locked }`）：时钟一直在走，不随路网存档写，关闭页面时、玩家锁定或跳转时写（`AutoSave.saveClock`）。开局由 `savedWorld.ts` 的 `loadClock` 读，内容不对时从默认时刻开始；URL 参数 `?clock=` 优先于它。道路快照不带时刻，载入快照时钟接着走。
- 开局读档是 `src/app/savedWorld.ts` 的 `loadSave`：没有存档或无法访问本地存储时载入示例城市；存档损坏时从空地图开始，原文另存到 `tongtu.save.corrupt`。

## 道路快照

格式和校验在 `src/app/snapshot.ts`：

- 文件内容 `SnapshotJSON`：`format: 'tongtu-snapshot'`、`version`、名字、保存时间、`network`（`toJSON()`，含 id 计数器），可选的 `traffic`（出行率、交通组成百分比）和 `camera`（`CameraController.getView()` 的目标点、距离、yaw、pitch）。
- 读入只有 `parseSnapshot(text)` 一个入口：JSON 语法、格式标记、版本、各字段、路网结构（`RoadNetwork.fromJSON`）和合法性（`validateNetwork`）都在这里查，不通过返回中文错误，调用方不改动当前地图。
- 载入（`AppActions.applySnapshot`）：替换路网、清空撤销栈；有 `camera` 时恢复镜头，没有时把整张路网放进画面；有 `traffic` 时恢复出行率和交通组成并记进玩家偏好；之后立即写一次自动存档。

本地存储里的多份快照由 `src/app/snapshotStore.ts` 管理：索引 `tongtu.snapshots`（每份的 id、名字、保存时间、路段数，列表只读它），每份内容一个键 `tongtu.snapshot.<id>`。写入失败时删掉写了一半的内容、索引不变，提示本地存储已满。

界面是菜单"快照…"打开的 `src/ui/SnapshotPanel.tsx`：存快照（默认名带当前时间）、列表里每份的载入、导出、删除，导出当前地图，从文件导入。载入、导入、删除都先二次确认；导入的文件先解析，坏文件直接提示，不进确认。

## 示例城市文件

`src/core/samples/demoCity.snapshot.json` 是 `demoCity()` 生成的快照（不带交通设置和镜头），不再逐条规划修路：

- 没有存档时和菜单"载入示例城市"读它；菜单载入（`AppActions.newMap('demo')`）还把出行率、交通组成、步行倍数、自行车倍数恢复成默认值并记进玩家偏好（和载入快照共用 `applyTraffic`，URL 关掉行人或自行车时对应倍数不动）；新建空地图不动交通设置（`src/app/savedWorld.ts` 的 `loadDemoCity`，经 `parseSnapshot` 校验）。
- 测试场景 `demo`（`?scene=demo`、`scenario-hash.mjs`、`measure.mjs`）和测试读它（`src/core/samples/demoCitySnapshot.ts` 的 `addDemoCityFromFile`、`demoCityFromFile`）：core 不能依赖 app，这里直接 `RoadNetwork.fromJSON`，作为只有新增的变更集加进路网。

示例城市是环线放射式（#118）：内环（边长 900 m 的圆角方形，主干路）、中环（次干路）、外环（主干路）三圈，一条南北向放射线和四条斜向放射线从内环伸向外环外；东西向高架快速路接东端的高速公路，沿线是部分苜蓿叶、菱形、单点（SPUI）三座立交，西端是苜蓿叶枢纽；北向放射线在外环下面下穿；城区里填次干路网格、支路、单行对、右进右出、掉头口和让行路口。主要道路用上主辅路（#274）：外环整圈（与快速路立交相接的两段除外）和 x = 0 南段到 (0, 620) 换成主辅路（(0, 0) 立交段 y = −280～280 除外，主辅路会让桥下的 x = 0 变宽、快速路的桥墩放不下），外环主路在 (0, −1000) 和四个斜向放射线路口 (±937.5, ±937.5) 下穿；外环上 (−440, −1000)、(−360, −1000) 两处支路丁字和 (±250, ±1000)、(±1000, ±280) 共 8 处次干路丁字路口是辅路接入口，外环主路连续通过。写法和位置常量见 `demoCity.ts` 文件头。生成一次约 10 s，所以测试和开局都读快照。

示例城市带用地规划（#593）：`src/core/samples/demoZoning.ts` 的 `addDemoZoning` 在路网搭好后刷用地、放设施、开沿街底商（`ZONES`、`FACILITY_SITES` 两张表，按地块内部一点定位），标记点和切分线随路网进快照文件，`addDemoCityFromFile` 把它们一并加进路网。中心是办公、商业，斜角街坊和东西端大街坊是居住（含 4 所小学、2 所初中、2 所医院），南侧和立交端是工业，其余是绿地；规模取低档，理由见决策记录[示例城市的用地规划](../../.agents/notes/implemented/feature/2026-12-17-示例城市的用地规划.md)。按用地统计早晚高峰车行门出发、到达用探针 `src/sim/probes/doorDirection.ts`，按用地汇总面积用 `src/sim/probes/parcelFloorArea.ts`。

`demoCity()` 本身仍是示例城市的定义，测试里只有 `src/core/samples/demoCitySnapshot.test.ts` 现场调用它，比对与文件逐字相同（含 id 计数器）。改了 `demoCity.ts`，或道路、路口规则的改动使示例城市变化时，这条日常档测试会失败，运行下面的命令重新生成并提交：

```bash
node scripts/gen-demo-snapshot.mjs
```
