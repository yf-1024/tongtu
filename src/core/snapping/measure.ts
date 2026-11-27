import { bezierTangent, lengthAtT, quadraticToCubic, straightBezier } from '../math/bezier';
import { type SampledCurve, buildSampledCurve, turningAngle } from '../math/curve';
import { polylineIntersections } from '../math/polyline';
import type { Vec2 } from '../math/types';
import { distance, normalize, signedAngle } from '../math/vec';
import type { RoadNetwork } from '../network/RoadNetwork';
import { AT_GRADE_MAX_DZ, NODE_REUSE_DISTANCE } from '../network/rules';
import { segmentElevationAt } from '../network/view';
import { outgoingTangent } from './roadWalk';
import type { MeasureInput, PlacedPoint, RoadCrossing, RoadMeasure } from './types';

// 给浮动标签的测量值（docs/modules/snapping.md"对外契约"的 measureRoad）。曲线与 planAddRoad 完全相同（二次曲线升阶为三次贝塞尔），
// 最小半径用同一份采样曲线的最大曲率，所以标签上的半径与"弯道半径太小"的判定一致。

const deg = (rad: number) => (rad * 180) / Math.PI;

/** 采样折线：贴到 zNew 上的点、对应的弧长，与整条新路的弧长坐标系。 */
interface Sampling {
  readonly points: Vec2[];
  readonly stations: number[];
}

export function measureRoad(net: RoadNetwork, m: MeasureInput): RoadMeasure {
  const a = m.start.position;
  const b = m.end.position;
  let length: number;
  let t0: Vec2;
  let t1: Vec2;
  let maxCurvature = 0;
  const curves: SampledCurve[] = [];
  if (m.path && m.path.length > 0) {
    // 沿已有道路正上方：各段曲线依次相接
    length = 0;
    for (const bz of m.path) {
      const c = buildSampledCurve(bz);
      curves.push(c);
      length += c.length;
      maxCurvature = Math.max(maxCurvature, c.maxCurvature);
    }
    t0 = bezierTangent(m.path[0]!, 0);
    t1 = bezierTangent(m.path[m.path.length - 1]!, 1);
  } else {
    const bez = m.control ? quadraticToCubic(a, m.control, b) : straightBezier(a, b);
    // 直线不需要采样（绘制工具每帧都调用，几 km 长的直线采样要上千个点）
    const curve = m.control && !(distance(a, b) < 1e-9 && distance(a, m.control) < 1e-9) ? buildSampledCurve(bez) : null;
    if (curve) curves.push(curve);
    length = curve ? curve.length : distance(a, b);
    maxCurvature = curve ? curve.maxCurvature : 0;
    t0 = bezierTangent(bez, 0);
    t1 = bezierTangent(bez, 1);
  }
  const pd = m.previousDirection ? normalize(m.previousDirection) : null;
  const z0 = placedElevation(net, m.start);
  const z1 = placedElevation(net, m.end);
  return {
    length,
    startBearing: bearing(t0),
    endBearing: bearing(t1),
    minRadius: maxCurvature > 1e-9 ? 1 / maxCurvature : null,
    startJunctionAngle: junctionAngle(net, m.start, t0),
    endJunctionAngle: junctionAngle(net, m.end, { x: -t1.x, y: -t1.y }),
    // 用终点方向：连续画曲线时起点与上一段相切，用起点方向转角总是约 0°
    turnAngle: pd && (pd.x !== 0 || pd.y !== 0) ? deg(signedAngle(pd, t1)) : null,
    grade: length > 0 ? ((z1 - z0) / length) * 100 : 0,
    includedAngle: deg(curves.reduce((sum, c) => sum + turningAngle(c), 0)),
    ...crossingsOf(net, curves, m.start, m.end, z0, z1, length),
  };
}

/**
 * 与已有道路立体交叉时的最小净空（米）：新路的采样折线与已有路段中心线相交或重合处，按两端节点高程在各自弧长上
 * 插值算高差，高差 ≥ 平交上限的才算立体交叉，取其中最小值。高差不到平交上限的是平交（会生成路口），不算净空；
 * 新路两端接上的路段（本身就连在一起）也不算。为 null 表示全程没有立体交叉。
 * 高程用端点线性插值（与 planAddRoad 的 zNew 相同），只给标签一个可读的数，判定仍由 planBase 的路面剖面做。
 */
function crossingsOf(
  net: RoadNetwork,
  curves: readonly SampledCurve[],
  start: PlacedPoint,
  end: PlacedPoint,
  z0: number,
  z1: number,
  length: number,
): { clearance: number | null; crossings: RoadCrossing[] } {
  const none = { clearance: null, crossings: [] };
  if (length <= 0) return none;
  // 直线不采样（measureRoad 的性能考虑）：净空只要两端点，求交和中心线重合都用它们
  const { points, stations } = curves.length > 0
    ? mergeSampling(curves)
    : { points: [start.position, end.position], stations: [0, length] };
  if (points.length < 2) return none;
  const zNew = (s: number) => z0 + ((z1 - z0) * s) / length;
  // 新路两端接触的路段：那是接上去的节点，不是立体交叉
  const own = new Set<number>();
  for (const p of [start, end]) {
    if (p.target.kind === 'segment') own.add(p.target.segmentId);
    if (p.target.kind === 'node') {
      for (const sid of net.getNode(p.target.nodeId)?.segments ?? []) own.add(sid);
    }
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const pad = 1;
  const candidates = net.querySegments({ minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad });
  const found: (RoadCrossing & { s: number; show: boolean })[] = [];
  let minDz: number | null = null;
  for (const sid of candidates) {
    if (own.has(sid)) continue;
    const seg = net.getSegment(sid);
    const c = net.getCurve(sid);
    if (!seg || !c) continue;
    const b = c.bounds;
    if (b.minX > maxX + pad || b.maxX < minX - pad || b.minY > maxY + pad || b.maxY < minY - pad) continue;
    const hit = polylineIntersections(points, stations, c.points, c.stations);
    const samples: { s: number; theirs: number; show: boolean; point?: Vec2 }[] = [];
    for (const x of hit.crossings) samples.push({ s: x.sa, theirs: x.sb, show: true, point: x.point });
    // 中心线重合（沿已有道路正上方修）：逐点比，和 planAddRoad 的重叠检查同一个比法
    for (const o of hit.overlaps) {
      const len = o.sa1 - o.sa0;
      const n = Math.max(1, Math.min(200, Math.ceil(len)));
      for (let k = 0; k <= n; k++) {
        const u = k / n;
        // 重合段只标两端，中间的点只参与净空
        samples.push({ s: o.sa0 + len * u, theirs: o.sb0 + (o.sb1 - o.sb0) * u, show: k === 0 || k === n });
      }
    }
    for (const x of samples) {
      const zTheirs = segmentElevationAt(net, seg, x.theirs, c.length);
      const dz = Math.abs(zNew(x.s) - zTheirs);
      if (dz < AT_GRADE_MAX_DZ) continue;
      if (minDz === null || dz < minDz) minDz = dz;
      if (x.show) found.push({ s: x.s, show: true, position: x.point ?? pointAtStation(points, stations, x.s), newElevation: zNew(x.s), otherElevation: zTheirs, clearance: dz });
    }
  }
  found.sort((p, q) => p.s - q.s);
  const crossings: RoadCrossing[] = found.map(({ position, newElevation, otherElevation, clearance }) => ({ position, newElevation, otherElevation, clearance }));
  return { clearance: minDz, crossings };
}

/** 折线上弧长 s 处的点。 */
function pointAtStation(points: readonly Vec2[], stations: readonly number[], s: number): Vec2 {
  let i = 1;
  while (i < stations.length - 1 && stations[i]! < s) i++;
  const s0 = stations[i - 1]!;
  const s1 = stations[i]!;
  const u = s1 > s0 ? Math.min(1, Math.max(0, (s - s0) / (s1 - s0))) : 0;
  const a = points[i - 1]!;
  const b = points[i]!;
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
}

/** 各段曲线的采样拼成一条折线，弧长接到整条新路的坐标系里。 */
function mergeSampling(curves: readonly SampledCurve[]): Sampling {
  const points: Vec2[] = [];
  const stations: number[] = [];
  let acc = 0;
  for (const c of curves) {
    for (let i = 0; i < c.points.length; i++) {
      // 相邻两段的接点只留一个
      if (i === 0 && points.length > 0) continue;
      points.push(c.points[i]!);
      stations.push(acc + c.stations[i]!);
    }
    acc += c.length;
  }
  return { points, stations };
}

/** 方位角：正北为 0，顺时针，[0, 360)。 */
function bearing(d: Vec2): number {
  const r = (deg(Math.atan2(d.x, d.y)) + 360) % 360;
  return r >= 360 - 1e-9 ? 0 : r;
}

/** 端点实际高程：吸附到对象时用对象的高程（与 planAddRoad 解析端点的方式一致）。 */
function placedElevation(net: RoadNetwork, p: PlacedPoint): number {
  const t = p.target;
  if (t.kind === 'node') return net.getNode(t.nodeId)?.elevation ?? p.elevation;
  if (t.kind === 'segment') {
    const seg = net.getSegment(t.segmentId);
    const c = net.getCurve(t.segmentId);
    if (!seg || !c) return p.elevation;
    return segmentElevationAt(net, seg, lengthAtT(c.table, Math.min(1, Math.max(0, t.t))), c.length);
  }
  return p.elevation;
}

/**
 * 端点处已有道路的"臂"（离开端点的方向）。接在路段中间时是切线的两个方向；
 * 离路段端点不超过节点复用距离时 planAddRoad 会直接接到那个节点上，所以取节点的臂。
 */
function existingArms(net: RoadNetwork, p: PlacedPoint): Vec2[] {
  const t = p.target;
  if (t.kind === 'node') {
    const n = net.getNode(t.nodeId);
    return n ? n.segments.map((sid) => outgoingTangent(net, sid, n.id)) : [];
  }
  if (t.kind === 'segment') {
    const seg = net.getSegment(t.segmentId);
    const c = net.getCurve(t.segmentId);
    if (!seg || !c) return [];
    const tt = Math.min(1, Math.max(0, t.t));
    const s = lengthAtT(c.table, tt);
    if (s <= NODE_REUSE_DISTANCE) return existingArms(net, { ...p, target: { kind: 'node', nodeId: seg.start } });
    if (c.length - s <= NODE_REUSE_DISTANCE) return existingArms(net, { ...p, target: { kind: 'node', nodeId: seg.end } });
    const d = bezierTangent(c.bezier, tt);
    return [d, { x: -d.x, y: -d.y }];
  }
  return [];
}

/**
 * 交角：新路的臂与已有道路各臂之间的最小夹角（度）。与 planAddRoad 的交角警告用同一个定义。
 * 只有接上新路后成为路口（≥ 3 条臂）时才有交角；接在断头上只是延续或转弯，返回 null。
 */
function junctionAngle(net: RoadNetwork, p: PlacedPoint, newArm: Vec2): number | null {
  const arms = existingArms(net, p);
  if (arms.length < 2) return null;
  let min = Infinity;
  for (const arm of arms) min = Math.min(min, Math.abs(signedAngle(newArm, arm)));
  return deg(min);
}
