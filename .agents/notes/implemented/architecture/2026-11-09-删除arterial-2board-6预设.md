# 决策：删除 arterial-2board-6 预设，旧存档换成 arterial-3board-6

状态：已实现

## 问题

`arterial-2board-6`（6 车道 · 中央分隔，限速 60 km/h）两侧的非机动车道与机动车道直接相邻。GB 55011-2021 第 3.4.6 条（强制）要求设计速度大于 40 km/h 的道路，非机动车道与机动车道之间设物理隔离。该预设不满足，项目负责人决定删除（任务 M5-P63，来源见 `git log --grep M5-P59`）。

## 决定

1. 删除该预设。示例城市环路、测试场景和测试夹具换成 `arterial-3board-6`（6 车道 · 机非分隔，50 km/h）：总宽同为 40 m、车道数同为 6，机非之间有 2 m 绿化带；没有中央分隔带，限速 50 km/h。
2. 旧存档里的 `arterial-2board-6` 和更早的 `arterial-6` 读入时由 `OLD_CROSS_SECTION_IDS` 换成 `arterial-3board-6`（`src/core/network/crossSections.ts`），不保留成旧预设：它违反强制条文，且同宽同车道数，连接和路口几何不需要重建关系。车道整体向路中心偏移，非机动车道变宽（2.5 → 3.5 m）。
3. 依赖"中央绿化带"或"60 km/h"的测试夹具（高架桥墩、沿道路正上方、带分隔带的进口立柱、掉头开口、转弯弯道、虚线长度、变宽点后的并线模拟）换成 `arterial-4board-6`（48 m，60 km/h，中央绿化带 5 m）。

## 曾考虑的替代方案

- 全部换成 `arterial-4board-6`（M5-P59 的建议）：红线变 48 m，示例城市环路四段和所有路口几何大变，没有必要。
- 保留成只读旧预设（同 `collector-4` 的做法）：`collector-4` 是宽度变了，原宽度要保留以免旧存档里成对贴合的路分开；这里预设本身违规，不保留。

## 影响

- 修路面板和新存档里没有 60 km/h 且无中央分隔带之外的 6 车道主干路选项；需要 60 km/h 的 6 车道主干路用 `arterial-4board-6`。
- 变宽点渐变段、路口退让随之变化：`transition` 场景的主干路渐变段由 104.5 m 变为 104.8 m（50 km/h，W = 6.5 m），标志前置距离由 100 m 变 50 m（50 km/h）；没有中央分隔带的路口退让变小。
- 早先记录里提到 `arterial-2board-6` 的数值是当时的事实，不再对应现有预设。

## 验证

`scripts/scenario-hash.mjs --demand 60,300` 对比：只有 tee、mixedClass、transition、laneDropAfterJunction、doubleDeck、demo 变化，其余场景逐位相同。
