import type { Vec2, Vec3 } from '../math/types';
import { leftNormal, neg } from '../math/vec';
import { GORE_OUTLINE_WIDTH } from '../network/rampConstants';
import { CROSSWALK_OFFSET, RING_ISLAND_BASE_GAP, RING_ISLAND_MAX_LENGTH, RING_ISLAND_MIN_LENGTH, RING_ISLAND_TIP_GAP, RING_ISLAND_WIDTH } from './constants';
import { junctionCrossings } from './crossings';
import { endFrame, lateralPoint } from './frames';
import { goreChevrons } from './goreChevrons';
import type { JunctionLayout } from './junctionLayout';
import { armLaneTable } from './laneConnections';
import type { Marking, RingIslandStrip } from './types';

// 环岛进口臂的分向岛导流线（docs/modules/roundabout-render.md）：臂是双向道路时，在人行横道和环道边缘之间、
// 两个方向的车道之间画一个三角形导流线区（白色边缘线加 V 形线），第一版不做实体岛。

/** 环岛进口臂的导流线标线；不是环岛进口臂、臂不是双向道路、放不下时为空。 */
export function ringIslandMarkings(layout: JunctionLayout): Marking[] {
  const out: Marking[] = [];
  const bands = junctionCrossings(layout).bands;
  layout.arms.forEach((a, i) => {
    const edge = layout.ringEdges[i];
    if (edge === null || edge === undefined) return;
    const lanes = armLaneTable(a);
    if (!lanes.some((l) => l.direction === 'forward') || !lanes.some((l) => l.direction === 'backward')) return;
    const frame = endFrame(a.curve, a.end, layout.cuts[i]!.cutback);
    const left = lateralPoint(frame, a.carriageLeftOffset, null);
    const right = lateralPoint(frame, a.carriageRightOffset, null);
    const origin: Vec2 = { x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 };
    const outward = a.end === 'start' ? frame.tangent : neg(frame.tangent);
    const inward = neg(outward);
    const lat = leftNormal(inward);
    // 深度：离端口、沿臂往环道方向的距离。环道边缘在节点前 edge 处，端口在节点前 cutback 处
    const ringDepth = layout.cuts[i]!.cutback - edge;
    const crossing = bands.find((b) => b.arm === i);
    const near = (crossing ? crossing.far : CROSSWALK_OFFSET) + RING_ISLAND_TIP_GAP;
    const far = ringDepth - RING_ISLAND_BASE_GAP;
    const start = Math.max(near, far - RING_ISLAND_MAX_LENGTH);
    const length = far - start;
    if (length < RING_ISLAND_MIN_LENGTH) return;
    const z = layout.surfaceZ;
    const at = (u: number, v: number): Vec3 => ({
      x: origin.x + inward.x * (start + u) + lat.x * v,
      y: origin.y + inward.y * (start + u) + lat.y * v,
      z,
    });
    const half = RING_ISLAND_WIDTH / 2;
    const outline = [at(0, 0), at(length, half), at(length, -half), at(0, 0)];
    out.push({ kind: 'gore-outline', color: 'white', width: GORE_OUTLINE_WIDTH, points: outline });
    // 三角区宽度从尖端 0 线性增到底边；v 从一侧边缘量起，换成相对臂中心的横向位置
    const us = [0, length];
    const ds = [0, RING_ISLAND_WIDTH];
    out.push(...goreChevrons({ kind: 'diverge', u: us, d: ds, toWorld: (u, v) => at(u, v - (ds[0]! + ((ds[1]! - ds[0]!) * u) / length) / 2) }));
  });
  return out;
}

/** 中心岛边缘（环道横断面最左侧的绿化带）的宽度，与 `ring-1`、`ring-2` 的第 1 个元素一致。 */
const ISLAND_RIM_WIDTH = 0.3;
/** 弧上相邻采样点的最大间距（米）。 */
const ISLAND_ARC_STEP = 1.5;

/**
 * 环道在这个路口里穿过的一段中心岛边缘：环道路段两头在路口端口处结束，路口里的车行道多边形没有这条绿化带，
 * 中心岛边缘就在这里断开，这里补上，使中心岛一圈连续。不是环道穿过的路口（两条环道臂一进一出）时为 null。
 */
export function ringIslandStrip(layout: JunctionLayout): RingIslandStrip | null {
  if (layout.kind !== 'junction') return null;
  const inArm = layout.arms.findIndex((a) => a.segment.ring !== undefined && a.end === 'end');
  const outArm = layout.arms.findIndex((a) => a.segment.ring !== undefined && a.end === 'start');
  if (inArm < 0 || outArm < 0) return null;
  const ring = layout.arms[inArm]!.segment.ring!;
  const angleOf = (i: number): number => {
    const a = layout.arms[i]!;
    const f = endFrame(a.curve, a.end, layout.cuts[i]!.cutback);
    return Math.atan2(f.point.y - ring.center.y, f.point.x - ring.center.x);
  };
  const from = angleOf(inArm);
  let sweep = angleOf(outArm) - from;
  while (sweep <= 0) sweep += 2 * Math.PI;
  if (sweep > Math.PI) return null;
  const inner = ring.islandRadius;
  const outer = inner + ISLAND_RIM_WIDTH;
  const steps = Math.max(1, Math.ceil((sweep * outer) / ISLAND_ARC_STEP));
  const z = layout.surfaceZ;
  const point = (r: number, k: number): Vec3 => {
    const t = from + (sweep * k) / steps;
    return { x: ring.center.x + r * Math.cos(t), y: ring.center.y + r * Math.sin(t), z };
  };
  const polygon: Vec3[] = [];
  for (let k = 0; k <= steps; k++) polygon.push(point(outer, k));
  for (let k = steps; k >= 0; k--) polygon.push(point(inner, k));
  return { polygon, radialEdges: [steps, 2 * steps + 1] };
}
