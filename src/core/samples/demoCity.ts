import type { Vec2 } from '../math/types';
import { RoadNetwork } from '../network/RoadNetwork';
import { planDualCarriageway, planParallelRoads } from '../network/parallelRoad';
import { straightBezier } from '../math/bezier';
import type { Changeset } from '../commands/Changeset';
import { crosswalksAt } from '../geometry/crosswalkFlow';
import { timedCrosswalks } from '../geometry/pedestrianSignal';
import { buildJunctionGeometry } from '../geometry/junction';
import { type SignalTemplateKind, signalTemplate } from '../geometry/junctionControl';
import { planSetApproachSign, planSetJunctionControl, planSetPedestrianLevel } from '../network/controlOperations';
import { defaultTaper, lengthRange } from '../network/approachRules';
import { type SegmentTrafficPatch, planApproachWidening, planSetSegmentTraffic, planSetTurnBan } from '../network/laneOperations';
import { planAddMidCrossing } from '../network/midCrossings';
import { findSnap, planAddRoad } from '../network/operations';
import { type RampKind } from '../network/rampTypes';
import { findRampSite } from '../network/rampSite';
import { planRamp } from '../network/rampPlan';
import type { RampStroke } from '../network/rampPath';
import { planAddUturnOpening } from '../network/uturnOpenings';
import type { MidCrossingControl, NodeId, PedestrianLevel, SegmentId, SignalPlan } from '../network/types';
import { MAP_HALF_SIZE } from '../mapBounds';
import { VEHICLE_BUS, VEHICLE_TRUCK } from '../vehicleTypes';
import { addCollector, addConnect } from '../testing/interchanges';

// 示例城市（布局理由见决策记录"双幅快速路与匝道"的"场景和示例城市"一节）：用修路、双幅修路、匝道操作
// 搭出的固定路网。开局、?scene=demo 和测试读由它生成的快照文件 demoCity.snapshot.json（scripts/gen-demo-snapshot.mjs）。纯函数：同样的调用得到逐字相同的路网。给出的坐标都是 8 m 的整数倍；
// 匝道操作按变速车道长度切开主线的节点（出口减速车道渐变段起点等）由规范长度决定，不在 8 m 网格上。
//
// 布局（x 向东、y 向北，单位米）。示例城市要把游戏支持的路口情况都摆出来（各类路口的坐标见决策记录"示例城市的路口情况"）：
// - 主干路网格，间距 400 m：南北向 x = ±600（外环）、x = ±200；东西向 y = ±600（外环）、y = ±200。外环和 x = ±200 是 40 m
//   中央护栏三块板，y = ±200 是 48 m 四块板。
// - 东侧外环（M5-P94）：x = 600 在 y = ±200 之间是 8 车道中央分隔主干路，(600, ±200) 是两条中央分隔带道路相交的路口，
//   进口 4 条车道，自动配时用四相位、设左转待转区。(600, 200) 四个进口都禁止掉头，中央分隔带止于端口、端部半圆；
//   往东的车改在 (504, 200) 的分隔带掉头开口掉头（开口离 (400, 200) 的掉头段要 ≥ 50 m，离 (600, 200) 再近路口放不下，
//   x = 504 是唯一能放的 8 m 网格点）。(600, −200) 同样的路口允许掉头，作对照。
// - 信号路口禁止左转（M5-P94）：(−400, −200) 东、西进口。放在 (400, −200) 时，种子 1～8、每分钟 250 次中有 2 个种子在
//   (0, −72) 开口出现防死锁兜底（掉头车等对向连续车流超过兜底时长），放在 (−400, −200) 为 0。
// - 次干路：x = 0、x = ±400、y = ±400，都是三块板。
// - 城外南北向次干路 x = ±768（y = ±200 主干路在这条路上收尾，y = ±400 次干路西端在 x = −768 收尾）；x = 1040（M5-P96，
//   y = ±400 之间，两端与东延的 y = ±400 次干路在 (1040, ±400) 转角相接）。
// - 双幅快速路（单幅 3 车道）沿 y = 0，东行一幅在南（y = −8）、西行一幅在北（y = 8），x = −800～1072 之间高程 8 m，
//   跨过下面全部南北向道路（含 x = ±768、1040）；以外下坡，西端在 x = −1520 落地后在地面通到地图西边界，东端在 x = 1976
//   落地后接高速公路。快速路不能与普通道路平交，所以不像 M2 那样在城外落地、与次干路形成平面路口。
// - 对外高速公路（M5-P178，决策记录"示例城市的路口情况"的"高速公路和苜蓿叶立交"一节）：
//   - 东侧双幅高速公路（单幅 3 车道，120 km/h）从 x = 1976 接快速路，通到地图东边界。西行一幅在衔接点上游自动切出
//     1000 m 的 100 km/h 过渡段（M5-P163）。
//   - 西侧南北向双幅高速公路 x = −2600，两端在地图南北边界，|y| ≤ 1200 高 9 m 跨过快速路，|y| 在 1200～2000 爬坡。
//   - 两者相交处是带集散车道的苜蓿叶（提案"立交小型化"的示例城市选型建议：快速路与高速公路相交放在城外 1 km 以外，
//     用收紧参数的苜蓿叶，不用涡轮、定向式），匝道和集散车道用修路笔的规划函数修出，参数见 cloverleaf 的注释。
// - 立交四组（M5-P33，提案"M5 第二部分道路建设与车辆模拟"项目负责人的取舍第 6 条 (b)；M5-P96 起 x = 768 不设立交，
//   改在 x = 1040 设半苜蓿）：
//   - 城外 x = −768 菱形：每幅在被交路上游 200 m 出口、下游 200 m 入口。东行出口（x = −968）是双车道出口
//     （2 车道匝道、两条减速车道，长 270 m），其余是单车道（直接式减速车道、平行式加速车道）。
//   - x = ±200 两组半菱形：x = −200 只设朝西的匝道（东行在 x = −400 出口、西行在 x = −400 入口），x = 200 只设朝东的
//     （西行在 x = 400 出口、东行在 x = 400 入口），匝道都在被交路外侧。两条主干路都能上下快速路；城里往东走的车从
//     x = 200 上，往西走的从 x = −200 上。x = 0 不设立交：它的匝道离半菱形的同向匝道只有 200 m。
//   菱形、半菱形的匝道落在被交路 y = ±56 处。匝道是一段二次曲线，形状控制点在主线上离分合流点 152 m：出口以约 1/17 的斜率
//   逐渐离开主线，鼻端离分流点约 97 m；落地时与被交路约成 49°；匝道约 208 m，坡度 ≤ 3.9%。
//   城外立交的入口到半菱形的出口 168 m（东侧是半菱形的入口到环形匝道出口 520 m），不足 1000 m，两段变速车道自动贯通成
//   辅助车道（交织段，有"交织段过短"警告）。双车道入口的加速车道要 760 m，放不下，所以入口都是单车道。
//   - 城外 x = 1040 半苜蓿（M5-P96）：匝道都在被交路东侧的两个象限（部分苜蓿叶形），西侧不设匝道。东南象限：东行在
//     x = 920 出口进环形匝道，过被交路上方后右转 180°，朝西在 (1040, −176) 接被交路；同一节点向东南修外侧匝道，绕过
//     环形匝道下方，在 x = 1664 汇入东行。东北象限关于快速路对称：西行在 x = 1664 出口落到 (1040, 176)，环形匝道从这里
//     出发在 x = 920 汇入西行。两条匝道接在同一个信号路口上。全部匝道半径不低于 40 km/h 的一般值 60 m。
//     不放在 x = 768：环形匝道转 180° 要约 2 倍半径的横向距离，端部路口要离快速路约 170 m，而 x = 768 上 y = ±200
//     主干路的丁字路口只给端部路口留到约 110 m；x = ±200 两侧到 x = 0、±400 只有约 160 m 空地。
// - 掉头开口：x = 0 次干路 y = −72 处一个（没有中央分隔带）；y = 200 主干路 (504, 200) 一个（中央分隔带上，见"东侧外环"）。
//   网格里其他 200 m 的路段两端都有路口掉头段，放不下开口。
// - 无信号路口（M5-P94）：(−504, −304) 是支路十字，没有让行标志，先到先走；(512, −400) 弯道支路减速让行，其余支路丁字停车让行。
//   减速让行放在弯道支路北端 (400, −288) 时，种子 1～8、每分钟 300 次有 1 个种子在 (400, 304) 出现防死锁兜底，放在南端为 0。
// - 右进右出支路（M5-P91）：y = 200 主干路（有中央分隔带）北侧 x = 80 往北接一条断头支路，断头 (80, 296) 是出入口。
//   路口不准左转进出、不准掉头，分隔带不断开（CJJ 193-2012 第 9.2.2 条第 2 款：主干路与支路相交，支路可右进右出）。
//   东行来的车在 (200, 200) 西进口的掉头段掉头再右转进去，没并到最左车道的在 (400, 200) 掉头；出来往东去的车右转后
//   在 (−200, 200) 东进口的掉头段掉头。位置的取舍：
//   - 支路尽量靠近 x = 0（再近路口放不下），去 (200, 200) 掉头段的进口道才有约 45 m，东行车穿过丁字路口后并到最左车道。
//   - (0, 200) 东进口禁止掉头：离支路只有约 30 m，从支路右转出来的车在最右车道，来不及并过去；允许掉头时寻路会选它。
//   - 只设一条：主干路南侧再对称设一条时，两个丁字路口把对方去掉头段的进口道切到约 30 m，走错车道翻倍。
// - 玩家设置（M5-P255，决策记录"示例城市的路口情况"的"玩家设置"一节）：进口道展宽（(200, −200) 东进口左转、(−200, −200) 西进口右转），
//   路段人行横道（x = 600 八车道主干路 (600, −96) 行人按钮信号、x = 0 次干路 (0, 296) 斑马线），限行（x = −504 支路禁大货车、
//   大客车），禁止变道（斑马线两侧各一段）、进口道实线 60 m（(−200, 400)—(0, 400)），定时手动配时（(0, −400)），
//   行人过街档位（(0, −200) 高、(−768, −200) 低）。
// - 出入口（断头）：地图边界上 8 个（快速路西端、东侧高速公路、南北向高速公路两端，双幅各两个），x = ±200 主干路、
//   x = 0 和 x = ±400 次干路伸出城外，x = ±768 次干路两端，右进右出支路 1 个，共 23 个。

/** 外环半宽、南北向出入口断头的终点。 */
const RING = 600;
const STUB = 760;
/** 城外南北向次干路，以及它的两端。 */
const OUTER = 768;
const OUTER_ROAD_Y = 480;
/** 半苜蓿立交所在的城外南北向次干路（M5-P96），两端与东延的 y = ±400 次干路转角相接。 */
const PARCLO = 1040;
/**
 * 快速路：西侧 x = −800 开始下坡（跨过 x = −768 次干路后，次干路半宽 16 m），x = −1520 落地（长 720 m，坡度约 1.1%：
 * 不超过 2% 时变速车道不按纵坡加长）；落地点不能更近，x = −1280 时落地处的凹形竖曲线落在 x = −968 双车道出口的
 * 减速车道里，只有 42 m，短于极限值 70 m。东侧跨过 x = 1040 后在 x = 1072 开始下坡，x = 1976 落地（长 904 m，坡度约 0.9%），
 * 落地处接高速公路。城外立交外侧的出口、入口和加速车道（250 m）都在下坡段上，东侧加速车道末端离落地处约 60 m。
 */
const EXPRESS_FLAT = 800;
const EXPRESS_END = 1520;
const EXPRESS_FLAT_EAST = 1072;
const EXPRESS_END_EAST = 1976;
const EXPRESS_Z = 8;
/**
 * 城外西侧的南北向高速公路（M5-P178）和它与快速路的苜蓿叶立交。高速公路在 |y| ≤ HW_FLAT 高 HW_Z，|y| 在 HW_FLAT～HW_SLOPE
 * 之间爬坡（800 m，约 1.1%），再往外在地面通到地图边界。苜蓿叶参数见 cloverleaf 的注释。
 */
const HW_X = -2600;
const HW_Z = 9;
const HW_FLAT = 1200;
const HW_SLOPE = 2000;
const CLOVER_LOOP = 100;
const CLOVER_LOOP_R = 60;
const CLOVER_OUTER = 264;
const CLOVER_CD = 520;
/** 苜蓿叶外侧匝道：50 km/h（同样例场景，CJJ 37 第 3.2.3 条一般匝道取 40～50 km/h），单笔选绕行候选。 */
const OUTER_RAMP = { speed: 50, shape: 'bypass' } as const;
/** 单幅中心线离快速路中心线的距离（单幅 16 m 宽，两幅护栏贴合）。 */
const CARRIAGEWAY = 8;
/**
 * 立交匝道：分合流点离被交路 200 m，地面端离快速路中心线 56 m，形状控制点在主线切线上离分合流点 152 m。
 * 控制点越远，匝道离开主线越缓（鼻端越远），但落地时与被交路越斜：控制点离被交路 48 m、地面端离匝道起点横向约 42 m，
 * 落地约成 49°。三角区只在匝道前半段里找鼻端，匝道要比鼻端距离的两倍长，所以出口再缓就要把分合流点放得更远。
 */
const RAMP_DX = 200;
const RAMP_DY = 56;
const RAMP_CONTROL = 152;
/**
 * x = −968 双车道出口（2 车道匝道 50 km/h）的形状控制点离分流点的距离。按 152 m 时最小半径约 80 m，低于 CJJ 152
 * 表 5.3.2-1 50 km/h 的极限值 90 m；收到 140 m 时匝道早一点转向，最小半径不低于一般值 95 m，落地交角变小。
 */
const RAMP_CONTROL_DOUBLE = 140;
/** 掉头开口的位置（x = 0 次干路上）。 */
const UTURN_OPENING_Y = -72;
/** 中央分隔带上的掉头开口：y = 200 主干路 (600, 200) 西侧。 */
const MEDIAN_OPENING_X = 504;
/** 右进右出支路：接在 y = 200 主干路北侧 x = 80 处，断头在 y = 296。 */
const RIRO_Y = 200;
const RIRO_X = 80;
const RIRO_END = 296;
/** 半菱形立交所在的南北向主干路 x = ±200。 */
const HALF_DIAMOND = 200;
/**
 * 半苜蓿（x = 1040 东侧）的环形匝道：分合流点 x = 920，第一笔从被交路上方跨过、转到朝南，圆弧圆心 (1072, ±112)、
 * 半径 64 m，接被交路的节点在 (1040, ±176)。第一笔是二次曲线，沿主线的控制边长、横向的控制边短，转弯集中在短边一端：
 * 圆心再靠近快速路，那里的半径就低于匝道 40 km/h 的一般值 60 m（分合流点在 x = 912 时，圆心 y = ±104 为 57 m、
 * ±96 为 49 m）。分合流点取 x = 920 而不是 912：种子 1～3、每分钟 300 次时 912 在 (0, −72) 开口有 1 次防死锁兜底。
 */
const LOOP_X = 920;
const LOOP_CX = 1072;
const LOOP_CY = 112;
const LOOP_R = 64;
/**
 * 半苜蓿的外侧匝道：从端部节点朝东南 45° 离开，按半径约 79 m 的圆弧（圆心 (1136, ±160)）绕过环形匝道下方，
 * 在 x = 1664 与主线相切。第一笔控制点离分合流点 264 m：再近，匝道在合流点附近离开主线太快，入口的鼻端离合流点
 * 不到 80 m（160 m 时约 54 m）。
 */
const OUTER_RAMP_X = 1664;
const OUTER_ARC_START = 1192;
const OUTER_ARC_END = 1080;
const OUTER_ARC_Y = 216;

const v = (x: number, y: number): Vec2 => ({ x, y });

interface RoadOpts {
  readonly cs: string;
  readonly z0?: number;
  readonly z1?: number;
  readonly control?: Vec2;
}

/** 端点 0.5 m 内有同层的节点或路段就接上去，否则是空地。 */
function target(net: RoadNetwork, p: Vec2, z: number) {
  return findSnap(net, p, 0.5, z)?.target ?? { kind: 'point' as const, position: p };
}

/** 规划并应用一条路。规划失败时抛错。 */
function road(net: RoadNetwork, a: Vec2, b: Vec2, opts: RoadOpts): void {
  const z0 = opts.z0 ?? 0;
  const z1 = opts.z1 ?? z0;
  const r = planAddRoad(net, {
    start: target(net, a, z0),
    end: target(net, b, z1),
    control: opts.control ?? null,
    crossSectionId: opts.cs,
    startElevation: z0,
    endElevation: z1,
  });
  if (!r.ok) throw new Error(`示例城市修路失败 (${a.x},${a.y})→(${b.x},${b.y})：${r.errors.join('；')}`);
  net.applyChangeset(r.changeset, 'forward');
}

/** 规划并应用一段双幅快速路（右幅沿 a → b）；from 是上一段的终点端头（成对续画）。返回终点端头。 */
function dualRoad(net: RoadNetwork, a: Vec2, b: Vec2, z0: number, z1: number, from?: readonly [NodeId, NodeId], cs = 'expressway-1way-3'): readonly [NodeId, NodeId] {
  const r = planDualCarriageway(net, {
    start: a,
    ...(from ? { from } : {}),
    end: b,
    crossSectionId: cs,
    startElevation: z0,
    endElevation: z1,
  });
  if (!r.ok) throw new Error(`示例城市修快速路失败 (${a.x},${a.y})→(${b.x},${b.y})：${r.errors.join('；')}`);
  net.applyChangeset(r.changeset, 'forward');
  // 终点是空地，endPair 总是新的一对端头
  return r.endPair;
}

/**
 * 从双幅快速路的一对端头 pair 续修双幅高速公路到 end（地面）。planDualCarriageway 续画时沿用原来那组路的横断面，
 * 换横断面要像修路工具那样给两幅各自指定横断面和起点节点。
 */
function highwayFrom(net: RoadNetwork, pair: readonly [NodeId, NodeId], end: Vec2): void {
  const a = net.getNode(pair[0])!.position;
  const b = net.getNode(pair[1])!.position;
  const r = planParallelRoads(net, {
    pieces: [straightBezier(v((a.x + b.x) / 2, (a.y + b.y) / 2), end)],
    roads: [
      { crossSectionId: 'highway-1way-3', offset: -CARRIAGEWAY, reversed: true, startNode: pair[1] },
      { crossSectionId: 'highway-1way-3', offset: CARRIAGEWAY, reversed: false, startNode: pair[0] },
    ],
    startElevation: 0,
    endElevation: 0,
  });
  if (!r.ok) throw new Error(`示例城市修高速公路失败：${r.errors.join('；')}`);
  if (r.warnings.length > 0) throw new Error(`示例城市修高速公路有警告：${r.warnings.join('；')}`);
  net.applyChangeset(r.changeset, 'forward');
}

/**
 * 在单幅上 at 处修出口（far 是匝道终点）或入口（far 是起点），匝道地面端接到 far 处的已有道路上。
 * shape 是一笔匝道的形状控制点，或按绘制顺序（从分合流点往远端）的几笔。
 */
function ramp(net: RoadNetwork, kind: RampKind, at: Vec2, far: Vec2, shape: Vec2 | readonly RampStroke[], double = false): void {
  const site = findRampSite(net, at, 1);
  if (!site) throw new Error(`示例城市修匝道失败：(${at.x},${at.y}) 处没有快速路`);
  const path = Array.isArray(shape) ? { strokes: shape as readonly RampStroke[] } : { control: shape as Vec2 };
  const r = planRamp(net, { kind, segmentId: site.segmentId, s: site.s, far: target(net, far, 0), farElevation: 0, ...path, ...(double ? { crossSectionId: 'ramp-2-12m', junctionLanes: 'double' as const } : { crossSectionId: 'ramp-1-8m' }) });
  if (!r.ok) throw new Error(`示例城市修匝道失败 (${at.x},${at.y})→(${far.x},${far.y})：${r.errors.join('；')}`);
  // 半径低于极限值、纵坡超限的匝道不符合规范，示例城市不能有；低于一般值、交角偏小、交织段过短是允许的提示
  const bad = r.warnings.filter((w) => w.includes('低于极限值') || w.startsWith('纵坡'));
  if (bad.length > 0) throw new Error(`示例城市匝道线形不符合规范 (${at.x},${at.y})→(${far.x},${far.y})：${bad.join('；')}`);
  net.applyChangeset(r.changeset, 'forward');
}

/** 在 net 上搭建示例城市（net 应为空路网）。 */
export function buildDemoCity(net: RoadNetwork): void {
  // 主干路：外环
  road(net, v(-RING, -RING), v(RING, -RING), { cs: 'arterial-3board-6-barrier' });
  // 东侧外环在 y = ±200 之间是 8 车道中央分隔主干路（见文件头"东侧外环"一条）
  road(net, v(RING, -RING), v(RING, -200), { cs: 'arterial-3board-6-barrier' });
  road(net, v(RING, -200), v(RING, 200), { cs: 'arterial-4board-8' });
  road(net, v(RING, 200), v(RING, RING), { cs: 'arterial-3board-6-barrier' });
  road(net, v(RING, RING), v(-RING, RING), { cs: 'arterial-3board-6-barrier' });
  road(net, v(-RING, RING), v(-RING, -RING), { cs: 'arterial-3board-6-barrier' });
  // 主干路：内部，两端伸出城外
  for (const y of [-200, 200]) road(net, v(-OUTER, y), v(OUTER, y), { cs: 'arterial-4board-6' });
  for (const x of [-200, 200]) road(net, v(x, -STUB), v(x, STUB), { cs: 'arterial-3board-6-barrier' });
  // 次干路
  road(net, v(0, -STUB), v(0, STUB), { cs: 'collector-3board-4' });
  for (const y of [-400, 400]) road(net, v(-OUTER, y), v(PARCLO, y), { cs: 'collector-3board-4' });
  for (const x of [-400, 400]) road(net, v(x, -STUB), v(x, STUB), { cs: 'collector-3board-4' });
  for (const x of [-OUTER, OUTER]) road(net, v(x, -OUTER_ROAD_Y), v(x, OUTER_ROAD_Y), { cs: 'collector-3board-4' });
  road(net, v(PARCLO, -400), v(PARCLO, 400), { cs: 'collector-3board-4' });

  // 双幅快速路：西端从地图边界起在地面，坡道爬上高架跨过所有南北向道路，东端落地后接高速公路通到地图边界
  const west = dualRoad(net, v(-MAP_HALF_SIZE, 0), v(-EXPRESS_END, 0), 0, 0);
  const up = dualRoad(net, v(-EXPRESS_END, 0), v(-EXPRESS_FLAT, 0), 0, EXPRESS_Z, west);
  const flat = dualRoad(net, v(-EXPRESS_FLAT, 0), v(EXPRESS_FLAT_EAST, 0), EXPRESS_Z, EXPRESS_Z, up);
  const down = dualRoad(net, v(EXPRESS_FLAT_EAST, 0), v(EXPRESS_END_EAST, 0), EXPRESS_Z, 0, flat);
  // 高速公路接快速路：西行一幅在衔接点上游自动切出 100 km/h 过渡段（M5-P163）
  highwayFrom(net, down, v(MAP_HALF_SIZE, 0));
  // 城外西侧南北向高速公路：两端在地图边界，中段高架跨过快速路
  let hw = dualRoad(net, v(HW_X, -MAP_HALF_SIZE), v(HW_X, -HW_SLOPE), 0, 0, undefined, 'highway-1way-3');
  hw = dualRoad(net, v(HW_X, -HW_SLOPE), v(HW_X, -HW_FLAT), 0, HW_Z, hw, 'highway-1way-3');
  hw = dualRoad(net, v(HW_X, -HW_FLAT), v(HW_X, HW_FLAT), HW_Z, HW_Z, hw, 'highway-1way-3');
  hw = dualRoad(net, v(HW_X, HW_FLAT), v(HW_X, HW_SLOPE), HW_Z, 0, hw, 'highway-1way-3');
  dualRoad(net, v(HW_X, HW_SLOPE), v(HW_X, MAP_HALF_SIZE), 0, 0, hw, 'highway-1way-3');
  cloverleaf(net);

  // 菱形立交（x = −768）：右侧通行，东行一幅在南侧，西行在北侧。入口到下一个出口不足 1000 m 时匝道操作自动贯通成辅助车道，
  // 与修的顺序无关（西行 x = −968 入口到苜蓿叶集散车道分流点 x = −1936 也贯通，在坡底接缝处分成三段）
  const e = -CARRIAGEWAY;
  const w = CARRIAGEWAY;
  const x = -OUTER;
  ramp(net, 'exit', v(x - RAMP_DX, e), v(x, -RAMP_DY), v(x - RAMP_DX + RAMP_CONTROL_DOUBLE, e), true);
  ramp(net, 'entry', v(x + RAMP_DX, e), v(x, -RAMP_DY), v(x + RAMP_DX - RAMP_CONTROL, e));
  ramp(net, 'exit', v(x + RAMP_DX, w), v(x, RAMP_DY), v(x + RAMP_DX - RAMP_CONTROL, w));
  ramp(net, 'entry', v(x - RAMP_DX, w), v(x, RAMP_DY), v(x - RAMP_DX + RAMP_CONTROL, w));
  // 半苜蓿立交：x = 1040 东侧两个象限
  parcloQuadrant(net, -1);
  parcloQuadrant(net, 1);
  // 半菱形立交：x = −200 只设朝西的匝道（东行出口、西行入口，都在被交路西侧），x = 200 只设朝东的
  const h = HALF_DIAMOND;
  ramp(net, 'exit', v(-h - RAMP_DX, e), v(-h, -RAMP_DY), v(-h - RAMP_DX + RAMP_CONTROL, e));
  ramp(net, 'entry', v(-h - RAMP_DX, w), v(-h, RAMP_DY), v(-h - RAMP_DX + RAMP_CONTROL, w));
  ramp(net, 'exit', v(h + RAMP_DX, w), v(h, RAMP_DY), v(h + RAMP_DX - RAMP_CONTROL, w));
  ramp(net, 'entry', v(h + RAMP_DX, e), v(h, -RAMP_DY), v(h + RAMP_DX - RAMP_CONTROL, e));

  // 支路：街区内的丁字路口；x = −504 一条穿过 y = −400 次干路到 y = −200 主干路，与 y = −304 支路形成支路十字
  road(net, v(-504, -RING), v(-504, -400), { cs: 'local-2' });
  road(net, v(-504, -400), v(-504, -200), { cs: 'local-2' });
  road(net, v(504, 400), v(504, RING), { cs: 'local-2' });
  road(net, v(-RING, -304), v(-400, -304), { cs: 'local-2' });
  road(net, v(200, 304), v(400, 304), { cs: 'local-2' });
  // 单行道：一对相反方向的单行支路
  road(net, v(-104, -400), v(-104, -200), { cs: 'local-oneway-2' });
  road(net, v(104, -200), v(104, -400), { cs: 'local-oneway-2' });
  // 弯道支路
  road(net, v(400, -288), v(512, -400), { cs: 'local-2', control: v(512, -288) });
  // 斜向支路：在 (-400, 400) 形成五岔路口，在外环上形成斜交的丁字路口
  road(net, v(-400, 400), v(-280, RING), { cs: 'local-2' });

  // 掉头开口：x = 0 次干路在 y = ±200 之间是 400 m 的一段（城内没有立交），在 y = −72 处设开口（快速路南侧边线在 y = −16）。
  // 网格里其他 200 m 的路段两端都有路口掉头段，离掉头段不到 50 m，放不下开口
  uturnOpening(net, v(0, -200), v(0, 200), v(0, UTURN_OPENING_Y));

  road(net, v(RIRO_X, RIRO_Y), v(RIRO_X, RIRO_END), { cs: 'local-2' });
  rightInRightOut(net, v(RIRO_X, RIRO_Y));
  banUturn(net, v(0, RIRO_Y), v(RIRO_X, RIRO_Y));

  // (600, 200) 四个进口都禁止掉头，中央分隔带止于端口、端部半圆；往东去 (600, 200) 的车改在西侧分隔带开口掉头
  for (const sid of net.getNode(nodeAt(net, v(RING, 200)))!.segments) turnBan(net, nodeAt(net, v(RING, 200)), sid, 'uturn');
  uturnOpening(net, v(400, 200), v(RING, 200), v(MEDIAN_OPENING_X, 200));
  // (−400, −200) 东、西进口禁止左转
  banLeft(net, v(-400, -200), v(-200, -200));
  banLeft(net, v(-400, -200), v(-504, -200));
  // 弯道支路在 (512, −400) 减速让行
  yieldSign(net, v(512, -400), v(400, -288));
  addPlayerSettings(net);
}

/** 玩家在 11-19 之后能设的路段、路口属性（见决策记录"示例城市的路口情况"的"玩家设置"一节）。展宽和限行要在路口配时之前设：车道变了配时才按新车道算。 */
function addPlayerSettings(net: RoadNetwork): void {
  // 进口道展宽
  widen(net, v(200, -200), v(400, -200), 'left');
  widen(net, v(-200, -200), v(-400, -200), 'right');
  // 路段人行横道：8 车道主干路用行人按钮信号，次干路用斑马线
  midCrossing(net, v(RING, -200), v(RING, 200), v(RING, -96), 'button');
  midCrossing(net, v(0, 200), v(0, 400), v(0, 296), 'zebra');
  // 限行：支路上禁止大货车、大客车
  const heavy = (1 << VEHICLE_TRUCK) | (1 << VEHICLE_BUS);
  traffic(net, v(-504, -RING), v(-504, -400), { bannedVehicleTypes: heavy });
  traffic(net, v(-504, -400), v(-504, -304), { bannedVehicleTypes: heavy });
  // 禁止变道、进口道实线长度
  traffic(net, v(0, 200), v(0, 296), { noLaneChange: true });
  traffic(net, v(0, 296), v(0, 400), { noLaneChange: true });
  traffic(net, v(-200, 400), v(0, 400), { approachSolidLength: 60 });
  // 配时：定时控制的手动方案
  setPlan(net, v(0, -400), 'twoPhase', (p) => ({ ...p, phases: p.phases.map((ph) => ({ ...ph, green: Math.max(ph.green, 30) })) }));
  // 行人过街档位
  pedestrians(net, v(0, -200), 'high');
  pedestrians(net, v(-OUTER, -200), 'low');
}

function segmentBetween(net: RoadNetwork, a: Vec2, b: Vec2): SegmentId {
  const near = (id: NodeId, p: Vec2) => Math.hypot(net.getNode(id)!.position.x - p.x, net.getNode(id)!.position.y - p.y) < 1e-6;
  const sid = net.segmentIds().find((id) => {
    const seg = net.getSegment(id)!;
    return (near(seg.start, a) && near(seg.end, b)) || (near(seg.start, b) && near(seg.end, a));
  });
  if (sid === undefined) throw new Error(`示例城市：(${a.x},${a.y})—(${b.x},${b.y}) 之间没有路段`);
  return sid;
}

function applyEdit(net: RoadNetwork, what: string, r: { readonly ok: true; readonly changeset: Changeset } | { readonly ok: false; readonly errors: string[] }): void {
  if (!r.ok) throw new Error(`示例城市${what}失败：${r.errors.join('；')}`);
  net.applyChangeset(r.changeset, 'forward');
}

/** at 处路口从 from 那条臂驶入的进口道加转弯专用车道，长度取规范范围的上限、渐变段取默认值。 */
function widen(net: RoadNetwork, at: Vec2, from: Vec2, turn: 'left' | 'right'): void {
  const arm = armTo(net, at, from);
  const seg = net.getSegment(arm.segmentId)!;
  const cs = net.getCrossSection(seg.crossSectionId)!;
  const length = lengthRange(cs.roadClass)[1];
  const taper = defaultTaper(cs.roadClass, seg.speedLimitKmh ?? cs.speedLimitKmh);
  applyEdit(net, `进口道展宽 (${at.x},${at.y})`, planApproachWidening(net, arm.segmentId, seg.end === arm.nodeId ? 'end' : 'start', { turn, length, taper }));
}

/** a、b 两个节点之间的路段上 at 处放路段人行横道（at 在 a、b 连线上）。 */
function midCrossing(net: RoadNetwork, a: Vec2, b: Vec2, at: Vec2, control: MidCrossingControl): void {
  const sid = segmentBetween(net, a, b);
  const start = net.getNode(net.getSegment(sid)!.start)!.position;
  applyEdit(net, `路段人行横道 (${at.x},${at.y})`, planAddMidCrossing(net, sid, Math.hypot(at.x - start.x, at.y - start.y), control));
}

function traffic(net: RoadNetwork, a: Vec2, b: Vec2, patch: SegmentTrafficPatch): void {
  applyEdit(net, `路段交通属性 (${a.x},${a.y})—(${b.x},${b.y})`, planSetSegmentTraffic(net, segmentBetween(net, a, b), patch));
}

/** at 处信号路口改成模板方案 kind 再由 edit 调整的定时（非感应）方案。 */
function setPlan(net: RoadNetwork, at: Vec2, kind: SignalTemplateKind, edit: (plan: SignalPlan) => SignalPlan): void {
  const nodeId = nodeAt(net, at);
  const j = buildJunctionGeometry(net, nodeId)!;
  const plan = signalTemplate(kind, j, { crosswalks: timedCrosswalks(crosswalksAt(net, nodeId)) });
  if (!plan) throw new Error(`示例城市：(${at.x},${at.y}) 生成不出${kind}方案`);
  applyEdit(net, `配时 (${at.x},${at.y})`, planSetJunctionControl(net, nodeId, { kind: 'signal', plan: edit(plan) }));
}

function pedestrians(net: RoadNetwork, at: Vec2, level: PedestrianLevel): void {
  applyEdit(net, `行人过街档位 (${at.x},${at.y})`, planSetPedestrianLevel(net, nodeAt(net, at), level));
}

/**
 * 高速公路与快速路的带集散车道苜蓿叶（JTG/T D21 第 6.5.5 条；CJJ 152 第 5.3.5 条第 6 款：相邻环形匝道之间设集散车道），
 * 中心 (HW_X, 0)。用修路笔的集散车道、连接匝道修出（同 src/core/testing/interchanges.ts 的 buildCloverleafCD），
 * 不手写曲线。四条主线各一条集散车道（分合流点离中心约 CLOVER_CD 加变速车道），环形匝道和外侧匝道都从集散车道分出、汇入。
 * 坐标按 s = 1 写（北行 → 西行、东行 → 北行两条环形匝道，西行 → 北行、北行 → 东行两条外侧匝道），s = −1 关于中心对称。
 * - 环形匝道 40 km/h，锁定半径 60 m（一般值）；外侧匝道 50 km/h，单笔选绕行候选（M5-P187），贴着环形匝道绕过去。
 * - 外侧 264 m、集散车道 520 m，都是没有警告的最小值（8 m 的整数倍）。外侧 256 m 求不出绕行线形；集散车道 496 m 时
 *   外侧匝道的入口渐变段跨过集散车道上逐级限速段的接缝。
 */
function cloverleaf(net: RoadNetwork): void {
  const lx = CLOVER_LOOP;
  const o = CLOVER_OUTER;
  const cd = CLOVER_CD;
  for (const s of [1, -1] as const) {
    const q = (dx: number, dy: number) => v(HW_X + s * dx, s * dy + 0);
    checked(addCollector(net, '集散车道', q(17, -cd), q(17, cd)));
    checked(addCollector(net, '集散车道', q(cd, 17), q(-cd, 17)));
  }
  for (const s of [1, -1] as const) {
    const q = (dx: number, dy: number) => v(HW_X + s * dx, s * dy + 0);
    checked(addConnect(net, '环形匝道', q(27, lx), q(lx, 27), { radius: CLOVER_LOOP_R }));
    checked(addConnect(net, '外侧匝道', q(o, 27), q(27, o), OUTER_RAMP));
    checked(addConnect(net, '环形匝道', q(lx, -27), q(27, -lx), { radius: CLOVER_LOOP_R }));
    checked(addConnect(net, '外侧匝道', q(27, -o), q(o, -27), OUTER_RAMP));
  }
}

/** 苜蓿叶的匝道、集散车道不应有任何警告。 */
function checked(r: { readonly warnings: readonly string[] }): void {
  if (r.warnings.length > 0) throw new Error(`示例城市有警告：${r.warnings.join('；')}`);
}

/**
 * 半苜蓿的一个象限（坐标按东南象限写，东北象限关于快速路对称）。side = −1 是东南象限：东行出口环形匝道、入口外侧匝道；
 * 1 是东北象限：西行入口环形匝道、出口外侧匝道。两条匝道接在被交路的同一个节点上。
 */
function parcloQuadrant(net: RoadNetwork, side: 1 | -1): void {
  const lane = side * CARRIAGEWAY;
  const at = (x: number, y: number) => v(x, side * y);
  const terminal = at(PARCLO, LOOP_CY + LOOP_R);
  // 环形匝道：第一笔从分合流点过被交路上方转到朝南，圆弧再转 90° 到朝西，最后一段直线接被交路
  const loopEast = LOOP_CX + LOOP_R;
  ramp(net, side < 0 ? 'exit' : 'entry', v(LOOP_X, lane), terminal, [
    { type: 'curve', control: v(loopEast, lane), end: { position: at(loopEast, LOOP_CY), elevation: 3.6 } },
    { type: 'arc', end: { position: at(LOOP_CX, LOOP_CY + LOOP_R), elevation: 0.9 } },
    { type: 'curve' },
  ]);
  // 外侧匝道：第一笔从分合流点转到朝西南 45°，圆弧在环形匝道下方转 90° 到朝西北，最后一段直线接端部节点
  // （与被交路成 45°：朝西的一侧已被环形匝道占用）
  const arcY = OUTER_ARC_Y;
  const control = v(OUTER_ARC_START + (arcY - CARRIAGEWAY), lane);
  ramp(net, side < 0 ? 'entry' : 'exit', v(OUTER_RAMP_X, lane), terminal, [
    { type: 'curve', control, end: { position: at(OUTER_ARC_START, arcY), elevation: 1 } },
    { type: 'arc', end: { position: at(OUTER_ARC_END, arcY), elevation: 0.3 } },
    { type: 'curve' },
  ]);
}

/** at 处路口通往 from 处节点的那条臂。 */
function armTo(net: RoadNetwork, at: Vec2, from: Vec2): { nodeId: NodeId; segmentId: SegmentId } {
  const nodeId = nodeAt(net, at);
  const segmentId = net.getNode(nodeId)!.segments.find((id) => {
    const seg = net.getSegment(id)!;
    const p = net.getNode(seg.start === nodeId ? seg.end : seg.start)!.position;
    return Math.hypot(p.x - from.x, p.y - from.y) < 0.5;
  });
  if (segmentId === undefined) throw new Error(`示例城市：(${at.x},${at.y}) 没有通往 (${from.x},${from.y}) 的臂`);
  return { nodeId, segmentId };
}

/** 禁止 at 处路口从 from 那条臂驶入的车掉头。 */
function banUturn(net: RoadNetwork, at: Vec2, from: Vec2): void {
  const arm = armTo(net, at, from);
  turnBan(net, arm.nodeId, arm.segmentId, 'uturn');
}

/** 禁止 at 处路口从 from 那条臂驶入的车左转。 */
function banLeft(net: RoadNetwork, at: Vec2, from: Vec2): void {
  const arm = armTo(net, at, from);
  turnBan(net, arm.nodeId, arm.segmentId, 'left');
}

/** at 处无信号路口从 from 那条臂驶入的进口设减速让行。 */
function yieldSign(net: RoadNetwork, at: Vec2, from: Vec2): void {
  const arm = armTo(net, at, from);
  const r = planSetApproachSign(net, arm.nodeId, arm.segmentId, 'yield');
  if (!r.ok) throw new Error(`示例城市设让行标志失败：${r.errors.join('；')}`);
  net.applyChangeset(r.changeset, 'forward');
}

function nodeAt(net: RoadNetwork, at: Vec2): NodeId {
  const snap = findSnap(net, at, 0.5);
  if (snap?.target.kind !== 'node') throw new Error(`示例城市：(${at.x},${at.y}) 处没有节点`);
  return snap.target.nodeId;
}

function turnBan(net: RoadNetwork, nodeId: NodeId, approach: SegmentId, turn: 'left' | 'uturn'): void {
  const r = planSetTurnBan(net, nodeId, approach, turn, true);
  if (!r.ok) throw new Error(`示例城市禁止转向失败（节点 ${nodeId}）：${r.errors.join('；')}`);
  net.applyChangeset(r.changeset, 'forward');
}

/** 把 at 处的丁字路口设成右进右出：每个进口道都禁止左转和掉头，只剩右转和主路直行。 */
function rightInRightOut(net: RoadNetwork, at: Vec2): void {
  const nodeId = nodeAt(net, at);
  for (const sid of net.getNode(nodeId)!.segments) {
    turnBan(net, nodeId, sid, 'left');
    turnBan(net, nodeId, sid, 'uturn');
  }
}

/** 在 a、b 两个节点之间的路段上 at 处设掉头开口（at 在 a、b 连线上）。 */
function uturnOpening(net: RoadNetwork, a: Vec2, b: Vec2, at: Vec2): void {
  const near = (id: NodeId, p: Vec2) => Math.hypot(net.getNode(id)!.position.x - p.x, net.getNode(id)!.position.y - p.y) < 1e-6;
  const sid = net.segmentIds().find((id) => {
    const seg = net.getSegment(id)!;
    return (near(seg.start, a) && near(seg.end, b)) || (near(seg.start, b) && near(seg.end, a));
  });
  if (sid === undefined) throw new Error(`示例城市设掉头开口失败：(${a.x},${a.y})—(${b.x},${b.y}) 之间没有路段`);
  const start = net.getNode(net.getSegment(sid)!.start)!.position;
  const r = planAddUturnOpening(net, sid, Math.hypot(at.x - start.x, at.y - start.y));
  if (!r.ok) throw new Error(`示例城市设掉头开口失败：${r.errors.join('；')}`);
  net.applyChangeset(r.changeset, 'forward');
}

export function demoCity(): RoadNetwork {
  const net = new RoadNetwork();
  buildDemoCity(net);
  return net;
}
