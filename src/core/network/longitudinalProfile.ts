import type { Vec2 } from '../math/types';
import { polylineIntersections } from '../math/polyline';
import type { SampledCurve } from '../math/curve';
import { type SurfaceLayer, inTunnel, layerAt, surfaceLayer } from '../geometry/tunnel';
import { rampMaxGrade, tunnelMaxGrade, urbanMaxGrade } from './alignment';
import { climbGradeLimit } from './climbGrade';
import { coverRanges, plannedCutbackOf } from './coverRanges';
import { rampCodeOf } from './rampCode';
import type { RoadChain } from './roadChain';
import { AT_GRADE_MAX_DZ, MIN_CLEARANCE } from './rules';
import { speedOf } from './segmentSpeed';
import { PORTAL_JUNCTION_WARNING } from './portalRules';
import { checkTunnels } from './tunnelRules';
import type { NodeId, SegmentId } from './types';
import { isTerrainSegment, terrainMaxGrade } from './terrainSegment';
import { type NetworkView, segmentElevationAt } from './view';
import { nodeVerticalCurve, verticalCurveWarnings } from './verticalCurve';

// 纵断面数据（决策记录"隧道建造与地下视图"，纵断面图一节）：给一条有序路段链，沿路给出地面线、路面线、变坡点、
// 每段坡度及其相对规范的档位、分层区间、洞口、与其他道路的交点净空。限值和提示用的都是规划里已有的函数，不另写一套。

/** 采样间距的范围（米）：整条链按 500 个点左右取，不小于 2 m、不大于 10 m。 */
const MIN_STEP = 2;
const MAX_STEP = 10;
/** 只列对方路面与本路高差不超过这个值（米）的交点：更远的与净空无关，列出来只会挤满图。 */
const CROSSING_MAX_DZ = 30;

/** 坡度对规范的档位：不超过一般值、超过一般值（琥珀）、超过最大值（红）。 */
export type GradeLevel = 'ok' | 'warn' | 'bad';

export interface ProfileSample {
  /** 沿链弧长（米）。 */
  readonly s: number;
  /** 地面高程。 */
  readonly ground: number;
  /** 路面高程（含竖曲线）。 */
  readonly road: number;
  /** 在贴地路段上：按地面道路算，不分桥和隧道。 */
  readonly onGround?: true;
}

export interface ProfileNode {
  readonly nodeId: NodeId;
  readonly s: number;
  /** 变坡点高程（节点高程，不含竖曲线修正）。 */
  readonly elevation: number;
  readonly ground: number;
}

export interface ProfileSegment {
  readonly segmentId: SegmentId;
  readonly s0: number;
  readonly s1: number;
  /** 沿链方向的纵坡（%），上坡为正。 */
  readonly grade: number;
  /** 对照的一般值、最大值（%）。 */
  readonly general: number;
  readonly max: number;
  readonly level: GradeLevel;
  /** 按地下道路 CJJ 221 表 5.2.2 对照（所在隧道暗埋段不短于 100 m）。 */
  readonly tunnelRule: boolean;
}

export interface ProfileLayer {
  readonly s0: number;
  readonly s1: number;
  readonly layer: SurfaceLayer;
}

export interface ProfileCrossing {
  readonly s: number;
  readonly position: Vec2;
  /** 本路、对方的路面高程。 */
  readonly road: number;
  readonly other: number;
  /** 净空（米，路面到路面）。 */
  readonly clearance: number;
  /** 本路在对方之上（上跨）还是之下（下穿）。 */
  readonly over: boolean;
  /** 净空小于 MIN_CLEARANCE。 */
  readonly insufficient: boolean;
}

export interface ProfileVerticalCurve {
  readonly nodeId: NodeId;
  readonly s0: number;
  readonly s1: number;
  /** 半径或长度低于规范的提示；空数组表示达标。 */
  readonly warnings: readonly string[];
}

export interface ProfileData {
  readonly length: number;
  readonly samples: readonly ProfileSample[];
  readonly nodes: readonly ProfileNode[];
  readonly segments: readonly ProfileSegment[];
  readonly layers: readonly ProfileLayer[];
  /** 洞口（路面进出地面以下）的弧长。 */
  readonly portals: readonly number[];
  readonly crossings: readonly ProfileCrossing[];
  readonly verticalCurves: readonly ProfileVerticalCurve[];
  /** 隧道检查的警告原文（接地点离路口、同孔人行道隧道过长）。 */
  readonly warnings: readonly string[];
  /** 接地点离路口的警告是否成立：图上把洞口标红。 */
  readonly portalWarn: boolean;
}

/** 把一组按 start → end 顺序排列的路段（如规划结果的 newSegmentIds）整理成路段链；方向沿第一段的 start → end。 */
export function chainFromSegments(view: NetworkView, ids: readonly SegmentId[]): RoadChain | null {
  const segs = ids.map((id) => view.getSegment(id));
  if (segs.length === 0 || segs.some((s) => !s)) return null;
  const first = segs[0]!;
  let forward0 = true;
  if (segs.length > 1) {
    const next = segs[1]!;
    forward0 = first.end === next.start || first.end === next.end;
  }
  const nodes: NodeId[] = forward0 ? [first.start, first.end] : [first.end, first.start];
  const forward: boolean[] = [forward0];
  for (let i = 1; i < segs.length; i++) {
    const seg = segs[i]!;
    const tail = nodes[nodes.length - 1]!;
    if (seg.start !== tail && seg.end !== tail) return null;
    const f = seg.start === tail;
    forward.push(f);
    nodes.push(f ? seg.end : seg.start);
  }
  return { segments: [...ids], nodes, forward };
}

/** 曲线上弧长 s 处的点（采样折线上线性插值）。 */
function pointAt(c: SampledCurve, s: number): Vec2 {
  const st = c.stations;
  let lo = 0;
  let hi = st.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (st[mid]! <= s) lo = mid;
    else hi = mid;
  }
  const a = c.points[lo]!;
  const b = c.points[hi]!;
  const d = st[hi]! - st[lo]!;
  const u = d > 0 ? Math.min(1, Math.max(0, (s - st[lo]!) / d)) : 0;
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
}

function gradeLevel(grade: number, general: number, max: number): GradeLevel {
  const v = Math.abs(grade);
  // 浮点余量：正好等于一般值的坡度不报（规划里 urbanGradeWarnings 的判断是严格大于）
  if (v <= general + 1e-9) return 'ok';
  return v <= max + 1e-9 ? 'warn' : 'bad';
}

/**
 * 路段链的纵断面。view 是读取路段的视图（规划结果用"路网 + 变更集"的 OverlayView），
 * queryOthers 给出包围盒内的路段 id，用来找与其他道路的交点；不在 view 里的 id 会被跳过。
 */
export function buildProfile(view: NetworkView, chain: RoadChain, queryOthers: (box: { minX: number; minY: number; maxX: number; maxY: number }) => Iterable<SegmentId>): ProfileData {
  const segs = chain.segments.map((id) => view.getSegment(id)!);
  const curves = chain.segments.map((id) => view.getCurve(id)!);
  const offsets: number[] = [];
  let length = 0;
  for (const c of curves) {
    offsets.push(length);
    length += c.length;
  }
  const step = Math.min(MAX_STEP, Math.max(MIN_STEP, length / 500));

  const roadAt = (i: number, s: number): number => {
    const seg = segs[i]!;
    const L = curves[i]!.length;
    return segmentElevationAt(view, seg, chain.forward[i]! ? s : L - s, L);
  };
  const positionAt = (i: number, s: number): Vec2 => pointAt(curves[i]!, chain.forward[i]! ? s : curves[i]!.length - s);

  const samples: ProfileSample[] = [];
  const coveredAt: boolean[] = [];
  const cutbackOf = plannedCutbackOf(view);
  const covers = chain.segments.map((id) => coverRanges(view, id, cutbackOf));
  segs.forEach((seg, i) => {
    const L = curves[i]!.length;
    const n = Math.max(1, Math.ceil(L / step));
    for (let k = i === 0 ? 0 : 1; k <= n; k++) {
      const s = (L * k) / n;
      const p = positionAt(i, s);
      samples.push({ s: offsets[i]! + s, ground: view.ground.heightAt(p.x, p.y), road: roadAt(i, s), ...(isTerrainSegment(view, seg) ? { onGround: true as const } : {}) });
      coveredAt.push(covers[i] === null || covers[i]!.some(([a, b]) => s >= a - 1e-9 && s <= b + 1e-9));
    }
  });

  const nodes: ProfileNode[] = chain.nodes.map((id, i) => {
    const node = view.getNode(id)!;
    return { nodeId: id, s: i < offsets.length ? offsets[i]! : length, elevation: node.elevation, ground: view.ground.heightAt(node.position.x, node.position.y) };
  });

  const tunnel = checkTunnels(view, chain.segments);
  const segments: ProfileSegment[] = segs.map((seg, i) => {
    const L = curves[i]!.length;
    // terrainMaxGrade 沿路段 start → end 方向，链上反向的路段要变号
    const terrain = terrainMaxGrade(view, seg);
    const grade = (terrain !== null ? (chain.forward[i]! ? terrain : -terrain) : (nodes[i + 1]!.elevation - nodes[i]!.elevation) / L) * 100;
    const speed = speedOf(view, seg);
    const tunnelRule = tunnel.tunnelGrade.has(seg.id);
    let general: number;
    let max: number;
    if (tunnelRule) {
      const l = tunnelMaxGrade(speed);
      general = l.general;
      max = l.limit;
    } else if (view.getCrossSection(seg.crossSectionId)?.roadClass === 'ramp') {
      // 匝道上下坡限值只有一个（CJJ 152 不分；JTG/T D21 分出入口，这里与规划的纵坡警告一致取出口）
      general = max = grade >= 0 ? climbGradeLimit(view, seg) : rampMaxGrade(speed, 'exit', rampCodeOf(view, [seg.id])).down;
    } else {
      const l = urbanMaxGrade(speed);
      general = l.general;
      max = l.limit;
    }
    return { segmentId: seg.id, s0: offsets[i]!, s1: offsets[i]! + L, grade, general, max, level: gradeLevel(grade, general, max), tunnelRule };
  });

  const layers: ProfileLayer[] = [];
  const portals: number[] = [];
  let prevTunnel = false;
  samples.forEach((p, i) => {
    const h = p.onGround ? 0 : p.road - p.ground;
    const layer = p.onGround ? 'ground' : layerAt(h, coveredAt[i]!);
    const last = layers[layers.length - 1];
    if (last && last.layer === layer) layers[layers.length - 1] = { ...last, s1: p.s };
    else layers.push({ s0: last ? last.s1 : p.s, s1: p.s, layer });
    const t = inTunnel(h);
    if (i > 0 && t !== prevTunnel) portals.push(p.s);
    prevTunnel = t;
  });

  const verticalCurves: ProfileVerticalCurve[] = [];
  for (let i = 1; i + 1 < nodes.length; i++) {
    const c = nodeVerticalCurve(view, nodes[i]!.nodeId);
    if (c) verticalCurves.push({ nodeId: c.nodeId, s0: nodes[i]!.s - c.half, s1: nodes[i]!.s + c.half, warnings: verticalCurveWarnings(view, c.nodeId) });
  }

  const crossings = findCrossings(view, chain, curves, offsets, length, (s) => {
    let i = 0;
    while (i + 1 < segs.length && s > offsets[i + 1]!) i++;
    return roadAt(i, Math.min(curves[i]!.length, s - offsets[i]!));
  }, queryOthers);

  return { length, samples, nodes, segments, layers, portals, crossings, verticalCurves, warnings: tunnel.warnings, portalWarn: tunnel.warnings.some((w) => w.startsWith(PORTAL_JUNCTION_WARNING)) };
}

function findCrossings(
  view: NetworkView,
  chain: RoadChain,
  curves: readonly SampledCurve[],
  offsets: readonly number[],
  length: number,
  roadAtStation: (s: number) => number,
  queryOthers: (box: { minX: number; minY: number; maxX: number; maxY: number }) => Iterable<SegmentId>,
): ProfileCrossing[] {
  const points: Vec2[] = [];
  const stations: number[] = [];
  curves.forEach((c, i) => {
    const L = c.length;
    const n = c.points.length;
    for (let k = 0; k < n; k++) {
      if (i > 0 && k === 0) continue;
      const idx = chain.forward[i]! ? k : n - 1 - k;
      points.push(c.points[idx]!);
      stations.push(offsets[i]! + (chain.forward[i]! ? c.stations[idx]! : L - c.stations[idx]!));
    }
  });
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const p of points) {
    box.minX = Math.min(box.minX, p.x);
    box.minY = Math.min(box.minY, p.y);
    box.maxX = Math.max(box.maxX, p.x);
    box.maxY = Math.max(box.maxY, p.y);
  }
  const own = new Set(chain.segments);
  const out: ProfileCrossing[] = [];
  for (const sid of queryOthers({ minX: box.minX - 1, minY: box.minY - 1, maxX: box.maxX + 1, maxY: box.maxY + 1 })) {
    if (own.has(sid)) continue;
    const seg = view.getSegment(sid);
    const ec = view.getCurve(sid);
    if (!seg || !ec) continue;
    for (const x of polylineIntersections(points, stations, ec.points, ec.stations).crossings) {
      if (x.sa <= 0 || x.sa >= length) continue;
      const other = segmentElevationAt(view, seg, x.sb, ec.length);
      const road = roadAtStation(x.sa);
      const dz = road - other;
      // 高差在平交范围内的是平面路口（链上有节点），不是立体交叉
      if (Math.abs(dz) <= AT_GRADE_MAX_DZ || Math.abs(dz) > CROSSING_MAX_DZ) continue;
      out.push({ s: x.sa, position: x.point, road, other, clearance: Math.abs(dz), over: dz > 0, insufficient: Math.abs(dz) < MIN_CLEARANCE });
    }
  }
  return out.sort((a, b) => a.s - b.s);
}

/** 有任何一点不在地面上（离地高度超出地面带）或有立体交叉：修路工具据此决定要不要显示纵断面图。 */
export function profileOffGround(data: ProfileData): boolean {
  return data.samples.some((p) => !p.onGround && surfaceLayer(p.road - p.ground) !== 'ground') || data.crossings.length > 0;
}
