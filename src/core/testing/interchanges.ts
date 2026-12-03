import { straightBezier } from '../math/bezier';
import type { Vec2 } from '../math/types';
import type { TangentShape } from '../math/tangentPath';
import type { Changeset } from '../commands/Changeset';
import { InterchangeBuilder, type RampOpts } from '../network/interchangeBuild';
import { findSnap, planAddRoad } from '../network/operations';
import { layoutParallel, planDualCarriageway, planParallelRoads } from '../network/parallelRoad';
import { toPlanBase } from '../network/planBase';
import type { Movement, NodeId, SegmentId, SignalPlan } from '../network/types';
import { planSetJunctionControl } from '../network/controlOperations';
import { buildJunctionGeometry } from '../geometry/junction';
import type { RampPoint } from '../network/rampPath';
import type { RoadNetwork } from '../network/RoadNetwork';

// 立交样例场景（M5-P136）：匝道都按修路笔的调用修出（RampPen 的连接匝道、集散车道），不手写贝塞尔。

// 立交的每一步都交给产品的 InterchangeBuilder 规划（与修路笔同一套调用），再把变更集应用到路网上。
// 远端只吸附地面道路（高程 0），与产品里"远端不分高程"的默认不同，所以传 farElevation。

/** 一步规划的结果：这一步的警告（已带上 label 前缀）和变更集。 */
export interface BuildStep {
  readonly warnings: readonly string[];
  readonly changeset: Changeset;
}

function runStep(net: RoadNetwork, run: (b: InterchangeBuilder) => void): BuildStep {
  const b = new InterchangeBuilder(toPlanBase(net), 0);
  run(b);
  net.applyChangeset(b.changeset!, 'forward');
  return { warnings: b.warnings, changeset: b.changeset! };
}

export function addConnect(net: RoadNetwork, label: string, a: Vec2, b: Vec2, o: RampOpts = {}): BuildStep {
  return runStep(net, (x) => x.connect(label, a, b, o));
}

export function addCollector(net: RoadNetwork, label: string, a: Vec2, b: Vec2, cs = 'cd-1'): BuildStep {
  return runStep(net, (x) => x.collector(label, a, b, cs));
}

/** 出口：修路笔点主线上的分流点 a、（中间点）、地面道路上的远端 far。 */
export function addExit(net: RoadNetwork, label: string, a: Vec2, far: Vec2, o: RampOpts = {}): BuildStep {
  return runStep(net, (x) => x.exit(label, a, far, o));
}

/** 入口：修路笔先点地面道路上的起点 far、（中间点），最后点主线上的合流点 b。 */
export function addEntry(net: RoadNetwork, label: string, far: Vec2, b: Vec2, o: RampOpts = {}): BuildStep {
  return runStep(net, (x) => x.entry(label, far, b, o));
}

/** 立交搭建结果：各次规划的警告（前面标上是哪条匝道）和全部匝道、集散车道的规划结果。 */
export interface InterchangeBuild {
  readonly warnings: string[];
  readonly ramps: BuildStep[];
}

function collector(): InterchangeBuild & { add: (r: BuildStep) => void; note: (label: string, ws: readonly string[]) => void } {
  const warnings: string[] = [];
  const ramps: BuildStep[] = [];
  return {
    warnings,
    ramps,
    add(r) {
      warnings.push(...r.warnings);
      ramps.push(r);
    },
    /** 匝道以外的规划（被交路、单行路、信号）的警告。 */
    note(label, ws) {
      warnings.push(...ws.map((w) => `${label}：${w}`));
    },
  };
}

/**
 * 右转匝道（苜蓿叶外侧、涡轮和定向的右转）的设计速度。城市立交匝道按主线 80 km/h 的 0.4～0.7 倍取（CJJ 37 第 3.2.3 条），
 * 一般匝道 40～50 km/h，取 50：一般最小半径 95 m（CJJ 152 表 5.3.2-1），绕行候选能贴着环形、左转匝道绕过去。
 */
const OUTER_SPEED = 50;

const p = (x: number, y: number): Vec2 => ({ x, y });
/** 绕原点转 180°：苜蓿叶形两对象限中心对称。 */
// 加 0 把 −0 变成 0：存档经 JSON 后 −0 读回是 0，往返比较会不等
const flip = (q: Vec2): Vec2 => ({ x: -q.x + 0, y: -q.y + 0 });

/** 双幅快速路（平行开关两条、间距 0），右幅沿 a → b。 */
function dual(net: RoadNetwork, a: Vec2, b: Vec2, z: number): void {
  const r = planDualCarriageway(net, { start: a, end: b, control: null, crossSectionId: 'expressway-1way-3', startElevation: z, endElevation: z });
  if (!r.ok) throw new Error(`修双幅路失败：${r.errors.join('；')}`);
  net.applyChangeset(r.changeset, 'forward');
}

export interface CloverleafParams {
  readonly loopExitX: number;
  readonly loopEntryY: number;
  readonly loopRadius: number;
  readonly outerX: number;
  readonly outerY: number;
  readonly cdX: number;
  /** 给定时外侧匝道单笔修、选这种候选（如绕行），不放中间点；不给时中间点放在四分之一圆中点。 */
  readonly outerShape?: TangentShape;
}

/** 外侧匝道的中间点：以 (±outerX, outerY) 为圆心、过两端的四分之一圆的中点（side：1 东南象限，−1 西南象限）。 */
function outerVia(c: CloverleafParams, side: 1 | -1): Vec2 {
  const r = c.outerX - 30;
  return p(side * (c.outerX - r * Math.SQRT1_2), c.outerY + r * Math.SQRT1_2);
}

/** 外侧匝道的修法：给了 outerShape 时单笔选这种候选，否则过四分之一圆中点 via（高程取主线高差的一半）。 */
function outerOpts(c: CloverleafParams, via: Vec2, z: number): RampOpts {
  return c.outerShape ? { speed: OUTER_SPEED, shape: c.outerShape } : { speed: OUTER_SPEED, via: [{ position: via, elevation: z / 2 }] };
}

/**
 * 环形匝道 40 km/h，半径取一般值 60 m；外侧匝道单笔选绕行候选。外侧 270 m、集散车道 520 m 是没有警告的最小值：外侧 260 m
 * 求不出绕行线形（贴不过环形匝道），集散车道 500 m 时外侧匝道的入口渐变段跨过集散车道上逐级限速段的接缝。
 */
export const CLOVERLEAF: CloverleafParams = { loopExitX: 100, loopEntryY: -100, loopRadius: 60, outerX: 270, outerY: -270, cdX: 520, outerShape: 'bypass' };

/**
 * 带集散车道的完全苜蓿叶形（JTG/T D21 第 6.5.5 条）：东西向双幅快速路高 9 m，南北向双幅在地面；东行、西行各一条集散车道，
 * 环形匝道和外侧匝道都从集散车道分出、汇入，两条环形匝道之间的交织在集散车道上。
 */
export function buildCloverleafCD(net: RoadNetwork, c: CloverleafParams = CLOVERLEAF): InterchangeBuild {
  const z = 9;
  dual(net, p(-2000, 0), p(2000, 0), z);
  dual(net, p(0, -2000), p(0, 2000), 0);
  const out = collector();
  const add = out.add;
  for (const f of [(q: Vec2) => q, flip]) {
    add(addCollector(net, '集散车道', f(p(-c.cdX, -17)), f(p(c.cdX, -17))));
    add(addCollector(net, '集散车道', f(p(17, -c.cdX)), f(p(17, c.cdX))));
  }
  for (const f of [(q: Vec2) => q, flip]) {
    // 东南象限：东行 → 北行环形；北行 → 东行外侧
    add(addConnect(net, '环形', f(p(c.loopExitX, -27)), f(p(27, c.loopEntryY)), { radius: c.loopRadius }));
    add(addConnect(net, '外侧', f(p(27, c.outerY)), f(p(c.outerX, -27)), outerOpts(c, f(outerVia(c, 1)), z)));
    // 西南象限：南行 → 东行环形；东行 → 南行外侧
    add(addConnect(net, '环形', f(p(-27, c.loopEntryY)), f(p(-c.loopExitX, -27)), { radius: c.loopRadius }));
    add(addConnect(net, '外侧', f(p(-c.outerX, -27)), f(p(-27, c.outerY)), outerOpts(c, f(outerVia(c, -1)), z)));
  }
  return { warnings: out.warnings, ramps: out.ramps };
}

/** 绕原点逆时针转 k × 90°。 */
const rot = (q: Vec2, k: number): Vec2 => {
  let r = q;
  for (let i = 0; i < ((k % 4) + 4) % 4; i++) r = { x: -r.y + 0, y: r.x };
  return r;
};

export interface TurbineParams {
  /** 主线高度：东西向（南北向在地面）。 */
  readonly high: number;
  /** 左转匝道绕中心转的半径。 */
  readonly sweep: number;
  /** 左转匝道分流点离中心的距离、合流点离中心的距离。 */
  readonly leftExit: number;
  readonly leftEntry: number;
  /** 绕过相邻匝道后的中间点（东行 → 北行的坐标）。 */
  readonly after: Vec2;
  /** 从南北向出发的匝道先贴地走过相邻匝道下方、再开始爬升的点（东行 → 北行的坐标系，转 90° 后用）。 */
  readonly pre: Vec2;
  /** 右转匝道分合流点离中心的距离。 */
  readonly right: number;
  /** 给定时右转匝道合流点离中心的距离另取（不给时同 right）。 */
  readonly rightEntry?: number;
  /** 从东西向出发的左转匝道：中间点 1、2、3 的高度。 */
  readonly fromHigh: readonly [number, number, number];
  /** 从南北向出发的左转匝道：中间点 1、2、3 的高度。 */
  readonly fromGround: readonly [number, number, number];
  readonly speed: number;
  /** 左转匝道最后一笔的线形。 */
  readonly shape?: TangentShape;
  /** 给定时右转匝道单笔修、选这种候选（如绕行），不放中间点。 */
  readonly rightShape?: TangentShape;
  /** 右转匝道的圆曲线半径（不给时取设计速度的一般最小半径）。 */
  readonly rightRadius?: number;
}

/**
 * 左转匝道 50 km/h，绕中心半径 180 m、分流 400 m、合流 600 m：再小时竖曲线低于一般值。右转匝道单笔选绕行候选，
 * 分合流点在左转的外侧，与同一主线上左转的出口、入口相距 320 m（相邻匝道口最小净距一般值 310 m，CJJ 152 表 5.3.5-4）。
 * 右转半径取 130 m：取一般最小半径 95 m 时绕行候选在分流点后第一段只有约 44 m，放不下鼻端路肩加宽的保持段和过渡段，
 * 路肩宽度突变（125 m 起才放得下）。
 */
export const TURBINE: TurbineParams = {
  high: 18,
  sweep: 180,
  leftExit: 400,
  leftEntry: 600,
  after: p(72, 300),
  pre: p(-108, -113),
  right: 720,
  rightEntry: 920,
  rightShape: 'bypass',
  rightRadius: 130,
  fromHigh: [18, 12, 11],
  fromGround: [6, 6, 6],
  speed: 50,
  shape: 'reverse',
};

/**
 * 涡轮形（JTG/T D21 第 6.5.4 条）：东西向双幅高 high，南北向在地面。四条左转匝道都右出右进，经过中心另一侧后绕中心转 90°
 * （中间点放在半径 sweep 的圆上），从东西向出发的在 12～18 m、从南北向出发的在 6 m，交叉处互相错开不小于 5 m；
 * 四条右转匝道直连。以东行 → 北行为样板，转 90° 得到其余三条。
 */
export function buildTurbine(net: RoadNetwork, c: TurbineParams = TURBINE): InterchangeBuild {
  dual(net, p(-3000, 0), p(3000, 0), c.high);
  dual(net, p(0, -3000), p(0, 3000), 0);
  const out = collector();
  const add = out.add;
  for (let k = 0; k < 4; k++) {
    // k 为偶数：从东西向出发（东行 → 北行、西行 → 南行）；奇数：从南北向出发
    const fromHigh = k % 2 === 0;
    const z = fromHigh ? c.fromHigh : c.fromGround;
    const points = [p(0, -c.sweep), p(c.sweep, 0), c.after].map((q, i) => ({ position: rot(q, k), elevation: z[i]! }));
    const via = fromHigh ? points : [{ position: rot(c.pre, k), elevation: 0 }, ...points];
    add(addConnect(net, '左转', rot(p(-c.leftExit, -17), k), rot(p(17, c.leftEntry), k), { via, speed: c.speed, ...(c.shape ? { shape: c.shape } : {}) }));
  }
  for (let k = 0; k < 4; k++) {
    // 东行 → 南行为样板（西南象限），中间点在两端之间四分之一圆的中点
    const r = c.right - 30;
    const mid = p(-(c.right - r * Math.SQRT1_2), -(c.right - r * Math.SQRT1_2));
    const how: RampOpts = c.rightShape ? { shape: c.rightShape } : { via: [{ position: rot(mid, k), elevation: c.high / 2 }] };
    add(addConnect(net, '右转', rot(p(-c.right, -17), k), rot(p(-17, -(c.rightEntry ?? c.right)), k), { speed: OUTER_SPEED, ...how, ...(c.rightRadius ? { radius: c.rightRadius } : {}) }));
  }
  return { warnings: out.warnings, ramps: out.ramps };
}

/** 单幅单向快速路 a → b，高程 z。 */
function oneway(net: RoadNetwork, a: Vec2, b: Vec2, z = 0): void {
  const r = planAddRoad(net, { start: { kind: 'point', position: a }, end: { kind: 'point', position: b }, control: null, crossSectionId: 'expressway-1way-3', startElevation: z, endElevation: z });
  if (!r.ok) throw new Error(`修路失败：${r.errors.join('；')}`);
  net.applyChangeset(r.changeset, 'forward');
}

/** 右转匝道的中间点：分流点 a、合流点 b 两条主线切线交于 corner，取以 a + b − corner 为圆心、过两端附近的圆弧中点。 */
function bendVia(a: Vec2, b: Vec2, corner: Vec2): Vec2 {
  const o = p(a.x + b.x - corner.x, a.y + b.y - corner.y);
  const r = (Math.hypot(a.x - corner.x, a.y - corner.y) + Math.hypot(b.x - corner.x, b.y - corner.y)) / 2;
  const d = Math.hypot(corner.x - o.x, corner.y - o.y);
  return p(o.x + ((corner.x - o.x) * r) / d, o.y + ((corner.y - o.y) * r) / d);
}

export interface DirectionalParams {
  /** 左转匝道（北行 → 西行、西行 → 南行）：分流点离中心的距离、中间点、合流点离中心的距离、中间点高度。 */
  readonly leftExit: number;
  readonly leftVia: readonly RampPoint[];
  readonly leftEntry: number;
  readonly leftShape?: TangentShape;
  readonly leftSpeed: number;
  /** 南腿北行在左转分流点后、南行在左转合流点前留的长度。 */
  readonly stub: number;
  /** 右转匝道分合流点离中心的距离。 */
  readonly rightExit: number;
  readonly rightEntry: number;
  readonly rightSpeed: number;
  /** 给定时右转匝道单笔修、选这种候选（如绕行），不放中间点。 */
  readonly rightShape?: TangentShape;
  /** 右转匝道的圆曲线半径（不给时取设计速度的一般最小半径）。 */
  readonly rightRadius?: number;
}

/**
 * 左转匝道 50 km/h（CJJ 37 第 3.2.3 条，定向匝道取 50～60 km/h 的下限），两个中间点都在 13 m：再缩小时凸形竖曲线低于一般值。
 * 右转匝道 50 km/h、单笔选绕行候选，分合流点在左转外侧 320 m（相邻匝道口最小净距一般值 310 m）；半径取 130 m，
 * 理由同涡轮（130 m 起合流端第一段才放得下路肩过渡）。
 */
export const DIRECTIONAL: DirectionalParams = {
  leftExit: 850,
  leftVia: [{ position: p(-11, -600), elevation: 13 }, { position: p(-275, -150), elevation: 13 }],
  leftEntry: 650,
  leftSpeed: 50,
  stub: 250,
  rightExit: 1170,
  rightEntry: 970,
  rightSpeed: OUTER_SPEED,
  rightShape: 'bypass',
  rightRadius: 130,
};

/**
 * 三岔定向式（JTG/T D21 第 6.5.1 条，左转都直连）：东西向两幅单向快速路分开（y = ±30），南腿两幅 x = ±30，都在地面。
 * 两条左转匝道（北行 → 西行、西行 → 南行）都从左侧分出、从左侧汇入，在两幅之间的中央带里走，跨过对向一幅和另一条左转匝道；
 * 两条右转匝道直连。南腿北行在左转分流点后、南行在左转合流点前是断头。
 */
export function buildDirectionalY(net: RoadNetwork, c: DirectionalParams = DIRECTIONAL): InterchangeBuild {
  oneway(net, p(-3000, -30), p(3000, -30));
  oneway(net, p(3000, 30), p(-3000, 30));
  oneway(net, p(30, -3000), p(30, -c.leftExit + c.stub));
  oneway(net, p(-30, -c.leftEntry + c.stub), p(-30, -3000));
  const out = collector();
  const add = out.add;
  const left = { speed: c.leftSpeed, ...(c.leftShape ? { shape: c.leftShape } : {}) };
  // 北行 → 西行：北行左侧分出，跨过南行、东行，从西行左侧汇入
  add(addConnect(net, '北行→西行', p(21, -c.leftExit), p(-c.leftEntry, 21), { ...left, via: c.leftVia }));
  // 西行 → 南行：北行 → 西行绕中心转 90°
  add(addConnect(net, '西行→南行', rot(p(21, -c.leftExit), 1), rot(p(-c.leftEntry, 21), 1), { ...left, via: c.leftVia.map((v) => ({ ...v, position: rot(v.position, 1) })) }));
  const right = { speed: c.rightSpeed, ...(c.rightRadius ? { radius: c.rightRadius } : {}) };
  const eb = p(-c.rightExit, -39);
  const sb = p(-39, -c.rightEntry);
  const bend = (a: Vec2, b: Vec2, corner: Vec2): RampOpts => (c.rightShape ? { ...right, shape: c.rightShape } : { ...right, via: [{ position: bendVia(a, b, corner), elevation: 0 }] });
  add(addConnect(net, '东行→南行', eb, sb, bend(eb, sb, p(-39, -39))));
  const nb = p(39, -c.rightExit);
  const eb2 = p(c.rightEntry, -39);
  add(addConnect(net, '北行→东行', nb, eb2, bend(nb, eb2, p(39, -39))));
  return { warnings: out.warnings, ramps: out.ramps };
}

export interface SpuiParams {
  /** 快速路高程。 */
  readonly high: number;
  /** 快速路下方一对单行路的东西两端离中心的距离；被交路在 x = 0 横穿它们，自动合幅成一个路口。 */
  readonly pairEnd: number;
  /** 一对单行路红线间距。 */
  readonly pairGap: number;
  /** 匝道分合流点离中心的距离。 */
  readonly rampX: number;
  /** 匝道中间点（东北象限的坐标：西行出口），高度。 */
  readonly via: Vec2;
  readonly viaZ: number;
  readonly speed: number;
}

export const SPUI: SpuiParams = { high: 9, pairEnd: 120, pairGap: 10, rampX: 380, via: p(220, 40), viaZ: 3, speed: 40 };

/** 单点菱形的单行路：local-oneway-2 一对，北侧西行、南侧东行。 */
const SPUI_PAIR = 'local-oneway-2';
const SPUI_CROSS = 'arterial-3board-6-barrier';

/**
 * 单点菱形（JTG/T D21 第 6.4.7 条）：东西向双幅快速路高架，南北向主干路在地面。四条匝道落地后接快速路正下方的一对单行路
 * （北侧西行、南侧东行），主干路横穿这对单行路时自动合幅（合并路口），交点是一个 4 臂信号路口，三相位。
 * 匝道不能直接合幅（canCombine 不含匝道），所以中间是一段普通单行路。
 */
export function buildSpui(net: RoadNetwork, c: SpuiParams = SPUI): InterchangeBuild & { junction: NodeId } {
  dual(net, p(-2000, 0), p(2000, 0), c.high);
  const cs = net.getCrossSection(SPUI_PAIR)!;
  const roads = layoutParallel([cs, cs], c.pairGap).map((l) => ({ crossSectionId: SPUI_PAIR, ...l }));
  const pair = planParallelRoads(net, { pieces: [straightBezier(p(-c.pairEnd, 0), p(c.pairEnd, 0))], roads, startElevation: 0, endElevation: 0, separate: true });
  if (!pair.ok) throw new Error(`修单行路失败：${pair.errors.join('；')}`);
  net.applyChangeset(pair.changeset, 'forward');
  const cross = planAddRoad(net, { start: { kind: 'point', position: p(0, -800) }, end: { kind: 'point', position: p(0, 800) }, control: null, crossSectionId: SPUI_CROSS, startElevation: 0, endElevation: 0 });
  if (!cross.ok) throw new Error(`修被交路失败：${cross.errors.join('；')}`);
  net.applyChangeset(cross.changeset, 'forward');
  const y = Math.abs(roads[0]!.offset);
  const out = collector();
  out.note('单行路', pair.warnings);
  out.note('被交路', cross.warnings);
  const o = { speed: c.speed };
  for (const f of [(q: Vec2) => q, flip]) {
    const via = (sy: 1 | -1) => [{ position: f(p(c.via.x, sy * c.via.y)), elevation: c.viaZ }];
    // 东侧：西行出口落到北侧单行路东端；南侧单行路东端接东行入口
    out.add(addExit(net, '出口', f(p(c.rampX, 12)), f(p(c.pairEnd, y)), { ...o, via: via(1) }));
    out.add(addEntry(net, '入口', f(p(c.pairEnd, -y)), f(p(c.rampX, -12)), { ...o, via: via(-1) }));
  }
  const junction = findSnap(net, p(0, 0), 0.5, 0);
  if (junction?.target.kind !== 'node') throw new Error('单点菱形：中心没有路口');
  const id = junction.target.nodeId;
  const r = planSetJunctionControl(net, id, { kind: 'signal', plan: spuiPlan(net, id) });
  if (!r.ok) throw new Error(`单点菱形设信号失败：${r.errors.join('；')}`);
  out.note('信号', r.warnings);
  net.applyChangeset(r.changeset, 'forward');
  return { warnings: out.warnings, ramps: out.ramps, junction: id };
}

/** 单点菱形三相位的绿灯（秒，感应控制时是最长绿灯）：被交路直行、被交路左转上匝道、下匝道左转。 */
export const SPUI_GREEN = [35, 20, 25] as const;

/**
 * 单点菱形的三相位（感应控制）：被交路双向直行；被交路双向左转（上匝道）；匝道一侧双向左转（下匝道），
 * 匝道一侧的直行（下匝道直接上对面的匝道）也放在这一相位，对向左转让直行。右转不受灯控。
 */
function spuiPlan(net: RoadNetwork, nodeId: NodeId): SignalPlan {
  const j = buildJunctionGeometry(net, nodeId)!;
  // 被交路的臂：另一端节点在南北方向上
  const cross = (sid: SegmentId) => {
    const seg = net.getSegment(sid)!;
    const q = net.getNode(seg.start === nodeId ? seg.end : seg.start)!.position;
    return Math.abs(q.y) > Math.abs(q.x);
  };
  const pick = (fromCross: boolean, turns: readonly string[]): Movement[] =>
    j.movements.filter((m) => cross(m.from) === fromCross && turns.includes(m.turn)).map((m) => ({ from: m.from, to: m.to }));
  const groups = [pick(true, ['straight']), pick(true, ['left']), pick(false, ['left', 'straight'])];
  return { phases: groups.map((movements, i) => ({ movements, green: SPUI_GREEN[i]!, minGreen: 10 })), offset: 0, actuated: true };
}

export interface ParcloParams {
  readonly high: number;
  /** 端部路口离快速路中心线的距离（被交路上 y = ±terminal）。 */
  readonly terminal: number;
  /** 端部路口外一对单行路的长度（从被交路中心线算）、红线间距。 */
  readonly pairLength: number;
  readonly pairGap: number;
  /** 环形匝道（入口）合流点离中心的距离、半径。 */
  readonly loopX: number;
  readonly loopRadius: number;
  /** 斜匝道（出口）分流点离中心的距离，中间点（西南象限的坐标）和高度，设计速度。 */
  readonly exitX: number;
  readonly exitVia: Vec2;
  readonly exitViaZ: number;
  readonly exitSpeed: number;
}

export const PARCLO_A: ParcloParams = { high: 9, terminal: 144, pairLength: 120, pairGap: 3, loopX: 160, loopRadius: 60, exitX: 330, exitVia: p(-260, -84), exitViaZ: 6, exitSpeed: 40 };

/** 端部路口外的一对单行路：从 from 修到被交路上的 to（各条的端点落在被交路上），合幅成一条臂。返回各条路远端的位置（从左到右）。 */
function terminalPair(net: RoadNetwork, out: ReturnType<typeof collector>, from: Vec2, to: Vec2, gap: number): Vec2[] {
  const cs = net.getCrossSection(SPUI_PAIR)!;
  const roads = layoutParallel([cs, cs], gap).map((l) => ({ crossSectionId: SPUI_PAIR, ...l }));
  const r = planParallelRoads(net, { pieces: [straightBezier(from, to)], roads, startElevation: 0, endElevation: 0, separate: true });
  if (!r.ok) throw new Error(`修单行路失败：${r.errors.join('；')}`);
  out.note('单行路', r.warnings);
  net.applyChangeset(r.changeset, 'forward');
  const d = Math.hypot(to.x - from.x, to.y - from.y);
  // layoutParallel 的偏移向笔线右侧为正：右法向 (dy, −dx)
  return roads.map((l) => p(from.x + (l.offset * (to.y - from.y)) / d + 0, from.y - (l.offset * (to.x - from.x)) / d + 0));
}

/**
 * 部分苜蓿叶 A 型（JTG/T D21 第 6.4.5 条第 1 款：出口交通量相对较大时用）：东西向双幅快速路高架，南北向主干路在地面。
 * 匝道在西南、东北两个对角象限，都在各自方向的被交路之前：出口是斜匝道，入口是环形匝道（被交路上右转、左转的车都从它上快速路）。
 * 两条匝道各接一条普通单行路，这一对单行路在被交路上合幅成端部丁字路口的一条臂（匝道不能直接合幅）；端部路口设信号灯，自动配时。
 */
export function buildParcloA(net: RoadNetwork, c: ParcloParams = PARCLO_A): InterchangeBuild & { terminals: NodeId[] } {
  dual(net, p(-2000, 0), p(2000, 0), c.high);
  const cross = planAddRoad(net, { start: { kind: 'point', position: p(0, -800) }, end: { kind: 'point', position: p(0, 800) }, control: null, crossSectionId: SPUI_CROSS, startElevation: 0, endElevation: 0 });
  if (!cross.ok) throw new Error(`修被交路失败：${cross.errors.join('；')}`);
  net.applyChangeset(cross.changeset, 'forward');
  const out = collector();
  out.note('被交路', cross.warnings);
  const terminals: NodeId[] = [];
  for (const f of [(q: Vec2) => q, flip]) {
    // 西南象限：笔线从西往东，左侧（北）是环形匝道那条（驶离路口），右侧（南）是出口那条（驶向路口）
    const [loopEnd, exitEnd] = terminalPair(net, out, f(p(-c.pairLength, -c.terminal)), f(p(0, -c.terminal)), c.pairGap);
    out.add(addExit(net, '出口', f(p(-c.exitX, -12)), exitEnd!, { speed: c.exitSpeed, via: [{ position: f(c.exitVia), elevation: c.exitViaZ }] }));
    out.add(addEntry(net, '环形', loopEnd!, f(p(-c.loopX, -12)), { radius: c.loopRadius }));
    const node = findSnap(net, f(p(0, -c.terminal)), 0.5, 0);
    if (node?.target.kind !== 'node') throw new Error('部分苜蓿叶：端部没有路口');
    const r = planSetJunctionControl(net, node.target.nodeId, { kind: 'signal' });
    if (!r.ok) throw new Error(`部分苜蓿叶设信号失败：${r.errors.join('；')}`);
    out.note('信号', r.warnings);
    net.applyChangeset(r.changeset, 'forward');
    terminals.push(node.target.nodeId);
  }
  return { warnings: out.warnings, ramps: out.ramps, terminals };
}
