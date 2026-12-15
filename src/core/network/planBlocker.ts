import type { JunctionLayout } from '../geometry/junctionLayout';
import { convexHull } from '../math/polygon';
import type { Vec2 } from '../math/types';
import { projectOnPolyline } from '../math/polyline';
import type { NodeId, SegmentId } from './types';
import { type NetworkView, segmentElevationAt } from './view';

/**
 * 规划被拒时挡住它的那一处冲突（只给最近、最直接的一处）：预览在地图上圈出它，标签写 text。
 * 只在拒绝原因是"和某个对象靠得太近"时给；交角太小这类没有对象的拒绝只有文字。
 */
export interface PlanBlocker {
  /** 冲突对象：已有的路口（节点）或路段；路口是已有的还是新路带出来的都按它所在的位置圈出。 */
  readonly object: { readonly kind: 'node'; readonly id: NodeId } | { readonly kind: 'segment'; readonly id: SegmentId };
  /** 圈的圆心（地图坐标）和半径（米）。 */
  readonly position: Vec2;
  readonly radius: number;
  /** 冲突对象在 position 处的路面高程（米）；圈画抬到这个高度，高架上的冲突不会画到地面。查不到时缺省，按地面高度画。 */
  readonly elevation?: number;
  /** 差多少米（向上取到 0.1 m）；放不下的原因不是水平距离（净空不足、敞开槽）时为 null。 */
  readonly amount: number | null;
  /** 建议往哪挪（单位向量，地图坐标）；挪一挪解决不了或方向不唯一时为 null。 */
  readonly direction: Vec2 | null;
  /** 面向玩家的一行短句：写挡住了什么，不含内部编号。 */
  readonly text: string;
  /** 悬停说明：差值、往哪挪、规范条文和办法；没有补充时为缺省。 */
  readonly detail?: string;
}

const COMPASS = ['东', '东北', '北', '西北', '西', '西南', '南', '东南'] as const;

/** 地图方位名：x 向东、y 向北，取最近的八个方位。 */
export function compassName(dir: Vec2): string {
  const k = Math.round(Math.atan2(dir.y, dir.x) / (Math.PI / 4));
  return COMPASS[((k % 8) + 8) % 8]!;
}

/** 向上取到 0.1 m：按这个数挪一定够。 */
export function ceilTenth(x: number): string {
  return (Math.ceil(x * 10 - 1e-6) / 10).toFixed(1);
}

function centroid(poly: readonly Vec2[]): Vec2 {
  let x = 0;
  let y = 0;
  for (const p of poly) {
    x += p.x;
    y += p.y;
  }
  return { x: x / poly.length, y: y / poly.length };
}

/** 方向 dir 的法向（单位向量）；dir 为零向量时返回 null。 */
export function normalOf(dir: Vec2): Vec2 | null {
  const len = Math.hypot(dir.x, dir.y);
  return len < 1e-9 ? null : { x: -dir.y / len, y: dir.x / len };
}

/** 多边形（取凸包）各边的法向。 */
export function edgeNormals(shape: readonly Vec2[]): Vec2[] {
  const poly = shape.length > 3 ? convexHull([...shape]) : shape;
  const out: Vec2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const n = normalOf({ x: poly[(i + 1) % poly.length]!.x - poly[i]!.x, y: poly[(i + 1) % poly.length]!.y - poly[i]!.y });
    if (n) out.push(n);
  }
  return out;
}

/**
 * 两个多边形沿哪个方向、挪多远才分得开：只试给定的几条轴，取投影重叠最小的一条。
 * mover 往返回的 dir 挪 depth 米就和 fixed 不再重叠；某条轴上投影不重叠（本来就没压上）时返回 null。
 * 路面是沿路切成的小段四边形，它的短边（路的横断方向）不是"挪开"的方向，所以由调用方只给垂直于路的轴。
 * 轴由调用方给，所以 depth 对非凸的路口偏保守（可能比实际需要多一点，但一定够）。
 */
export function separation(mover: readonly Vec2[], fixed: readonly Vec2[], axes: readonly Vec2[]): { depth: number; dir: Vec2 } | null {
  if (mover.length < 3 || fixed.length < 3) return null;
  const cm = centroid(mover);
  const cf = centroid(fixed);
  let best: { depth: number; dir: Vec2 } | null = null;
  for (const n of axes) {
    let aMin = Infinity;
    let aMax = -Infinity;
    let bMin = Infinity;
    let bMax = -Infinity;
    for (const v of mover) {
      const d = v.x * n.x + v.y * n.y;
      aMin = Math.min(aMin, d);
      aMax = Math.max(aMax, d);
    }
    for (const v of fixed) {
      const d = v.x * n.x + v.y * n.y;
      bMin = Math.min(bMin, d);
      bMax = Math.max(bMax, d);
    }
    const overlap = Math.min(aMax, bMax) - Math.max(aMin, bMin);
    if (overlap <= 1e-9) return null;
    if (best === null || overlap < best.depth) {
      const sign = (cm.x - cf.x) * n.x + (cm.y - cf.y) * n.y >= 0 ? 1 : -1;
      best = { depth: overlap, dir: { x: n.x * sign, y: n.y * sign } };
    }
  }
  return best;
}

/** 路面重叠的冲突：mover 是新修（或被拖动）的一方，往 dir 挪 depth 米以上才让开 fixed。 */
export function overlapBlocker(
  object: PlanBlocker['object'],
  what: '道路' | '路口',
  overlap: readonly Vec2[],
  sep: { depth: number; dir: Vec2 },
  radius: number,
  position?: Vec2,
): PlanBlocker {
  const amount = ceilTenth(sep.depth);
  const to = compassName(sep.dir);
  const from = compassName({ x: -sep.dir.x, y: -sep.dir.y });
  return {
    object,
    position: position ?? centroid(overlap),
    radius,
    amount: Number(amount),
    direction: sep.dir,
    text: `与${from}侧${what}路面重叠`,
    detail: `重叠 ${amount} m：往${to}挪 ${amount} m 以上，或改为上跨 / 下穿`,
  };
}

/** 重叠净空不足、敞开槽这类挪不开的冲突：圈出对象，文字用规划已有的说明。 */
export function markBlocker(object: PlanBlocker['object'], position: Vec2, radius: number, text: string, detail?: string): PlanBlocker {
  return { object, position, radius, amount: null, direction: null, text, ...(detail !== undefined ? { detail } : {}) };
}

/**
 * 路口退让放不下（layout.cuts[].capped）：挑要加长最少的那一条臂，圈出路口，写那一侧路段还要加长多少。
 * 往那条臂离开路口的方向挪远（路段另一端往外拉）。
 */
export function cutbackBlocker(layout: JunctionLayout): PlanBlocker | null {
  let pick = -1;
  for (let i = 0; i < layout.cuts.length; i++) {
    const c = layout.cuts[i]!;
    if (!c.capped || c.grow === undefined) continue;
    if (pick < 0 || c.grow < layout.cuts[pick]!.grow!) pick = i;
  }
  if (pick < 0) return null;
  const arm = layout.arms[pick]!;
  const dir = arm.outward;
  const amount = ceilTenth(layout.cuts[pick]!.grow!);
  const what = layout.crossing ? '路段人行横道' : layout.opening ? '掉头开口' : layout.side ? '进出口' : '路口';
  const to = compassName(dir);
  const reach = Math.max(...layout.cuts.map((c) => c.cutback));
  return {
    object: { kind: 'node', id: layout.nodeId },
    position: layout.node.position,
    radius: Math.max(8, reach + 4),
    amount: Number(amount),
    direction: dir,
    text: `${to}侧路段长度不足，${what}无法布置`,
    detail: `还差 ${amount} m：往${to}挪远 ${amount} m 以上`,
  };
}

/** 路口形状无法生成（道路宽度或角度差异太大）：退让没被截断，算不出差多少米，只圈出路口并写原因。 */
export function shapeBlocker(layout: JunctionLayout, text: string, detail?: string): PlanBlocker {
  const reach = Math.max(0, ...layout.cuts.map((c) => c.cutback));
  return markBlocker({ kind: 'node', id: layout.nodeId }, layout.node.position, Math.max(8, reach + 4), text, detail);
}

/** 补上冲突对象所在处的路面高程（已有 elevation 的不改）：节点取节点高程，路段取 position 在中心线上投影处的高程。 */
export function withElevation(view: NetworkView, b: PlanBlocker): PlanBlocker {
  if (b.elevation !== undefined) return b;
  let z: number | undefined;
  if (b.object.kind === 'node') {
    z = view.getNode(b.object.id)?.elevation;
  } else {
    const seg = view.getSegment(b.object.id);
    const curve = view.getCurve(b.object.id);
    if (seg && curve) z = segmentElevationAt(view, seg, projectOnPolyline(curve.points, curve.stations, b.position).s, curve.length);
  }
  return z === undefined ? b : { ...b, elevation: z };
}
