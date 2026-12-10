import { mainCrossSite, planMainAtGrade, planMainCross } from '../network/mainCross';
import { mainSplitSite } from '../network/mainCrossSite';
import type { Vec2 } from '../math/types';
import { type TerrainJSON, groundFromTerrain } from '../terrain/terrain';
import { RoadNetwork } from '../network/RoadNetwork';
import type { CrossSection, NodeId } from '../network/types';
import type { TransitionAlign } from '../geometry/transition';
import { type AddRoadRequest, type PlanResult, type SnapTarget, findSnap, planAddRoad } from '../network/operations';
import { planAddRoundabout } from '../network/roundabout';
import { type DualCarriagewayResult, layoutParallel, planDualCarriageway, planParallelRoads } from '../network/parallelRoad';
import { planMainSideRoad } from './combined';
import { planMakeMainSide } from '../network/mainSideEdit';
import { type JunctionLanes, type RampKind, type RampPlanResult, type RampSide } from '../network/rampTypes';
import { findRampSite, rampDrawStart } from '../network/rampSite';
import { planRamp } from '../network/rampPlan';
import { planRampFork, rampForkSiteAt } from '../network/rampFork';
import { arcEnd, rampPathEnd } from '../network/rampPath';
import { bezierPoint, straightBezier, tAtLength } from '../math/bezier';
import { addScaled, rightNormal, signedAngle } from '../math/vec';
import { addDemoCityFromFile } from '../samples/demoCitySnapshot';
import type { Changeset } from '../commands/Changeset';
import { planApproachWidening, planSetTurnBan } from '../network/laneOperations';
import { planAddMidCrossing } from '../network/midCrossings';
import { planAddUturnOpening } from '../network/uturnOpenings';
import { type SideOpeningKind, type SideOpeningLane, planAddSideOpening, sideOpeningChoices, sideOpeningMedianOffset } from '../network/sideOpenings';
import { buildCloverleafCD, buildDirectionalY, buildParcloA, buildSpui, buildTurbine } from './interchanges';

// 测试场景构建工具（只给测试和压力场景用）。

export interface RoadOpts {
  readonly cs?: string;
  readonly control?: Vec2;
  readonly z0?: number;
  readonly z1?: number;
  /** false：从断头续画时不自动合成一段（故意造接缝的测试用）。 */
  readonly mergeSeams?: boolean;
  /** 从宽度不同的路端续画时按哪种方式对齐（AddRoadRequest.startAlign）。 */
  readonly align?: TransitionAlign;
  /** 纵断面方式（AddRoadRequest.profile）。 */
  readonly profile?: 'terrain';
}

/** 坐标附近 0.5 m 内有节点 / 路段就吸附上去，否则是空地。 */
export function targetAt(net: RoadNetwork, p: Vec2, z = 0): SnapTarget {
  const snap = findSnap(net, p, 0.5, z);
  return snap ? snap.target : { kind: 'point', position: p };
}

export function roadRequest(net: RoadNetwork, a: Vec2, b: Vec2, opts: RoadOpts = {}): AddRoadRequest {
  const z0 = opts.z0 ?? 0;
  const z1 = opts.z1 ?? z0;
  return {
    start: targetAt(net, a, z0),
    end: targetAt(net, b, z1),
    control: opts.control ?? null,
    crossSectionId: opts.cs ?? 'collector-4',
    startElevation: z0,
    endElevation: z1,
    ...(opts.mergeSeams === false ? { mergeSeams: false } : {}),
    ...(opts.profile ? { profile: opts.profile } : {}),
    ...(opts.align ? { startAlign: opts.align } : {}),
  };
}

export function planRoad(net: RoadNetwork, a: Vec2, b: Vec2, opts: RoadOpts = {}): PlanResult {
  return planAddRoad(net, roadRequest(net, a, b, opts));
}

/** 规划并应用；规划失败时抛错（带中文错误信息）。 */
export function addRoad(net: RoadNetwork, a: Vec2, b: Vec2, opts: RoadOpts = {}): PlanResult & { ok: true } {
  const r = planRoad(net, a, b, opts);
  if (!r.ok) throw new Error(`修路失败 (${a.x},${a.y})→(${b.x},${b.y})：${r.errors.join('；')}`);
  net.applyChangeset(r.changeset, 'forward');
  return r;
}

export const v = (x: number, y: number): Vec2 => ({ x, y });

export interface DualOpts {
  readonly cs?: string;
  readonly control?: Vec2;
  readonly z0?: number;
  readonly z1?: number;
  /** 从已有双幅路的一对端头续画（上一次 addDualRoad 返回的 endPair）。 */
  readonly from?: readonly [NodeId, NodeId];
}

/** 规划并应用一条双幅快速路（右幅沿 a → b）；规划失败时抛错。 */
export function addDualRoad(
  net: RoadNetwork,
  a: Vec2,
  b: Vec2,
  opts: DualOpts = {},
): DualCarriagewayResult & { ok: true } {
  const z0 = opts.z0 ?? 0;
  const r = planDualCarriageway(net, {
    start: a,
    ...(opts.from ? { from: opts.from } : {}),
    end: b,
    control: opts.control ?? null,
    crossSectionId: opts.cs ?? 'expressway-1way-3',
    startElevation: z0,
    endElevation: opts.z1 ?? z0,
  });
  if (!r.ok) throw new Error(`修双幅路失败 (${a.x},${a.y})→(${b.x},${b.y})：${r.errors.join('；')}`);
  net.applyChangeset(r.changeset, 'forward');
  return r;
}

export interface RampOpts {
  readonly cs?: string;
  /** 远端是空地时的高程。 */
  readonly farZ?: number;
  readonly control?: Vec2;
  readonly junctionLanes?: JunctionLanes;
  readonly side?: RampSide;
}

/**
 * 在单幅快速路上 at 处（2 m 内）修出口（far 是匝道终点）或入口（far 是匝道起点），用匝道操作，直接应用；失败时抛错。
 * 远端 0.5 m 内有同层的节点或路段就接上去。
 */
export function addRampAt(net: RoadNetwork, kind: RampKind, at: Vec2, far: Vec2, opts: RampOpts = {}): RampPlanResult & { ok: true } {
  const site = findRampSite(net, at, 2);
  if (!site) throw new Error(`(${at.x},${at.y}) 处没有单幅快速路`);
  const farZ = opts.farZ ?? 0;
  const r = planRamp(net, {
    kind,
    segmentId: site.segmentId,
    s: site.s,
    far: targetAt(net, far, farZ),
    farElevation: farZ,
    control: opts.control ?? null,
    crossSectionId: opts.cs ?? 'ramp-1',
    junctionLanes: opts.junctionLanes,
    ...(opts.side ? { side: opts.side } : {}),
  });
  if (!r.ok) throw new Error(`修${kind === 'exit' ? '出口' : '入口'}失败 (${at.x},${at.y})：${r.errors.join('；')}`);
  net.applyChangeset(r.changeset, 'forward');
  return r;
}

const polar = (r: number, deg: number): Vec2 => ({
  x: r * Math.cos((deg * Math.PI) / 180),
  y: r * Math.sin((deg * Math.PI) / 180),
});

export type ScenarioName =
  | 'continuation'
  | 'cross'
  | 'tee'
  | 'wye'
  | 'skew'
  | 'fiveWay'
  | 'curved'
  | 'mixedClass'
  | 'transition'
  | 'laneDropAfterJunction'
  | 'overpass'
  | 'ramp'
  | 'threeBoard'
  | 'oneway'
  | 'corridor'
  | 'rampPair'
  | 'leftRamp'
  | 'weave'
  | 'laneBalance'
  | 'dualExpressway'
  | 'rampLoop'
  | 'rampBranch'
  | 'rampDouble'
  | 'rampFork'
  | 'doubleDeck'
  | 'underpass'
  | 'uturnOpening'
  | 'midCrossing'
  | 'approachWidening'
  | 'cloverleafCD'
  | 'turbine'
  | 'directionalY'
  | 'spui'
  | 'parcloA'
  | 'combinedCross'
  | 'mainSideRoad'
  | 'sideJoin'
  | 'sideJoinCross'
  | 'sideRoadOpening'
  | 'sideRoadLanes'
  | 'sideRoadMedian45'
  | 'sideRoadMedian20'
  | 'expresswayAtGrade'
  | 'mainSideUnderpass'
  | 'mainSideConvert'
  | 'interchangeSites'
  | 'roundabout'
  | 'roundabout1'
  | 'underpassSite'
  | 'demo'
  | 'hills'
  | 'river';

/** 测试场景。 */
export const SCENARIOS: Record<ScenarioName, (net: RoadNetwork) => void> = {
  // 直线延续：两条相同横断面的路段首尾相接（带 5° 折角，检查斜接）
  continuation: (net) => {
    addRoad(net, v(0, 0), v(100, 0));
    const d = polar(100, 5);
    addRoad(net, v(100, 0), v(100 + d.x, d.y));
  },
  // 十字路口：次干路 × 次干路，垂直相交（第二条路穿过第一条）
  cross: (net) => {
    addRoad(net, v(-100, 0), v(100, 0));
    addRoad(net, v(0, -100), v(0, 100));
  },
  // 环岛：两条次干路十字相交处建 2 车道环岛（中心岛半径 20 m），4 条臂进口让行
  roundabout: (net) => {
    addRoad(net, v(-150, 0), v(150, 0), { cs: 'local-2' });
    addRoad(net, v(0, -150), v(0, 150), { cs: 'local-2' });
    const r = planAddRoundabout(net, { center: v(0, 0), islandRadius: 20, lanes: 2 });
    if (!r.ok) throw new Error(`环岛场景失败：${r.errors.join('；')}`);
    net.applyChangeset(r.changeset, 'forward');
  },
  // 环岛，1 车道环道（测量环岛通行量用，参数同 roundabout）
  roundabout1: (net) => {
    addRoad(net, v(-150, 0), v(150, 0), { cs: 'local-2' });
    addRoad(net, v(0, -150), v(0, 150), { cs: 'local-2' });
    const r = planAddRoundabout(net, { center: v(0, 0), islandRadius: 20, lanes: 1 });
    if (!r.ok) throw new Error(`环岛场景失败：${r.errors.join('；')}`);
    net.applyChangeset(r.changeset, 'forward');
  },
  // T 形：支路接入主干路中间
  tee: (net) => {
    addRoad(net, v(-150, 0), v(150, 0), { cs: 'arterial-3board-6' });
    addRoad(net, v(0, 0), v(0, 120), { cs: 'local-2' });
  },
  // Y 形：两条路段夹角 30°
  wye: (net) => {
    addRoad(net, v(-150, 0), v(0, 0));
    // 不自动合成一段：合成后再被第三条路切开，拓扑相同，但路段 id 和末位舍入会变（场景保持逐位不变）
    addRoad(net, v(0, 0), v(150, 0), { mergeSeams: false });
    addRoad(net, v(0, 0), polar(150, 30));
  },
  // 斜交：60° 相交
  skew: (net) => {
    addRoad(net, v(-150, 0), v(150, 0));
    addRoad(net, polar(150, 240), polar(150, 60));
  },
  // 五路路口
  fiveWay: (net) => {
    addRoad(net, v(0, 0), polar(120, 0));
    for (const a of [72, 144, 216, 288]) addRoad(net, v(0, 0), polar(120, a));
  },
  // 弯道路口：关联路段都是曲线
  curved: (net) => {
    addRoad(net, v(-120, 0), v(120, 0), { control: v(0, 60) });
    addRoad(net, v(0, 30), v(40, 130), { control: v(0, 90), cs: 'local-2' });
    addRoad(net, v(0, 30), v(-30, -70), { control: v(0, -20), cs: 'local-2' });
  },
  // 不同等级：主干路（6 车道 · 中央分隔）× 支路
  mixedClass: (net) => {
    addRoad(net, v(-150, 0), v(150, 0), { cs: 'arterial-3board-6' });
    addRoad(net, v(0, -120), v(0, 120), { cs: 'local-2' });
  },
  // 断面过渡：主干路直线接次干路
  transition: (net) => {
    addRoad(net, v(-150, 0), v(0, 0), { cs: 'arterial-3board-6' });
    addRoad(net, v(0, 0), v(150, 0), { cs: 'collector-4' });
  },
  // 路口下游车道变少：主干路（每向 3 车道）× 次干路的十字路口，东出口 200 m 后中心对齐接次干路
  // （每向 2 车道），东行最右一条车道收掉。直行车和从南、北转进来的车都会用到收掉的车道
  laneDropAfterJunction: buildLaneDropAfterJunction,
  // 立体交叉：高架快速路跨过地面道路，不生成节点
  overpass: (net) => {
    addRoad(net, v(-150, 0), v(150, 0));
    addRoad(net, v(0, -300), v(0, 300), { cs: 'expressway-6', z0: 8, z1: 8 });
  },
  // 坡道：地面路口接上高架
  ramp: (net) => {
    addRoad(net, v(-100, 0), v(100, 0));
    addRoad(net, v(0, 0), v(0, 150), { z0: 0, z1: 7 });
    addRoad(net, v(0, 150), v(0, 400), { z0: 7, z1: 7 });
  },
  // 三块板十字（含非机动车道）
  threeBoard: (net) => {
    addRoad(net, v(-200, 0), v(200, 0), { cs: 'arterial-3board-6' });
    addRoad(net, v(0, -200), v(0, 200), { cs: 'arterial-3board-6' });
  },
  // 单行道 T 形接入次干路
  oneway: (net) => {
    addRoad(net, v(-150, 0), v(150, 0));
    addRoad(net, v(0, 0), v(0, 150), { cs: 'local-oneway-2' });
  },
  // 绿波走廊：4 车道主干路东西向穿过 5 个与次干路相交的十字路口
  corridor: buildCorridor,
  // 一进一出：单幅快速路（3 车道，向东）上先出口、后入口，匝道远端是出入口
  rampPair: (net) => {
    addRoad(net, v(-600, 0), v(800, 0), { cs: 'expressway-1way-3' });
    addRampAt(net, 'exit', v(-200, 0), v(-40, -160));
    addRampAt(net, 'entry', v(240, 0), v(80, -160));
  },
  // 左侧出入口：单幅快速路（3 车道，向东）的左侧（中央分隔带一侧）先出口、后入口
  leftRamp: (net) => {
    addRoad(net, v(-600, 0), v(800, 0), { cs: 'expressway-1way-3' });
    addRampAt(net, 'exit', v(-200, 0), v(-40, 160), { side: 'left' });
    addRampAt(net, 'entry', v(240, 0), v(80, 160), { side: 'left' });
  },
  // 交织：入口的加速车道与下游出口的减速车道重叠，自动贯通成辅助车道
  weave: (net) => {
    addRoad(net, v(-600, 0), v(800, 0), { cs: 'expressway-1way-3' });
    addRampAt(net, 'entry', v(-200, 0), v(-360, -160));
    addRampAt(net, 'exit', v(120, 0), v(280, -160));
  },
  // 主线车道数增减（M5-P28）：单幅快速路向东，x = 0 处 3 → 4 车道、入口的加速车道延伸成新增车道；x = 1200 处 4 → 3 车道、
  // 收掉的车道延续到下游的出口。两处都按左红线对齐，后修的较宽一条把节点挪到 y = −2（自己的中心线上）
  laneBalance: (net) => {
    addRoad(net, v(-1600, 0), v(0, 0), { cs: 'expressway-1way-3' });
    addRoad(net, v(0, 0), v(1200, -2), { cs: 'expressway-1way-4-20m', align: 'left' });
    addRoad(net, v(1200, -2), v(2400, 0), { cs: 'expressway-1way-3', align: 'left' });
    addRampAt(net, 'entry', v(-400, 0), v(-650, -160));
    addRampAt(net, 'exit', v(1600, 0), v(1850, -160));
  },
  // 双幅快速路：地面起步爬上高架、跨过一条主干路、弯道后落地；跨线处两幅各一组出口和入口，匝道落在主干路上
  dualExpressway: buildDualExpressway,
  // 环形匝道（M5-P66）：东行高架单幅快速路跨过北行地面单幅快速路，东行左转北行走东南象限的环形匝道（出口约 270°），
  // 出口终点就是北行入口的起点，入口在那里与出口相切
  rampLoop: buildRampLoop,
  // 匝道之间的分合流（M5-P30）：一条出口匝道分成两条、两条匝道汇成一条再进主线、一条出口匝道上先汇入再分出（交织）
  rampBranch: buildRampBranch,
  // 双车道变速车道（M5-P22）：单幅快速路向东，x = 900 处 2 车道出口（两条减速车道 270 m），x = 2400 处 2 车道入口
  // （两条加速车道 760 m，外侧一条先并入内侧）
  rampDouble: (net) => {
    addRoad(net, v(0, 0), v(3600, 0), { cs: 'expressway-1way-3' });
    addRampAt(net, 'exit', v(900, 0), v(1150, -160), { cs: 'ramp-2-12m', junctionLanes: 'double' });
    addRampAt(net, 'entry', v(2400, 0), v(2150, -160), { cs: 'ramp-2-12m', junctionLanes: 'double' });
  },
  // 匝道分岔节点（M5-P133）：单幅快速路向东，x = −1200 处双车道出口，匝道终点断头分成两条单车道匝道；
  // x = 2800 处双车道入口，起点断头由两条单车道匝道汇成
  rampFork: buildRampFork,
  // 双层道路：高架沿主干路（中央绿化带）正上方走，墩在分隔带里；另一条沿次干路（没有分隔带）正上方走，是门式墩
  doubleDeck: (net) => {
    for (const [y, ground] of [
      [0, 'arterial-4board-6'],
      [400, 'collector-4'],
    ] as const) {
      addRoad(net, v(-400, y), v(400, y), { cs: ground });
      addRoad(net, v(-720, y), v(-480, y), { cs: 'collector-4', z0: 0, z1: 8 });
      addRoad(net, v(-480, y), v(480, y), { cs: 'collector-4', z0: 8 });
      addRoad(net, v(480, y), v(720, y), { cs: 'collector-4', z0: 8, z1: 0 });
    }
  },
  // 下穿隧道（M5.7-T1）：两条次干路在原点十字相交（信号路口）；一条次干路沿对角线从 (−300, −300) 的地面按约 2.5% 降到 −7 m、
  // 平着从路口下面穿过、再升回 (300, 300) 的地面，修路工具的三笔。两头各一段敞开段，路口下面是暗埋段（共约 470 m，不到 500 m）
  underpass: (net) => {
    addRoad(net, v(-250, 0), v(250, 0));
    addRoad(net, v(0, -250), v(0, 250));
    addRoad(net, v(-300, -300), v(-100, -100), { z0: 0, z1: -7 });
    addRoad(net, v(-100, -100), v(100, 100), { z0: -7 });
    addRoad(net, v(100, 100), v(300, 300), { z0: -7, z1: 0 });
  },
  // 掉头开口（M5-P31）：东西向 4 车道中央分隔主干路，x = −100 处南侧支路的 T 形路口禁止左转，x = 100 处一个开口；
  // 从支路去西端的车右转后在开口掉头
  uturnOpening: buildUturnOpening,
  // 路段人行横道（M5-P216）：东西向 800 m 的主干路（三块板，两侧人行道），x = −100 一条斑马线，x = 100 一条行人按钮信号
  midCrossing: buildMidCrossing,
  // 进口道展宽（M5-P119）：东西向主干路（中央绿化带）× 南北向次干路（无分隔带）十字路口。
  // 东进口加左转（压缩中央分隔带），北进口加左转（中线偏移，对向出口道 2 条减为 1 条），西进口加右转（压缩中央分隔带）
  approachWidening: buildApproachWidening,
  // 立交样例（M5-P136）：用修路笔的连接匝道、集散车道修出，见 interchanges.ts
  cloverleafCD: (net) => void buildCloverleafCD(net),
  turbine: (net) => void buildTurbine(net),
  directionalY: (net) => void buildDirectionalY(net),
  // 单点菱形（M5-P189）：高架快速路与地面主干路相交，四条匝道各接单行路，合幅后汇到一个三相位信号路口，见 interchanges.ts
  spui: (net) => void buildSpui(net),
  // 部分苜蓿叶 A 型（M5-P189）：出口斜匝道、入口环形匝道，被交路上两个丁字信号路口，见 interchanges.ts
  parcloA: (net) => void buildParcloA(net),
  // 主辅路平交（M5-P159）：东西向一组（次干路加两侧单行辅路，红线间距 3 m）与南北向同样一组十字相交，交点两侧自动合幅、只有一个路口；
  // x = 450 处一条次干路横穿东西向那一组
  combinedCross: buildCombinedCross,
  // 主辅路一条路（#176）：东西向主干路加两侧单向辅路，平行开关一笔修成一条组合路段（主路 arterial-main-6，红线间距 0，分隔带 5.5 m），x = −200、300 处各一条支路横穿，各成一个路口
  mainSideRoad: buildMainSideRoad,
  // 辅路接入口（#296）：东西向主辅路，北侧一条支路在 x = 0 丁字接上来，只接这一侧辅路
  sideJoin: buildSideJoin,
  // 十字辅路接入口（#347）：东西向主辅路，一条支路从南北方向在 x = 0 穿过，两侧各一个接入口
  sideJoinCross: buildSideJoinCross,
  sideRoadOpening: buildSideRoadOpening,
  // 主辅路进出口的变速车道（#137、#361）：快速路主路加两侧单向辅路，分隔带 6 m；南侧（车辆向东）x = −600 入口、x = 1100 出口，北侧（车辆向西）x = −1100 出口、x = 600 入口，都带变速车道和辅路新增车道
  sideRoadLanes: buildSideRoadLanes,
  // 窄分隔带的进出口（#387）：位置同 sideRoadLanes。45：绿化带 4.5 m（加 0.5 m 路缘带），变速车道和新增车道照完整做法，车道旁剩余不到 1.5 m 处画导流线；
  // 20：主路车道边到辅路车道边 2.0 m，不带车道，加长开口加两块导流线夹出斜向通道，减速让行
  sideRoadMedian45: (net) => buildSideRoadMedian(net, 1.5, 3, {}),
  sideRoadMedian20: (net) => buildSideRoadMedian(net, 1, 0.5, null),
  // 快速路平交（#177）：东西向快速路主路加两侧单向辅路，修成一条组合路段（红线间距 3 m）；x = −200 处一条次干路、x = 300 处一条支路平面横穿，各成一个信号路口
  expresswayAtGrade: buildExpresswayAtGrade,
  // 主路下穿辅路平交（#179）：东西向主干路加两侧单向辅路一条组合路段，x = 150 处一条次干路横穿；
  // 主路在路口前后单独下穿，两侧辅路合成一条组合路段与次干路成一个路口
  mainSideUnderpass: buildMainSideUnderpass,
  // 已有路换成主辅路（#245）：东西向主干路（6 车道）在两个次干路路口之间整条换成两侧主辅路，主路车道不动，两端路口一起重建
  mainSideConvert: buildMainSideConvert,
  // 立交模板的选址（M5-P192）：东西向双幅快速路高 9 m，在 x = −2400、−800 跨过两条地面主干路，在 x = 1600 跨过地面上的南北向双幅快速路；
  // 用立交工具在这三处放模板
  interchangeSites: buildInterchangeSites,
  // 下穿式立交的选址（M5.7-T6）：东西向双幅快速路在 x = −700 起以约 2.5% 降到 −7 m、从 x = 0 的地面主干路下面穿过、在 x = 700 升回地面；
  // 用立交工具在交点上放菱形、单点菱形或部分苜蓿叶
  underpassSite: buildUnderpassSite,
  // 示例城市（开局默认的路网）：读仓库里的快照文件，不逐条修路
  demo: addDemoCityFromFile,
  // 丘陵地形上的一条贴地路：两端按各自位置的地面高度
  hills: (net) => {
    const a = v(-60, 0);
    const b = v(60, 0);
    addRoad(net, a, b, { z0: net.ground.heightAt(a.x, a.y), z1: net.ground.heightAt(b.x, b.y), profile: 'terrain' });
  },
  // 水乡平原上的一条河：沿 y = 0 从左岸、右岸各修一条贴地的路，停在离岸 40 m 处，两条路之间隔着河
  river: (net) => {
    const wet = (x: number): boolean => (net.ground.waterLevelAt?.(x, 0) ?? -Infinity) > -Infinity;
    let left = -400;
    while (!wet(left + 5) && left < 400) left += 5;
    let right = left + 5;
    while (wet(right) && right < 2000) right += 5;
    const hug = (a: Vec2, b: Vec2): void => {
      addRoad(net, a, b, { z0: net.ground.heightAt(a.x, a.y), z1: net.ground.heightAt(b.x, b.y), profile: 'terrain' });
    };
    hug(v(left - 400, 0), v(left - 40, 0));
    hug(v(right + 40, 0), v(right + 400, 0));
  },
};

/** 带地形的场景：buildScenario 建出的路网用这里的地形；不在表里的场景是平地。 */
export const SCENARIO_TERRAIN: Partial<Record<ScenarioName, TerrainJSON>> = {
  hills: { source: 'generated', preset: 'hills', seed: 1, generator: 1 },
  river: { source: 'generated', preset: 'riverside', seed: 1, generator: 4 },
};

/**
 * 有匝道（附加车道、端点偏移、分合流节点）的场景，M5-T9 加入。针对"旧场景、旧存档没有这些新东西"的测试要排除它们。
 */
export const RAMP_SCENARIOS: ReadonlySet<ScenarioName> = new Set<ScenarioName>(['rampPair', 'leftRamp', 'weave', 'laneBalance', 'dualExpressway', 'rampLoop', 'rampBranch', 'rampDouble', 'rampFork', 'cloverleafCD', 'turbine', 'directionalY', 'spui', 'parcloA', 'combinedCross', 'mainSideRoad', 'sideRoadOpening', 'sideRoadLanes', 'sideRoadMedian45', 'sideRoadMedian20', 'expresswayAtGrade', 'mainSideUnderpass', 'demo']);

/** corridor 场景的主干路横断面：内置预设里没有 4 车道主干路，场景自己注册一个（红线 32 m）。 */
export const CORRIDOR_ARTERIAL: CrossSection = {
  id: 'corridor-arterial-4',
  roadClass: 'arterial',
  name: '4 车道 · 中央分隔',
  speedLimitKmh: 60,
  elements: [
    { kind: 'sidewalk', width: 5 },
    { kind: 'lane', direction: 'backward', use: 'bike', width: 2.5 },
    { kind: 'lane', direction: 'backward', use: 'car', width: 3.5 },
    { kind: 'lane', direction: 'backward', use: 'car', width: 3.5 },
    { kind: 'median', style: 'green', width: 3 },
    { kind: 'lane', direction: 'forward', use: 'car', width: 3.5 },
    { kind: 'lane', direction: 'forward', use: 'car', width: 3.5 },
    { kind: 'lane', direction: 'forward', use: 'bike', width: 2.5 },
    { kind: 'sidewalk', width: 5 },
  ],
};

/** corridor 场景的路口间距（米）和路口数。 */
export const CORRIDOR_SPACING = 250;
export const CORRIDOR_JUNCTIONS = 5;

/**
 * 主干路从 x = −250 到 x = 1250（两端是出入口），在 x = 0、250、…、1000 处与南北向的次干路（y 从 −200 到 200，
 * 两端也是出入口）相交。主干路方向从西向东，所以路口按 x 升序就是沿主干路依次相邻。
 */
function buildCorridor(net: RoadNetwork): void {
  if (!net.getCrossSection(CORRIDOR_ARTERIAL.id)) net.registerCrossSection(CORRIDOR_ARTERIAL);
  const last = (CORRIDOR_JUNCTIONS - 1) * CORRIDOR_SPACING;
  addRoad(net, v(-CORRIDOR_SPACING, 0), v(last + CORRIDOR_SPACING, 0), { cs: CORRIDOR_ARTERIAL.id });
  for (let i = 0; i < CORRIDOR_JUNCTIONS; i++) addRoad(net, v(i * CORRIDOR_SPACING, -200), v(i * CORRIDOR_SPACING, 200));
}


/** 一笔修一组平行路（平行开关）：次干路居中，两侧各一条单行辅路，方向按 layoutParallel 的默认排布。 */
function addParallelGroup(net: RoadNetwork, a: Vec2, b: Vec2, gap: number): void {
  const ids = ['local-oneway-2', 'collector-4-32m', 'local-oneway-2'];
  const roads = layoutParallel(ids.map((id) => net.getCrossSection(id)!), gap).map((l, i) => ({ crossSectionId: ids[i]!, ...l }));
  const plan = planParallelRoads(net, { pieces: [straightBezier(a, b)], roads, startElevation: 0, endElevation: 0 });
  if (!plan.ok) throw new Error(`场景平行路规划失败：${plan.errors.join('；')}`);
  net.applyChangeset(plan.changeset, 'forward');
}

function buildCombinedCross(net: RoadNetwork): void {
  addParallelGroup(net, v(-400, 0), v(800, 0), 3);
  addParallelGroup(net, v(0, -400), v(0, 400), 3);
  addRoad(net, v(450, -250), v(450, 250));
}
function buildSideJoin(net: RoadNetwork): void {
  const plan = planMainSideRoad(net, v(-600, 0), v(600, 0), ['local-oneway-2', 'arterial-main-6', 'local-oneway-2'], 0);
  if (!plan.ok) throw new Error(`场景主辅路规划失败：${plan.errors.join('；')}`);
  net.applyChangeset(plan.changeset, 'forward');
  // 北侧的支路，从 x = 0 往北走 240 m 到地图边界
  addRoad(net, v(0, 240), v(0, 0), { cs: 'local-2' });
}

function buildSideJoinCross(net: RoadNetwork): void {
  const plan = planMainSideRoad(net, v(-600, 0), v(600, 0), ['local-oneway-2', 'arterial-main-6', 'local-oneway-2'], 0);
  if (!plan.ok) throw new Error(`场景主辅路规划失败：${plan.errors.join('；')}`);
  net.applyChangeset(plan.changeset, 'forward');
  // 南北方向的支路在 x = 0 整条穿过主辅路，和主路成一个 4 条臂的路口
  addRoad(net, v(0, -240), v(0, 240), { cs: 'local-2' });
}

function buildMainSideRoad(net: RoadNetwork): void {
  const plan = planMainSideRoad(net, v(-500, 0), v(600, 0), ['local-oneway-2', 'arterial-main-6', 'local-oneway-2'], 0);
  if (!plan.ok) throw new Error(`场景主辅路规划失败：${plan.errors.join('；')}`);
  net.applyChangeset(plan.changeset, 'forward');
  addRoad(net, v(-200, -250), v(-200, 250));
  addRoad(net, v(300, -250), v(300, 250));
}

/**
 * mainSideRoad 的路网上放 4 个进出口。北侧分隔带（车辆向西）：x = −30 的出口供主路车在 x = −200 路口右转，
 * x = 130 的入口供 x = 300 路口右转进辅路的车回主路（辅路不左转）；两者相距 160 m，有间距建议。
 * 南侧分隔带（车辆向东）：x = −370 的出口、x = 470 的入口。
 */
function buildSideRoadOpening(net: RoadNetwork): void {
  buildMainSideRoad(net);
  addSideOpeningAt(net, -30, true, 'exit');
  addSideOpeningAt(net, 130, true, 'entry');
  addSideOpeningAt(net, -370, false, 'exit');
  addSideOpeningAt(net, 470, false, 'entry');
}

function buildSideRoadLanes(net: RoadNetwork): void {
  const plan = planMainSideRoad(net, v(-1500, 0), v(1500, 0), ['local-oneway-2', 'expressway-main-6', 'local-oneway-2'], 0);
  if (!plan.ok) throw new Error(`场景主辅路变速车道规划失败：${plan.errors.join('；')}`);
  net.applyChangeset(plan.changeset, 'forward');
  addRoad(net, v(-1300, -250), v(-1300, 250), { cs: 'local-2' });
  addRoad(net, v(1300, -250), v(1300, 250), { cs: 'local-2' });
  // 南侧（车辆向东）：入口在 x = −600、出口在 x = 1100；北侧（车辆向西）：出口在 x = −1100、入口在 x = 600。
  // 出口都紧挨着前方路口，入口都在路口之后；附加车道把一段路段占住，同一段上不能再放别的进出口，所以四处错开。
  addSideOpeningAt(net, -600, false, 'entry', {});
  addSideOpeningAt(net, 1100, false, 'exit', {});
  addSideOpeningAt(net, -1100, true, 'exit', {});
  addSideOpeningAt(net, 600, true, 'entry', {});
}

/**
 * 窄分隔带的主辅路进出口场景：主路和辅路各登记一个只改了靠分隔带一侧宽度的横断面，主路绿化边缘 mainGreen、辅路人行道 sideWalk，
 * 分隔带绿化宽 = mainGreen + sideWalk；进出口位置同 sideRoadLanes，lane 为 null 时都不带车道。
 */
function buildSideRoadMedian(net: RoadNetwork, mainGreen: number, sideWalk: number, lane: SideOpeningLane | null): void {
  const base = (id: string) => net.getCrossSection(id)!;
  const main = base('expressway-main-6');
  const side = base('local-oneway-2');
  const mainId = `scenario-main-${mainGreen}`;
  const sideId = `scenario-side-${sideWalk}`;
  // 红线宽度要保持整格：主路两侧绿化带减掉的宽度加到中央隔离墩，辅路减掉的人行道宽度加到另一侧人行道
  const mainElements = main.elements.map((e) => (e.kind === 'median' && e.style === 'green' ? { ...e, width: mainGreen } : e.kind === 'median' && e.style === 'barrier' ? { ...e, width: e.width + 2 * (3 - mainGreen) } : e));
  const sideElements = side.elements.map((e, i) => (e.kind === 'sidewalk' ? { ...e, width: i === 0 ? sideWalk : 6 - sideWalk } : e));
  if (!net.getCrossSection(mainId)) net.registerCrossSection({ ...main, id: mainId, elements: mainElements });
  if (!net.getCrossSection(sideId)) net.registerCrossSection({ ...side, id: sideId, elements: sideElements });
  const plan = planMainSideRoad(net, v(-1500, 0), v(1500, 0), [sideId, mainId, sideId], 0);
  if (!plan.ok) throw new Error(`场景窄分隔带主辅路规划失败：${plan.errors.join('；')}`);
  net.applyChangeset(plan.changeset, 'forward');
  addRoad(net, v(-1300, -250), v(-1300, 250), { cs: 'local-2' });
  addRoad(net, v(1300, -250), v(1300, 250), { cs: 'local-2' });
  addSideOpeningAt(net, -600, false, 'entry', lane);
  addSideOpeningAt(net, 1100, false, 'exit', lane);
  addSideOpeningAt(net, -1100, true, 'exit', lane);
  addSideOpeningAt(net, 600, true, 'entry', lane);
}

/** 在东西向主辅路 x 处、北侧或南侧分隔带上放进出口；lane 给了就带变速车道，为 null 时都不带车道。 */
function addSideOpeningAt(net: RoadNetwork, x: number, north: boolean, kind: SideOpeningKind, lane?: SideOpeningLane | null): void {
  const lookup = (id: string) => net.getCrossSection(id);
  for (const sid of net.segmentIds()) {
    const seg = net.getSegment(sid)!;
    const cs = net.getCrossSection(seg.crossSectionId)!;
    const a = net.getNode(seg.start)!.position;
    const b = net.getNode(seg.end)!.position;
    if (x <= Math.min(a.x, b.x) || x >= Math.max(a.x, b.x)) continue;
    const east = b.x > a.x;
    // 向东的路段左侧（横向位置为负）是北
    const choice = sideOpeningChoices(lookup, cs).find((c) => c.kind === kind && sideOpeningMedianOffset(lookup, cs, c.opening) < 0 === (north === east));
    if (!choice) continue;
    apply(net, planAddSideOpening(net, sid, Math.abs(x - a.x), choice.opening, lane));
    return;
  }
  throw new Error(`场景搭建失败：x = ${x} 放不下${kind}`);
}

function buildMainSideUnderpass(net: RoadNetwork): void {
  const plan = planMainSideRoad(net, v(-600, 0), v(900, 0), ['local-oneway-2', 'arterial-4board-6', 'local-oneway-2'], 3);
  if (!plan.ok) throw new Error(`场景主辅路规划失败：${plan.errors.join('；')}`);
  net.applyChangeset(plan.changeset, 'forward');
  addRoad(net, v(150, -250), v(150, 250), { cs: 'collector-4' });
  const junction = net.nodeIds().find((id) => mainCrossSite(net, id))!;
  const r = planMainCross(net, junction, 'under');
  if (!r.ok) throw new Error(`场景主路下穿规划失败：${r.error}`);
  net.applyChangeset(r.changeset, 'forward');
}

/** mainSideUnderpass 改成主路上跨（只给测试用）：上跨、下穿都按腾出的宽度自动展宽（两条新车道、两条出口道展宽；#267）。 */
export function mainSideOverpass(): RoadNetwork {
  const net = buildScenario('mainSideUnderpass');
  const junction = net.nodeIds().find((id) => mainSplitSite(net, id))!;
  for (const plan of [() => planMainAtGrade(net, junction), () => planMainCross(net, junction, 'over')]) {
    const r = plan();
    if (!r.ok) throw new Error(`场景主路上跨规划失败：${r.error}`);
    net.applyChangeset(r.changeset, 'forward');
  }
  return net;
}

/**
 * 已有路换成主辅路（#245）：东西向 6 车道主干路从 x = −400 到 400，x = −200、200 两条次干路横穿；
 * 两个路口之间的那一段整条换成两侧主辅路（圆盘「换成主辅路」），两端的路口连同重建。
 */
function buildMainSideConvert(net: RoadNetwork): void {
  addRoad(net, v(-400, 0), v(400, 0), { cs: 'arterial-4board-6' });
  addRoad(net, v(-200, -220), v(-200, 220), { cs: 'collector-4' });
  addRoad(net, v(200, -220), v(200, 220), { cs: 'collector-4' });
  // 两个路口之间的那一段：两端都是路口节点
  const middle = net.segmentIds().find((id) => {
    const seg = net.getSegment(id)!;
    const a = net.getNode(seg.start)!.position;
    const b = net.getNode(seg.end)!.position;
    return Math.abs(a.x + 200) < 1e-6 && Math.abs(b.x - 200) < 1e-6 && Math.abs(a.y) < 1e-6 && Math.abs(b.y) < 1e-6;
  });
  if (middle === undefined) throw new Error('场景搭建失败：找不到两个路口之间的那一段');
  const plan = planMakeMainSide(net, middle);
  if (!plan.ok) throw new Error(`场景换成主辅路失败：${plan.errors.join('；')}`);
  net.applyChangeset(plan.changeset, 'forward');
}

function buildExpresswayAtGrade(net: RoadNetwork): void {
  const plan = planMainSideRoad(net, v(-500, 0), v(600, 0), ['local-oneway-2', 'expressway-main-6', 'local-oneway-2'], 3);
  if (!plan.ok) throw new Error(`场景快速路平交规划失败：${plan.errors.join('；')}`);
  net.applyChangeset(plan.changeset, 'forward');
  addRoad(net, v(-200, -250), v(-200, 250), { cs: 'arterial-4board-6' });
  addRoad(net, v(300, -250), v(300, 250), { cs: 'local-2' });
}
function buildUturnOpening(net: RoadNetwork): void {
  if (!net.getCrossSection(CORRIDOR_ARTERIAL.id)) net.registerCrossSection(CORRIDOR_ARTERIAL);
  addRoad(net, v(-400, 0), v(400, 0), { cs: CORRIDOR_ARTERIAL.id });
  addRoad(net, v(-100, 0), v(-100, -200), { cs: 'local-2' });
  const tee = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 3)!;
  const side = net.getNode(tee)!.segments.find((sid) => net.getCrossSection(net.getSegment(sid)!.crossSectionId)!.id === 'local-2')!;
  apply(net, planSetTurnBan(net, tee, side, 'left', true));
  const east = net.getNode(tee)!.segments.find((sid) => {
    const s = net.getSegment(sid)!;
    return net.getNode(s.start === tee ? s.end : s.start)!.position.x > 0;
  })!;
  const seg = net.getSegment(east)!;
  // 开口在 x = 100：路段从 x = −100 到 400，方向与修路方向相同
  const s = seg.start === tee ? 200 : net.getCurve(east)!.length - 200;
  apply(net, planAddUturnOpening(net, east, s));
}

function buildMidCrossing(net: RoadNetwork): void {
  addRoad(net, v(-400, 0), v(400, 0), { cs: 'arterial-3board-6' });
  const whole = net.segmentIds()[0]!;
  apply(net, planAddMidCrossing(net, whole, 300, 'zebra'));
  // 第一次放置后路段被切开，x = 100 在靠东的那一段里（东段从 x = −100 到 400，弧长 200）
  const east = net.segmentIds().find((sid) => net.getNode(net.getSegment(sid)!.end)!.position.x > 399)!;
  apply(net, planAddMidCrossing(net, east, 200, 'button'));
}

function apply(net: RoadNetwork, r: { ok: true; changeset: Changeset } | { ok: false; errors: string[] }): void {
  if (!r.ok) throw new Error(`场景搭建失败：${r.errors.join('；')}`);
  net.applyChangeset(r.changeset, 'forward');
}

function buildLaneDropAfterJunction(net: RoadNetwork): void {
  addRoad(net, v(-300, 0), v(200, 0), { cs: 'arterial-3board-6' });
  addRoad(net, v(0, -250), v(0, 250));
  const end = net.nodeIds().find((id) => net.getNode(id)!.position.x === 200)!;
  const r = planAddRoad(net, {
    start: { kind: 'node', nodeId: end },
    end: { kind: 'point', position: v(500, 0) },
    control: null,
    crossSectionId: 'collector-4',
    startElevation: 0,
    endElevation: 0,
    startAlign: 'center',
  });
  if (!r.ok) throw new Error(`修路失败：${r.errors.join('；')}`);
  net.applyChangeset(r.changeset, 'forward');
}

/**
 * dualExpressway 场景：双幅快速路从 x = −800 起步，x = −560 爬到 8 m，跨过 x = 0 的三块板主干路（南北向），
 * 过 x = 560 后转弯向北，到 (1040, 240) 落地。东行一幅在主干路西边出口、东边入口，西行一幅反过来，匝道都落在主干路上。
 */
function buildInterchangeSites(net: RoadNetwork): void {
  addDualRoad(net, v(-3600, 0), v(3200, 0), { z0: 9, z1: 9 });
  for (const x of [-2400, -800]) addRoad(net, v(x, -900), v(x, 900), { cs: 'arterial-3board-6-barrier' });
  addDualRoad(net, v(1600, -2000), v(1600, 2000));
}

/** 东西向双幅快速路下穿南北向地面主干路：地面 → 降到 −7 m（280 m）→ 平 840 m → 升回地面，每段一次修路笔。 */
export function buildUnderpassSite(net: RoadNetwork): void {
  const a = addDualRoad(net, v(-2000, 0), v(-700, 0));
  const b = addDualRoad(net, v(-700, 0), v(-420, 0), { z0: 0, z1: -7, from: a.endPair });
  const c = addDualRoad(net, v(-420, 0), v(420, 0), { z0: -7, from: b.endPair });
  const d = addDualRoad(net, v(420, 0), v(700, 0), { z0: -7, z1: 0, from: c.endPair });
  addDualRoad(net, v(700, 0), v(2000, 0), { from: d.endPair });
  addRoad(net, v(0, -800), v(0, 800), { cs: 'arterial-3board-6-barrier' });
}

function buildDualExpressway(net: RoadNetwork): void {
  addRoad(net, v(0, -400), v(0, 400), { cs: 'arterial-3board-6' });
  const up = addDualRoad(net, v(-800, 0), v(-560, 0), { z0: 0, z1: 8 });
  const flat = addDualRoad(net, v(-560, 0), v(560, 0), { z0: 8, from: up.endPair });
  addDualRoad(net, v(560, 0), v(1040, 240), { z0: 8, z1: 0, control: v(880, 0), from: flat.endPair });
  // 东行在 y = −8（南侧），西行在 y = 8（北侧）
  addRampAt(net, 'exit', v(-240, -8), v(0, -96), { control: v(-160, -8) });
  addRampAt(net, 'entry', v(240, -8), v(0, -96), { control: v(160, -8) });
  addRampAt(net, 'exit', v(240, 8), v(0, 96), { control: v(160, 8) });
  addRampAt(net, 'entry', v(-240, 8), v(0, 96), { control: v(-160, 8) });
}

/**
 * rampLoop 场景：东行一幅沿 y = 0、高 9 m；北行一幅沿 x = 0、在地面。出口在 x = −20（刚过北行主线上方）：第一笔曲线到
 * (140, −60)，第二笔向右转的圆弧（半径 70 m）转到朝北、落到地面，终点在北行主线东侧约 30 m；入口从北行 y = 60 处合流，
 * 起点接出口终点。
 */
function buildRampLoop(net: RoadNetwork): void {
  const r = rampLoopWith(net, { siteX: -20, via: v(140, -60), radius: 70, mergeY: 60 });
  if (!r.exit.ok) throw new Error(`修环形出口失败：${r.exit.errors.join('；')}`);
  if (!r.entry?.ok) throw new Error(`修入口失败：${r.entry && !r.entry.ok ? r.entry.errors.join('；') : ''}`);
}

interface RampLoopOpts {
  readonly siteX: number;
  readonly via: Vec2;
  readonly radius: number;
  readonly mergeY: number;
}

/**
 * rampBranch 场景：单幅快速路从 x = −3000 向东到 x = 3600。
 * - x = −2600 的出口匝道（终点 (−900, −400)）在离起点 350 m 处分出一条；
 * - x = −200 的出口匝道（终点 (1500, −400)）在 600 m 处有一条汇入、800 m 处分出一条，中间 200 m 是交织段（贯通的辅助车道）；
 * - x = 3200 的入口匝道（起点 (2400, −500)）在 250 m 处有一条汇入。
 * 分出、汇入的匝道远端在父匝道右侧：分出的在前方 300 m、汇入的在后方 300 m，再向右 250 m。
 */
function buildRampBranch(net: RoadNetwork): void {
  addRoad(net, v(-3000, 0), v(3600, 0), { cs: 'expressway-1way-3' });
  const split = addRampAt(net, 'exit', v(-2600, 0), v(-900, -400), { control: v(-1800, 0) });
  const weave = addRampAt(net, 'exit', v(-200, 0), v(1500, -400), { control: v(600, 0) });
  const join = addRampAt(net, 'entry', v(3200, 0), v(2400, -500));
  // 先按修分合流之前的匝道曲线取点：切开父匝道不改变曲线
  const sites: [RampKind, Vec2][] = [
    ['exit', pointOnRamp(net, split.rampSegmentIds, 350)],
    ['entry', pointOnRamp(net, weave.rampSegmentIds, 600)],
    ['exit', pointOnRamp(net, weave.rampSegmentIds, 800)],
    ['entry', pointOnRamp(net, join.rampSegmentIds, 250)],
  ];
  for (const [kind, at] of sites) {
    const site = findRampSite(net, at, 2);
    if (!site) throw new Error(`(${at.x},${at.y}) 处没有匝道`);
    const far = addScaled(addScaled(site.position, site.tangent, kind === 'exit' ? 300 : -300), rightNormal(site.tangent), 250);
    const r = planRamp(net, { kind, segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: far }, farElevation: 0, control: null, crossSectionId: 'ramp-1' });
    if (!r.ok) throw new Error(`修分合流失败 (${at.x},${at.y})：${r.errors.join('；')}`);
    net.applyChangeset(r.changeset, 'forward');
  }
}

function buildRampFork(net: RoadNetwork): void {
  addRoad(net, v(-1600, 0), v(3600, 0), { cs: 'expressway-1way-3' });
  const exit = addRampAt(net, 'exit', v(-1200, 0), v(-500, -300), { cs: 'ramp-2-12m', junctionLanes: 'double' });
  const entry = addRampAt(net, 'entry', v(2800, 0), v(2100, -300), { cs: 'ramp-2-12m', junctionLanes: 'double' });
  for (const [kind, nodeId] of [
    ['exit', exit.farNodeId],
    ['entry', entry.farNodeId],
  ] as const) {
    const site = rampForkSiteAt(net, nodeId, kind)!;
    // 分支沿主干方向走 700 m、向两侧各分开 70 m
    const ahead = addScaled(site.position, site.tangent, kind === 'exit' ? 700 : -700);
    const branch = (side: 'left' | 'right') => ({
      side,
      far: { kind: 'point' as const, position: addScaled(ahead, rightNormal(site.tangent), side === 'left' ? -70 : 70) },
      farElevation: 0,
      strokes: [{ type: 'curve' as const }],
    });
    const r = planRampFork(net, { kind, nodeId, branches: [branch('left'), branch('right')] });
    if (!r.ok) throw new Error(`修匝道分岔失败：${r.errors.join('；')}`);
    net.applyChangeset(r.changeset, 'forward');
  }
}

/** 匝道路段串（行车方向）上离起点 s 米处的中心线点。 */
export function pointOnRamp(net: RoadNetwork, ids: readonly number[], s: number): Vec2 {
  let left = s;
  for (const id of ids) {
    const c = net.getCurve(id)!;
    if (left <= c.length) return bezierPoint(c.bezier, tAtLength(c.table, left));
    left -= c.length;
  }
  throw new Error('超出匝道');
}

/** rampLoop 场景按参数搭建；规划失败时不抛错，返回规划结果（调参用）。 */
function rampLoopWith(net: RoadNetwork, o: RampLoopOpts): { exit: RampPlanResult; entry: RampPlanResult | null } {
  addRoad(net, v(-800, 0), v(800, 0), { cs: 'expressway-1way-3', z0: 9, z1: 9 });
  addRoad(net, v(0, -800), v(0, 800), { cs: 'expressway-1way-3' });
  const site = findRampSite(net, v(o.siteX, -1), 2)!;
  const start = rampDrawStart(net, site, 'exit', 'ramp-1')!;
  const via = { position: o.via, elevation: 6 };
  const first = { type: 'curve' as const, end: via };
  const e = rampPathEnd(start.position, start.direction, start.elevation, [first])!;
  // 圆弧转到朝北：从末端方向向右转到 (0, 1)
  const turn = signedAngle(e.direction, v(0, 1));
  const angle = turn < 0 ? -turn : 2 * Math.PI - turn;
  const far = arcEnd(e.position, e.direction, o.radius, angle, -1);
  const exit = planRamp(net, { kind: 'exit', segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: far }, farElevation: 0, crossSectionId: 'ramp-1', strokes: [first, { type: 'arc' }] });
  if (!exit.ok) return { exit, entry: null };
  net.applyChangeset(exit.changeset, 'forward');
  const merge = findRampSite(net, v(1, o.mergeY), 2)!;
  const entry = planRamp(net, { kind: 'entry', segmentId: merge.segmentId, s: merge.s, far: { kind: 'node', nodeId: exit.farNodeId }, farElevation: 0, crossSectionId: 'ramp-1' });
  if (entry.ok) net.applyChangeset(entry.changeset, 'forward');
  return { exit, entry };
}

export function buildScenario(name: ScenarioName): RoadNetwork {
  const terrain = SCENARIO_TERRAIN[name];
  const net = terrain ? new RoadNetwork(groundFromTerrain(terrain), terrain) : new RoadNetwork();
  SCENARIOS[name](net);
  return net;
}

/**
 * n × n 的网格（间距 spacing），先修全部横向路，再修纵向路（每条纵向路穿过所有横向路）。
 * stub > 0 时每条线两端各伸出 stub 米，伸出的端点是断头节点（模拟把它们当作出入口），共 4n 个。
 */
export function buildGrid(net: RoadNetwork, n: number, spacing: number, cs = 'collector-4', stub = 0): void {
  const ext = (n - 1) * spacing;
  const lo = -ext / 2;
  const a = lo - stub;
  const b = lo + ext + stub;
  for (let i = 0; i < n; i++) addRoad(net, v(a, lo + i * spacing), v(b, lo + i * spacing), { cs });
  for (let i = 0; i < n; i++) addRoad(net, v(lo + i * spacing, a), v(lo + i * spacing, b), { cs });
}

function buildApproachWidening(net: RoadNetwork): void {
  addRoad(net, v(-250, 0), v(250, 0), { cs: 'arterial-4board-6' });
  addRoad(net, v(0, -250), v(0, 250), { cs: 'collector-4' });
  const center = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 4)!;
  const armToward = (x: number, y: number) =>
    net.getNode(center)!.segments.find((sid) => {
      const seg = net.getSegment(sid)!;
      const far = net.getNode(seg.start === center ? seg.end : seg.start)!.position;
      return Math.sign(far.x) === Math.sign(x) && Math.sign(far.y) === Math.sign(y);
    })!;
  for (const [x, y, turn, length, taper] of [
    [1, 0, 'left', 90, 35],
    [0, 1, 'left', 60, 25],
    [-1, 0, 'right', 90, 35],
  ] as const) {
    const sid = armToward(x, y);
    const end = net.getSegment(sid)!.end === center ? 'end' : 'start';
    const r = planApproachWidening(net, sid, end, { turn, length, taper });
    if (!r.ok) throw new Error(`进口道展宽失败：${r.errors.join('；')}`);
    net.applyChangeset(r.changeset, 'forward');
  }
}
