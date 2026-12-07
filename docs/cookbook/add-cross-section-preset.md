# 怎么加一种横断面预设

适用：在修路面板里新增一张内置横断面卡片（例如"单行 3 车道"）。玩家自定义的横断面走 `registerCrossSection`，不在本篇范围。横断面的语义、宽度规则和存档行为见 [network 页](../modules/network.md#语义)，元素偏移与路面条带怎么由横断面推导见 [geometry 页](../modules/geometry.md)，本篇不重复。

## 前提

- 已读 [network 页的"语义"和"限制"](../modules/network.md#限制)。
- 想好是**新增**还是**改已有预设的元素宽度**：改宽度走第 5 步。
- 想好 id 与变体名。命名规则由 `src/core/network/network.test.ts` 的"id 与变体名符合命名规则"锁定，规则见[横断面预设](../modules/cross-sections.md#命名规则)。简要：id = `分类[-oneway|-1way][-Nboard]-机动车道数[-barrier]`，变体名 = `[单行 |单幅 ]N 车道[ · 中央分隔 或 中央护栏 + 机非分隔 + 机非混行]`。

## 步骤

### 1. 在 `BUILTIN_CROSS_SECTIONS` 加一项

文件：`src/core/network/crossSections.ts`。在数组里按分类顺序插入（面板按数组顺序显示），用文件顶部的 `sidewalk`、`lane`、`bike`、`green`、`barrier`、`paint`、`repeat` 拼元素，从左到右（面向 start → end）。

```ts
{
  id: 'local-oneway-3',
  roadClass: 'local',
  name: '单行 3 车道',
  speedLimitKmh: 40,
  elements: [sidewalk(1.5), ...repeat(3, lane('forward', 3.5)), bike('forward', 2.5), sidewalk(1.5)],
},
```

- 总宽（`totalWidth`）必须满足 `isValidWidth`：支路、次干路、主干路和双向快速路是 8 m 的整数倍；单幅快速路和匝道是 4 m 的整数倍。上例 1.5 + 10.5 + 2.5 + 1.5 = 16 m。
- id 不得出现在 `OLD_CROSS_SECTION_IDS` 的键里（读存档时那些 id 会被换名）。
- 条文依据写进元素旁的注释（参考 `local-2` 的非机动车道注释）。

### 2. 不需要改的地方

以下都从 `BUILTIN_CROSS_SECTIONS` 或 `PANEL_CROSS_SECTIONS` 派生，新增预设不用改：

- 路网注册：`RoadNetwork` 构造时注册全部内置预设；内置预设不进存档，所以新增预设不影响已有存档。
- 修路面板卡片：`src/app/crossSectionInfo.ts` 的 `crossSectionInfo` 生成卡片数据，`src/ui/roadPanelCards.ts` 按分类分组。
- 几何、车道图、渲染：只读横断面的元素。
- 随机测试：`src/core/testing/fuzz.ts` 从内置预设里随机选。

### 3. 检查是否有写死预设数量或列表的测试

新增预设一般不需要改测试。以下几处会逐个检查全部内置预设，新预设不合规时会直接失败：

- `src/core/network/network.test.ts`：宽度合规、非机动车道不小于 2.5 m、命名规则、元素偏移。
- `src/core/network/operations.test.ts`：每种内置预设各修一条路，必须通过校验。
- `src/core/snapping/snap.test.ts`：每种预设的红线宽度与格线对齐。

只有这些情况要手改测试：

- 新预设属于已有断言列出了具体 id 的组（如"单幅快速路"那条列了 5 个 id）：把新 id 加进列表。
- 面板卡片的分组或顺序有具体断言（`src/ui/roadPanelCards.test.ts`）：快速路、匝道分类加预设时要更新。

### 4. 要给预设新增测试时

只在预设有本篇规则以外的特性时才加（例如单幅快速路的右路肩 3 m）。把断言加到 `network.test.ts` 的"横断面预设"一节，不要另起文件。不要抄一张"id → 格数"的表，规则逐个检查已覆盖宽度。

### 5. 只在"改已有预设的元素宽度"时：判断要不要保留旧 id

存档里路段只存预设 id，元素从注册表取，所以旧存档会按新元素读入。车道位置、总宽都不变（例如只把绿化带拆出路缘带）时，直接改原 id 的元素。会让旧存档读入出错或几何变化时（总宽变了，贴合的两幅会分开；车道宽变了，主线附加车道与匝道车道不再同宽、校验失败），保留旧 id：

1. 原 id 的那一项保持原宽度不动，移到 `BUILTIN_CROSS_SECTIONS` 末尾"只留给旧存档"的注释下面。
2. 把原 id 加进 `LEGACY_CROSS_SECTION_IDS`（修路面板不再显示它，`PANEL_CROSS_SECTIONS` 自动排除）。
3. 新宽度用新 id，格式是 `原 id-{总宽}m`（例如 `ramp-2-12m`；总宽不变时也一样，例如 `ramp-1-8m`）。命名规则测试会检查这一点。
4. 更新 `network.test.ts` 里断言 `LEGACY_CROSS_SECTION_IDS` 全部成员的那一行。
5. 用改动前的代码修一份带这个预设的存档放进 `src/core/network/fixtures/`，在 `legacyPresets.test.ts` 里断言读入后 id、宽度和几何摘要不变（照已有的写法）。

只改名、横断面完全不变时，不走这一步，而是把"旧 id → 新 id"加进 `OLD_CROSS_SECTION_IDS`，读档时自动换名。

## 验证

1. 路网相关测试：

   ```bash
   npx vitest run src/core/network src/core/snapping src/ui src/render/roads
   ```

   预期：全部通过。故意把宽度改成非 8 m 倍数（上例把第一个 `sidewalk(1.5)` 改成 `sidewalk(2)`）时，"每种预设的总宽度是整格"必须失败，说明新预设在被检查。

2. 类型检查、重复代码检查、文档检查和日常测试：

   ```bash
   npm run check
   npm test
   ```

   预期：类型检查、测试、决策记录检查、链接检查全部通过。

3. 浏览器：`npx vite --port <端口> --strictPort`，打开页面，点底部"道路"，切到预设所属的分类标签。预期：
   - 卡片列表里出现新预设，名称、格数（总宽 ÷ 8 m）、限速与第 1 步写的一致；示意条的元素顺序和颜色与 `elements` 一致。
   - 选中新卡片后在地图上修一段路，路面和车道线与 `elements` 一致。

   验证完结束开发服务器进程。
