# 通途架构文档

> "怎么做"的依据。玩法设计见 [design/](design/README.md)。
> 本文档中标为**规则**的条目是硬性约束；要改动需要先说明理由（见 [worker 技能](../.agents/skills/worker/SKILL.md)）。

## 1. 技术栈

| 用途 | 选择 |
|---|---|
| 语言 | TypeScript（strict） |
| 构建 / 开发服务器 | Vite |
| 3D 渲染 | Three.js（低多边形风格） |
| UI 面板 | React + zustand（只用于覆盖在画面上的界面） |
| 测试 | Vitest（Node 环境，测试 core 层） |
| 模拟 | Web Worker + 定长数组（TypedArray） |

## 2. 分层与依赖方向

```
 ui (React)  ─┐
 tools       ─┼──►  render (Three.js)  ──►  core (纯 TS)
 app         ─┘                               ▲
 sim (Worker) ───────────────────────────┘
```

| 层 | 目录 | 职责 | 可以依赖 |
|---|---|---|---|
| core | `src/core/` | 数据模型、几何推导、命令与撤销、数学 | 只能依赖 core 自身 |
| render | `src/render/` | Three.js 场景、相机、把几何数据变成网格 | core、three |
| tools | `src/tools/` | 把鼠标键盘输入变成命令；工具预览 | core、render、three |
| ui | `src/ui/` | React 面板、工具栏、状态栏 | app 暴露的接口、zustand store |
| app | `src/app/` | 组装根：创建所有对象、连接事件、游戏循环 | 全部 |
| sim | `src/sim/` | 交通模拟（Worker 内运行） | core 中的纯数据和数学 |
| api | `src/api/` | 游戏接口：按名字读运行情况、改路网，入口校验参数 | core、sim |

**规则：**
1. `core/` 不得 import `three`、`react` 或任何 DOM API，必须能在 Node 中跑测试。
2. `render/` 只读取世界状态，不修改它。所有修改都通过命令（第 6 节）。
3. 依赖只能沿箭头方向，不允许反向 import。

## 3. 坐标与单位约定（规则）

- 单位：米、秒、弧度。km/h 只用于限速数据和界面显示。
- **画面里的物体一律按实物尺寸建模**（车道、车辆、灯杆）。唯一的例外是玩家需要读出内容的交通设施（标志牌、信号灯头）：镜头远时放大，拉近到约 50 m 以内回到接近实物（`src/render/signs/signScale.ts`）。放大只影响画面；布置、重叠检查按实物尺寸算（例如 `signalHeads.ts` 的 `REAL_UNIT`）。
- 规划长度单位是**格**：`CELL_SIZE = 8` 米（`src/core/units.ts`）。横断面总宽度（道路红线宽度）必须是它的整数倍；世界网格以原点为格点。
- core 坐标：x 向东，y 向北，z 向上（高程）。角度从 +x 轴起逆时针为正。类型见 `src/core/math/types.ts`。
- 转换到 Three.js（Y 轴向上）：`three = (x, z, -y)`。这是真旋转，不产生镜像。**这个转换只能写在 `src/render/coords.ts`**，其他地方不得自行换算。
- 右侧通行。对于单位方向向量 d：右侧法向 = `(d.y, -d.x)`，左侧法向 = `(-d.y, d.x)`。
- 横断面元素从左到右排列（面向路段 start → end 方向看）；车道编号 laneIndex 只数车道元素，从左到右，从 0 开始。
- **地面高度只能通过 `Ground`（`src/core/ground.ts`）取，不得写死 0。** 高程（z）是绝对高度；离地高度 = 高程 − `ground.heightAt(x, y)`。与地面比较的判断（高程下限、地面道路、桥面和桥墩、相机目标点、光标拾取）用离地高度；路与路比较的判断（同层、净空、平交、吸附高差）直接比较高程。`Ground` 由 `NetworkView.ground` 提供，归 `RoadNetwork` 所有：存档里的 `terrain` 字段（地形类型、种子、生成器版本）决定它，没有这个字段就是平地 `FLAT_GROUND`；高度图不进存档，读档时按参数重新生成。原始地形一张地图里不变，修路不改写它。

## 4. 目录结构

```
src/
  main.tsx                入口，只调用 app
  app/                    组装根、游戏循环
  core/
    math/                 Vec2/Vec3、贝塞尔、弧长参数化、折线、相交测试、两端相切连接（tangentPath.ts）
    network/              路网模型（RoadNetwork）、横断面与预设、修改操作
    geometry/             从路网推导几何：路段、路口、车道曲线、标线（纯函数 + 缓存）
    blocks/               街坊识别（缓存，增量更新）
    commands/             变更集（Changeset）、命令、撤销栈
    snapping/             吸附与对齐引擎、修路测量
    events.ts             类型安全的事件发射器
    units.ts              格子边长等单位常量
  render/                 Three.js：场景、相机、地面、道路网格、标线
  tools/                  Tool 接口、ToolManager、各种工具
  ui/                     React 组件、zustand store
  sim/                    模拟 Worker
docs/
  design/  architecture.md  modules/  process/  standards/
```

测试与源文件放在一起：`foo.ts` 的测试是 `foo.test.ts`。

## 5. 数据流

```
 输入 ─► Tool ─► Command ─► RoadNetwork（权威数据）
                               │ 变更事件（哪些节点/路段新增、删除、修改）
                               ▼
                         GeometryCache（推导缓存，按"脏标记"增量重算）
                               │ 几何变更事件（哪些路段/路口的几何变了）
                               ▼
                         Renderer（只重建变了的网格）

 RoadNetwork + GeometryCache ─► 编译成车道图 ─► 模拟 Worker
                                                         │ 车辆快照
                                                         ▼
                                                      Renderer（实例化渲染车辆）
```

- **权威数据**只有 `RoadNetwork`。存档只保存权威数据；道路快照另带交通设置和镜头，见 [存档页](modules/save.md)。
- **几何是缓存**：路口形状、车道曲线、标线都由纯函数从权威数据算出来，随时可以丢掉重算。
- 事件只携带 id 集合，接收方自己去查最新数据。

## 6. 修改与撤销（规则）

- 所有对权威数据的修改都表达为**变更集（Changeset）**：新增了哪些对象、删除了哪些对象（记录完整数据）、修改了哪些对象（记录修改前后）。
- 命令执行时生成变更集；撤销 = 反向应用变更集；重做 = 正向再应用一次。所有命令都用同一套 `applyChangeset`，路网也只从这一个入口发出变更事件。
- id 单调递增、永不复用，计数器随存档保存。重做时用变更集里记录的原 id 重建对象。
- 删除对象时，指向它的引用（如车道连接覆盖值、公交线路）必须在同一个变更集里清理。
- 撤销栈上限 200 步。

## 7. 路网模型

权威数据的类型、语义、不变量、扩展点见 [network 页](modules/network.md)。类型定义 `src/core/network/types.ts` 是契约文件，改动规则见 [worker 技能](../.agents/skills/worker/SKILL.md)第 4 条。

- **高速公路不与其他道路平面相交**（规范强制）：新的修改不能在高速公路上形成平面路口，只能按分合流接匝道；快速路平面相交给建议（[修路规则](design/road-rules.md)）。这条只在规划时检查，旧存档照常读取。
- **"是不是平面路口"一律用 `isIntersection`**（`src/core/geometry/types.ts`）判断：只有路口才有路口路面、停止线、控制方式、车道连接覆盖。
- 路面高程是规划时净空检查、几何不变量和渲染的依据，定义见 [geometry 页](modules/geometry.md)。

## 8. 几何推导

全部位于 `src/core/geometry/`，是纯函数，外加一个 `GeometryCache` 负责增量重算。节点类型、退让、依赖关系、标线、桥墩见 [geometry 页](modules/geometry.md)；重算依赖的完整规则写在 `GeometryCache.ts` 类注释。几何数据里的点都是 `Vec3`（带高程），渲染层直接用来生成网格，不再做几何计算。

## 9. 渲染

`src/render/` 把几何和车辆快照画成场景，并提供相机。场景分层、道路网格分块合并、拾取、车辆、信号灯、标志、相机操作见 [render 页](modules/render.md)。

## 10. UI

- React 只负责覆盖在 3D 画面上的界面（工具栏、面板、状态栏），挂载在 `#ui`。`#ui` 默认不接收鼠标事件，面板自己开启。
- UI 状态（当前工具、选中的横断面等）放在 zustand store。游戏数据推送给 UI 时要节流（每秒最多约 10 次），不能每帧触发 React 渲染。
- 布局参考《都市天际线》：最底部是通栏状态栏（操作提示、通知、坐标与状态分区显示，互不覆盖）；其上居中是按类别排列的操作栏；选中类别后在操作栏上方弹出子面板。只显示已经实现的类别。
- 界面文字用中文。

## 11. 模拟

- 模拟在 Web Worker 中运行，固定步长，可以暂停和加速。引擎见 [sim/engine 页](modules/sim-engine.md)，路网编译成车道图见 [sim/graph 页](modules/sim-graph.md)。
- 渲染层在最近两份快照之间插值显示。
- 路口控制：生效的控制方式只由几何层的 `JunctionGeometry.control` 给出，模拟和渲染都读这里；定时控制的相位和流向灯色由 `src/core/geometry/signalState.ts` 计算，模拟和画面共用。
- render 不依赖 sim：渲染层自己定义读快照的接口，由 app 把快照传进去。
- 车辆和模拟状态不进存档，读档后车流从零开始。
- 使用带种子的随机数，保证同样的输入跑出同样的结果，便于测试。

## 12. 测试策略

分档、写测试的规则、各层测什么见 [testing.md](testing.md)。

## 13. 性能预算

- 目标：中端笔记本 60 fps。
- M1：2000 条路段的测试场景里移动相机不掉帧；局部编辑后几何重算加网格重建 < 16 ms。
- M2：1 万辆车时模拟每步 < 10 ms（在 Worker 中）。

## 14. 代码约定

- TypeScript strict；只在边界处（如 JSON 解析）使用 `unknown`，不用 `any`。
- 标识符用英文；注释用中文，只写"为什么"，不复述代码。
- 类所在文件用 PascalCase（`RoadNetwork.ts`），函数模块用 camelCase（`bezier.ts`），React 组件用 PascalCase.tsx。
- 不引入新的运行时依赖，除非先说明理由。
- **同进程内的调用以类型为准。** 不为类型已保证的值加运行时校验、兜底分支和针对它们的测试；只在数据进入程序的地方校验：存档 JSON、URL 参数、localStorage、玩家输入、Worker 消息。校验不通过就报错，不静默跳过缺失的引用。
- **默认值在入口处显式给出一次**，不在深处用 `?? 默认值` 悄悄补。`?? []`、`?? 0` 只用于类型上确实可选的字段。
- 空 `catch` 的注释写明捕获的是什么错误、为什么可以忽略，`try` 里只放一条语句；捕获后继续运行，要求该状态的所有者能确认可以继续。
- 已开 `noUncheckedIndexedAccess`：`arr[i]!` 只用于结构已保证存在的下标，不确定的位置处理 `undefined`。
