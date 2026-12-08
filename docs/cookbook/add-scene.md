# 怎么加一个测试场景（`?scene=`）

适用：新增一个用代码搭出来的测试路网，既给测试用，也能在浏览器里用 `?scene=<名称>` 打开。场景表是测试夹具，不是存档；打开场景时不读写存档。测试分档与逐场景检查的规则见 [testing 页](../testing.md)，术语见 [glossary](../glossary.md)。

## 前提

- 想好场景要覆盖什么（路口形状、路段类型、高程等），名称用小驼峰英文，不与已有场景重名。
- 用到的横断面 id 必须是内置预设（见 `src/core/network/crossSections.ts`），搭路辅助函数在 `src/core/testing/scenarios.ts` 顶部：`addRoad`、`addDualRoad`、`addRampAt`、`v`。
- 场景是 `(net: RoadNetwork) => void`，用变更集修路；`addRoad` 等辅助函数修不成会直接抛错，场景写错时测试和页面都会立刻失败。

## 步骤

### 1. 在 `scenarios.ts` 登记

文件：`src/core/testing/scenarios.ts`，两处：

1. `ScenarioName` 联合类型里加名称。
2. `SCENARIOS` 表里加同名项。搭得复杂的拆成同文件里的 `buildXxx` 函数（参考 `buildCorridor`、`buildDualExpressway`），表里只引用。

```ts
tmpScene: (net) => {
  addRoad(net, v(-100, 0), v(100, 0));
  addRoad(net, v(0, 0), v(0, 100));
},
```

表项上方写一行中文注释，说明场景要覆盖什么、对应哪个 issue。

### 2. 有匝道的场景加进 `RAMP_SCENARIOS`

场景里有匝道（附加车道、端点偏移、分合流节点）时，把名称加进同文件的 `RAMP_SCENARIOS`。针对"旧场景没有这些新东西"的测试会用它排除这些场景。没有匝道不用改。

### 3. 决定要不要进 `HEAVY_SCENARIOS`

文件：`src/core/testing/tier.ts`。逐场景检查在日常档默认全跑，所以场景搭一次约 0.7 s 以上时，才把名称加进 `HEAVY_SCENARIOS`（日常档跳过，验收档照跑）。标准见 [testing 页](../testing.md)：单条超过约 3 s，或只是换场景重复验证同一机制。一般的小场景不登记。

### 4. 补写死了场景名的表

`src/sim/graph/compile.test.ts` 的"各场景的边数"里 `expected` 是手写的"场景 → 连接边数"表；新场景不在表里时该测试失败，报错里的 `Received` 就是新场景的实际值。先确认这个数合理（连接边 = 非延续路口里机动车道连接数，含每条双向臂一条默认掉头），再把它写进 `expected`。场景搭得很大、连接边数会随布局调整时，可仿照 `demo` 排除。

### 5. 不需要改的地方

以下都遍历 `SCENARIOS` 或 `scenariosInTier`，新场景自动覆盖，不要再为它单写同类测试：

- `src/core/network/network.test.ts`：路网校验。
- `src/core/geometry/geometryScenarios.test.ts`、`controlGeometry.test.ts`：几何不变量、控制几何。
- `src/sim/graph/compileScenarios.test.ts`、`compile.test.ts`、`conflicts.test.ts`、`ramp.test.ts`：车道图编译、冲突。
- `src/render/signals/signalHeads.test.ts`：信号灯头。
- 页面入口 `src/app/worldSource.ts` 的 `startWorld`：按 `name in SCENARIOS` 判断，未知名称提示可用列表。
- `scripts/scenario-hash.mjs`：默认算 `SCENARIOS` 全部场景。

场景自身要断言特定结构（例如"5 个路口间距 250 m"）时，在 `src/core/testing/scenarios.test.ts` 加一条，只断言这个场景独有的东西。

## 验证

1. 相关测试：

   ```bash
   npx vitest run src/core/network src/core/geometry src/sim/graph src/render/signals src/core/testing
   ```

   预期：全部通过。第 4 步没补表时，只有"各场景的边数"失败。需要确认大场景在验收档也通过时，加 `--mode accept`。

2. 场景哈希（可选，改了场景之外的共用代码才需要）：

   ```bash
   node scripts/scenario-hash.mjs . --scenes <场景名> --demand 60 --minutes 2
   ```

   预期：输出该场景一行几何哈希、一行车道图哈希、装灯与无灯各一行模拟哈希，"走错车道""不可达""防重叠"都是 0。比较两份代码用法见 [testing 页](../testing.md#比较和测量脚本)。

3. 类型检查、重复代码检查、文档检查和日常测试：

   ```bash
   npm run check
   npm test
   ```

4. 浏览器：`npx vite --port <端口> --strictPort`，打开 `http://localhost:<端口>/?scene=<场景名>`。预期：整张路网被放进画面（`frameAll`），路面、路口、车道线与场景代码一致；加 `&signals=off` 可关掉自动装的信号灯。名称拼错时页面提示"未知的测试场景"并列出可用名称。验证完结束开发服务器进程。
