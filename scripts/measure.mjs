/**
 * 测量：给定路网、种子、模拟时长、出行率，每次模拟输出一行 JSON 车流统计，或每个路口每条臂、每条连接一行几何量，
 * 或按秒追踪指定的车辆，或运行自己写的探针函数（--probe）。worker 读车流统计、几何量、追踪单车、一次性读值和自定义统计用它，不另写临时测试文件。测量逻辑在 src/sim/measure.ts；本脚本只解析参数、
 * 用 Vite 打包各份代码（scripts/bundle-src.mjs）、在新 Node 子进程里运行、打印。
 *
 * 用法（在仓库根目录运行；<目录> 是一份代码的仓库根目录，默认当前目录）：
 *   node scripts/measure.mjs [目录...] [选项]
 *     --scene a,b        测试场景（scenarios.ts，含示例城市 demo）、stress-grid、stress-traffic
 *     --roads "x0,y0,x1,y1,横断面;..."   依次修出的路网（与 junctionFrom 相同），场景名记作 roads
 *     --save 文件        存档文件（RoadNetwork.toJSON，即游戏本地存储的 tongtu.save），场景名记作 save
 *     --seeds 1,2,3      随机种子（默认 1；demo 默认 1,2,3）
 *     --demand 60,300    每分钟出行次数（默认 60,300；stress-traffic 默认先 3000 升到 1 万辆再降到 1000，输出记作 "3000→1000"）
 *     --minutes 10       模拟时长（默认 10 分钟）
 *     --signals on       on / off / both（默认 on：按道路等级自动装的信号灯生效）
 *     --pedestrians off  不考虑行人（同 URL 参数 ?pedestrians=off），默认 on
 *     --walk 2           步行倍数（步行出行率 = 倍数 × 出行率，同 URL 参数 &walk=），默认 0；大于 0 时多输出 walk* 几项
 *     --bikes off        不考虑自行车（同 URL 参数 ?bikes=off，车道图不编进自行车边），默认 on
 *     --bike 2           自行车倍数（自行车出行率 = 倍数 × 出行率，同 URL 参数 &bike=），默认 0；大于 0 时多输出 bike* 几项
 *     --junction priority   无信号路口规则 firstCome / priority
 *     --config k=v,...   覆盖 SimConfig 的数值、布尔、字符串字段，如 turnPenaltyShortLane=10
 *     --what sim         sim / trace / arms / connections / plans（每个信号路口的配时：周期、主干路绿信比、行人红灯），可用逗号组合（默认 sim）
 *                        trace 按秒追踪 --vehicles 指定的车；单独给 trace 时不输出车流汇总行
 *     --vehicles 23,1320 trace 要追踪的车辆编号（游戏里车辆面板的编号）
 *     --from 300         trace 的起始模拟秒（非负整数，含），默认 0
 *     --to 420           trace 的结束模拟秒（非负整数，含，不超过 --minutes），默认到 --minutes 结束
 *     --nodes 3,7        几何输出只看这些节点
 *     --every 60         每隔这么多模拟秒多输出一行
 *     --sum              对种子求和另输出一行（seed 为 "1+2+3"；平均车速、结束时的车辆数等取平均）
 *     --fields a,b       只输出这些字段（场景、种子、出行率、节点、臂、连接等标识字段总是输出；trace 行不受它影响）
 *                        uturnSites 只在这里点名时统计：按位置（开口、掉头段、路口内 @ 节点坐标）数驶入掉头连接的次数
 *                        lateralJumps 只在这里点名时统计：画面上一步横移超过 1 m 的车辆·步数（变道显示位置一步跳过去）
 *                        lateralFast 只在这里点名时统计：一步横移超过 0.5 m 的车辆·步数（横着快滑，正常最快约 0.3 m）
 *                        crosswalkParked 只在这里点名时统计：机动车车身压在横道带上停着的辆次，按等待点、待行区、出口和本进口的左转、右转、直行分类；
 *                          crosswalkParkedGreen 是同样分类下这条横道行人绿灯时停在上面的车·秒
 *                        turns 只在这里点名时统计：按信号 / 无信号和左转、直行、右转分开的驶入车次、停止线前约 20 m 内的停车车·秒、等行人车·秒
 *                        standing 只在这里点名时统计：机动车车速低于 waitSpeed 的车·秒（standingSeconds）、连续静止超过 60 s 的次数、最长连续静止秒数；pedWait* 是停止线前等行人（J_WAIT_PED）的车·秒、连续超过 60 s 的次数、最长连续秒数；uturnConn* 是停在掉头连接边上连续静止超过 600 s 的次数、最长连续秒数
 *                        noSignalWait 只在这里点名时统计：无信号路口停止线前机动车因等自行车（noSignalConflictBike，上界）、等机动车（noSignalConflictMotor）、
 *                          等行人（noSignalPed）、等出口（noSignalExit）的车·秒，一辆车连续等待的最长秒数 noSignalWaitLongest 和超过 30 s、60 s 的次数
 *                        redPeople 只在这里点名时统计：信号横道行人灯红灯时还在横道上走的人·秒（redPeopleSeconds），以及行人灯由非红变红那一步横道上的人次（redOnCrosswalk）
 *                        bikeStalls 只在这里点名时统计：自行车在停止线前、路口里连续静止超过 90 s 的次数（按位置、转向、列、路口状态分类），
 *                          自行车在已登记连接边上按转向和状态累计的静止车·秒（不含排队、等灯、已承诺），自行车急刹（减速度超过 4 m/s²）车·步
 *                        bikeJam 只在这里点名时统计（每个输出行取一次当前状态）：在骑的自行车按位置分类的静止数/车数、排满的车道边数、静止最多的 8 条车道边
 *                        bikeFlow 只在这里点名时统计：自行车从车道边驶上连接边的累计次数（按信号 / 无信号和转向）、合计、每秒平均
 *                        bikeZone 只在这里点名时统计：二次左转待行区（zoneBlocked 停止线前等着进待行区的次数、twoStageDelay 二次左转平均延误秒、zoneMaxStopped 一列待行区同时停的最多车数、zoneMaxStoppedAtNode 一个路口里同时停的最多车数）
 *                        cycles 只在这里点名时统计：每个信号路口（节点 id）模拟里的实际平均周期（秒）
 *                        controlDelay 只在这里点名时统计：按信号 / 无信号和进口道路等级分开的进口平均延误（秒）、驶入车次，
 *                          以及无信号路口支路进口累计延误最大的 8 个节点（车·秒）
 *                        costGap 只在这里点名时统计（每个输出窗口清零）：按转向 u → w 的实际用时（驶入 u 到驶入 w，含等灯、过路口）与此刻寻路代价的时间部分
 *                          （dsTime + turnExtra + 路口等待）比，列出低估最多的 8 个转向；underestimatedTurns、underestimatedDs 是实际超过代价 3 倍的转向数、有向路段数
 *                        routeShares 只在这里点名时统计（每个输出窗口清零）：出发最多的 5 对起终点（出入口节点 id）各条出发路线的车数，
 *                          路线按第一次出现的先后编号、跨窗口不变，相邻窗口比较看路线是否来回摆动
 *                        重新寻路换了路线的比例：rerouteChanges / reroutes（总是输出，累计值；窗口内的比例用相邻两行相减）；
 *                          rerouteKeeps 是新路线省得不够（换路阈值）、沿原路线走的次数
 *                        cars、carsStopped、searches 总是输出：在网机动车数（不含自行车）、其中车速低于 waitSpeed 的车数、累计寻路次数
 *                        stateHash 只在这里点名时输出：模拟完整状态的哈希（检查点存的全部内容，不含本脚本的统计），比较续跑与不中断是否逐位相同；
 *                          每输出一行都复制一遍全部状态，大场景配小的 --every 会明显变慢
 *     --no-checks        不检查不变量、路口里车身相交、停止线附近急刹（大场景省时间）
 *     --probe 文件.ts     探针：文件默认导出 (ctx) => 可 JSON 序列化的值，每个 场景 × 种子 × 出行率 调用一次、输出一行
                        {scene, seed, demand, signals, value}；与 --scene/--roads/--save、--seeds、--demand、--minutes、--signals、--bikes、--config 等配合，
                        不支持 --what、--fields、--every、--sum 和检查点。探针文件可放在仓库外，用 '@src/core/...' 引用被测代码的 src/
                        （给多份代码时各指向各自的 src/），也可以用相对路径 import；类型见 src/sim/measureProbe.ts 的 ProbeContext：
                        scene、seed、demand、signals、steps、args、network（RoadNetwork）、cache（GeometryCache）、graph（车道图）、
                        sim（Simulation，首次读取才创建；只读几何的探针不跑模拟，几秒出结果）、run(onStep)（推进到 --minutes，每步 0.1 s 调一次 onStep(sim, 步数)）、
 *                        game / api（游戏接口会话，首次读取才创建：api.call 查运行数据、api.apply 改路网，game.run(秒) 推进，game.fork() 复制一份各自改、各自跑；
 *                        用 game 时不要再混用 run、自己改 network）。探针函数可以是 async，同一脚本两次运行输出逐位相同
     --probe-args k=v,...  传给探针的 ctx.args（值是字符串）
                        示例：src/sim/probes/crossSection.ts（读路段横断面几何）、src/sim/probes/laneChanges.ts（统计每条车道上的变道次数）、
 *                        src/sim/probes/signalCompare.ts（对照试算：跑到稳态，复制一份，只在一份里改信号，各跑 10 分钟比路口延误）
     --checkpoint-save 文件@分钟   跑到这一分钟时把完整模拟状态存进文件（检查点，gzip 压缩），然后接着跑到 --minutes
 *     --checkpoint-load 文件        从检查点接着跑到 --minutes（要大于检查点的分钟）；同时给 --checkpoint-save 可以再存一个更晚的
 *                        用检查点时只能跑一次模拟（场景、种子、出行率各一个，--signals 不能是 both），只能给一份代码。
 *                        检查点记下存档哈希、决定模拟结果的参数和代码版本（git 提交）：存档或参数（场景、--roads、种子、出行率、
 *                        --signals、--pedestrians、--bikes、--config、--walk、--bike、--junction）对不上时拒绝；代码版本不同只警告。
 *                        --fields、--no-checks、--every 可以与存时不同：多点名的统计从检查点时刻开始累计。
 * 输出：每行一个 JSON 对象。给了两份以上代码时，同一序号的行挨着输出，各带 code 字段（目录名）。
 *   --what trace 的每行：scene、seed、demand、signals（与汇总行相同，用来区分多次模拟）、t（模拟秒）、id、
 *     type（机动车 / 自行车）、x、y（米，1 位小数）、speed（m/s，2 位小数）、所在边 edgeKind（车道 / 连接）、segment、
 *     direction、lane、s（沿边弧长，米，1 位小数）；连接边上另有 node、turn（left / straight / right / uturn，与 --what connections 相同）、
 *     inLane、outLane（边编号）；wait（kind、blocker（车辆编号和类型或 null）、crosswalk（节点、路段、端或 null））；
 *     route（剩余有向路段，[路段 id, 方向] 的数组）；remaining（剩余路程，米）。车不在路网上时只有标识、t、id 和 state: "absent"，
 *     同一辆车连续 absent 只输出第一行。位置取车道图路径上的点（pointAt），不含变道横向偏移。
 *   trace 行数随车辆出发、到达的时刻变化：给两份以上代码时按行序号配对会错位，trace 只用于一份代码。
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { runEach, srcPath } from './bundle-src.mjs';

const FLAGS = new Set(['sum', 'no-checks']);
const raw = {};
const roots = [];
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (!a.startsWith('--')) {
    // 不以 -- 开头的是代码目录；参数写错（-scene、--sum true）时在这里报出来，不要等到找不到 vite
    if (!existsSync(join(resolve(a), 'src/sim'))) {
      console.error(`"${a}" 不是通途代码目录（没有 src/sim），参数要以 -- 开头，开关参数（--sum、--no-checks）后面不带值`);
      process.exit(2);
    }
    roots.push(resolve(a));
  }
  else if (FLAGS.has(a.slice(2))) raw[a.slice(2)] = true;
  else if (i + 1 >= args.length || args[i + 1].startsWith('--')) {
    console.error(`${a} 缺少值`);
    process.exit(2);
  } else raw[a.slice(2)] = args[++i];
}
if (roots.length === 0) roots.push(process.cwd());
// 检查点：文件路径交给子进程前转成绝对路径；记下代码版本（git 提交，src/ 有未提交改动时加 +dirty）
if (raw['checkpoint-save'] !== undefined || raw['checkpoint-load'] !== undefined) {
  if (roots.length > 1) {
    console.error('用检查点时只能给一份代码');
    process.exit(2);
  }
  const git = (...a) => spawnSync('git', a, { cwd: roots[0], encoding: 'utf8' }).stdout?.trim() ?? '';
  raw['code-version'] = (git('rev-parse', '--short', 'HEAD') || '未知') + (git('status', '--porcelain', '--', 'src') ? '+dirty' : '');
  if (typeof raw['checkpoint-load'] === 'string') {
    raw['checkpoint-load'] = resolve(raw['checkpoint-load']);
    if (!existsSync(raw['checkpoint-load'])) {
      console.error(`--checkpoint-load 读不了文件：${raw['checkpoint-load']}`);
      process.exit(2);
    }
  }
  if (typeof raw['checkpoint-save'] === 'string') {
    const at = raw['checkpoint-save'].lastIndexOf('@');
    if (at > 0) {
      const file = resolve(raw['checkpoint-save'].slice(0, at));
      // 跑到存检查点的时刻才写文件，目录写错要在开跑前报出来，不要白跑几十分钟
      if (!existsSync(dirname(file))) {
        console.error(`--checkpoint-save 的目录不存在：${dirname(file)}`);
        process.exit(2);
      }
      raw['checkpoint-save'] = file + raw['checkpoint-save'].slice(at);
    }
  }
}
// 探针文件：路径转成绝对路径，由入口文件 import；探针里用 '@src/...' 引用被测代码的 src/（对每份代码指向各自的 src/）
let probeFile = null;
if (typeof raw.probe === 'string') {
  probeFile = resolve(raw.probe);
  if (!existsSync(probeFile)) {
    console.error(`--probe 读不了文件：${probeFile}`);
    process.exit(2);
  }
  raw.probe = probeFile;
}
// 存档内容约 80 KB，放进命令行参数会超过 Windows 的长度上限，所以只传绝对路径，由子进程读文件
if (typeof raw.save === 'string') {
  raw.save = resolve(raw.save);
  if (!existsSync(raw.save)) {
    console.error(`--save 读不了文件：${raw.save}`);
    process.exit(2);
  }
}

function entrySource(root) {
  if (probeFile !== null) return probeEntrySource(root);
  return `
import { readFileSync, writeFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { gunzipSync, gzipSync } from 'node:zlib';
import { measure, normalizeOptions } from ${srcPath(root, 'sim/measure')};
let opt;
try {
  const raw = JSON.parse(process.argv[2]);
  if (typeof raw.save === 'string') raw.save = readFileSync(raw.save, 'utf8');
  opt = normalizeOptions(raw);
} catch (e) {
  process.stderr.write(e.message + '\\n');
  process.exit(2);
}
// 检查点文件：v8 序列化（保留类型化数组、NaN、-0）再 gzip
const io = {
  save(file, data) {
    const bytes = gzipSync(serialize(data), { level: 1 });
    writeFileSync(file, bytes);
    process.stderr.write('检查点已存：' + file + '（第 ' + data.header.steps / 600 + ' 分钟，' + (bytes.length / 1048576).toFixed(1) + ' MB）\\n');
  },
  load: (file) => deserialize(gunzipSync(readFileSync(file))),
  warn: (message) => process.stderr.write('警告：' + message + '\\n'),
};
try {
  measure(opt, (row) => process.stdout.write(JSON.stringify(row) + '\\n'), io);
} catch (e) {
  // 参数、检查点对不上是中文说明，只打印说明；模拟里的意外错误打印堆栈
  process.stderr.write((/[\\u4e00-\\u9fff]/.test(e.message) ? e.message : e.stack) + '\\n');
  process.exit(2);
}
`;
}

/** --probe：入口文件加载探针，每个 场景 × 种子 × 出行率 调用一次，输出一行。 */
function probeEntrySource(root) {
  return `
import { readFileSync } from 'node:fs';
import { measureProbe } from ${srcPath(root, 'sim/measureProbe')};
import { normalizeOptions } from ${srcPath(root, 'sim/measure')};
import probe from ${JSON.stringify(probeFile.replaceAll('\\', '/'))};
let opt;
try {
  const raw = JSON.parse(process.argv[2]);
  if (typeof raw.save === 'string') raw.save = readFileSync(raw.save, 'utf8');
  opt = normalizeOptions(raw);
} catch (e) {
  process.stderr.write(e.message + '\\n');
  process.exit(2);
}
if (typeof probe !== 'function') {
  process.stderr.write('探针文件要默认导出一个函数：export default (ctx) => 可 JSON 序列化的值\\n');
  process.exit(2);
}
try {
  await measureProbe(opt, probe, opt.probeArgs, (row) => process.stdout.write(JSON.stringify(row) + '\\n'));
} catch (e) {
  process.stderr.write((/[\\u4e00-\\u9fff]/.test(e.message) ? e.message : e.stack) + '\\n');
  process.exit(2);
}
`;
}

let outputs;
try {
  outputs = await runEach(roots, entrySource, JSON.stringify(raw), 'measure', (root) => ({ '@src': join(root, 'src') }));
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
const lines = outputs.map((o) => o.split('\n').filter((l) => l !== ''));
if (roots.length === 1) {
  for (const l of lines[0]) console.log(l);
} else {
  const names = roots.map((r) => basename(r));
  const n = Math.max(...lines.map((x) => x.length));
  for (let i = 0; i < n; i++) {
    lines.forEach((x, k) => {
      if (x[i] !== undefined) console.log(JSON.stringify({ code: names[k], ...JSON.parse(x[i]) }));
    });
  }
}
