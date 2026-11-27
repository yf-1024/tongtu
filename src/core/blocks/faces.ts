import type { Bounds } from '../math/curve';
import { isSelfIntersecting, signedArea } from '../math/polygon';
import type { Vec2 } from '../math/types';
import type { JunctionArm, JunctionGeometry, SegmentGeometry } from '../geometry/types';
import type { NodeId, SegmentId } from '../network/types';
import type { NetworkView } from '../network/view';
import { cleanRing, ringBounds } from './ring';
import type { BlockBoundaryEdge } from './types';

// 地面道路平面图的面：半边结构 + 沿面边界走一圈。
//
// 有向路段（半边）编码为 code = 路段 id × 2 + (反向 ? 1 : 0)。
// 正向半边沿 start → end 走，从 start 端的臂离开、从 end 端的臂到达；反向相反。
// 约定面在前进方向的左侧：有界面的边界逆时针，每个连通分量最外侧的无界面顺时针。

export interface BlockSource {
  readonly network: NetworkView;
  getSegmentGeometry(id: SegmentId): SegmentGeometry | undefined;
  getJunction(id: NodeId): JunctionGeometry | undefined;
  /** 路段是否参与围合（地面道路）。 */
  isGround(id: SegmentId): boolean;
}

export const heCode = (segmentId: SegmentId, backward: boolean): number => segmentId * 2 + (backward ? 1 : 0);
export const heSegment = (code: number): SegmentId => Math.floor(code / 2);
export const heBackward = (code: number): boolean => code % 2 === 1;

/** 中心线围成的有向面积大于此值（米²）的面是有界面。树状分量的外侧面面积在 0 附近（正反两次经过相互抵消）。 */
const BOUNDED_MIN_CENTER_AREA = 1;

export interface FaceRing {
  readonly points: Vec2[];
  readonly area: number;
  readonly bounds: Bounds;
}

export interface Face {
  readonly key: string;
  /** 面边界上的半边，从 code 最小的开始，按前进顺序。 */
  readonly codes: readonly number[];
  /** nodes[i] = codes[i] 到达的节点（codes[i] 与 codes[i + 1] 在这里衔接）。 */
  readonly nodes: readonly NodeId[];
  /** 中心线围成的有向面积。 */
  readonly centerArea: number;
  readonly bounded: boolean;
  /** 中心线采样点的包围盒（只有有界面有）。 */
  readonly centerBounds: Bounds | null;
  /** 中心线多边形，见 faceCenterPoly。 */
  centerPoly?: readonly Vec2[];
  /** 红线轮廓，第一次用到时计算；null = 退化（点太少、方向不对或自相交）。 */
  ring?: FaceRing | null;
}

/** 节点处的臂在 arms 中的下标。 */
function armIndex(arms: readonly JunctionArm[], segmentId: SegmentId, end: 'start' | 'end'): number {
  for (let i = 0; i < arms.length; i++) {
    const a = arms[i]!;
    if (a.segmentId === segmentId && a.end === end) return i;
  }
  return -1;
}

/** 半边到达的节点和它在该节点的臂。 */
function arrival(src: BlockSource, code: number): { node: NodeId; end: 'start' | 'end' } {
  const seg = src.network.getSegment(heSegment(code))!;
  return heBackward(code) ? { node: seg.start, end: 'start' } : { node: seg.end, end: 'end' };
}

/**
 * 到达节点后的下一条半边：从到达的臂开始顺时针找第一条地面道路的臂（面在左侧，所以顺时针转）。
 * 只有一条地面臂时回到它自己（断头路掉头）。
 */
function nextHalfEdge(src: BlockSource, arms: readonly JunctionArm[], inIdx: number): number {
  const n = arms.length;
  let k = inIdx;
  do {
    k = (k - 1 + n) % n;
  } while (k !== inIdx && !src.isGround(arms[k]!.segmentId));
  const out = arms[k]!;
  return heCode(out.segmentId, out.end === 'end');
}

/** 从半边 start 出发沿面走一圈。半边结构损坏（理论上不会发生）时抛错。 */
export function traceFace(src: BlockSource, start: number, maxSteps: number): Face {
  const codes: number[] = [];
  const nodes: NodeId[] = [];
  let h = start;
  do {
    if (codes.length > maxSteps) throw new Error(`街坊识别：从半边 ${start} 出发的面没有闭合`);
    codes.push(h);
    const a = arrival(src, h);
    nodes.push(a.node);
    const arms = src.getJunction(a.node)!.arms;
    const inIdx = armIndex(arms, heSegment(h), a.end);
    if (inIdx < 0) throw new Error(`街坊识别：节点 ${a.node} 的路口几何里没有路段 ${heSegment(h)} 的臂`);
    h = nextHalfEdge(src, arms, inIdx);
  } while (h !== start);

  // 从 code 最小的半边开始，保证同一个面无论从哪里开始追踪，结果都逐位相同
  let m = 0;
  for (let i = 1; i < codes.length; i++) if (codes[i]! < codes[m]!) m = i;
  const rc = [...codes.slice(m), ...codes.slice(0, m)];
  const rn = [...nodes.slice(m), ...nodes.slice(0, m)];

  // 中心线有向面积：按顶点顺序逐点累加（不复制点），与 signedArea 的求和顺序相同
  let sum = 0;
  let first: Vec2 | null = null;
  let prev: Vec2 | null = null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of rc) {
    const curve = src.network.getCurve(heSegment(c))!;
    const b = curve.bounds;
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
    forEachCenterPoint(curve.points, heBackward(c), (p) => {
      if (prev) sum += prev.x * p.y - p.x * prev.y;
      else first = p;
      prev = p;
    });
  }
  if (first && prev) sum += (prev as Vec2).x * (first as Vec2).y - (first as Vec2).x * (prev as Vec2).y;
  const centerArea = sum / 2;
  const bounded = centerArea > BOUNDED_MIN_CENTER_AREA;
  return {
    key: faceKey(rc),
    codes: rc,
    nodes: rn,
    centerArea,
    bounded,
    centerBounds: bounded ? { minX, minY, maxX, maxY } : null,
  };
}

/** 一条半边的中心线采样点，按前进方向，不含最后一个点（它是下一条半边的第一个点）。 */
function forEachCenterPoint(pts: readonly Vec2[], backward: boolean, fn: (p: Vec2) => void): void {
  if (backward) for (let i = pts.length - 1; i > 0; i--) fn(pts[i]!);
  else for (let i = 0; i < pts.length - 1; i++) fn(pts[i]!);
}

/** 有界面的中心线多边形（第一次用到时生成），判断孤岛属于哪个面时用。 */
export function faceCenterPoly(src: BlockSource, face: Face): readonly Vec2[] {
  if (!face.centerPoly) {
    const out: Vec2[] = [];
    for (const c of face.codes) forEachCenterPoint(src.network.getCurve(heSegment(c))!.points, heBackward(c), (p) => out.push(p));
    face.centerPoly = out;
  }
  return face.centerPoly;
}

export function faceKey(codes: readonly number[]): string {
  return [...codes]
    .sort((a, b) => a - b)
    .map((c) => `${heSegment(c)}${heBackward(c) ? '-' : '+'}`)
    .join(',');
}

export function faceBoundary(face: Face): BlockBoundaryEdge[] {
  const n = face.codes.length;
  return face.codes.map((c, i) => ({
    segmentId: heSegment(c),
    side: heBackward(c) ? 'right' : 'left',
    from: face.nodes[(i - 1 + n) % n]!,
    to: face.nodes[i]!,
  }));
}

// ---------- 红线轮廓 ----------

const xy = (p: { readonly x: number; readonly y: number }): Vec2 => ({ x: p.x, y: p.y });

/**
 * 相邻两条臂之间的转角外缘：从 a（逆时针方向在前）左侧人行道起点的外缘点到 b 右侧的，含两端。
 * 普通路口取路口几何的 cornerEdges（与人行道转角外边界、没有人行道时与车行道路缘同一条线）；
 * 退化的路口和延续节点用直线（延续节点两点重合）。按弯道画的路口沿弯道最外两侧元素的外缘。
 */
function cornerEdge(j: JunctionGeometry, a: JunctionArm, b: JunctionArm): Vec2[] {
  const from = xy(a.sidewalkStartLeft.outer);
  const to = xy(b.sidewalkStartRight.outer);
  if (j.kind !== 'junction' || j.degraded) return [from, to];
  if (j.bend) {
    const s = j.bend.surfaces;
    for (const edge of [s[0]!.left, s[s.length - 1]!.right]) {
      const m = edge.length - 1;
      if (samePoint(edge[0]!, from) && samePoint(edge[m]!, to)) return edge.map(xy);
      if (samePoint(edge[m]!, from) && samePoint(edge[0]!, to)) return [...edge].reverse().map(xy);
    }
  }
  const i = j.arms.indexOf(a);
  const edge = i >= 0 ? j.cornerEdges[i] : undefined;
  if (edge && edge.length >= 2) return edge.map(xy);
  return [from, to];
}

/**
 * 节点处从到达臂（右侧人行道起点外缘点）到离开臂（左侧的）的红线，顺时针绕过中间的臂。
 * 中间的臂是不参与围合的道路（坡道、高架）：红线横穿它们的端口。
 * 只有一条臂的断头路：端口横线。
 */
function junctionPath(out: Vec2[], j: JunctionGeometry, arms: readonly JunctionArm[], inIdx: number, outIdx: number): void {
  const n = arms.length;
  if (n === 1) {
    out.push(arms[0]!.portRight, arms[0]!.portLeft);
    return;
  }
  let k = inIdx;
  out.push(arms[k]!.sidewalkStartRight.outer);
  for (;;) {
    const k2 = (k - 1 + n) % n;
    const c = cornerEdge(j, arms[k2]!, arms[k]!);
    for (let i = c.length - 2; i >= 0; i--) out.push(c[i]!);
    if (k2 === outIdx) return;
    out.push(arms[k2]!.sidewalkStartRight.outer);
    k = k2;
  }
}

/**
 * 面的红线轮廓：沿每条半边取路段面向该面一侧的外缘，在节点处接上转角 / 端口横线。
 * 收集时直接引用几何缓存里的 Vec3（按 Vec2 使用），清理后只复制保留下来的点。
 */
export function buildFaceRing(src: BlockSource, face: Face): FaceRing | null {
  const pts: Vec2[] = [];
  const n = face.codes.length;
  for (let i = 0; i < n; i++) {
    const c = face.codes[i]!;
    const sid = heSegment(c);
    const g = src.getSegmentGeometry(sid)!;
    if (heBackward(c)) {
      const edge = g.surfaces[g.surfaces.length - 1]!.right;
      for (let k = edge.length - 1; k >= 0; k--) pts.push(edge[k]!);
    } else {
      for (const p of g.surfaces[0]!.left) pts.push(p);
    }
    const node = face.nodes[i]!;
    const j = src.getJunction(node)!;
    const arms = j.arms;
    const inIdx = armIndex(arms, sid, heBackward(c) ? 'start' : 'end');
    const next = face.codes[(i + 1) % n]!;
    const outIdx = armIndex(arms, heSegment(next), heBackward(next) ? 'end' : 'start');
    junctionPath(pts, j, arms, inIdx, outIdx);
  }
  const ring = cleanRing(pts).map(xy);
  if (ring.length < 3) return null;
  const area = signedArea(ring);
  if (face.bounded ? area <= 0 : area >= 0) return null;
  if (isSelfIntersecting(ring)) return null;
  return { points: ring, area, bounds: ringBounds(ring) };
}

function samePoint(a: Vec2, b: Vec2): boolean {
  return Math.abs(a.x - b.x) <= 1e-6 && Math.abs(a.y - b.y) <= 1e-6;
}

export function faceRing(src: BlockSource, face: Face): FaceRing | null {
  if (face.ring === undefined) face.ring = buildFaceRing(src, face);
  return face.ring;
}
