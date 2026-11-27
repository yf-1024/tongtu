import type { SegmentGeometry, SurfaceStrip } from '../../core/geometry/types';
import type { Vec3 } from '../../core/math/types';
import type { LaneDirection } from '../../core/network/types';
import { elementLook } from '../roads/palette';
import { curbPostOffset } from './approachPost';
import type { LaneReductionSide } from './signTextures';

// "注意车道数变少"标志（docs/modules/junction-signs.md"注意车道数变少"，决策记录"变宽相接"）：变宽点收掉车道时，立在渐变段起点再往上游 M 处
// （SegmentGeometry.tapers[].signStation，M 按 GB 51038-2015 第 8.18.2 条；超出较宽路段时在上游路段的 laneReductionSigns 里），
// 车辆前进方向的右侧（第 4.3.1 条），与进口道的让行标志同一规则（approachPost.ts）：有人行道时站在人行道上、离车行道边缘 0.8 m，
// 没有人行道时站在路面外（快速路在护栏外）。

export interface LaneReductionSignPlacement {
  /** 立柱底部。 */
  readonly base: Vec3;
  /** 收掉车道的一侧（驾驶员看标志时），决定标志图形朝哪边收窄。 */
  readonly side: LaneReductionSide;
}

/** 路段里每个有车道收掉的渐变段、每个收掉车道的行驶方向一根立柱；下游变宽点的标志落在这条路段上时也在这里。 */
export function laneReductionSignPlacements(seg: SegmentGeometry): LaneReductionSignPlacement[] {
  const out: LaneReductionSignPlacement[] = [];
  for (const t of seg.tapers) {
    if (t.signStation === null) continue;
    for (const dir of t.dropDirections) {
      // 收掉的车道向左并入，就是右侧的车道没了
      const drop = seg.transitionLanes.find((l) => l.end === t.end && l.kind === 'drop' && seg.lanes[l.laneIndex]?.direction === dir);
      const side: LaneReductionSide = drop?.toward === 'right' ? 'left' : 'right';
      const base = roadsidePoint(seg, t.signStation, dir);
      if (base) out.push({ base, side });
    }
  }
  for (const s of seg.laneReductionSigns ?? []) {
    const base = roadsidePoint(seg, s.station, s.direction);
    if (base) out.push({ base, side: s.side });
  }
  return out;
}

/**
 * 弧长 s 处、按 dir 方向行驶时右侧路边的立柱位置：forward 是路段右侧（最右一条条带），backward 是左侧。
 * 最外面是人行道时站在人行道上（离车行道边缘 curbPostOffset），否则站在路面外缘外 curbPostOffset。
 * 最外侧条带要与采样点一一对应（有三角区裁剪的条带对不上时取不到，返回 null）；内侧用来定朝外方向，被裁剪的跳过。
 */
export function roadsidePoint(seg: SegmentGeometry, s: number, dir: LaneDirection, onDeck = false): Vec3 | null {
  const st = seg.stations;
  const n = st.length;
  if (n < 2 || seg.surfaces.length === 0) return null;
  const strips = seg.surfaces;
  const outerStrip = dir === 'forward' ? strips[strips.length - 1]! : strips[0]!;
  // 三角区一侧被裁剪的条带点数少于采样点数（匝道在合流节点处）；最外侧条带被裁剪时不立，内侧的跳过
  const ordered = dir === 'forward' ? strips : [...strips].reverse();
  const innerStrip = ordered.find((p) => p.left.length === n && p.right.length === n);
  if (!innerStrip) return null;
  // 面向行驶方向看的外缘、内缘（右侧）
  const outerEdge = (p: SurfaceStrip) => (dir === 'forward' ? p.right : p.left);
  const innerEdge = (p: SurfaceStrip) => (dir === 'forward' ? p.left : p.right);
  const outer = outerEdge(outerStrip);
  const far = innerEdge(innerStrip);
  if (outer.length !== n || far.length !== n) return null;
  let i = 0;
  while (i < n - 2 && st[i + 1]! < s) i++;
  const span = st[i + 1]! - st[i]!;
  const f = span > 1e-9 ? Math.min(1, Math.max(0, (s - st[i]!) / span)) : 0;
  const lerp = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f });
  const at = (line: readonly Vec3[]) => lerp(line[i]!, line[i + 1]!);
  const o = at(outer);
  const q = at(far);
  // 指向路外的水平单位向量
  const dx = o.x - q.x;
  const dy = o.y - q.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  if (!onDeck && outerStrip.element.kind === 'sidewalk') {
    const curbLine = innerEdge(outerStrip);
    if (curbLine.length === n) {
      const curb = at(curbLine);
      const offset = curbPostOffset(Math.hypot(o.x - curb.x, o.y - curb.y));
      // 站在人行道上时立柱底部在人行道面上
      const onWalk = Math.hypot(o.x - curb.x, o.y - curb.y) > offset;
      const z = curb.z + (onWalk ? elementLook(outerStrip.element).height : 0);
      return { x: curb.x + ux * offset, y: curb.y + uy * offset, z };
    }
  }
  // 高架桥面上没有路外可站，立在最外侧条带（护栏）中线上
  const offset = onDeck ? -0.25 : curbPostOffset(0);
  return { x: o.x + ux * offset, y: o.y + uy * offset, z: o.z };
}
