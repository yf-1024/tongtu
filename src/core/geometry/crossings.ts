import type { Vec2 } from '../math/types';
import { dot, leftNormal, length, neg, normalize, rightNormal, sub } from '../math/vec';
import type { RoadClass, SegmentId } from '../network/types';
import { crosswalkWidthFor } from './constants';
import { resolveConflicts } from './crossingConflicts';
import { crosswalkStripes, refugeBox } from './crossingMarkings';
import { refugesOf } from './crossingRefuge';
import { type Frame, type HalfPlane, edgeDepths, shapeOf } from './crossingShape';
import { cornerMid } from './corners';
import { endFrame, lateralPoint } from './frames';
import { cornerHasSidewalk } from './junctionArms';
import type { JunctionLayout } from './junctionLayout';
import { junctionOutlineShapes } from './junctionOutline';
import type { Marking, SegmentEnd } from './types';

export type { HalfPlane } from './crossingShape';

// 路口里的人行横道线（docs/modules/junction-markings.md"人行横道"）。
// 横道画在端口内侧的路口路面上，停止线和车辆停车点都不动。每条臂一条横道带：从端口往路口里依次是
// CROSSWALK_OFFSET、人行横道；横向伸到车行道多边形的边界（转角处人行道的内缘），
// 在转角处按分界线与相邻臂的横道带互相截断。
// 坐标：depth 是从端口沿臂往路口里的距离，lateral 是面向路口里看向左为正的横向位置。

/** 横道带一条臂的布局。 */
export interface CrossingBand {
  /** 臂在 layout.arms 里的序号。 */
  readonly arm: number;
  readonly segmentId: SegmentId;
  readonly end: SegmentEnd;
  /** 端口上车行道的中点。 */
  readonly origin: Vec2;
  /** 指向路口里的单位向量（与臂离开节点的方向相反）。 */
  readonly inward: Vec2;
  /** 人行横道近边、远边离端口的距离。 */
  readonly near: number;
  readonly far: number;
  /** 横道带在平面上的轮廓（近边、远边、两侧的车行道边界围成，再按两侧转角的分界线截断）。 */
  readonly outline: readonly Vec2[];
  /** 两侧转角的分界线：横道带只留在 dot(x − point, normal) ≥ 0 一侧。 */
  readonly cuts: readonly HalfPlane[];
}


export interface JunctionCrossings {
  /** 画了人行横道的臂，按 arms 的顺序。 */
  readonly bands: readonly CrossingBand[];
}

/** 横道带和排人行横道线要用的每条臂的坐标系（frames 与 bands 一一对应）。 */
interface Computed extends JunctionCrossings {
  readonly frames: readonly Frame[];
}

const NONE: Computed = { bands: [], frames: [] };

const CLASS_RANK: Readonly<Record<RoadClass, number>> = { local: 0, ramp: 0, collector: 1, arterial: 2, expressway: 3, highway: 3 };

export { crosswalkWidthFor } from './constants';


const crossingMemo = new WeakMap<JunctionLayout, Computed>();
const markingMemo = new WeakMap<JunctionLayout, readonly Marking[]>();

/**
 * 路口（kind 为 'junction'、≥ 3 条臂）的横道带；其他节点为空。同一个布局对象只算一次。
 * 相邻两条臂的横道带在转角处用这个转角的分界线（节点到转角路缘圆弧中点）互相截断，各留自己一侧；截断后仍然放不下时
 * （见 conflicts）依次：人行横道收窄到 3 m、去掉人行横道，每一步都先让道路等级低的臂。
 * 不排人行横道线：排线比定横道带范围慢得多，只要横道带范围的地方（待行区起点、规划检查）不用为它付出。
 */
export function junctionCrossings(layout: JunctionLayout): JunctionCrossings {
  return computed(layout);
}

function computed(layout: JunctionLayout): Computed {
  const memo = crossingMemo.get(layout);
  if (memo) return memo;
  const out = computeCrossings(layout);
  crossingMemo.set(layout, out);
  return out;
}

/** 路口的人行横道线（每条横道带一组）；同一个布局对象只算一次。 */
export function crosswalkMarkings(layout: JunctionLayout): readonly Marking[] {
  const memo = markingMemo.get(layout);
  if (memo) return memo;
  const { bands, frames } = computed(layout);
  const z = layout.surfaceZ;
  const out: Marking[] = [];
  bands.forEach((b, k) => {
    const f = frames[k]!;
    const a = layout.arms[b.arm]!;
    const length = Math.abs(a.carriageRightOffset - a.carriageLeftOffset);
    // 横道横向 x 从右端量起，横向 u 相对端口中点、向左为正：u = x − 长度 / 2
    const skips = refugesOf(a, length).map((r): [number, number] => [r.from - length / 2, r.to - length / 2]);
    out.push(...crosswalkStripes(f, b.near, b.far, z, skips));
    for (const [lo, hi] of skips) out.push(...refugeBox(f, b.near, b.far, lo, hi, z));
  });
  markingMemo.set(layout, out);
  return out;
}

/**
 * 路段人行横道（2 条臂、横道带居中）：只有一条横道带，记在 arms[0] 名下，近边、远边按 arms[0] 的端口量。
 * 两条臂各退让 CROSSWALK_OFFSET + 横道宽 / 2，从 arms[1] 的端口量，横道带是同一块地方。没有人行道时不画。
 */
function computeMidCrossing(layout: JunctionLayout): Computed {
  const { arms } = layout;
  const width = cornerHasSidewalk(arms, 0) && cornerHasSidewalk(arms, 1) ? layout.crossing!.width : 0;
  const polygon = junctionOutlineShapes(layout)[0];
  if (width === 0 || !polygon || polygon.length < 3) return NONE;
  const a = arms[0]!;
  const frame = endFrame(a.curve, a.end, layout.cuts[0]!.cutback);
  const left = lateralPoint(frame, a.carriageLeftOffset, null);
  const right = lateralPoint(frame, a.carriageRightOffset, null);
  const origin = { x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 };
  const inward = a.end === 'start' ? neg(frame.tangent) : frame.tangent;
  const same = (p: Vec2, q: Vec2) => Math.abs(p.x - q.x) < 1e-9 && Math.abs(p.y - q.y) < 1e-9;
  const portEdges = new Map<number, number>();
  for (let k = 0; k < polygon.length; k++) {
    const p = polygon[k]!;
    const q = polygon[(k + 1) % polygon.length]!;
    if (same(p, right) && same(q, left)) portEdges.set(k, 0);
  }
  const f: Frame = {
    index: 0,
    origin,
    inward,
    lat: leftNormal(inward),
    polygon,
    depths: edgeDepths(polygon, origin, inward),
    portEdges,
    cuts: [],
    adjacent: new Set([1]),
    memo: new Map(),
    crossings: new Map(),
  };
  const s = shapeOf(f, width);
  if (!s || s.invalid) return NONE;
  const band: CrossingBand = { arm: 0, segmentId: a.segmentId, end: a.end, origin, inward, near: s.near, far: s.far, outline: s.outline, cuts: [] };
  return { bands: [band], frames: [f] };
}

function computeCrossings(layout: JunctionLayout): Computed {
  const { arms } = layout;
  const n = arms.length;
  if (layout.kind !== 'junction') return NONE;
  if (layout.crossing) return computeMidCrossing(layout);
  if (n < 3) return NONE;
  const polygon = junctionOutlineShapes(layout)[0];
  if (!polygon || polygon.length < 3) return NONE;
  const ports = arms.map((a, i) => {
    const frame = endFrame(a.curve, a.end, layout.cuts[i]!.cutback);
    const miter = layout.miters[i] ?? null;
    return {
      frame,
      left: lateralPoint(frame, a.carriageLeftOffset, miter),
      right: lateralPoint(frame, a.carriageRightOffset, miter),
      outward: a.end === 'start' ? frame.tangent : neg(frame.tangent),
    };
  });
  const same = (p: Vec2, q: Vec2) => Math.abs(p.x - q.x) < 1e-9 && Math.abs(p.y - q.y) < 1e-9;
  const portEdges = new Map<number, number>();
  for (let k = 0; k < polygon.length; k++) {
    const a = polygon[k]!;
    const b = polygon[(k + 1) % polygon.length]!;
    const i = ports.findIndex((p) => same(a, p.right) && same(b, p.left));
    if (i >= 0) portEdges.set(k, i);
  }
  const origins = ports.map((p) => ({ x: (p.left.x + p.right.x) / 2, y: (p.left.y + p.right.y) / 2 }));
  // 转角 c（臂 c 与臂 c+1 之间）的分界线：节点到这个转角路缘圆弧中点的直线（corners.ts 的 cornerMid）
  const node = layout.node.position;
  const cornerCuts = ports.map((_, c) => {
    const j = (c + 1) % n;
    const mid = cornerMid(arms[c]!, layout.cuts[c]!.cutback, arms[j]!, layout.cuts[j]!.cutback, layout.curbs[c] ?? null);
    const along = sub(mid, node);
    if (length(along) < 1e-6) return null;
    let normal = rightNormal(normalize(along));
    if (dot(sub(origins[c]!, node), normal) < 0) normal = neg(normal);
    return { point: { x: node.x, y: node.y }, normal, ahead: normalize(along) };
  });
  const frames: Frame[] = ports.map((p, i) => {
    const inward = neg(p.outward);
    const prev = (i + n - 1) % n;
    const next = (i + 1) % n;
    const cuts: (HalfPlane & { other: number; ahead: Vec2 })[] = [];
    const own = cornerCuts[i];
    if (own) cuts.push({ ...own, other: next });
    const before = cornerCuts[prev];
    if (before) cuts.push({ point: before.point, normal: neg(before.normal), other: prev, ahead: before.ahead });
    return {
      index: i,
      origin: origins[i]!,
      inward,
      lat: leftNormal(inward),
      polygon,
      depths: edgeDepths(polygon, origins[i]!, inward),
      portEdges,
      cuts,
      adjacent: new Set([prev, next]),
      memo: new Map(),
      crossings: new Map(),
    };
  });
  // 玩家删掉的臂不画；挪过的臂近边往路口里移（RoadNode.crosswalkEdits）
  const edit = (i: number) => layout.node.crosswalkEdits?.find((e) => e.segment === arms[i]!.segmentId);
  const shifts = arms.map((_, i) => edit(i)?.shift ?? 0);
  // 辅路接入口只在横路上画人行横道，主路和对侧辅路连续通过、不画
  const sj = layout.sideJoin;
  const widths = arms.map((a, i) =>
    (!sj || i === sj.cross) && !edit(i)?.removed && cornerHasSidewalk(arms, i) && cornerHasSidewalk(arms, (i + n - 1) % n)
      ? crosswalkWidthFor(a.crossSection.roadClass)
      : 0,
  );
  // 接入口的横道带只受开口路面边界限制：没有转角，不按转角分界线截
  if (sj) for (let i = 0; i < n; i++) frames[i] = { ...frames[i]!, cuts: [] };
  // 分界线是从节点出发、经过转角圆弧中点的射线：横道带在分界线反向延长线（节点背后）一侧的部分不截。锐角路口里端口离节点很远、
  // 节点不在两条臂之间时会出现这种情况（例如 wye 里与锐角相对的那条臂）。按初始配置的横道带判断，节点背后的就不用这条分界线
  for (const [i, f] of frames.entries()) {
    const whole = shapeOf({ ...f, cuts: [] }, widths[i]!, shifts[i]!);
    const pts = whole?.outline ?? [];
    const kept = f.cuts.filter((c) => {
      const cut = pts.filter((p) => dot(sub(p, c.point), c.normal) < -1e-9);
      return cut.length === 0 || cut.some((p) => dot(sub(p, c.point), c.ahead) > 0);
    });
    frames[i] = { ...f, cuts: kept };
  }
  // 端口离节点很近（匝道相切落地、斜接支路使主干路臂退让只有 2 m）时，分界线几乎与横道近边平行，把近边截得接不到路缘。
  // 这样的分界线先不用：横道带保持完整，与相邻臂是否相交交给下面的逐级让判断
  for (let i = 0; i < n; i++) {
    if (widths[i] === 0) continue;
    for (;;) {
      const blocked = shapeOf(frames[i]!, widths[i]!, shifts[i]!)!.blocked;
      if (blocked === null) break;
      frames[i] = { ...frames[i]!, cuts: frames[i]!.cuts.filter((c) => c.other !== blocked) };
    }
  }
  const shapes = widths.map((w, i) => shapeOf(frames[i]!, w, shifts[i]!));
  resolveConflicts(
    shapes,
    widths,
    (i) => CLASS_RANK[arms[i]!.crossSection.roadClass] ?? 0,
    (i) => shapeOf(frames[i]!, widths[i]!, shifts[i]!),
  );
  const bands: CrossingBand[] = [];
  const kept: Frame[] = [];
  shapes.forEach((s, i) => {
    if (!s || s.invalid || s.spill !== null) return;
    const f = frames[i]!;
    const arm = arms[i]!;
    bands.push({
      arm: i,
      segmentId: arm.segmentId,
      end: arm.end,
      origin: f.origin,
      inward: f.inward,
      near: s.near,
      far: s.far,
      outline: s.outline,
      cuts: f.cuts.map((c) => ({ point: c.point, normal: c.normal })),
    });
    kept.push(f);
  });
  return { bands, frames: kept };
}

