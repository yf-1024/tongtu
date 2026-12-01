# #130 自行车多时大量堵路、几乎没有完成

## 背景

示例城市步行倍数 8、自行车倍数 4 时，约 2.7 万辆自行车在途、1.9 万辆在出发点排队，完成数极少，每步模拟耗时随在途数线性上升（见 issue #130）。#127 优化了出发时前车查找，#124 给无信号路口机动车等自行车加了 30 s 上限。

## 要做的

项目负责人原话：「现在派」。issue 的期望：

1. 查清自行车在哪里、因为什么堵住（路口让行、自行车之间、和行人或机动车的冲突、出发点排队等），给出位置和原因的统计；
2. 自行车多时也能持续通行，在途数量不无限增长；
3. 模拟结果的变化在 PR 里说明，给出前后对比（`scripts/scenario-hash.mjs`）。

做法：先用 `measure.mjs --bike 4 --walk 8 --fields bikeStalls,bikeZone,noSignalWait` 定位，再按原因改。不改让行规则、自动装灯这类玩法规则；需要改时先问。

## 文件范围

`src/sim/engine/biking/`、`src/sim/engine/junction/`、`src/sim/measure.ts`、`scripts/measure.mjs`、对应测试、`docs/modules/bikes*.md`、`docs/modules/junction-yield.md`。

## 同时在做的任务

无。

## 验收

- 示例城市（`--scene demo --walk 8 --bike 4`）模拟 15 分钟：在途自行车数趋于稳定（不随时间线性增长），完成数明显上升；前后对比（机器：本机 macOS，Apple Silicon）写进 PR。
- 没有自行车（`--bike 0`）时 `scenario-hash.mjs` 逐位不变；有自行车的场景变化写明。
- `npm run check:quick` 通过，相关测试通过。

### 试玩要点

不需要（模拟结果和统计）。
