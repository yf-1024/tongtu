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
import { planAddUturnOpening } from '../network/uturnOpenings';
import type { MidCrossingControl, NodeId, PedestrianLevel, RoadNode, SegmentId, SignalPlan } from '../network/types';
import { MAP_HALF_SIZE } from '../mapBounds';
import { VEHICLE_BUS, VEHICLE_TRUCK } from '../vehicleTypes';
import { distanceToSegment } from '../math/polygon';
import { addCollector, addConnect } from '../testing/interchanges';

import { findCrossing, planInterchange, type InterchangeForm } from '../network/interchangeTemplate';
import { networkBase } from '../network/planBase';
import { planMakeMainSide } from '../network/mainSideEdit';
import { planMainCross } from '../network/mainCross';
import { mainSplitSite } from '../network/mainCrossSite';
import { mainCrossTrench } from '../network/mainCrossTrench';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { COVER_MIN_DEPTH, COVER_PAST_PORTAL } from '../geometry/tunnel';
import { frameAt } from '../math/curve';
import { projectOnPolyline } from '../math/polyline';
import { segmentElevationAt } from '../network/view';
import { cloneNode } from '../commands/Changeset';
import { isCombinedSectionId } from '../network/combinedSection';

// 示例城市（布局理由见决策记录"环线放射式示例城市"）：用修路、双幅修路、立交模板和匝道操作搭出的固定路网。
// 开局、?scene=demo 和测试读由它生成的快照文件 demoCity.snapshot.json（scripts/gen-demo-snapshot.mjs）。纯函数：同样的调用得到逐字相同的路网。
//
// 布局（x 向东、y 向北，单位米）：环线加放射线。
// - 三圈环线，都是圆角方形（四条直边加四个二次曲线圆角，圆角控制点在方形的角上）：
//   内环主干路（半边长 450，圆角腿长 100）、中环次干路（620，150）、外环主干路（1000，250）。
// - 放射线：南北向主干路 x = 0（北端在外环北侧下穿隧道，见下）；四条斜向放射线沿对角线，从内环圆角顶点向外，
//   垂直穿过各圈环线的圆角顶点；东西向是高架快速路 y = 0。
// - 高架：东西向双幅快速路（单幅 3 车道）沿 y = 0，高 8 m 跨过三圈环线和 x = 0；两头下坡落地。西端落地后在地面通到地图边界，
//   东端落地后接高速公路。快速路不与普通道路平交。
// - 下穿：x = 0 北向放射线在 y = 680～1320 之间挖隧道，从外环北侧 (0, 1000) 路口下面穿过（和外环之间没有路口）。
// - 主辅路（#274）：外环整圈除与快速路立交相接的两段（东侧 y = −144～144、西侧 y = −56～56）外换成两侧主辅路，
//   x = 0 从南端断头到 (0, 620) 换成主辅路（北侧含隧道的段不换，(0, 0) 立交段 y = −280～280 也不换，见下）。外环主路在
//   (0, −1000) 和四个斜向放射线路口 (±937.5, ±937.5) 下穿，横路只和辅路平交；x = 0 与内环、中环和 (0, 0) 立交保持平交。
//   (0, 0) 立交段不换：主辅路让桥下的 x = 0 变宽到约 80 m，快速路跨这一段的桥墩挪不开（理想墩落在匝道路面上，
//   后面的墩全部挤到同一个位置），原横断面（约 30 m）才放得下。
// - 立交：中心 (0, 0) 快速路与 x = 0 主干路是单点菱形；外环西侧 (−1000, 0) 菱形、东侧 (1000, 0) 部分苜蓿叶，都用立交模板放；
//   城外 x = −3100 的南北向高速公路与快速路是带集散车道的苜蓿叶（匝道用修路笔的规划函数修出）。
// - 对外出入口：放射线伸到城外 1600 m（斜向 1300 m）处断头，快速路、高速公路伸到地图边界。

/** 三圈环线：半边长和圆角腿长。 */
const RINGS = {
  inner: { half: 450, leg: 100, cs: 'arterial-3board-6-barrier' },
  middle: { half: 620, leg: 150, cs: 'collector-3board-4' },
  outer: { half: 1000, leg: 250, cs: 'arterial-3board-6-barrier' },
} as const;
/** 放射线伸出城外的断头位置（沿轴或沿对角线的坐标）。 */
const STUB = 1600;
const DIAG_STUB = 1300;
/** x = 0 北向放射线下穿中环的隧道：下坡起点、平段两端、上坡终点的 y（坡度 2.5%，深 7 m）。 */
const TUNNEL = { down: 680, bottom0: 960, bottom1: 1040, up: 1320, depth: -7 } as const;
const EXPRESS_FLAT = 1550;
const EXPRESS_END = 2150;
const EXPRESS_FLAT_EAST = 2000;
const EXPRESS_END_EAST = 2700;
const EXPRESS_Z = 8;
/**
 * 城外西侧的南北向高速公路（M5-P178）和它与快速路的苜蓿叶立交。高速公路在 |y| ≤ HW_FLAT 高 HW_Z，|y| 在 HW_FLAT～HW_SLOPE
 * 之间爬坡（800 m，约 1.1%），再往外在地面通到地图边界。苜蓿叶参数见 cloverleaf 的注释。
 */
const HW_X = -3100;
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


/** 圆角方形环线：四条直边加四个圆角，首尾在同一个节点相接。 */
function ring(net: RoadNetwork, half: number, leg: number, cs: string): void {
  const a = half - leg;
  road(net, v(-a, -half), v(a, -half), { cs });
  road(net, v(a, -half), v(half, -a), { cs, control: v(half, -half) });
  road(net, v(half, -a), v(half, a), { cs });
  road(net, v(half, a), v(a, half), { cs, control: v(half, half) });
  road(net, v(a, half), v(-a, half), { cs });
  road(net, v(-a, half), v(-half, a), { cs, control: v(-half, half) });
  road(net, v(-half, a), v(-half, -a), { cs });
  road(net, v(-half, -a), v(-a, -half), { cs, control: v(-half, -half) });
}

/** 圆角顶点沿对角线的坐标（二次曲线中点：half − leg / 4）。 */
const apex = (r: { half: number; leg: number }) => r.half - r.leg / 4;

/** 在 at 处用立交模板放一座立交（at 附近的立体交叉）。 */
function interchange(net: RoadNetwork, at: Vec2, form: InterchangeForm): void {
  const c = findCrossing(networkBase(net), at);
  if (c === null || typeof c === 'string') throw new Error(`示例城市 (${at.x},${at.y}) 没有立体交叉：${c}`);
  const r = planInterchange(networkBase(net), c, form, 'standard');
  if (!r.ok) {
    const blocked = r.blocked.map((id) => {
      const p = net.getNode(net.getSegment(id)!.start)!.position;
      const q = net.getNode(net.getSegment(id)!.end)!.position;
      return `(${Math.round(p.x)},${Math.round(p.y)})→(${Math.round(q.x)},${Math.round(q.y)})`;
    });
    throw new Error(`示例城市 (${at.x},${at.y}) 放${form}失败：${r.errors.join('；')} ${blocked.join(' ')}`);
  }
  net.applyChangeset(r.changeset, 'forward');
}

/** 外环圆角方形路径上的点（半边长、圆角腿长取 RINGS.outer）：四条直边或四个圆角（二次曲线）上。 */
function onOuterRing(p: Vec2): boolean {
  const { half, leg } = RINGS.outer;
  const a = half - leg;
  if (Math.abs(Math.abs(p.y) - half) < 1 && Math.abs(p.x) <= a + 1) return true;
  if (Math.abs(Math.abs(p.x) - half) < 1 && Math.abs(p.y) <= a + 1) return true;
  if (Math.abs(p.x) <= a || Math.abs(p.y) <= a) return false;
  const sx = Math.sign(p.x);
  const sy = Math.sign(p.y);
  const corner = (t: number) => {
    const u = 1 - t;
    return v(u * u * sx * a + 2 * u * t * sx * half + t * t * sx * half, u * u * sy * half + 2 * u * t * sy * half + t * t * sy * a);
  };
  // 到相邻采样点连成的折线求距离：64 段的弦高误差只有约 1.5 cm，节点落在段与段之间也判得准
  let prev = corner(0);
  for (let i = 1; i <= 64; i++) {
    const q = corner(i / 64);
    if (distanceToSegment(p, prev, q) < 0.5) return true;
    prev = q;
  }
  return false;
}

/** 外环上的路段（两端都在外环路径上）。 */
function isOuterRingSegment(net: RoadNetwork, sid: SegmentId): boolean {
  const seg = net.getSegment(sid)!;
  return onOuterRing(net.getNode(seg.start)!.position) && onOuterRing(net.getNode(seg.end)!.position);
}

/** 与快速路立交相接、不换主辅路的外环段：东侧 y = −144～144、西侧 y = −56～56。 */
function inInterchangeRange(net: RoadNetwork, sid: SegmentId): boolean {
  const seg = net.getSegment(sid)!;
  const a = net.getNode(seg.start)!.position;
  const b = net.getNode(seg.end)!.position;
  const within = (p: Vec2, x: number, range: number) => Math.abs(p.x - x) < 0.5 && Math.abs(p.y) <= range + 0.5;
  return (within(a, 1000, 144) && within(b, 1000, 144)) || (within(a, -1000, 56) && within(b, -1000, 56));
}

/** x = 0 南北向放射线的路段：南端断头到 (0, 620)，北侧含隧道的一段不换。 */
function isNorthSouthRadial(net: RoadNetwork, sid: SegmentId): boolean {
  const seg = net.getSegment(sid)!;
  const a = net.getNode(seg.start)!.position;
  const b = net.getNode(seg.end)!.position;
  return Math.abs(a.x) < 0.5 && Math.abs(b.x) < 0.5 && Math.max(a.y, b.y) <= 620 + 0.5 && Math.min(a.y, b.y) >= -STUB - 0.5;
}

/** 在 (0, 0) 立交段里：y = −280～280 这 560 m 是快速路高架和匝道占的范围，x = 0 换主辅路后桥墩放不下。 */
function inSpuiRange(net: RoadNetwork, sid: SegmentId): boolean {
  const seg = net.getSegment(sid)!;
  const a = net.getNode(seg.start)!.position;
  const b = net.getNode(seg.end)!.position;
  const inside = (p: Vec2) => p.y > -280 - 0.5 && p.y < 280 + 0.5;
  return inside(a) && inside(b);
}

/**
 * 主要道路换主辅路（#274）：外环整圈（立交两段除外）和 x = 0 南段换成两侧主辅路，外环主路在 5 个放射线路口下穿。
 * 顺序：先换外环，再做下穿，最后换 x = 0。mainCrossSite 取路口第一对同横断面的驶入、驶出路段，
 * 外环换完之后路口上只有外环是主辅路，下穿的就是外环主路；x = 0 后换，才不会抢在外环前面被选中。
 */
function mainSideAndUnderpasses(net: RoadNetwork): void {
  for (const sid of net.segmentIds()) {
    if (!isOuterRingSegment(net, sid) || inInterchangeRange(net, sid)) continue;
    if (isCombinedSectionId(net.getSegment(sid)!.crossSectionId)) continue;
    const seg = net.getSegment(sid)!;
    const a = net.getNode(seg.start)!.position;
    const b = net.getNode(seg.end)!.position;
    applyEdit(net, `外环换成主辅路 (${Math.round(a.x)},${Math.round(a.y)})—(${Math.round(b.x)},${Math.round(b.y)})`, planMakeMainSide(net, sid));
  }
  for (const [x, y] of [[0, -1000], [937.5, 937.5], [-937.5, 937.5], [937.5, -937.5], [-937.5, -937.5]] as const) {
    const nodeId = nodeAt(net, v(x, y));
    const r = planMainCross(net, nodeId, 'under');
    if (!r.ok) throw new Error(`示例城市 (${x},${y}) 外环主路下穿失败：${r.error}`);
    net.applyChangeset(r.changeset, 'forward');
  }
  for (const sid of net.segmentIds()) {
    if (!isNorthSouthRadial(net, sid) || inSpuiRange(net, sid)) continue;
    if (isCombinedSectionId(net.getSegment(sid)!.crossSectionId)) continue;
    const seg = net.getSegment(sid)!;
    const a = net.getNode(seg.start)!.position;
    const b = net.getNode(seg.end)!.position;
    applyEdit(net, `x = 0 放射线换成主辅路 (${Math.round(a.x)},${Math.round(a.y)})—(${Math.round(b.x)},${Math.round(b.y)})`, planMakeMainSide(net, sid));
  }
  deepenUnderpassPortals(net);
}

/**
 * 下穿之后才换 x = 0 的放射线，外环几个下穿路口两条辅路臂的退让变大、洞口跟着外移，洞口处离地可能不够 COVER_MIN_DEPTH。
 * 把主幅坡底（离地最低的节点）压低一点：坡底在洞口以内，压深多少洞口就加深多少（按两端接地点不动算），坡度只变千分之几。
 */
function deepenUnderpassPortals(net: RoadNetwork): void {
  const lowered = new Map<NodeId, number>();
  for (const nid of net.nodeIds()) {
    const site = mainSplitSite(net, nid);
    if (!site) continue;
    if (![site.inSeg, site.outSeg].some((sid) => mainCrossTrench(net, nid, sid) !== null)) continue;
    const layout = computeJunctionLayout(net, nid);
    if (!layout) continue;
    const cutOf = (sid: SegmentId): number | null => {
      const i = layout.arms.findIndex((a) => a.segmentId === sid);
      return i >= 0 ? layout.cuts[i]!.cutback : null;
    };
    // 主幅链路的节点（按链的顺序）和坡底
    const nodes: NodeId[] = [];
    for (const sid of site.mainChain) {
      const seg = net.getSegment(sid)!;
      for (const n of [seg.start, seg.end]) if (!nodes.includes(n)) nodes.push(n);
    }
    const low = Math.min(...nodes.map((n) => net.getNode(n)!.elevation));
    const bottom = nodes.filter((n) => net.getNode(n)!.elevation - low < 1e-6);
    const bottomPos = net.getNode(bottom[0]!)!.position;
    // 坡底到每侧接地点的平面距离（接地点是第一个离地不超过地面带的链上节点）
    const groundNode = (from: number, step: number): NodeId | null => {
      for (let k = from + step; k >= 0 && k < nodes.length; k += step) {
        const n = net.getNode(nodes[k]!)!;
        if (n.elevation - net.ground.heightAt(n.position.x, n.position.y) > -0.01) return nodes[k]!;
      }
      return null;
    };
    const groundDist = (n: NodeId | null): number => {
      if (!n) return Infinity;
      const p = net.getNode(n)!.position;
      return Math.hypot(p.x - bottomPos.x, p.y - bottomPos.y);
    };
    const first = nodes.indexOf(bottom[0]!);
    const leftGround = groundDist(groundNode(first, -1));
    const rightGround = groundDist(groundNode(first, 1));
    let drop = 0;
    for (const [sid, ground] of [[site.inSeg, leftGround], [site.outSeg, rightGround]] as const) {
      const cut = cutOf(sid);
      if (cut === null || !Number.isFinite(ground)) continue;
      const c = net.getCurve(sid)!;
      const seg = net.getSegment(sid)!;
      const s = seg.end === nid ? c.length - (cut + COVER_PAST_PORTAL) : cut + COVER_PAST_PORTAL;
      const p = frameAt(c, s).point;
      // 主幅上离洞口最近的点，取那里的路面高程
      let best: { sid: SegmentId; s: number; d: number } | null = null;
      for (const mid of site.mainChain) {
        const pr = projectOnPolyline(net.getCurve(mid)!.points, net.getCurve(mid)!.stations, p);
        if (!best || pr.distance < best.d) best = { sid: mid, s: pr.s, d: pr.distance };
      }
      if (!best) continue;
      const z = segmentElevationAt(net, net.getSegment(best.sid)!, best.s, net.getCurve(best.sid)!.length);
      const depth = net.ground.heightAt(p.x, p.y) - z;
      const d = Math.hypot(p.x - bottomPos.x, p.y - bottomPos.y);
      // 压低坡底时接地点不动，洞口处加深 drop × (1 − d / 接地点距离)
      const gain = 1 - d / ground;
      if (gain <= 0.05) continue;
      drop = Math.max(drop, (COVER_MIN_DEPTH - depth) / gain);
    }
    if (drop <= 0.005) continue;
    for (const n of bottom) lowered.set(n, (lowered.get(n) ?? 0) + drop);
  }
  if (lowered.size === 0) return;
  const nodes = [...lowered].map(([id, dz]) => {
    const before = cloneNode(net.getNode(id)! as RoadNode);
    const after = cloneNode(before);
    after.elevation -= dz;
    return { before, after };
  });
  net.applyChangeset({ nodes: { added: [], removed: [], modified: nodes }, segments: { added: [], removed: [], modified: [] } }, 'forward');
}

/** 在 net 上搭建示例城市（net 应为空路网）。 */
export function buildDemoCity(net: RoadNetwork): void {
  // 环线
  for (const r of Object.values(RINGS)) ring(net, r.half, r.leg, r.cs);
  // 放射线：南北向主干路，北侧在中环下穿
  road(net, v(0, -STUB), v(0, TUNNEL.down), { cs: 'arterial-3board-6-barrier' });
  road(net, v(0, TUNNEL.down), v(0, TUNNEL.bottom0), { cs: 'arterial-3board-6-barrier', z1: TUNNEL.depth });
  road(net, v(0, TUNNEL.bottom0), v(0, TUNNEL.bottom1), { cs: 'arterial-3board-6-barrier', z0: TUNNEL.depth });
  road(net, v(0, TUNNEL.bottom1), v(0, TUNNEL.up), { cs: 'arterial-3board-6-barrier', z0: TUNNEL.depth, z1: 0 });
  road(net, v(0, TUNNEL.up), v(0, STUB), { cs: 'arterial-3board-6-barrier' });
  // 斜向放射线：从内环圆角顶点向外
  const a0 = apex(RINGS.inner);
  for (const [sx, sy, cs] of [
    [1, 1, 'arterial-4board-6'],
    [-1, -1, 'arterial-4board-6'],
    [-1, 1, 'collector-3board-4'],
    [1, -1, 'collector-3board-4'],
  ] as const) {
    road(net, v(sx * a0, sy * a0), v(sx * DIAG_STUB, sy * DIAG_STUB), { cs });
  }

  // 双幅快速路：西端从地图边界起在地面，坡道爬上高架跨过所有环线，东端落地后接高速公路通到地图边界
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

  // 立交模板：必须在两条路都修好、周边还没有支路时放（占地内不能有别的路）
  interchange(net, v(1000, 0), 'parclo');
  interchange(net, v(-1000, 0), 'diamond');
  interchange(net, v(0, 0), 'spui');

  // 街区：次干路格网（环线之间的联络线）和支路
  const collector = { cs: 'collector-3board-4' };
  for (const y of [-280, 280]) road(net, v(-1000, y), v(1000, y), collector);
  for (const x of [-250, 250]) {
    road(net, v(x, -1000), v(x, -450), collector);
    road(net, v(x, 450), v(x, 1000), collector);
  }
  // 内环里南侧的支路
  for (const x of [-125, 125]) road(net, v(x, -450), v(x, -280), { cs: 'local-2' });
  // 南侧街区：y = −800 支路与 x = −125 支路成十字（无信号、先到先走），与两条次干路成丁字。
  // x = −125 支路只挂在中环南侧，南端在外环北侧 120 m 处断头：外环 (0, −1000) 路口的主路下穿要占用外环两侧约 183 m，
  // 原来接到外环上的位置离路口 125 m，放不下。
  road(net, v(-250, -800), v(250, -800), { cs: 'local-2' });
  road(net, v(-125, -880), v(-125, -620), { cs: 'local-2' });
  // 单行道：一对相反方向的单行支路
  road(net, v(-440, -620), v(-440, -1000), { cs: 'local-oneway-2' });
  road(net, v(-360, -1000), v(-360, -620), { cs: 'local-oneway-2' });
  // 右进右出支路：内环北侧，断头在 y = 540
  road(net, v(-120, 450), v(-120, 540), { cs: 'local-2' });
  rightInRightOut(net, v(-120, 450));

  // 掉头开口：次干路环北侧 (0, 620)—(250, 620) 之间，没有中央分隔带
  uturnOpening(net, v(0, 620), v(250, 620), v(125, 620));
  // (250, 620) 东、西进口禁止左转。原来放在 (0, −450)：x = 0 换成主辅路后，横路只接辅路、默认没有左转，
  // 这处设置没有左转可禁，移到中环北侧仍在平交的四臂信号路口
  banLeft(net, v(250, 620), v(450, 620));
  banLeft(net, v(250, 620), v(0, 620));
  // x = 250 的次干路与 y = −800 支路的丁字路口，支路进口减速让行
  yieldSign(net, v(250, -800), v(0, -800));
  // 先换主辅路、做下穿，再设玩家设置：换断面会重建两端路口，车道变了的路口会把之前设的进口道展宽、禁左等清掉
  mainSideAndUnderpasses(net);
  addPlayerSettings(net);
}

/** 玩家在 11-19 之后能设的路段、路口属性（见决策记录"示例城市的路口情况"的"玩家设置"一节）。展宽和限行要在路口配时之前设：车道变了配时才按新车道算。 */
function addPlayerSettings(net: RoadNetwork): void {
  // 进口道展宽
  widen(net, v(0, -620), v(250, -620), 'left');
  widen(net, v(250, -620), v(450, -620), 'right');
  // 路段人行横道：中环东侧用行人按钮信号，次干路用斑马线。斑马线和两侧的禁止变道原在外环南侧 (125, −1000)，
  // (0, −1000) 做主路下穿后这里成了下穿段，移到中环南侧 x = 0 路口以东（对应位置）。125 m 处 (0, −620) 的进口道展宽
  // 只剩 94 m（要 100 m），150 m 是往东最近能放下的位置；中环南侧其余路段的两端路口都太近，放不下横道
  midCrossing(net, v(1000, -280), v(1000, -750), v(1000, -520), 'button');
  midCrossing(net, v(0, -620), v(250, -620), v(150, -620), 'zebra');
  // 限行：单行支路上禁止大货车、大客车
  const heavy = (1 << VEHICLE_TRUCK) | (1 << VEHICLE_BUS);
  traffic(net, v(-440, -620), v(-440, -1000), { bannedVehicleTypes: heavy });
  traffic(net, v(-360, -1000), v(-360, -620), { bannedVehicleTypes: heavy });
  // 禁止变道、进口道实线长度
  traffic(net, v(0, -620), v(150, -620), { noLaneChange: true });
  traffic(net, v(150, -620), v(250, -620), { noLaneChange: true });
  traffic(net, v(-250, 450), v(-120, 450), { approachSolidLength: 60 });
  // 配时：定时控制的手动方案
  setPlan(net, v(-250, -620), 'twoPhase', (p) => ({ ...p, phases: p.phases.map((ph) => ({ ...ph, green: Math.max(ph.green, 30) })) }));
  // 行人过街档位
  pedestrians(net, v(0, -450), 'high');
  pedestrians(net, v(250, 620), 'low');
}

function segmentBetween(net: RoadNetwork, a: Vec2, b: Vec2): SegmentId {
  const near = (id: NodeId, p: Vec2) => Math.hypot(net.getNode(id)!.position.x - p.x, net.getNode(id)!.position.y - p.y) < 1;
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


/** at 处路口朝 from 方向的那条臂（from 是臂上任意一点，按臂另一端节点的方向取夹角最小的）。 */
function armTo(net: RoadNetwork, at: Vec2, from: Vec2): { nodeId: NodeId; segmentId: SegmentId } {
  const nodeId = nodeAt(net, at);
  const here = net.getNode(nodeId)!.position;
  const want = Math.atan2(from.y - here.y, from.x - here.x);
  let best: SegmentId | undefined;
  let bestDiff = Infinity;
  for (const id of net.getNode(nodeId)!.segments) {
    const seg = net.getSegment(id)!;
    const p = net.getNode(seg.start === nodeId ? seg.end : seg.start)!.position;
    const a = Math.atan2(p.y - here.y, p.x - here.x) - want;
    const diff = Math.abs(Math.atan2(Math.sin(a), Math.cos(a)));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = id;
    }
  }
  if (best === undefined || bestDiff > 0.3) throw new Error(`示例城市：(${at.x},${at.y}) 没有朝 (${from.x},${from.y}) 的臂`);
  return { nodeId, segmentId: best };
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
  const near = (id: NodeId, p: Vec2) => Math.hypot(net.getNode(id)!.position.x - p.x, net.getNode(id)!.position.y - p.y) < 1;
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

