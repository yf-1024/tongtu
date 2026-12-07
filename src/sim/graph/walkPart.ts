import type { GeometryCache } from '../../core/geometry/GeometryCache';
import { bandCurbs, curbsAt } from '../../core/geometry/crossingCurbs';
import type { JunctionArm, JunctionGeometry, Polyline3, SurfaceStrip } from '../../core/geometry/types';
import type { Vec2, Vec3 } from '../../core/math/types';
import { leftNormal, normalize } from '../../core/math/vec';
import type { RoadNetwork } from '../../core/network/RoadNetwork';
import { segmentProfile } from '../../core/network/segmentProfile';
import type { NodeId, SegmentId } from '../../core/network/types';
import { type PathBlock, PathBlockBuilder } from './paths';
import { WALK_CORNER, WALK_CROSSWALK } from './walkTypes';

// 步行网络的中间结果（docs/modules/walk-network.md）：按路段、按节点缓存，失效规则与车道边、连接边相同（compile.ts）。
//
// 节点上的转角：臂按逆时针排序，转角 c 在臂 c 与臂 c+1 之间，挨着臂 c 的左侧和臂 c+1 的右侧（面向离开节点的方向看）。
// 只有 1 条臂（断头）时转角 0 从这条臂的左侧绕到右侧，两侧人行道在断头处相连；2 条臂时两个转角把前后两段的同侧人行道连起来。
// 转角上沿转角排列的顶点：A（臂 c 的人行道端点）、a（臂 c 上横道端在转角线上的投影）、b（臂 c+1 上横道端的投影）、B（臂 c+1 的人行道端点），
// 有的才放；相邻两个之间一条转角边。a、b 再各用一小段转角边连到路缘上的横道端，横道边只算路缘到路缘。

/** 人行道有效宽度从人行道宽里扣掉的部分（米，GB 55011-2021 第 3.4.5 条：有效宽度不应小于 1.5 m，扣除设施带等）。 */
export const SIDEWALK_WIDTH_DEDUCTION = 0.5;

/** 路段一侧的人行道：中线（start → end）和人行道宽。 */
export interface WalkSide {
  readonly line: Polyline3;
  readonly width: number;
}

/** 一条路段的人行道。取决于：路段几何的人行道条带、路段横断面。 */
export interface WalkSegmentPart {
  readonly segment: SegmentId;
  /** 左、右侧（面向 start → end）的人行道；没有为 null。 */
  readonly left: WalkSide | null;
  readonly right: WalkSide | null;
}

/** 一个节点上的转角边、横道边和顶点。顶点、边的编号是本节点内的序号，打包时再加上偏移。 */
export interface WalkNodePart {
  readonly node: NodeId;
  /** 本节点的横道段数（带方框的横道算两段），打包时累加出车道图的横道编号。 */
  readonly crosswalkCount: number;
  /** 每个顶点 3 个数。 */
  readonly vertices: Float64Array;
  /** 路段人行道的端点落在哪个顶点上：每 4 个数一组，路段 id、端（0 = start，1 = end）、侧（0 = 左，1 = 右）、本节点顶点序号。 */
  readonly ends: Int32Array;
  readonly count: number;
  readonly keys: readonly string[];
  readonly kind: Uint8Array;
  readonly from: Int32Array;
  readonly to: Int32Array;
  readonly width: Float64Array;
  readonly segment: Int32Array;
  /** 横道边：本节点内的横道序号；其余为 -1。 */
  readonly crosswalk: Int32Array;
  readonly paths: PathBlock;
}

export function sidewalkKey(segment: SegmentId, side: 'left' | 'right'): string {
  return `ws${segment}:${side === 'left' ? 'L' : 'R'}`;
}

const armTag = (arm: Pick<JunctionArm, 'segmentId' | 'end'>): string => `${arm.segmentId}${arm.end === 'start' ? 's' : 'e'}`;

export function crosswalkKey(node: NodeId, arm: Pick<JunctionArm, 'segmentId' | 'end'>): string {
  return `wx${node}:${armTag(arm)}`;
}

/** 转角边：arm 是转角 c 的臂 c（转角挨着它的左侧，面向离开节点看），roles 是两端顶点的角色（A、a、b、B，或 a、b 连到路缘的 ka、kb）。 */
export function cornerKey(node: NodeId, arm: Pick<JunctionArm, 'segmentId' | 'end'>, roles: string): string {
  return `wc${node}:${armTag(arm)}:${roles}`;
}

export function effectiveWidth(sidewalkWidth: number): number {
  return sidewalkWidth - SIDEWALK_WIDTH_DEDUCTION;
}

export function buildWalkSegmentPart(network: RoadNetwork, cache: GeometryCache, sid: SegmentId): WalkSegmentPart {
  const seg = network.getSegment(sid);
  const geo = cache.getSegment(sid);
  if (!seg || !geo) throw new Error(`路段 ${sid} 缺少几何`);
  const lastElement = segmentProfile(network, seg).elements.length - 1;
  let left: WalkSide | null = null;
  let right: WalkSide | null = null;
  // 人行道只在横断面最外侧（几何层 segment.ts 只给最外侧的人行道做裁剪），条带缺了（整条在三角区里）就是没有
  for (const strip of geo.surfaces) {
    if (strip.element.kind !== 'sidewalk') continue;
    if (strip.elementIndex === 0) left = sideOf(strip);
    else if (strip.elementIndex === lastElement) right = sideOf(strip);
  }
  return { segment: sid, left, right };
}

function sideOf(strip: SurfaceStrip): WalkSide {
  return { line: polyline(stripCenter(strip)), width: strip.element.width };
}

function stripCenter(strip: SurfaceStrip): Vec3[] {
  return strip.left.map((l, i) => {
    const r = strip.right[i]!;
    return { x: (l.x + r.x) / 2, y: (l.y + r.y) / 2, z: (l.z + r.z) / 2 };
  });
}

/** 路段 id → 路段的人行道；路段不存在时为 undefined。 */
export type WalkSegmentPartOf = (sid: SegmentId) => WalkSegmentPart | undefined;

/** 一条臂某一侧（面向离开节点的方向看）的人行道和它在本节点的端点。 */
interface ArmWalk {
  readonly side: WalkSide;
  /** 路段坐标系的侧：0 = 左，1 = 右。 */
  readonly segSide: 0 | 1;
  readonly point: Vec3;
}

function armWalk(arm: JunctionArm, armSide: 'left' | 'right', partOf: WalkSegmentPartOf): ArmWalk | null {
  const part = partOf(arm.segmentId);
  if (!part) throw new Error(`路段 ${arm.segmentId} 缺少人行道数据`);
  // 在 start 端离开节点的方向就是路段方向，左右不变；在 end 端相反
  const segSide: 0 | 1 = (armSide === 'left') === (arm.end === 'start') ? 0 : 1;
  const side = segSide === 0 ? part.left : part.right;
  if (!side) return null;
  const pts = side.line.points;
  return { side, segSide, point: arm.end === 'start' ? pts[0]! : pts[pts.length - 1]! };
}

/** 横道两端在路缘上的点：right 在臂的右侧（转角 c-1），left 在臂的左侧（转角 c）。 */
interface CrosswalkEnds {
  readonly right: Vec3;
  readonly left: Vec3;
}

class NodePartBuilder {
  readonly vertices: number[] = [];
  readonly ends: number[] = [];
  readonly keys: string[] = [];
  readonly kind: number[] = [];
  readonly from: number[] = [];
  readonly to: number[] = [];
  readonly width: number[] = [];
  readonly segment: number[] = [];
  readonly crosswalk: number[] = [];
  readonly paths = new PathBlockBuilder();

  vertex(p: Vec3): number {
    this.vertices.push(p.x, p.y, p.z);
    return this.vertices.length / 3 - 1;
  }

  edge(key: string, kind: number, from: number, to: number, points: Vec3[], width: number, segment: number, crosswalk = -1): void {
    this.keys.push(key);
    this.kind.push(kind);
    this.from.push(from);
    this.to.push(to);
    this.width.push(width);
    this.segment.push(segment);
    this.crosswalk.push(crosswalk);
    this.paths.add(polyline(points));
  }
}

export function buildWalkNodePart(cache: GeometryCache, nid: NodeId, partOf: WalkSegmentPartOf): WalkNodePart {
  const junction = cache.getJunction(nid);
  if (!junction) throw new Error(`节点 ${nid} 缺少路口几何`);
  const arms = junction.arms;
  const n = arms.length;
  const b = new NodePartBuilder();
  const z = junction.position.z;

  // 横道：每条有横道的臂一条边，两端在路缘上（横道带轮廓在中线深度处）
  const walks = cache.getCrosswalks(nid);
  const bands = cache.getCrossingBands(nid);
  const crossByArm = new Map<number, { ends: CrosswalkEnds; right: number; left: number }>();
  // 带方框的横道按方框中点分成几段，每段是车道图里的一条横道（nodePart.ts 的 CrosswalkPart）：第 k 条整条横道的第一段是 legBase[k]
  const legBase: number[] = [];
  let legCount = 0;
  for (const w of walks) {
    legBase.push(legCount);
    legCount += w.refuges.length + 1;
  }
  bands.forEach((band, k) => {
    const ai = arms.findIndex((a) => a.segmentId === band.segmentId && a.end === band.end);
    const walk = walks[k]!;
    const mid = (band.near + band.far) / 2;
    const side = leftNormal(band.inward);
    // 端点在横道中线深度处的路缘上：横道在转角圆弧范围内时路缘比车行道在路段上的半宽靠外，按横道长度 / 2 取会落在车行道里
    const curbs: [number, number] = [0, 0];
    curbsAt(bandCurbs(band, walk.length / 2), mid, curbs);
    const at = (sign: number): Vec3 => {
      const off = sign > 0 ? curbs[1] : curbs[0];
      return {
        x: band.origin.x + band.inward.x * mid + side.x * sign * off,
        y: band.origin.y + band.inward.y * mid + side.y * sign * off,
        z,
      };
    };
    // 面向路口里看的左侧是面向离开节点看的右侧
    const ends: CrosswalkEnds = { right: at(1), left: at(-1) };
    const right = b.vertex(ends.right);
    const left = b.vertex(ends.left);
    crossByArm.set(ai, { ends, right, left });
    const key = crosswalkKey(nid, arms[ai]!);
    if (walk.refuges.length === 0) {
      b.edge(key, WALK_CROSSWALK, right, left, [ends.right, ends.left], walk.width, band.segmentId, legBase[k]!);
      return;
    }
    // 方框中点：在两端连线上，横向位置 u = x − 横道长度 / 2（相对端口中点，面向路口里看向左为正）
    const pointAt = (u: number): Vec3 => ({
      x: band.origin.x + band.inward.x * mid + side.x * u,
      y: band.origin.y + band.inward.y * mid + side.y * u,
      z,
    });
    // 从 left（x = 0 一端）到 right（x = 长度一端）依次经过每个方框中点，第 i 段（legBase[k] + i）在相邻两个顶点之间
    const points = [ends.left, ...walk.refuges.map((r) => pointAt((r.from + r.to) / 2 - walk.length / 2)), ends.right];
    const ids = [left, ...walk.refuges.map((r) => b.vertex(pointAt((r.from + r.to) / 2 - walk.length / 2))), right];
    for (let i = 0; i < walk.refuges.length + 1; i++) {
      b.edge(`${key}/${i + 1}`, WALK_CROSSWALK, ids[i + 1]!, ids[i]!, [points[i + 1]!, points[i]!], walk.width, band.segmentId, legBase[k]! + i);
    }
  });

  for (let c = 0; c < n; c++) {
    const armP = arms[c]!;
    const armQ = arms[(c + 1) % n]!;
    const wa = armWalk(armP, 'left', partOf);
    const wb = armWalk(armQ, 'right', partOf);
    if (wa) b.ends.push(armP.segmentId, armP.end === 'start' ? 0 : 1, wa.segSide, -1);
    const aEnd = wa ? b.ends.length - 1 : -1;
    if (wb) b.ends.push(armQ.segmentId, armQ.end === 'start' ? 0 : 1, wb.segSide, -1);
    const bEnd = wb ? b.ends.length - 1 : -1;
    // 转角两侧都没有人行道：没有转角人行道，落在这里的横道端走不出去
    if (!wa && !wb) continue;
    const width = Math.min(wa ? effectiveWidth(wa.side.width) : Infinity, wb ? effectiveWidth(wb.side.width) : Infinity);
    const line = cornerLine(junction, c, wa, wb);
    const chain: { role: string; t: number; point: Vec3; vertex: number }[] = [];
    const addChain = (role: string, t: number, point: Vec3) => {
      const vertex = b.vertex(point);
      chain.push({ role, t, point, vertex });
      return vertex;
    };
    if (wa) b.ends[aEnd] = addChain('A', 0, wa.point);
    if (line) {
      const crossP = crossByArm.get(c);
      const crossQ = crossByArm.get((c + 1) % n);
      // n = 1 时 P、Q 是同一条臂；断头没有横道，不会走到这里
      const stub = (role: string, curb: Vec3, curbVertex: number) => {
        const t = nearestT(line, curb);
        const on = pointAtT(line, t);
        const v = addChain(role, t, on);
        b.edge(cornerKey(nid, armP, `k${role}`), WALK_CORNER, v, curbVertex, [on, curb], width, armP.segmentId);
      };
      if (crossP) stub('a', crossP.ends.left, crossP.left);
      if (crossQ) stub('b', crossQ.ends.right, crossQ.right);
    }
    if (wb) b.ends[bEnd] = addChain('B', line ? line.lengths[line.lengths.length - 1]! : 1, wb.point);
    if (!line) {
      // 只有直线可连：两侧人行道端点直接相连
      if (wa && wb) b.edge(cornerKey(nid, armP, 'AB'), WALK_CORNER, chain[0]!.vertex, chain[1]!.vertex, [wa.point, wb.point], width, armP.segmentId);
      continue;
    }
    // 投影位置相同时按 A、a、b、B 的顺序
    const order = 'AabB';
    chain.sort((x, y) => x.t - y.t || order.indexOf(x.role) - order.indexOf(y.role));
    for (let i = 0; i + 1 < chain.length; i++) {
      const p = chain[i]!;
      const q = chain[i + 1]!;
      const pts = [p.point, ...interior(line, p.t, q.t), q.point];
      b.edge(cornerKey(nid, armP, p.role + q.role), WALK_CORNER, p.vertex, q.vertex, pts, width, armP.segmentId);
    }
  }

  return {
    node: nid,
    crosswalkCount: legCount,
    vertices: Float64Array.from(b.vertices),
    ends: Int32Array.from(b.ends),
    count: b.keys.length,
    keys: b.keys,
    kind: Uint8Array.from(b.kind),
    from: Int32Array.from(b.from),
    to: Int32Array.from(b.to),
    width: Float64Array.from(b.width),
    segment: Int32Array.from(b.segment),
    crosswalk: Int32Array.from(b.crosswalk),
    paths: b.paths.build(),
  };
}

/**
 * 转角 c 上行人走的线，从臂 c 一侧排到臂 c+1 一侧；只能直线相连时为 null。
 * 按弯道画的节点取弯道的人行道条带中线（端点与路段条带逐位相同）；普通路口取转角外缘（街坊红线）向路口里偏移半个人行道宽。
 */
function cornerLine(j: JunctionGeometry, c: number, wa: ArmWalk | null, wb: ArmWalk | null): Polyline3 | null {
  if (j.bend) {
    const anchor = wa?.point ?? wb!.point;
    for (const strip of j.bend.surfaces) {
      if (strip.element.kind !== 'sidewalk') continue;
      const pts = stripCenter(strip);
      const first = pts[0]!;
      const last = pts[pts.length - 1]!;
      const near = (p: Vec3) => Math.hypot(p.x - anchor.x, p.y - anchor.y) < 0.01;
      // 条带的点从 arms[0] 排到 arms[1]；转角 1 从 arms[1] 走回 arms[0]
      if (wa ? near(c === 0 ? first : last) : near(c === 0 ? last : first)) return polyline(c === 0 ? pts : pts.reverse());
    }
    return null;
  }
  const edge = j.cornerEdges[c];
  if (!edge || edge.length < 2) return null;
  const half = (wa && wb ? (wa.side.width + wb.side.width) / 2 : (wa ?? wb)!.side.width) / 2;
  // 外缘沿逆时针绕节点，路口在它的左侧
  return polyline(offsetLeft(edge, half));
}

function offsetLeft(pts: readonly Vec3[], d: number): Vec3[] {
  return pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)]!;
    const b = pts[Math.min(pts.length - 1, i + 1)]!;
    const n = leftNormal(normalize({ x: b.x - a.x, y: b.y - a.y }));
    return { x: p.x + n.x * d, y: p.y + n.y * d, z: p.z };
  });
}

/** 带累计三维长度的折线。 */
export function polyline(points: readonly Vec3[]): Polyline3 {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    lengths.push(lengths[i - 1]! + Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z));
  }
  return { points, lengths };
}

/** 折线上离 p 最近的点（只看水平位置）的弧长。 */
function nearestT(line: Polyline3, p: Vec2): number {
  const pts = line.points;
  let best = Infinity;
  let out = 0;
  for (let k = 0; k + 1 < pts.length; k++) {
    const a = pts[k]!;
    const dx = pts[k + 1]!.x - a.x;
    const dy = pts[k + 1]!.y - a.y;
    const d2 = dx * dx + dy * dy;
    const u = d2 > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / d2)) : 0;
    const dist = (a.x + dx * u - p.x) ** 2 + (a.y + dy * u - p.y) ** 2;
    if (dist < best) {
      best = dist;
      out = line.lengths[k]! + (line.lengths[k + 1]! - line.lengths[k]!) * u;
    }
  }
  return out;
}

function pointAtT(line: Polyline3, t: number): Vec3 {
  const pts = line.points;
  const ls = line.lengths;
  let k = 0;
  while (k + 2 < pts.length && ls[k + 1]! < t) k++;
  const span = ls[k + 1]! - ls[k]!;
  const u = span > 0 ? Math.min(1, Math.max(0, (t - ls[k]!) / span)) : 0;
  const a = pts[k]!;
  const b = pts[k + 1]!;
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, z: a.z + (b.z - a.z) * u };
}

/** 折线在弧长 (t0, t1) 之间的原有点。 */
function interior(line: Polyline3, t0: number, t1: number): Vec3[] {
  const out: Vec3[] = [];
  line.points.forEach((p, i) => {
    const s = line.lengths[i]!;
    if (s > t0 && s < t1) out.push(p);
  });
  return out;
}

