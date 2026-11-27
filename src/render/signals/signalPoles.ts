import { STOP_LINE_SETBACK } from '../../core/geometry/constants';
import type { JunctionArm, JunctionGeometry, SegmentGeometry } from '../../core/geometry/types';
import type { Vec2, Vec3 } from '../../core/math/types';
import type { CrossSectionElement, SegmentId } from '../../core/network/types';

// 信号灯杆的候选位置（GB 14886-2016 第 7.1.3、7.4.1.1–7.4.1.3 条，附录 F 图 F.1、F.2、F.5、F.6、F.9、F.10）。
// 只用几何层的输出算位置，不建网格；从候选里挑哪一处、灯头不重叠的检查在 signalHeads.ts，网格在 SignalLights.ts。

/** 出口一侧的灯杆离路口端口（路缘切点、隔离带端头）沿臂往外的距离：第 7.4.1.2 条要求隔离带端头后 2 m 以内。 */
export const POLE_BACK = 1;
/**
 * 进口一侧（驶来车流的右侧）的柱式灯杆沿臂往外的距离：同一侧停止线后 1.5 m 处可能有禁行、让行标志立柱
 * （approachPost.ts），离开它 1.5 m，两根杆不挤在一处。
 */
export const NEAR_POLE_BACK = 3;
/** 路缘外是人行道或路面以外时，灯杆离车行道边缘的距离。 */
const CURB_OFFSET = 0.8;
/** 灯杆在 T 形路口对面路缘后的距离：第 7.4.1.3 条要求 2 m 以内。 */
const FAR_CURB_BACK = 1;
/** 比它窄的分隔带不当作机非隔离带立杆（第 7.4.1.2 条 e 项：隔离带较窄时改在人行道上立杆）。 */
const MIN_SEPARATOR_WIDTH = 1;
/** 悬臂长度的上限：再长就是门式或中心安装了。 */
const MAX_ARM = 12;
/** 悬臂短于它时改成柱式（灯头直接装在杆顶）。 */
const MIN_ARM = 1;
/**
 * 停止线到出口侧灯头的距离超过它时，进口右侧再加一组灯（第 7.4.1.1 c、7.4.1.2 c 条"停止线与信号灯的距离较远时
 * 可根据实际需要增设"）。条文没有给数值，取第 7.3.4 条（路段信号灯）和第 7.4.2.3 条（非机动车信号灯）的 50 m。
 */
export const NEAR_SIDE_DISTANCE = 50;

const EPS = 0.05;

export interface PolePlacement {
  /** 灯杆底部。 */
  readonly base: Vec3;
  /** 悬臂末端（灯头挂在这里）的水平位置；柱式安装时为 null，灯头在杆顶。 */
  readonly armEnd: Vec2 | null;
  /** 灯面朝向的方位角：对着驶来的车。 */
  readonly heading: number;
}

/** 臂上一侧（驶离或驶入车流的右侧）立杆的横向位置和这一侧机动车道的横向范围。 */
interface SidePost {
  readonly arm: JunctionArm;
  /** 横向坐标从路中心往这一侧外面为正；exit 为假时是驶入车流的右侧。 */
  readonly exit: boolean;
  /** 灯杆的横向位置。 */
  readonly post: number;
  /** 这一侧行驶方向的机动车道中心的横向位置。 */
  readonly lanes: number;
  /** 灯杆立在人行道上、这一侧人行道从端口外才开始（转角路缘弧起点在端口外）时，人行道起点离端口的距离；否则为 0。 */
  readonly walkBack: number;
}

interface Strip {
  readonly element: CrossSectionElement;
  /** 横向范围，从路中心往这一侧外面为正。 */
  readonly lo: number;
  readonly hi: number;
}

/** 面向离开节点的方向看的右侧单位向量。 */
function rightOf(d: Vec2): Vec2 {
  return { x: d.y, y: -d.x };
}

/**
 * 臂上某一侧的立杆位置。exit 为真时是驶离节点的车流的右侧（出口右侧），否则是驶向节点的车流的右侧（进口右侧）。
 * 这一侧有机非隔离带（机动车道外侧、非机动车道内侧、不是画线的分隔带）时立在隔离带上（第 7.4.1.2 条），
 * 否则立在最外侧车道和画线路肩的外面：外面是分隔带（绿化带、护栏）就立在它中间，是人行道或什么都没有就离路面边缘 CURB_OFFSET。
 * 这一侧没有这个方向的机动车道时为 null。
 */
function sidePost(arm: JunctionArm, seg: SegmentGeometry, exit: boolean): SidePost | null {
  const atStart = arm.end === 'start';
  const r = rightOf(arm.direction);
  // 横向坐标 v：从中心线往这一侧外面为正
  const side = exit ? 1 : -1;
  const leaving = atStart ? 'forward' : 'backward';
  const wanted = exit ? leaving : leaving === 'forward' ? 'backward' : 'forward';
  const c = arm.portCenter;
  const vOf = (p: Vec3) => side * ((p.x - c.x) * r.x + (p.y - c.y) * r.y);
  // 端口处每个横断面元素的横向范围；元素从路中心往这一侧外面排
  const strips: Strip[] = [];
  for (const s of seg.surfaces) {
    const k = atStart ? 0 : s.left.length - 1;
    const a = vOf(s.left[k]!);
    const b = vOf(s.right[k]!);
    strips.push({ element: s.element, lo: Math.min(a, b), hi: Math.max(a, b) });
  }
  strips.sort((x, y) => x.lo - y.lo);
  let motorLo = Infinity;
  let motorHi = -Infinity;
  let laneHi = -Infinity;
  for (const s of strips) {
    if (s.element.kind !== 'lane') continue;
    laneHi = Math.max(laneHi, s.hi);
    if (s.element.use === 'bike' || s.element.direction !== wanted) continue;
    motorLo = Math.min(motorLo, s.lo);
    motorHi = Math.max(motorHi, s.hi);
  }
  if (motorHi === -Infinity) return null;

  // 机非隔离带：机动车道外侧第一条够宽的分隔带，再往外还有非机动车道
  let v: number | null = null;
  let onWalk = false;
  const out = strips.findIndex((s) => s.lo >= motorHi - EPS);
  if (out >= 0) {
    for (let i = out; i < strips.length; i++) {
      const s = strips[i]!;
      if (s.element.kind !== 'median' || s.element.style === 'paint' || s.hi - s.lo < MIN_SEPARATOR_WIDTH) continue;
      if (strips.slice(i + 1).some((o) => o.element.kind === 'lane' && o.element.use === 'bike')) v = (s.lo + s.hi) / 2;
      break;
    }
  }
  if (v === null) {
    // 车道外侧画线的路肩、路缘带也是路面，灯杆立在它们外面
    let edge = laneHi;
    let next = strips.find((s) => s.lo >= edge - EPS);
    while (next?.element.kind === 'median' && next.element.style === 'paint') {
      edge = next.hi;
      next = strips.find((s) => s.lo >= edge - EPS);
    }
    if (next?.element.kind === 'median') v = (next.lo + next.hi) / 2;
    else if (next?.element.kind === 'sidewalk') {
      v = edge + Math.min(CURB_OFFSET, (next.hi - next.lo) / 2);
      onWalk = true;
    } else v = edge + CURB_OFFSET;
  }
  const start = exit ? arm.sidewalkStartRight.inner : arm.sidewalkStartLeft.inner;
  const port = exit ? arm.carriagewayRight : arm.carriagewayLeft;
  const walkBack = onWalk ? Math.max(0, (start.x - port.x) * arm.direction.x + (start.y - port.y) * arm.direction.y) : 0;
  return { arm, exit, post: v, lanes: (motorLo + motorHi) / 2, walkBack };
}

/** 灯杆离端口的距离：一般是 back，人行道从端口外才开始时退到人行道起点以外 CURB_OFFSET。 */
function postBack(s: SidePost, back: number): number {
  return s.walkBack > 0 ? Math.max(back, s.walkBack + CURB_OFFSET) : back;
}

function postPoint(s: SidePost, back: number): Vec3 {
  return sidePoint(s, s.post, postBack(s, back));
}

/** 臂上一侧横向位置 lateral、沿臂离端口 back 处的点。 */
function sidePoint(s: SidePost, lateral: number, back: number): Vec3 {
  const { arm } = s;
  const r = rightOf(arm.direction);
  const k = s.exit ? lateral : -lateral;
  return {
    x: arm.portCenter.x + r.x * k + arm.direction.x * back,
    y: arm.portCenter.y + r.y * k + arm.direction.y * back,
    z: arm.portCenter.z,
  };
}

function headingTo(from: Vec2, to: Vec2): number {
  return Math.atan2(to.y - from.y, to.x - from.x);
}

/** 射线 p + t·d 与线段 ab 的交点参数 t（不相交时为 null）。 */
function rayHit(p: Vec2, d: Vec2, a: Vec2, b: Vec2): number | null {
  const ex = b.x - a.x;
  const ey = b.y - a.y;
  const den = d.x * ey - d.y * ex;
  if (Math.abs(den) < 1e-9) return null;
  const wx = a.x - p.x;
  const wy = a.y - p.y;
  const t = (wx * ey - wy * ex) / den;
  const s = (wx * d.y - wy * d.x) / den;
  return t > EPS && s >= -1e-6 && s <= 1 + 1e-6 ? t : null;
}

/** 出口右侧的灯杆（图 F.1、F.5、F.9）：悬臂伸到出口机动车道中间的上方，灯面朝进口。 */
function exitPole(exitArm: JunctionArm, exitSeg: SegmentGeometry, facing: Vec2): PolePlacement | null {
  const s = sidePost(exitArm, exitSeg, true);
  if (!s) return null;
  const post = postPoint(s, POLE_BACK);
  const lanes = sidePoint(s, s.lanes, postBack(s, POLE_BACK));
  const arm = Math.hypot(lanes.x - post.x, lanes.y - post.y);
  if (arm < MIN_ARM) return { base: post, armEnd: null, heading: headingTo(post, facing) };
  const k = Math.min(1, MAX_ARM / arm);
  const armEnd = { x: post.x + (lanes.x - post.x) * k, y: post.y + (lanes.y - post.y) * k };
  return { base: post, armEnd, heading: headingTo(armEnd, facing) };
}

/** 一个受控进口道的灯杆候选位置。 */
export interface ApproachPoleOptions {
  /**
   * 主灯杆（只装一组时的那一组）的候选位置，按优先顺序：
   * 1. 直行出口的右侧（第 7.1.3 条：只装一组时装在出口处；第 7.4.1.1 a、7.4.1.2 a 条）；几条直行（五岔路口）时
   *    方向越接近正对面越优先。
   * 2. 进口道正对的路缘后（第 7.4.1.3 条、图 F.10，T 形路口的支路、Y 形路口），柱式；正对的方向上是另一条臂的端口时，
   *    按那条臂当出口，装在它的右侧。
   * 3. 对向进口道的右侧（第 7.4.1.1 b、7.4.1.2 b 条，图 F.2、F.6 的 2 号位置），柱式。"对向进口道"是第 1 项的直行出口，
   *    没有直行时是第 2 项正对的那条臂。
   * 4. 本进口道的右侧（图 F.2、F.6 的 3 号位置），柱式。
   * 前面的位置与别的进口道的灯头重叠时（两个进口道的直行出口是同一条臂）才用后面的，挑选在 signalHeads.ts。
   */
  readonly main: readonly PolePlacement[];
  /** 本进口道右侧的柱式灯杆：停止线离主灯杆的灯头太远时增设（NEAR_SIDE_DISTANCE）。 */
  readonly near: PolePlacement;
  /** 停止线的中点：进口机动车道的中心，沿臂离端口 STOP_LINE_SETBACK。 */
  readonly stopLine: Vec2;
  /**
   * 挑位置的先后：直行出口越接近正对面越小，没有直行时为 2。小的先挑，
   * 所以两个进口道的直行出口相同时，出口右侧的位置留给真正正对着它的那个。
   */
  readonly rank: number;
}

/** segmentOf 给出路段几何；拿不到进口道的几何、或进口道没有驶入的机动车道时为 null。 */
export function approachPoleOptions(
  j: JunctionGeometry,
  approach: SegmentId,
  segmentOf: (id: SegmentId) => SegmentGeometry | undefined,
): ApproachPoleOptions | null {
  const arm = j.arms.find((a) => a.segmentId === approach);
  const seg = segmentOf(approach);
  if (!arm || !seg) return null;
  const own = sidePost(arm, seg, false);
  if (!own) return null;
  const facing = sidePoint(own, own.lanes, POLE_BACK);
  const near: PolePlacement = {
    base: postPoint(own, NEAR_POLE_BACK),
    armEnd: null,
    heading: Math.atan2(arm.direction.y, arm.direction.x),
  };
  const main: PolePlacement[] = [];
  const exits = straightExits(j, arm);
  for (const e of exits) {
    const seg = segmentOf(e.segmentId);
    const p = seg ? exitPole(e, seg, facing) : null;
    if (p) main.push(p);
  }
  const ahead = farCurb(j, arm, facing);
  if (ahead?.kind === 'curb') main.push(ahead.pole);
  else if (ahead?.kind === 'port' && !exits.includes(ahead.arm)) {
    const seg = segmentOf(ahead.arm.segmentId);
    const p = seg ? exitPole(ahead.arm, seg, facing) : null;
    if (p) main.push(p);
  }
  const opposite = exits[0] ?? (ahead?.kind === 'port' ? ahead.arm : null);
  const oppositeSeg = opposite ? segmentOf(opposite.segmentId) : undefined;
  const o = opposite && oppositeSeg ? sidePost(opposite, oppositeSeg, false) : null;
  if (o) {
    const base = postPoint(o, NEAR_POLE_BACK);
    main.push({ base, armEnd: null, heading: headingTo(base, facing) });
  }
  main.push(near);
  const first = exits[0];
  const rank = first ? first.direction.x * arm.direction.x + first.direction.y * arm.direction.y : 2;
  return { main, near, stopLine: sidePoint(own, own.lanes, STOP_LINE_SETBACK), rank };
}

/** 进口道的直行出口，方向越接近正对面越靠前（正对面的臂方向与进口臂相反，点积最小）。 */
function straightExits(j: JunctionGeometry, arm: JunctionArm): JunctionArm[] {
  const out: JunctionArm[] = [];
  for (const m of j.movements) {
    if (m.from !== arm.segmentId || m.turn !== 'straight') continue;
    const e = j.arms.find((a) => a.segmentId === m.to);
    if (e && !out.includes(e)) out.push(e);
  }
  const dot = (e: JunctionArm) => e.direction.x * arm.direction.x + e.direction.y * arm.direction.y;
  return out.sort((a, b) => dot(a) - dot(b));
}

type Ahead = { readonly kind: 'curb'; readonly pole: PolePlacement } | { readonly kind: 'port'; readonly arm: JunctionArm };

/**
 * 沿进口车道中心往前看到的东西：车行道多边形的对面边界（灯杆立在边界外 FAR_CURB_BACK 处，柱式），
 * 或者先碰到另一条臂的端口（车可以开进去的方向）。
 */
function farCurb(j: JunctionGeometry, arm: JunctionArm, lanes: Vec3): Ahead | null {
  const d = { x: -arm.direction.x, y: -arm.direction.y };
  let portArm: JunctionArm | null = null;
  let portT = Infinity;
  for (const a of j.arms) {
    if (a === arm) continue;
    const t = rayHit(lanes, d, a.carriagewayLeft, a.carriagewayRight);
    if (t !== null && t < portT) {
      portT = t;
      portArm = a;
    }
  }
  let curbT = -1;
  const poly = j.polygon;
  for (let i = 0; i < poly.length; i++) {
    const t = rayHit(lanes, d, poly[i]!, poly[(i + 1) % poly.length]!);
    if (t !== null && t > curbT) curbT = t;
  }
  if (portArm && (curbT < 0 || portT <= curbT + EPS)) return { kind: 'port', arm: portArm };
  if (curbT < 0) return null;
  const t = curbT + FAR_CURB_BACK;
  const base = { x: lanes.x + d.x * t, y: lanes.y + d.y * t, z: j.position.z };
  return { kind: 'curb', pole: { base, armEnd: null, heading: Math.atan2(arm.direction.y, arm.direction.x) } };
}
