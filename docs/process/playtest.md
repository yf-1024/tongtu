# 试玩清单（试玩 agent 用）

试玩 agent 按玩家的方式操作，找出 issue 期望和测试没覆盖到的问题，**只报告不修改**。分两级：

- **单任务试玩**：worker 交付前派，只试本任务，按 worker 写的"试玩要点"做，约 60 次工具调用。
- **回归试玩**：**只由项目负责人发起**。在主目录玩，读项目负责人指定的任务（没指定就读自上次回归以来合并的任务）PR 正文里的交付说明和试玩发现，**不重做单任务已试过的项**，只查任务之间的相互影响：几个改动碰到同一处时一起试，再从下面挑与这些改动相邻的组和"车流""画面"两组抽查。约 40 次工具调用。

按改动的内容挑相关的几组做，不必全做。

## 怎么玩

- 单任务试玩用 worker 已经启动的端口（简报里给），结束时只关自己的标签页，服务器留给 worker。回归试玩在主目录启动自己的开发服务器（端口 5196 起，`TONGTU_NO_HMR=1 npx vite --port <端口> --strictPort`，关掉热更新，别的会话改主目录文件时页面不重载），结束时结束命令行里含自己端口的 node 进程。浏览器工具：Claude 用 `mcp__Claude_Browser__tabs_create` 开自己的标签页；DSH 用 `mcp__playwright-mcp__browser_navigate`（每个会话独占一个 headless Chrome，地址写 `localhost`）。都不碰 5173 和别人的标签页。
- **结束 node 进程**：在 worktree 根目录运行，macOS：`lsof -a -c node -d cwd -Fpn | awk -v w="n$PWD" '/^p/{p=substr($0,2)} /^n/ && ($0==w || index($0,w"/")==1) {print p}' | xargs kill`；Windows 用 `Get-NetTCPConnection -LocalPort <端口> -State Listen` 找到 vite，连同父进程（`npm exec`）一起结束。
- 用 `?scene=demo` 或 `?scene=<名称>`（不读写存档），或菜单"新建地图 → 空地图"。
- **被测的交互必须用真实的鼠标点击和键盘操作**（画、拖、点、按键），像玩家一样；**搭场景**（把地图弄到被测的状态）可以用预置场景、存档或页面脚本，不必从空地图一笔笔画。需要读数据核对时用页面里的脚本。
- 加大出行率（交通面板）、开 4 倍速看车流；拉近看细节、拉远看整体。

## 页面脚本速查

开发服务器页面的控制台有 `window.tongtu`（`src/main.tsx`，只在开发模式有）。脚本用 `javascript_tool`（Claude）或 `browser_evaluate`（DSH）执行；游戏坐标 (x, y)：x 向东、y 向北；Three.js 坐标是 (x, z, -y)。下面的开发方法在 `src/app/devApi.ts`，参数都是游戏坐标，参数错误直接抛错。

**打开场景**（场景名见 [catalog](../generated/catalog.md)）
- `?scene=cross&seed=1&demand=300`：场景、随机种子、初始出行率（不写存档）；可加 `&signals=off`（自动装的信号灯不生效）、`&junction=priority`（无信号路口主干路优先）。`&camera=x,y,r` 开局把镜头放到游戏 (x, y)，画面放得下边长 2r 米的方块（r 默认 60；朝北斜俯视）。例：`?scene=cross&camera=0,-60,40`。

读数据、搭场景、改路网先用游戏接口 `tongtu.api`：按 id 调用，返回结构化结果，不依赖屏幕坐标和私有成员。被测的交互仍用真实点击（见"操作画布"）。

**查路网**（游戏接口，参数和返回值见 [game-api.md](../modules/game-api.md)；`tongtu.api.catalog()` 列出全部查询和 JSON Schema）
- `await tongtu.api.call('find', { kind: 'node', degree?, control?, near?: { x, y, radius } })`：节点；`kind: 'segment'` 时可按 `roadClass`、`crossSection`、`near` 筛选。返回 `{ total, items }`，每项带 `id`、`label`（"主干路 × 次干路 #12"）和坐标。
- `await tongtu.api.call('junction', { id })`：平面路口的各臂（路段 id、方位角、进出口机动车道数）、流向、控制方式、信号配时（相位、绿灯、黄灯、全红、周期、相位差）或让行标志。
- `await tongtu.api.call('segment', { id })`：路段的两端节点、长度、横断面、机动车道数、限速、限行。
- 参数错了不抛错，返回 `{ ok: false, errors: [{ path, message }] }`；成功返回 `{ ok: true, value }`。
- 旧写法 `tongtu.find.nodes(...)`、`tongtu.find.segments(...)`（同步、`near: [x, y, 半径]`）保留，等价于上面的 `find`。
- 例：`(await tongtu.api.call('find', { kind: 'node', degree: 4 })).value.items[0]` 是 `cross` 场景的中心路口。

**查路况**（运行数据，字段和口径见 [game-api-run-data.md](../modules/game-api-run-data.md)；要模拟已经跑出至少一份快照，先 `fastForward`）
- `overview`：在网车辆数、完成出行数、平均出行用时、平均车速、各管制方式路口数、最堵的路口。
- `junctions`：全路网路口的管制方式、是否自动、平均延误、最长排队，可按管制方式筛选、按延误排序。
- `junction`、`segment` 的结果带 `stats`：路口各进口的排队、延误、各转向流量，信号路口的当前相位和剩余秒数；路段每个方向的流量、车速、车数。
- `lanes`（路段 `id`）：每条车道的流量、车速、车数、排队数。
- `vehicle`（车辆编号）：位置、车速、路线、剩余路程、在等什么；`vehicles`：按圆或路段列出车辆。
- 定期读：`const h = tongtu.api.poll('overview', {}, 2, r => console.log(r))`，`h.stop()` 停止。
- 例：`await tongtu.traffic.fastForward(300); (await tongtu.api.call('junctions', { sort: 'delay', limit: 5 })).value`。

**改路网和运行设置**（操作目录，参数见 [game-api.md](../modules/game-api.md)"操作"一节；`tongtu.api.catalog().actions` 列出全部操作）
- `await tongtu.api.preview(名字, 参数)`：只规划，路网不变，返回摘要（改了哪些 id、字段改前改后、警告）；`await tongtu.api.apply(名字, 参数)` 提交并进撤销栈；`tongtu.api.undo()`、`tongtu.api.redo()` 撤销、重做。
- 路段：`addRoad`、`removeRoad`、`setSegmentTraffic`、`setPartTraffic`（主辅路的一幅）、`changeSection`、`applySection`、`reverseRoad`、`setApproachWidening`。
- 路口：`setJunctionControl`、`setSignalPlan`（给定配时，或 `keepControl` 保留当前控制）、`setApproachSign`、`setTurnBan`、`addLaneLink`、`removeLaneLink`、`resetLaneLinks`、`greenWave`、`removeGreenWave`。
- 地块：`addSplitLine`、`removeSplitLine`、`zoneParcels`（刷用地）、`setParcelIndicators`、`removeParcelMarker`、`placeFacility`（放设施）、`setParcelShops`（沿街底商）；`parcels` 查询读地块、切分线、标记点。
- 运行设置：`setRuntime` 调出行率、倍速、交通组成、步行和自行车倍数、快进（不能撤销）。
- 改完路网后，返回的摘要列出新增、删除的路段 id；切分、合并会换 id，后续调用用新 id。
- 例：`await tongtu.api.apply('setSegmentTraffic', { id: 2, speedLimitKmh: 40, scope: 'road' })`；`await tongtu.api.apply('setRuntime', { demandPerMinute: 250, fastForwardSeconds: 600 })`。

**定位镜头、坐标换算**
- `tongtu.lookAt(x, y, 半径, { yaw?, pitch? }?)`：与 `?camera=x,y,半径` 同效果，立即到位；给 `yaw`、`pitch`（度，yaw 0 是北朝上）时再转到该朝向，距离不变。
- `tongtu.toScreen(x, y, z?)`：游戏坐标 → 画布 CSS 像素 `{ x, y, visible }`，z 缺省取地面高程；在画面外或相机背后 `visible: false`。要点屏幕时再乘截图坐标系宽度 / `innerWidth`，并加上画布 `getBoundingClientRect()` 的 left、top（`toScreen` 是画布内坐标）。
- 读当前镜头：`tongtu.renderer.cameraController` 的 `target`（Three.js 坐标）、`distance`、`yaw`、`pitch`。

**操作画布**（派发 pointermove / pointerdown / pointerup，走真实的工具输入通路；每步之间等一帧；点不在画面内时抛错，先 `lookAt`）
- `await tongtu.click(x, y)`：按下再松开左键。修路工具（直线模式）是点两下：先 `setActiveTool('road')`、`setRoadCrossSection('local-2')`，再 `click(起点)`、`click(终点)`。
- `await tongtu.drag([[x, y], ...], { steps? })`：左键在第一个点按下、经过各点拖动、在最后一个点松开，相邻点之间插 `steps` 次移动（默认 4）。用在"按住拖出方向"的操作：曲线·自动模式（`setRoadMode('curve')`）`click(起点)` 后 `drag([终点, 终点方向上的一点])`；框选、拖手柄等。

**修路**
- `tongtu.addRoad([x0, y0], [x1, y1], 横断面 id, { elevation? }?)`：直接走变更集修一条直路，同玩家修的路，可 `tongtu.undo()` 撤销；返回新路段 id 数组；规划失败抛错（错误原文在 message 里）。`elevation` 是两端离地高度（米，默认 0）。

**调模拟**（`tongtu.traffic`）
- `setSpeed(0|1|2|4|6)`：暂停和倍速（打开游戏默认 4）；`setDemandRate(n)`：出行率（次/分）；`setVehicleMix([a,b,c,d])`：四种车型比例，只影响之后生成的出行。
- `switchDemandAt(vehicles, thenDemand)`：车辆数达到 vehicles 后把出行率改成 thenDemand，只触发一次。
- `await tongtu.traffic.fastForward(seconds)`：不按真实时间限速地快进模拟，返回快进后的模拟时间；每帧推进最多 4 s（约 240 倍速）；结束后恢复原倍速，暂停时也能快进。靠帧循环驱动，页面在后台不出帧时不推进；同时只能一个。

**读性能**（指标定义和基线见 [performance.md](../performance.md)）
- `tongtu.perf()`：帧间隔、分项耗时、绘制统计、模拟负载、堆、规模；`tongtu.perfReset()` 清空帧统计。
- `await tongtu.perfMeasure({ seconds, warmupSeconds?, sampleSeconds? })`：先快进模拟，再清零统计，真实时间过 `seconds` 秒后返回 `{ report, samples }`；`samples` 是每 `sampleSeconds` 秒（默认 10）一次的堆、几何体、贴图、车辆数。页面要在前台。

**读数据**（底层方法；路况统计先用上面的"查路况"）
- `tongtu.traffic.info()`：车辆数、平均车速、完成出行数、`simTime`、`dev` 里的各类计数。
- `const snap = tongtu.traffic.latestSnapshot()`：`snap.time`、`snap.count`，第 k 辆车的 `snap.id(k)`、`x(k)`、`y(k)`、`speed(k)`（游戏坐标）；`snap.stats()` 是同一份统计。
- `tongtu.traffic.inspect(id, cb)`：回调收到车辆的起终点、路线（路段和方向）、剩余距离、速度。例：`await new Promise(r => tongtu.traffic.inspect(snap.id(0), r))`。
- `tongtu.network`：`nodeIds()`、`getNode(id).position`、`segmentIds()`、`getSegment(id)`；`tongtu.geometry`：`getJunction(nodeId)`、`getSegment(segmentId)` 等几何。`cross` 场景节点 1～5（5 个，4 为中心路口）、路段 2～5。

**截图存成文件**（PR 配图、对话发图要文件）
- DSH：`browser_take_screenshot` 传 `filename` 直接存文件（相对输出目录）；要画布原图、不含界面面板时用下面的接收器。
- 终端在 worktree 根目录后台起接收器：`node scripts/shot-receiver.mjs <输出目录>`。端口由系统分配并打印，同时写进根目录的 `.shot-receiver.json`（不提交，接收器退出时删除），页面脚本不用写端口。也可传第二个参数指定端口，被占用时直接报错退出。
- 页面脚本：`await tongtu.saveShot('名称', { maxWidth: 1000 })`，返回写入的文件路径；接收器没开时抛错并说明怎么开。只含 3D 画布、不含界面面板；不传 maxWidth 是画布原始像素。底层是 `tongtu.screenshot({ maxWidth })`（同步渲染一帧再取图，返回 PNG data URL）。
- 先用 `fastForward`、`lookAt` 把画面调好再截。图在输出目录里；Claude 用 `SendUserFile`、DSH 用 `present` 发给项目负责人，或用 `gh --attach` 传到 issue、PR（见根 `AGENTS.md`"配图"）。

**选中**
- 车：`tongtu.selection.select(id)`（TypeScript 里是受保护成员，运行时能调；面板和路线与真实点击相同）；`tongtu.selection.clear()` 取消。
- 读、改路口和路段不用选中：读用 `tongtu.api.call('junction' | 'segment', { id })`，改用 `tongtu.api.apply`。
- 路口：`tongtu.showJunction(nodeId)` 切到编辑模式、选中路口、镜头飞过去，右侧出路口面板（与交通管理清单点一行相同）；只飞镜头不选中用 `tongtu.focusJunction(nodeId)`。
- 路段：没有公开的选中方法，要看路段的编辑面板或圆盘时用真实点击（`lookAt` 后按上面的屏幕坐标换算点路段）。

## 试玩要点怎么写（worker 用）

worker 派单任务试玩时写，整段作为试玩子代理的简报；小任务不写。把"玩家怎么碰到、错了是什么样"拆成检查点，试玩 agent 逐条执行：

```
### 试玩要点
- 场景：`?scene=<名称>`，或"空地图"；起始镜头位置和缩放（写世界坐标，如"拉近到 (0, -96)，约 40 m 高度"）。
- 场景写完整链接（含 `seed`、`demand`、`camera=x,y,r`）；需要的话再给一段脚本（`fastForward(秒)` 快进到稳态，`tongtu.api.apply` 把路网改到被测状态，`tongtu.showJunction(id)` 选中路口）。写法见上面的"页面脚本速查"。
- 检查点（一条一行：操作 → 预期；错了是什么样；末尾标"只能看图确认"，标不出的删掉，全部删完整节写"不需要"）：
  1. 工具栏选"X"，从 (x1, y1) 拖到 (x2, y2) → 出现 …；错了：…
  2. 点击 … → 信息牌显示"…"；错了：…
- 必须真实操作的检查点：写出编号（被测的画、拖、点）；其余搭场景的步骤可以用预置场景或页面脚本。
- 能读数据判断的内容不进检查点，写成测试，或在试玩要点里写出怎么读（如"控制台无报错""选中路段车道数为 3"）。
- 要等模拟跑出某种场面才能看的检查点（待行区停满、密集过街、某个相位出现），写出一步到位的链接和脚本（场景、出行率、步行倍数、`fastForward` 秒数、镜头位置），并在写试玩要点时自己打开一次，确认快进后约 1 分钟内能看到。做不到的不进检查点，改用测试或读数据验证。
- 回归：清单里挑哪几组。
```

## 按检查点试玩（试玩 agent 用）

- 按编号逐条做，不临场扩展；做完检查点再用剩下的次数在改动附近自由试。
- 一个检查点的操作放进一个 `browser_batch`（DSH 没有批处理，按顺序调 `browser_*`），批末尾只截一张 `scale: 0.5` 的图（DSH 用 `browser_take_screenshot`）；预期能读数据判断的，用页面脚本或 `read_page`（DSH：`browser_evaluate`）读，不截图。
- 通过的检查点报告里只写"通过"，不贴图；有问题的才贴截图。
- 检查点本身写得做不出来（场景名不存在、坐标点不到），记下来继续下一条，别在上面耗次数。

省时省 token：

- 截图：总览用 `scale: 0.5`，看细节用 `zoom` 截局部，不连续截全尺寸图；DSH 用 `browser_take_screenshot` 截图，局部先用 `browser_evaluate` 把镜头拉近。
- 能预见两步以上的操作（画一段路再截图；改出行率、等待、截图）放进一个 `browser_batch`（DSH 顺序调用）。
- 数数交给测试和场景脚本：车身相交、停住不动、走错车道的次数由测试离线量，不在浏览器里数。大流量只开一两分钟，看画面上有没有显眼的异常；需要数字时引用 PR 正文交付说明里的数。
- 报告写进简报给的文件；返回给调用方的只有每个问题一句话和文件路径。

## 修路

- 分几次笔直画一条长路；画折线（每段转 5°、15°、30°、90°）；画弧线；在已有路的中段接路、在接缝旁 5～20 m 接路。
- 宽度不同的路相接：最宽接最窄、窄接宽，中心、左右红线三种对齐；较宽的路分几次画、中间有路口。
- 贴着已有路平行画，间隔 0、1、2 格；拆掉中间一条再修。
- 同一条路转弯（两条同样的路成 90°、30° 相接）。
- 撤销、重做每一步，看是否完全回到原样。

## 快速路和匝道

- 双幅 2、3、4 车道各画一条，含坡道上高架、弯道。
- 修出口、入口：主线不够长、离接缝和路端很近、对面一幅已有匝道口时对齐；连续几个立交；先修入口再修出口。
- 拆匝道、拆主线、撤销。
- 大流量下看汇入、驶出、出口排队回溢时主线上的车。

## 路口和控制

- 十字、丁字、五岔、斜交、两条 8 车道主干路相交（四相位、待转区、直行待行区）。
- 编辑（E）→ 点路口 → 信号与让行：改配时、开关待转区和待行区；车道功能：禁止左转、掉头；交通 → 绿波。
- 看标志、信号灯、信息牌的位置（是否在红线以内、是否压在路面上）。

## 车流

- 出行率 300、1000、3000 次/分，4 倍速各跑一两分钟。
- 找：停在不该停的地方的车（车道中间、路口里）、车身重叠或穿模、开到车道外、长时间不动的排队、走错车道后掉头绕回。
- 点车看路线，跟随一辆车走完全程。

## 画面

- 拉近看车辆和阴影、标线是否连续、接缝处是否有细线、路面是否闪烁。
- 窄窗口（375 px）、矮窗口下界面是否挡住或截断。

## 报告格式

每个问题一条：现象（一句话）、复现步骤（从哪个场景、点了什么）、截图、严重程度（卡住玩不下去 / 明显不对 / 小瑕疵）、怀疑的原因（可选）。最后列出清单里做过、没发现问题的项目。
