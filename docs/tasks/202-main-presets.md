# #202 补四种主路横断面预设

## 背景

#195 让合成主辅路时带人行道、非机动车道的主路换成主路横断面，主辅之间只剩绿化带，但 `MAIN_SECTION_OF` 里只有 `arterial-4board-6` → `arterial-main-6`。其余四种合成后主辅之间仍有非机动车道。

## 要做的

项目负责人原话：「补上那四种主路预设」；此前结论：「不论如何主辅路之间都不应该有自行车道」。

1. 在 `BUILTIN_CROSS_SECTIONS` 加主路预设（车道位置与原预设相同，两侧最外是半条绿化分隔带，宽度整格）：
   - `collector-4`、`collector-3board-4` → `collector-main-4`（24 m，限速 40）
   - `arterial-3board-6-barrier` → `arterial-main-6-barrier`（32 m，限速 50，中央护栏）
   - `arterial-4board-8` → `arterial-main-8`（40 m，限速 60）
2. 加进 `MAIN_SECTION_OF`；只在合成主辅路时换（`mainOnlyParts`），普通路不受影响。
3. 命名规则：中央护栏的主路 id 末尾加 `-barrier`、变体名写"主路 6 车道 · 中央护栏"；更新 network.test.ts 的规则和文档。
4. 同步 `docs/design/road-presets.md`、`docs/modules/cross-sections.md`、`road-planning-combine-part.md`、`combinedSection.ts` 注释、`docs/generated/catalog.md`。

## 文件范围

`src/core/network/crossSections.ts`、`combinedSection.ts`、相关测试、上述文档。

## 同时在做的任务

无。

## 验收

- `npm run check:quick`、`check:docs`；相关测试 `npx vitest run src/core/network`。
- 新增测试：四种完整横断面主路经平行开关合成后，主辅之间相邻机动车道间只有分隔带。

### 试玩要点

不需要（数据与测试可验证）。
