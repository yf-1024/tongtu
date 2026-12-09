import type { Vec2 } from '../math/types';
import type { SampledCurve } from '../math/curve';
import { angleOf, dot, neg, normalizeAngle } from '../math/vec';
import { type ElementSpan, elementSpans, mirroredElements, sameElements, totalWidth } from '../network/crossSections';
import { type SegmentProfile, endElements, segmentProfileLenient } from '../network/segmentProfile';
import { auxTaperAt } from '../network/rampRules';
import { laneRoadClass, laneRoadClassesOf } from '../network/segmentSpeed';
import type { AuxLane, CrossSection, CrossSectionElement, RoadClass, SegmentId } from '../network/types';
import type { NetworkView, ReadonlyRoadNode, ReadonlyRoadSegment } from '../network/view';
import { cornerRadiusForSpeed } from './constants';
import { endFrame } from './frames';
import type { TransitionRoles } from './transition';
import type { SegmentEnd } from './types';

/** 一条臂在推导过程中需要的全部上下文。 */
export interface ArmContext {
  readonly segmentId: SegmentId;
  readonly end: SegmentEnd;
  readonly segment: ReadonlyRoadSegment;
  readonly curve: SampledCurve;
  readonly crossSection: CrossSection;
  /** 按横断面 id 查横断面：变宽点要取组合横断面各幅的横断面。 */
  readonly lookup: (id: string) => CrossSection | undefined;
  /** 组合路段每条基本车道所在幅的道路等级（车道号 → 等级）；不是组合路段时为 null 或没有。 */
  readonly laneClasses: readonly RoadClass[] | null;
  /** 有效横断面（含附加车道）。 */
  readonly profile: SegmentProfile;
  /** 这一端的端点偏移（匝道、分幅点的单向臂）；没有偏移时为 undefined。 */
  readonly shift: number | undefined;
  /** 这一端的元素（面向 start → end 从左到右），渐变到 0 的附加车道去掉；没有附加车道时就是基本横断面的元素。 */
  readonly endElements: readonly CrossSectionElement[];
  /** endElements 的横向位置（基本横断面的左边缘仍是 −基本总宽/2）。 */
  readonly spans: readonly ElementSpan[];
  /** 基本横断面总宽的一半。 */
  readonly halfWidth: number;
  /** 节点处离开节点的单位切向。 */
  readonly outward: Vec2;
  readonly angle: number;
  readonly cornerRadius: number;
  /** 离开方向左 / 右外边缘、车行道边缘，在路段自身坐标系下的横向偏移。 */
  readonly outerLeftOffset: number;
  readonly outerRightOffset: number;
  readonly carriageLeftOffset: number;
  readonly carriageRightOffset: number;
}

/** 这一端满宽的占用分隔带的变速车道（AuxLane.part）；没有、或在这一端渐变到 0 时为 null。 */
export function fullPartAux(arm: ArmContext): AuxLane | null {
  const a = arm.segment.auxLanes?.[0];
  return a && a.part !== undefined && auxTaperAt(a, arm.end) === 0 ? a : null;
}

/** 补出来的车道元素宽度（米）：让没有变速车道的一臂与有变速车道的一臂元素个数相同，弯道两端的元素才能一一对应。 */
export const PAD_LANE_WIDTH = 1e-3;

/**
 * 在没有变速车道的一臂的元素里，第 at 个位置补一条宽度 PAD_LANE_WIDTH 的车道，分隔带（第 medianAt 个，补入后的序号）相应窄 PAD_LANE_WIDTH，
 * 总宽不变。只给弯道画进出口用，车道连接不看它。
 */
export function padArm(arm: ArmContext, at: number, medianAt: number): ArmContext {
  // 补入车道的方向与它贴着的那一幅的车道一致（反向一侧的幅是 backward），否则与邻车道之间会画出对向的黄线
  const next = [arm.endElements[at - 1], arm.endElements[at]].find((e) => e?.kind === 'lane');
  const direction = next?.kind === 'lane' ? next.direction : 'forward';
  const els: CrossSectionElement[] = arm.endElements.flatMap((e, i) => (i === at ? [{ kind: 'lane', direction, use: 'car', width: PAD_LANE_WIDTH } as CrossSectionElement, e] : [e]));
  const narrowed = els.map((e, i) => (i === medianAt ? { ...e, width: e.width - PAD_LANE_WIDTH } : e));
  return { ...arm, endElements: narrowed, spans: spansFrom(narrowed, arm.spans[0]!.left) };
}

/** 臂上一条车道的道路等级：组合路段取它所在幅的，别处取臂横断面的。 */
export function armLaneClass(arm: ArmContext, laneIndex: number): RoadClass {
  return laneRoadClass(arm.laneClasses, arm.crossSection, laneIndex);
}

/** 收集节点的所有臂并按离开方向的方位角逆时针排序。 */
export function collectArms(view: NetworkView, node: ReadonlyRoadNode): ArmContext[] {
  const arms: ArmContext[] = [];
  for (const sid of node.segments) {
    const seg = view.getSegment(sid);
    const curve = view.getCurve(sid);
    if (!seg || !curve) continue;
    const cs = view.getCrossSection(seg.crossSectionId);
    if (!cs) continue;
    // 首尾都在同一节点的路段（环）会产生两条臂
    if (seg.start === node.id) arms.push(makeArm(view, seg, 'start', curve, cs));
    if (seg.end === node.id) arms.push(makeArm(view, seg, 'end', curve, cs));
  }
  arms.sort((a, b) => a.angle - b.angle || a.segmentId - b.segmentId || (a.end === b.end ? 0 : a.end === 'start' ? -1 : 1));
  return arms;
}

function makeArm(view: NetworkView, seg: ReadonlyRoadSegment, end: SegmentEnd, curve: SampledCurve, cs: CrossSection): ArmContext {
  const f = endFrame(curve, end, 0);
  const outward = end === 'start' ? f.tangent : neg(f.tangent);
  const profile = segmentProfileLenient(view, seg);
  const reshaped = profile.firstAuxLane < profile.lanes.length || profile.approaches.start !== null || profile.approaches.end !== null;
  const els = reshaped ? endElements(profile, seg, end) : cs.elements;
  const spans = reshaped ? spansFrom(els, -totalWidth(cs) / 2) : elementSpans(cs);
  const first = spans[0]!;
  const last = spans[spans.length - 1]!;
  const segLeftOuter = first.left;
  const segRightOuter = last.right;
  const segLeftCarriage = first.element.kind === 'sidewalk' ? first.right : first.left;
  const segRightCarriage = last.element.kind === 'sidewalk' ? last.left : last.right;
  // end 端的"离开方向"与路段方向相反，左右互换
  const isStart = end === 'start';
  return {
    segment: seg,
    end,
    segmentId: seg.id,
    curve,
    crossSection: cs,
    lookup: (id) => view.getCrossSection(id),
    laneClasses: laneRoadClassesOf(view, seg),
    profile,
    shift: end === 'start' ? seg.startShift : seg.endShift,
    endElements: els,
    spans,
    halfWidth: totalWidth(cs) / 2,
    outward,
    angle: normalizeAngle(angleOf(outward)),
    cornerRadius: cornerRadiusForSpeed(cs.speedLimitKmh),
    outerLeftOffset: isStart ? segLeftOuter : segRightOuter,
    outerRightOffset: isStart ? segRightOuter : segLeftOuter,
    carriageLeftOffset: isStart ? segLeftCarriage : segRightCarriage,
    carriageRightOffset: isStart ? segRightCarriage : segLeftCarriage,
  };
}

function spansFrom(elements: readonly CrossSectionElement[], left: number): ElementSpan[] {
  let x = left;
  return elements.map((element, elementIndex) => {
    const sp = { elementIndex, element, left: x, right: x + element.width };
    x += element.width;
    return sp;
  });
}

/** 臂的横断面"向外看"的元素序列（离开节点方向从左到右，车道方向以 forward = 离开节点表示）。 */
function outwardElements(arm: ArmContext, elements: readonly CrossSectionElement[] = arm.endElements) {
  return arm.end === 'start' ? elements : mirroredElements(elements);
}

/** 两条臂穿过节点时离开方向的夹角偏离 180° 的大小（折角）。 */
export function bendBetween(a: ArmContext, b: ArmContext): number {
  return Math.PI - Math.abs(Math.atan2(a.outward.x * b.outward.y - a.outward.y * b.outward.x, dot(a.outward, b.outward)));
}

/** 两条臂穿过节点的折角；横断面接不上时为 null。elementsA 默认是 a 这一端的元素。 */
export function throughBend(
  a: ArmContext,
  b: ArmContext,
  elementsA: readonly CrossSectionElement[] = a.endElements,
  elementsB: readonly CrossSectionElement[] = b.endElements,
): number | null {
  // 穿过节点时，a 的"向内看"横断面要与 b 的"向外看"横断面一致
  if (!sameElements(mirroredElements(outwardElements(a, elementsA)), outwardElements(b, elementsB))) return null;
  return bendBetween(a, b);
}

/** 臂 i 与臂 i+1 之间的转角有人行道（两条臂在这一侧有一条有人行道就算有）。 */
export function cornerHasSidewalk(arms: readonly ArmContext[], i: number): boolean {
  const a = arms[i]!;
  const b = arms[(i + 1) % arms.length]!;
  return a.outerLeftOffset !== a.carriageLeftOffset || b.outerRightOffset !== b.carriageRightOffset;
}

/** 较宽一臂在节点处的端口按节点处（渐变到较窄横断面）的元素位置取外缘和车行道边缘。 */
export function withNodeEdges(arm: ArmContext, t: TransitionRoles): ArmContext {
  const edges = t.nodeEdges;
  const els = arm.crossSection.elements;
  const k = edges.length - 1;
  const segLeftOuter = edges[0]![0];
  const segRightOuter = edges[k]![1];
  const segLeftCarriage = els[0]!.kind === 'sidewalk' ? edges[0]![1] : edges[0]![0];
  const segRightCarriage = els[k]!.kind === 'sidewalk' ? edges[k]![0] : edges[k]![1];
  const isStart = arm.end === 'start';
  return {
    ...arm,
    outerLeftOffset: isStart ? segLeftOuter : segRightOuter,
    outerRightOffset: isStart ? segRightOuter : segLeftOuter,
    carriageLeftOffset: isStart ? segLeftCarriage : segRightCarriage,
    carriageRightOffset: isStart ? segRightCarriage : segLeftCarriage,
  };
}

/** 臂所在路段沿离开节点方向的坡度（两端节点高差 / 曲线长）。 */
export function armGrade(view: NetworkView, node: ReadonlyRoadNode, arm: ArmContext): number {
  const farId = arm.end === 'start' ? arm.segment.end : arm.segment.start;
  const far = view.getNode(farId);
  const L = arm.curve.length;
  return far && L > 0 ? (far.elevation - node.elevation) / L : 0;
}
