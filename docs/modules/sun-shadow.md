# sun-shadow：太阳阴影

位置：`src/render/sunShadow.ts`（太阳方向、阴影参数、范围、按光源相机纹素对齐目标点），由 `src/render/SceneRenderer.ts` 装配。[render 主页](render.md)的子页。

## 语义

- 一张平行光阴影图，`PCFShadowMap`；高架结构网格、路缘等墙面、车身和近处的树投射阴影（树木见 [trees](trees.md)）。
- 阴影相机半边长取 `clamp(0.9 × 相机距离, 40, 1200)` 米，跟随相机目标点。目标点沿光源相机的右、上轴对齐到纹素网格：光源方向固定，目标点移动整数个纹素时阴影图内容整体平移，每个像素的采样结果不变，相机平移时阴影不闪。
- 调色开启（默认）：阴影图 4096，PCF 采样半径按相机距离在 1～6 纹素之间缩放（覆盖范围随距离缩放的中段取 4 纹素），半影约三四像素宽；`bias` −0.0005、`normalBias` 0.05。
- 关闭调色（`?look=off`）：阴影图 2048、采样半径 1 纹素、目标点按世界 x/z 轴对齐，画面与改动前逐像素相同。
- `?shadows=off`：太阳不投射阴影；车辆的贴地阴影是另一层，不受影响（见 [vehicle-render](vehicle-render.md)）。
- 路缘和车身的阴影默认开，各有关闭开关：`?curbshadow=off` 关掉路缘阴影，`?carshadow=off` 关掉车身阴影，`?shadows=off` 全关。路缘阴影让路面层里竖直的墙面三角形（路缘、分隔带、抬高的人行道侧面，法向竖直分量 < 0.5）投影，`RoadRenderer` 按块多建一个只进阴影通道的 `curbShadow` 网格（主通道不写颜色和深度）；车身阴影让车身实例网格投影，贴地阴影照旧。解析函数 `parseCurbShadow`、`parseCarShadow` 在 `sunShadow.ts`。
- 路缘只高 15 cm，全局 `bias` −0.0005 把受光面往光源方向推了约 1.5 m，影子会被整个吃掉；`curbShadow` 网格用自己的阴影深度材质（`createLowCasterDepthMaterial`）把深度同样往光源方向推，不改全局 `bias`/`normalBias`，树和高架不变。帧率、效果和结论见[路缘和车辆太阳阴影](../../.agents/notes/implemented/feature/2026-12-09-路缘和车辆太阳阴影.md)。
- 机制的理由、放弃的做法和像素级验证见[柔和太阳阴影](../../.agents/notes/implemented/feature/2026-12-05-柔和太阳阴影.md)。

## 开销

测量机 Intel Core i7-8700K（6 核 12 线程）、32 GB 内存、NVIDIA GeForce GTX 1080 Ti、Windows 11 家庭版 10.0.26300；浏览器窗口 1586 × 906 CSS 像素、dpr 1.25。用 `EXT_disjoint_timer_query_webgl2` 量 `renderer.render` 的 GPU 时间，每项 80 帧取中位数；rAF 间隔取 150 帧中位数。测量时机器上另有程序占用 3.8～5.7 个 CPU 核，数字偏保守。

| 场景 | 开阴影（ms/帧） | 关阴影（ms/帧） | 绘制调用（开 / 关） | 三角形（开 / 关） |
|---|---|---|---|---|
| 示例城市 `?scene=demo`（348 条路段） | 4.70 | 4.47 | 1063 / 997 | 866,017 / 713,837 |
| `?stress=grid`（3120 条路段、1600 个节点） | 4.89 | 2.70 | 444 / 437 | 1,099,353 / 1,066,067 |

示例城市开、关阴影的 rAF 间隔中位数 8.1 / 8.4 ms，`?stress=grid` 16.68 / 16.66 ms，都没有掉出 60 fps（`?stress=grid` 顶在 60 Hz 刷新率上）。测量时机器上的其他负载有波动，同一配置不同次测得的 GPU 时间相差可达约 1 ms；把阴影图换回旧的 2048、半径 1，GPU 时间也在噪声内，4096 的 4 倍光栅化不是瓶颈。

## 测试入口

- `src/render/sunShadow.test.ts`：范围上下限、目标点在光源相机的纹素网格上、不到半个纹素的平移目标点不变、整纹素平移、`?look=off` 的旧参数。
