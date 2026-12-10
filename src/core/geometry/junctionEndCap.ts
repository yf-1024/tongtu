import type { SegmentId } from '../network/types';
import { UTURN_ZONE_NEAR } from './constants';
import { forkGoreRoles, goreEndCap } from './gore';
import { capControl } from './junctionControl';
import { sidewalkStarts } from './junctionCorners';
import { junctionDrawnAsBend } from './junctionOutline';
import type { JunctionLayout, TransitionLayout } from './junctionLayout';
import type { SegmentEnd, SegmentEndCap, TransitionCap } from './types';

/** 路段一端的端口信息，供路段几何使用。 */
export function endCapFor(layout: JunctionLayout, segmentId: SegmentId, end: SegmentEnd): SegmentEndCap {
  const i = layout.arms.findIndex((a) => a.segmentId === segmentId && a.end === end);
  if (i < 0) return { cutback: 0, kind: 'dead-end', armCount: 1, miter: null };
  const cap: SegmentEndCap = { cutback: layout.cuts[i]!.cutback, kind: layout.kind, armCount: layout.arms.length, miter: layout.miters[i]! };
  const t = layout.transition;
  if (t) return { ...cap, transition: transitionCap(t, i) };
  // 辅路接入口：主路和辅路的条带接到路口里的弯道上，不画停止线、进口道实线和导向箭头
  const sj = layout.sideJoin;
  const joined = sj
    ? sj.through.includes(i)
      ? { stripsContinue: true as const, sideJoinPass: true as const }
      : {}
    : junctionDrawnAsBend(layout)
      ? { stripsContinue: true as const }
      : {};
  const opening = layout.opening || layout.crossing ? { openingEnd: true as const } : {};
  const crossing = layout.crossing ? { crossingEnd: layout.crossing.control } : {};
  // 主辅路进出口：变速车道、辅路新增车道满宽接在这个节点上，由开口接到另一幅
  const side = layout.side;
  const speedChange = side?.speedChange?.arm === i || side?.sideLane?.arm === i ? { auxLink: true as const } : {};
  // 带变速车道的进出口：与开口相邻的分隔带在两臂端口处是平头；分隔带在这一臂元素里的序号 = 分隔带在组合横断面里的序号，自己的附加车道在它前面时往后挪一格
  const own = side?.speedChange?.arm === i ? side.slots?.main : side?.sideLane?.arm === i ? side.slots?.side : null;
  // 加长开口（两侧都没有附加车道）：两臂元素没有补槽位，分隔带序号就是它在组合横断面里的序号
  const flatEnd =
    side?.speedChange && side.slots
      ? { sideOpeningStrip: side.slots.median + (own !== null && own !== undefined && own <= side.slots.median ? 1 : 0) }
      : side && !side.sideLane
        ? { sideOpeningStrip: side.medianAt }
        : {};
  return { ...cap, ...goreEndCap(layout.ramp ?? (layout.fork ? forkGoreRoles(layout.fork) : null), layout.gore, i, layout.ramp !== null), ...capControl(layout, segmentId), ...cornerEndCap(layout, i), ...opening, ...crossing, ...joined, ...speedChange, ...flatEnd };
}

/**
 * 普通路口的转角路缘弧起点在端口外时，路段这一侧的人行道从弧起点开始，路段在离节点最远的弧起点以内保持节点高程
 *（坡度 0 的平坡段），与水平的路口路面接平。左右换算到路段自身坐标系。
 */
function cornerEndCap(layout: JunctionLayout, i: number): Pick<SegmentEndCap, 'sidewalkClip' | 'flat' | 'uturnZone' | 'uturnZoneLength'> {
  if (layout.kind !== 'junction' || layout.arms.length < 3) return {};
  const cut = layout.cuts[i]!.cutback;
  const st = sidewalkStarts(layout)[i]!;
  // 掉头段也在平坡段里：掉头路径在节点高程上，与路段车道路径在掉头段上游端接上
  const z = layout.zones[i];
  const zone = z ? cut + UTURN_ZONE_NEAR + z.length : 0;
  const out: {
    sidewalkClip?: { left?: number; right?: number };
    flat?: { length: number; grade: number };
    uturnZone?: true;
    uturnZoneLength?: number;
  } = {};
  if (z) {
    out.uturnZone = true;
    out.uturnZoneLength = z.length;
  }
  if (st.left <= cut && st.right <= cut) {
    if (zone > 0) out.flat = { length: zone, grade: 0 };
    return out;
  }
  const start = layout.arms[i]!.end === 'start';
  const clip: { left?: number; right?: number } = {};
  if (st.left > cut) clip[start ? 'left' : 'right'] = st.left;
  if (st.right > cut) clip[start ? 'right' : 'left'] = st.right;
  out.sidewalkClip = clip;
  out.flat = { length: Math.max(st.left, st.right, zone), grade: 0 };
  return out;
}

/** 变宽点给两条臂的端口要求：较宽一条的渐变段和节点处横断面，较窄一条的缩减侧标线延长。左右换算到各自路段的坐标系。 */
function transitionCap(t: TransitionLayout, i: number): TransitionCap {
  if (i === t.wide) {
    return { role: 'wide', taper: t.taper, required: t.required, nodeEdges: t.nodeEdges, lanes: t.lanes, changeLineFrom: t.changeLineFrom, edgeSides: t.reducing, edgeLength: t.taper };
  }
  // 较宽路段坐标系的左右：较窄一条朝向相同时不变，相反时互换
  const sides = t.reducing.map((x) => (t.sameDirection ? x : x === 'left' ? 'right' : 'left'));
  return { role: 'narrow', taper: 0, required: 0, nodeEdges: [], lanes: [], changeLineFrom: 0, edgeSides: sides, edgeLength: t.extension };
}
