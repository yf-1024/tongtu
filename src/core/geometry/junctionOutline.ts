import type { Vec2 } from '../math/types';
import type { CurveFrame } from '../math/curve';
import { convexHull, isSelfIntersecting, signedArea } from '../math/polygon';
import { neg } from '../math/vec';
import { type BendShape, armElementCentre, buildBend, travelIndex } from './bend';
import type { BendSide } from './sideOpening';
import { CROSSWALK_OFFSET } from './constants';
import { hasWalk } from './corners';
import { endFrame, lateralPoint } from './frames';
import { type ArmContext, throughBend } from './junctionArms';
import { junctionCornerShapes } from './junctionCorners';
import type { JunctionLayout } from './junctionLayout';
import type { Miter } from './types';

export interface Port {
  readonly frame: CurveFrame;
  readonly direction: Vec2;
  readonly outerLeft: Vec2;
  readonly outerRight: Vec2;
  readonly carriageLeft: Vec2;
  readonly carriageRight: Vec2;
}

export function makePort(arm: ArmContext, cutback: number, miter: Miter | null): Port {
  const frame = endFrame(arm.curve, arm.end, cutback);
  return {
    frame,
    direction: arm.end === 'start' ? frame.tangent : neg(frame.tangent),
    outerLeft: lateralPoint(frame, arm.outerLeftOffset, miter),
    outerRight: lateralPoint(frame, arm.outerRightOffset, miter),
    carriageLeft: lateralPoint(frame, arm.carriageLeftOffset, miter),
    carriageRight: lateralPoint(frame, arm.carriageRightOffset, miter),
  };
}

function pushDistinct(out: Vec2[], p: Vec2): void {
  const last = out[out.length - 1];
  if (last && Math.abs(last.x - p.x) < 1e-9 && Math.abs(last.y - p.y) < 1e-9) return;
  out.push(p);
}

function closeRing(ring: Vec2[]): Vec2[] {
  while (ring.length > 1) {
    const a = ring[0]!;
    const b = ring[ring.length - 1]!;
    if (Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9) ring.pop();
    else break;
  }
  return ring;
}

interface Outlines {
  readonly polygon: Vec2[];
  readonly sidewalkCorners: Vec2[][];
  /** 圆角形状不合法，退化成了直线转角或凸包（规划时会拒绝产生这种情况的修路）。 */
  readonly degraded: boolean;
  /** 同一条路的转弯（见 bendShape）：polygon 是车行道部分，sidewalkCorners 是两侧人行道条带；其他路口为 null。 */
  readonly bend: BendShape | null;
}

function validRing(ring: readonly Vec2[]): boolean {
  return ring.length >= 3 && signedArea(ring) > 1e-9 && !isSelfIntersecting(ring);
}

/**
 * 车行道多边形（逆时针依次连接每条臂的车行道右、左端口点，相邻臂之间做圆角）和人行道转角。
 * 圆角形状不合法时（极端的宽度差 + 折角，通常是删路后留下的），依次退化为直线转角、端口点凸包，
 * 保证输出总是简单多边形。
 */
const outlineMemo = new WeakMap<JunctionLayout, Outlines>();

export function junctionOutlines(layout: JunctionLayout, ports: readonly Port[]): Outlines {
  // 同一个布局对象的轮廓只算一次（规划时形状检查和重叠检查都要用）
  const memo = outlineMemo.get(layout);
  if (memo) return memo;
  const o = computeOutlines(layout, ports);
  outlineMemo.set(layout, o);
  return o;
}

function computeOutlines(layout: JunctionLayout, ports: readonly Port[]): Outlines {
  // 辅路接入口：开口路面是车行道多边形，转角人行道另画，条带是直通两臂之间的弯道
  const sj = layout.sideJoin;
  if (sj) {
    return { polygon: sj.openingPolygon.map((p) => ({ x: p.x, y: p.y })), sidewalkCorners: sj.corners.map((c) => c.map((p) => ({ x: p.x, y: p.y }))), degraded: false, bend: sj.bend };
  }
  const bend = bendShape(layout, ports);
  if (bend) return { polygon: [...bend.polygon], sidewalkCorners: [...bend.sidewalks], degraded: false, bend };
  const fillet = buildOutlines(layout, ports, true);
  if (validRing(fillet.polygon) && fillet.sidewalkCorners.every((c) => !isSelfIntersecting(c))) {
    return { ...fillet, degraded: false, bend: null };
  }
  const straight = buildOutlines(layout, ports, false);
  if (validRing(straight.polygon)) {
    return { polygon: straight.polygon, sidewalkCorners: straight.sidewalkCorners.filter((c) => !isSelfIntersecting(c)), degraded: true, bend: null };
  }
  // 最后的退路：所有端口外缘点（含人行道）的凸包，人行道并入车行道多边形。
  // 用外缘点是为了让每条臂的整个端口都落在凸包边界上，不压住臂上的路面
  const pts: Vec2[] = [];
  for (const p of ports) pts.push(p.outerRight, p.outerLeft);
  return { polygon: convexHull(pts), sidewalkCorners: [], degraded: true, bend: null };
}

function buildOutlines(layout: JunctionLayout, ports: readonly Port[], rounded: boolean): Omit<Outlines, 'degraded' | 'bend'> {
  const { arms } = layout;
  const ring: Vec2[] = [];
  const sidewalkCorners: Vec2[][] = [];
  const n = arms.length;
  const shapes = rounded ? junctionCornerShapes(layout) : [];
  for (let i = 0; i < n; i++) {
    const p = ports[i]!;
    const q = ports[(i + 1) % n]!;
    pushDistinct(ring, p.carriageRight);
    pushDistinct(ring, p.carriageLeft);
    const shape = shapes[i];
    const fillet = shape ? shape.inner : [p.carriageLeft, q.carriageRight];
    for (let k = 1; k < fillet.length - 1; k++) pushDistinct(ring, fillet[k]!);
    // 转角 = 外缘 + 车行道边缘（反向）围成的环
    let c: Vec2[] | null;
    if (shape) c = shape.ring ? [...shape.ring] : null;
    else if (hasWalk(arms[i]!, 'left') || hasWalk(arms[(i + 1) % n]!, 'right')) c = [p.outerLeft, q.outerRight, q.carriageRight, p.carriageLeft];
    else c = null;
    if (!c) continue;
    const cleaned: Vec2[] = [];
    for (const v of c) pushDistinct(cleaned, v);
    closeRing(cleaned);
    if (cleaned.length < 3) continue;
    const area = signedArea(cleaned);
    if (Math.abs(area) <= 1e-6) continue;
    if (area < 0) cleaned.reverse();
    sidewalkCorners.push(cleaned);
  }
  closeRing(ring);
  return { polygon: ring, sidewalkCorners };
}

/** 路口的平面轮廓（车行道多边形 + 人行道转角，二维），分合流节点是三角区，其他类型返回空数组。规划时做重叠检查用。 */
/** 路口画成弯道（bendShape）：路段的各元素条带接着画下去。 */
export function junctionDrawnAsBend(layout: JunctionLayout): boolean {
  if (layout.kind !== 'junction' || layout.arms.length !== 2) return false;
  const ports = layout.arms.map((a, i) => makePort(a, layout.cuts[i]!.cutback, layout.miters[i]!));
  return junctionOutlines(layout, ports).bend !== null;
}

export function junctionOutlineShapes(layout: JunctionLayout): Vec2[][] {
  if (layout.gore) {
    const flat = (pts: readonly { x: number; y: number }[]) => pts.map((p) => ({ x: p.x, y: p.y }));
    return [flat(layout.gore.polygon)];
  }
  if (layout.kind !== 'junction') return [];
  const ports = layout.arms.map((a, i) => makePort(a, layout.cuts[i]!.cutback, layout.miters[i]!));
  const o = junctionOutlines(layout, ports);
  return [o.polygon, ...o.sidewalkCorners];
}

/**
 * 2 条臂、横断面接得上（穿过节点时元素一致）、折角 ≥ 10° 的路口是同一条路的转弯，按弯道画（bend.ts）；
 * 掉头开口（折角 < 10°）同样按元素条带画，对向车道之间的分隔带在开口里换成路面。
 * 带端点偏移、附加车道的臂和首尾在同一节点的环不算：这些情况少见，端口元素位置另有规则，仍画成一整块路口路面。
 * 弯道做不出来或轮廓不合法时也按普通路口画。
 */
function bendShape(layout: JunctionLayout, ports: readonly Port[]): BendShape | null {
  if (layout.kind !== 'junction' || layout.arms.length !== 2) return null;
  const [a, b] = layout.arms as [ArmContext, ArmContext];
  if (a.segmentId === b.segmentId || a.shift !== undefined || b.shift !== undefined) return null;
  // 主辅路进出口的附加车道在 junctionLayout 里已给两臂补成相同的槽位，元素个数相同
  const hasAux = (x: ArmContext) => x.profile.firstAuxLane < x.profile.lanes.length;
  if (!layout.side && (hasAux(a) || hasAux(b) || throughBend(a, b) === null)) return null;
  const o = layout.opening;
  // 路段横道：和不能掉头的开口一样，所有实体分隔带在节点范围内换成路面；横道带里不画纵向分界线
  const opening = o ? { forward: o.from.includes(0), backward: o.from.includes(1) } : layout.crossing ? { forward: false, backward: false, allMedians: true } : undefined;
  const gap = layout.crossing ? { from: CROSSWALK_OFFSET, to: CROSSWALK_OFFSET + layout.crossing.width } : undefined;
  // 主辅路进出口：车道横向位置从路段坐标系换到弯道坐标系（arms[0] → arms[1]，向右为正）
  const sign = b.end === 'start' ? 1 : -1;
  const sd = layout.side;
  let side: BendSide | undefined;
  if (sd) {
    const slots = sd.slots;
    // 统一元素序号（组合横断面元素顺序）→ 弯道元素序号：槽位处有车道时取车道元素
    const uOf = (x: number) => x + (slots ? [slots.main, slots.side].filter((y): y is number => y !== null && y < x).length : 0);
    const slotOf = (armIndex: number): number | null =>
      sd.speedChange?.arm === armIndex ? (slots?.main ?? null) : sd.sideLane?.arm === armIndex ? (slots?.side ?? null) : null;
    const laneSide = (armIndex: number) => {
      const slot = slotOf(armIndex);
      if (slot === null) return null;
      const u = uOf(slot);
      const arm = layout.arms[armIndex]!;
      return { y: armElementCentre(arm, armIndex as 0 | 1, u), element: travelIndex(arm, armIndex as 0 | 1, u) };
    };
    const fromSide = laneSide(sd.upstream);
    const toSide = laneSide(1 - sd.upstream);
    const sc = sd.speedChange;
    side = {
      fromY: fromSide?.y ?? sign * sd.from.offset,
      toY: toSide?.y ?? sign * sd.to.offset,
      forward: sd.upstream === 0,
      ...(fromSide ? { fromElement: fromSide.element } : {}),
      ...(toSide ? { toElement: toSide.element } : {}),
      ...(sc ? { auxAtFrom: sc.arm === sd.upstream } : {}),
      ...(!sc && !sd.sideLane ? { channel: sd.exit ? ('exit' as const) : ('entry' as const) } : {}),
    };
  }
  const shape = buildBend([a, b], [ports[0]!.frame, ports[1]!.frame], layout.surfaceZ, opening, gap, side);
  if (!shape) return null;
  if (!validRing(shape.polygon) || shape.sidewalks.some((c) => !validRing(c))) return null;
  return shape;
}
