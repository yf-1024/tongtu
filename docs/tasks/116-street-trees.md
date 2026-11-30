# #116 行道树

## 背景
#112 的树木按哈希散布在路网占地以外，绿化带和人行道是空的。项目负责人原话：「既然有树木了  行道树是不是可以安排上」。

## 要做的
- 路段横断面里宽 ≥ 1.5 m 的绿化带（`median` / `green`，CJJ 37 单排行道树绿化带最小宽 1.5 m）沿中线每 8 m 一棵；宽 ≥ 3 m 的人行道在靠车行道一侧 0.75 m 处每 8 m 一棵。
- 避让：路口端（armCount ≥ 3，含路段横道）起 20 m 内不种（信号灯、标志、横道和视距三角形，JTG/T 3322-2026、GB 50647、CJJ 37）；分隔带端头（stripEnds）和掉头段开口（uturnZones.openedStrips）前后各 6 m 不种；桥上、高架（离地 > 1.5 m）和隧道（离地 < −0.5 m）不种；树脚贴条带面高程。
- 行道树用圆冠树模型（与散布的锥形树区分），三档精度、分块、脏标记复用 `TreeLayer`；路段几何变化时跟着重建。`?trees=off` 同时关掉。
- 位置由几何和位置哈希决定，不进存档。

## 文件范围
`src/render/trees/`（新 `streetTreePlan.ts`，改 `TreeLayer.ts`、`treeModel.ts`）、`docs/modules/trees.md`、glossary。

## 同时在做
无。

## 验收
- `streetTreePlan.test.ts`：绿化带有树、窄绿化带和窄人行道没有、路口端留空、桥上和隧道没有、掉头开口和端头处没有。
- 浏览器：`?scene=approachWidening`、`?scene=doubleDeck` 看绿化带和人行道；`?trees=off` 没有。

## 试玩要点
不需要（视觉效果自己在浏览器里看）。
