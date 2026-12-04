import { type Changeset, cloneSegment, combineChangesets, isEmptyChangeset } from '../commands/Changeset';
import { isMotorUse, laneInfos, totalWidth } from './crossSections';
import { normalize, sub } from '../math/vec';
import { type CubicBezier, splitBezier, tAtLength } from '../math/bezier';
import type { Vec2 } from '../math/types';
import {
  type CombinedPart,
  combinedElementLayout,
  combinedSectionId,
  isCombinedSectionId,
  oneSideMainSection,
  parseCombinedSectionId,
  parseOneSideMainSectionId,
  SIDE_PART_SECTION_ID,
  type SidePartSide,
} from './combinedSection';
import { checkPlannedChange, extendBase, networkBase, toPlanBase } from './planBase';
import { OverlayView, tangentControlPoint, type ReadonlyRoadSegment } from './view';
import type { RoadNetwork } from './RoadNetwork';
import { MIN_SEGMENT_LENGTH } from './rules';
import { mergeSeams } from './seamCleanup';
import { done, splitSegmentAt } from './segmentNodeEdit';
import { WIDENING_TAPER, narrowingTaperLength } from '../geometry/transition';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import type { CrossSection, NodeId, RoadSegment, SegmentId } from './types';

// 给已有的路在一侧加一条辅路（组合路段的幅数增减点）和去掉用「加辅路」加的这一幅
// （docs/modules/road-planning-combine-part.md"加辅路、去辅路"）。
// 加辅路只在选中的这一段里做：两头各留一截原来的横断面，中间一截换成组合横断面，两端的节点是幅数增减点（变宽点）。
// 中间一截整体横移，使主幅的机动车道和两头逐位对齐；新的一幅从节点处的 0 宽长出来，两端各给一条出口、入口车道连接。

/** 分段点离路段两端的默认距离（米）。 */
export const SIDE_PART_END = 40;

/** 中间一截里两端渐变段之外再留的余量（接线端节点的可用长度扣掉另一端的渐变段和 1 m）。 */
const RUN_MARGIN = 1;

/** 加辅路、去辅路的结果：成功时给出新的路段（按 start → end），失败时给出原因。 */
export type SidePartEditResult =
  | {
      readonly ok: true;
      readonly changeset: Changeset;
      /** 改完的路段，按 start → end。 */
      readonly segmentIds: SegmentId[];
      readonly warnings: string[];
      readonly laneLinksReset: NodeId[];
      readonly controlReset: NodeId[];
    }
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[] };

const failPart = (...errors: string[]): SidePartEditResult => ({ ok: false, errors, warnings: [] });

/** 加辅路那一侧的辅路幅：单行，右侧与路段同向、左侧反向。 */
function sidePartOf(side: SidePartSide): CombinedPart {
  return { crossSectionId: SIDE_PART_SECTION_ID, reversed: side === 'left' };
}

/**
 * 加辅路时记下原曲线的两个控制点（世界坐标）。去辅路时中间一截要回到这条曲线上：
 * 中间一截是它按起点切向的右法向平移 `startShift` 得来的，清掉横移就是把两个控制点往回平移同样的量。
 */
export function originalCurveOf(bez: CubicBezier): [Vec2, Vec2] {
  return [
    { x: bez.p1.x, y: bez.p1.y },
    { x: bez.p2.x, y: bez.p2.y },
  ];
}

/**
 * 去辅路时中间一截的两个控制点：加辅路时记下的原曲线控制点就是原来那一段的；两条都记了就直接用，横移在端点上由 `segmentBezier` 施加，
 * 清横移后端点自己回到节点、控制点不用动。
 */
function originalCurve(seg: RoadSegment): [Vec2, Vec2] | null {
  const saved = seg.originalCurve;
  if (!saved) return null;
  return [
    { x: saved[0].x, y: saved[0].y },
    { x: saved[1].x, y: saved[1].y },
  ];
}

/**
 * 接缝合并出来的那一段改写成记下的原曲线控制点：合并只负责把三截合成一段（节点、车道连接、切分合并记录），
 * 曲线照原来那一段写回去，去掉这一幅以后与原样逐位相同。没有合成一段（恰好一段、只有新增路段）时返回 undefined。
 */
function welded(merge: Changeset, reset: Changeset, c1: Vec2, c2: Vec2): Changeset | undefined {
  // 合成了一段整的（没有再改别的路段、没有多出来的新节点）
  if (merge.segments.added.length !== 1) return undefined;
  if (merge.segments.modified.length > 0 || merge.nodes.added.length > 0) return undefined;
  const fixed: RoadSegment = { ...merge.segments.added[0]!, c1: { x: c1.x, y: c1.y }, c2: { x: c2.x, y: c2.y } };
  return combineChangesets(reset, { ...merge, segments: { added: [fixed], removed: merge.segments.removed, modified: [] } });
}

/** 中间一截的组合横断面、各幅和两端的横向偏移。不支持的横断面返回 null。 */
export interface SidePartDesign {
  readonly crossSectionId: string;
  readonly parts: readonly CombinedPart[];
  /** 两端相对节点的横向偏移（米，向右为正）：主幅的机动车道与两头平地段对齐。 */
  readonly shift: number;
  /** 主幅那一侧（加辅路一侧的反面）。 */
  readonly mainSide: SidePartSide;
}

/**
 * 中间一截的组合横断面和两端的横向偏移：主幅是这一段原横断面的派生主幅横断面，另一幅是辅路。
 * 偏移使主幅的机动车道与两头平地段逐位对齐（主路不横移）：两段横断面都居中排，主幅的中线在组合横断面里偏一侧，
 * 偏移 = 辅路一侧的（辅路宽 + 间距）/ 2 减去原横断面比主幅宽出来的那一半。
 */
export function sidePartDesign(lookup: (id: string) => CrossSection | undefined, plain: CrossSection, side: SidePartSide): SidePartDesign | null {
  const main = oneSideMainSection(lookup, plain, side);
  if (!main) return null;
  const sidePart = sidePartOf(side);
  const parts: CombinedPart[] = side === 'right' ? [{ crossSectionId: main.id, reversed: false }, sidePart] : [sidePart, { crossSectionId: main.id, reversed: false }];
  const gaps = [0];
  const width = totalWidth(lookup(SIDE_PART_SECTION_ID)!);
  const mainWidth = totalWidth(lookup(main.id)!);
  const amount = (width + gaps[0]!) / 2 - (totalWidth(plain) - mainWidth) / 2;
  const shift = side === 'right' ? amount : -amount;
  const crossSectionId = combinedSectionId(parts, gaps);
  if (!lookup(crossSectionId)) return null;
  return { crossSectionId, parts, shift, mainSide: side === 'right' ? 'left' : 'right' };
}

/**
 * 两端渐变段各有多长：加宽的一端取 `WIDENING_TAPER`；收窄的一端按 GB 5768.3-2025 公式，
 * 用新的一幅的限速和加辅路那一侧外缘的横向变化量（组合横断面与平地段的路面外缘之差）。
 */
function taperLengths(lookup: (id: string) => CrossSection | undefined, plain: CrossSection, side: SidePartSide, design: SidePartDesign): { widening: number; narrowing: number } {
  const combined = lookup(design.crossSectionId)!;
  const layout = combinedElementLayout(lookup, design.parts, [0])!;
  const sideIndex = side === 'right' ? 1 : 0;
  // 这一侧最外一条车道（辅路的非机动车道）：节点处取平地段同向最外车道的平移位置，满宽取组合横断面上的位置，
  // 与变宽点算渐变段用的横向变化量一致
  const cLanes = laneInfos(combined);
  const sideLanes = cLanes.filter((l) => layout.owners[l.elementIndex] === sideIndex);
  const outer = side === 'right' ? sideLanes[sideLanes.length - 1]! : sideLanes[0]!;
  const pLanes = laneInfos(plain).filter((l) => l.direction === outer.direction && l.use === outer.use);
  const plainLane = side === 'right' ? pLanes[pLanes.length - 1]! : pLanes[0]!;
  // 节点处（较宽一条的坐标系）的位置：平地段的车道位置减去整体横移
  const nodeEdge = (side === 'right' ? plainLane.right : plainLane.left) - design.shift;
  const fullEdge = side === 'right' ? outer.right : outer.left;
  const movement = Math.abs(fullEdge - nodeEdge);
  const sideSpeed = lookup(design.parts[sideIndex]!.crossSectionId)!.speedLimitKmh;
  return { widening: WIDENING_TAPER, narrowing: narrowingTaperLength(sideSpeed, movement) };
}

/** 路段能不能加辅路（横断面、方向、偏移）：不能时返回原因。 */
function addSidePartProblem(seg: ReadonlyRoadSegment, cs: CrossSection): string | null {
  if (isCombinedSectionId(cs.id)) return '已经是一条主辅路，不能再加辅路';
  if (seg.start === seg.end) return '首尾相接的环形路段上不能加辅路';
  if (seg.startShift !== undefined || seg.endShift !== undefined) return '接在合幅点或变宽点上的路段不能加辅路';
  const motor = laneInfos(cs).filter((l) => isMotorUse(l.use));
  if (motor.length === 0) return '没有机动车道的路段不能加辅路';
  if (new Set(motor.map((l) => l.direction)).size === 1) return '单向路不能加辅路（辅路的行车方向由路段的双向车道定）';
  return null;
}

/**
 * 给选中的路段在一侧加辅路：路段在离两端 `SIDE_PART_END`（放不下时缩短，至少 `MIN_SEGMENT_LENGTH`）处切成三截，
 * 中间一截换成组合横断面并整体横移，两端是幅数增减点（变宽点）。加完两头各给一条出口、入口车道连接。
 */
export function planAddSidePart(network: RoadNetwork, req: { readonly segmentId: SegmentId; readonly side: SidePartSide }): SidePartEditResult {
  const base = toPlanBase(network);
  const seg = base.getSegment(req.segmentId);
  const c = base.getCurve(req.segmentId);
  const lookup = (id: string) => base.getCrossSection(id);
  if (!seg || !c) return failPart(`路段 ${req.segmentId} 不存在`);
  const cs = lookup(seg.crossSectionId);
  if (!cs) return failPart(`路段 ${req.segmentId} 不存在`);
  const problem = addSidePartProblem(seg as ReadonlyRoadSegment, cs);
  if (problem) return failPart(problem);
  const design = sidePartDesign(lookup, cs, req.side);
  if (!design) return failPart('这种横断面不能加辅路');
  const tapers = taperLengths(lookup, cs, req.side, design);
  const need = tapers.widening + tapers.narrowing + RUN_MARGIN;
  const L = c.length;
  if (L < need + 2 * MIN_SEGMENT_LENGTH) {
    return failPart(
      `这一段太短：加辅路两头各留 ${MIN_SEGMENT_LENGTH} m 以上，中间还要放得下两端的渐变段（${Math.ceil(tapers.widening)} m + ${Math.ceil(tapers.narrowing)} m），路段至少 ${Math.ceil(need + 2 * MIN_SEGMENT_LENGTH)} m，现在只有 ${Math.round(L)} m`,
    );
  }
  const stub = Math.min(SIDE_PART_END, Math.max(MIN_SEGMENT_LENGTH, (L - need) / 2));
  const start = stub;
  const end = L - stub;
  // 两个切分点的 t：与 splitSegmentAt 交给 splitBezierMulti 的是同一个（按弧长反查）
  const cutTs = [tAtLength(c.table, start), tAtLength(c.table, end)];
  const split = splitSegmentAt(network, seg as RoadSegment, c, [{ s: start }, { s: end }], '加辅路');
  if (typeof split === 'string') return failPart(split);
  // 两头的平地段不横移：控制点放回原来那段曲线上的位置。切分按 t 分割、先割后面再按比例割前面，
  // 割出来的控制点只差 1e-14，不加这一步两头平地段会和中间一截在切点处差一个小折角（接缝合不回去、合出曲线也不逐位相同）
  // 三截都用同一次 splitBezier 割出来的结果：割出来的控制点长度逐位一致，两端接缝合回时才没有折角、合出来的曲线逐位相同
  const [head, tailAll] = splitBezier(c.bezier, cutTs[0]!);
  const [body, tail] = splitBezier(tailAll, (cutTs[1]! - cutTs[0]!) / (1 - cutTs[0]!));
  const ends = [head, body, tail];
  // 切分按 t 分割、先割后面再按比例割前面，割出来的控制点差 1e-14（控制点长度算出来 13.333333333333314 而不是 ...33），
  // 两头平地段会因此和中间一截在切点处差一个小折角：接缝合不回去、合出来的曲线也不是逐位相同的
  split.pieces[0]!.c1 = ends[0]!.p1;
  split.pieces[0]!.c2 = ends[0]!.p2;
  split.pieces[2]!.c1 = ends[2]!.p1;
  split.pieces[2]!.c2 = ends[2]!.p2;
  // 切点上的节点位置与曲线端点取同一个数（节点位置原本按 bezierPoint 算，和曲线的 p3/p0 可能差 1e-14，
  // 去辅路合并时两端接缝的控制点长度就差在这一点上，合出来的曲线不能逐位相同）
  for (const [n, at] of [[split.nodes[0]!, 0], [split.nodes[1]!, 1]] as const) {
    const cut = at === 0 ? ends[0]!.p3 : ends[1]!.p3;
    n.position = { x: cut.x, y: cut.y };
  }
  const [a, mid, b] = split.pieces;
  if (!a || !mid || !b) return failPart('切不出加辅路的三截');
  const parts = design.parts;
  const sideIndex = req.side === 'right' ? 1 : 0;
  const mainIndex = 1 - sideIndex;
  const presets = parts.map((p) => lookup(p.crossSectionId)!.speedLimitKmh);
  const mainSpeed = seg.speedLimitKmh ?? presets[mainIndex]!;
  const speeds = presets.map((preset, i) => (i === mainIndex ? mainSpeed : preset));
  // 中间一截整体横移，但两端切向与原来的曲线一致（横向偏移的控制点按切向反算），否则分段点处主路会有个小折角
  const startPosition = split.nodes[0]!.position;
  const endPosition = split.nodes[1]!.position;
  const tStart = normalize(sub(mid.c1, startPosition));
  const tEnd = normalize(sub(endPosition, mid.c2));
  const hStart = Math.hypot(mid.c1.x - startPosition.x, mid.c1.y - startPosition.y);
  const hEnd = Math.hypot(mid.c2.x - endPosition.x, mid.c2.y - endPosition.y);
  mid.c1 = tangentControlPoint(startPosition, tStart, design.shift, hStart, 'start');
  mid.c2 = tangentControlPoint(endPosition, tEnd, design.shift, hEnd, 'end');
  mid.crossSectionId = design.crossSectionId;
  mid.startShift = design.shift;
  mid.endShift = design.shift;
  // 中间一截记下原来那一段的两个控制点（换算到它的坐标系），去辅路照着放回去、三截合成原来那一段（逐位相同）
  mid.originalCurve = originalCurveOf(c.bezier);
  delete mid.speedLimitKmh;
  delete mid.partSpeedsKmh;
  if (!speeds.every((v, i) => v === presets[i])) mid.partSpeedsKmh = speeds;
  const changeset = split.changeset;
  const view = new OverlayView(network, changeset);
  for (const nid of split.nodes.map((n) => n.id)) {
    const layout = computeJunctionLayout(view, nid);
    if (!layout || layout.kind !== 'transition' || !layout.transition?.partLink) return failPart('加辅路这里接不成变宽点（横断面对不上）');
  }
  const errors: string[] = [];
  const warnings: string[] = [];
  checkPlannedChange(base, changeset, [a.id, mid.id, b.id], errors, warnings);
  if (errors.length > 0) return failPart(...errors);
  const res = done(changeset, warnings);
  if (!res.ok) return failPart(...res.errors);
  return { ok: true, changeset, segmentIds: [a.id, mid.id, b.id], warnings: res.warnings, laneLinksReset: res.laneLinksReset, controlReset: res.controlReset };
}

/**
 * 去掉用「加辅路」加的这一幅：中间一截换回原横断面、清掉两端的横向偏移，两头的分段点删掉，三截合成一段。
 * 两幅里没有派生主幅、两端不是这一幅的幅数增减点、两头不是原来的横断面时拒绝（预设的对称主辅路、三幅以上要分开或重建）。
 */
export function planRemoveSidePart(network: RoadNetwork, segmentId: SegmentId, part: number): SidePartEditResult {
  const base = toPlanBase(network);
  const seg = base.getSegment(segmentId);
  if (!seg) return failPart(`路段 ${segmentId} 不存在`);
  const parsed = parseCombinedSectionId(seg.crossSectionId);
  if (!parsed || parsed.parts.length !== 2) return failPart('只能去掉用「加辅路」加的那一幅辅路');
  const derived = parsed.parts.flatMap((p, i) => {
    const one = parseOneSideMainSectionId(p.crossSectionId);
    return one ? [{ i, ...one }] : [];
  });
  if (derived.length !== 1) return failPart('这一幅不是用「加辅路」加的');
  if (part !== 1 - derived[0]!.i) return failPart('去掉的是「加辅路」加的那一幅辅路，选中的是主幅');
  const plain = base.getCrossSection(derived[0]!.plainId);
  if (!plain) return failPart('这一幅不是用「加辅路」加的（找不到原来的横断面）');
  if (seg.startShift === undefined || seg.endShift === undefined) return failPart('这一幅不是用「加辅路」加的（两端的偏移不对）');
  // 两端要是这一幅的幅数增减点，另一条臂是原来的横断面
  let stub: ReadonlyRoadSegment | undefined;
  for (const nid of [seg.start, seg.end]) {
    const node = base.getNode(nid)!;
    const otherId = node.segments.length === 2 ? node.segments.find((s) => s !== segmentId) : undefined;
    const other = otherId !== undefined ? base.getSegment(otherId) : undefined;
    if (other?.crossSectionId !== plain.id) return failPart('这一幅不是用「加辅路」加的（两端不是幅数增减点）');
    const layout = computeJunctionLayout(base, nid);
    if (!layout || layout.kind !== 'transition' || !layout.transition?.partLink) return failPart('这一幅不是用「加辅路」加的');
    stub = other;
  }
  // 中间一截换回原来的横断面，交通属性照两头平地段（它们是加辅路前那一段留下来的）
  const before = cloneSegment(seg as RoadSegment);
  const after = cloneSegment(seg as RoadSegment);
  after.crossSectionId = plain.id;
  delete after.startShift;
  delete after.endShift;
  delete after.partSpeedsKmh;
  delete after.partBannedVehicleTypes;
  delete after.partNoLaneChange;
  if (stub!.speedLimitKmh === undefined) delete after.speedLimitKmh;
  else after.speedLimitKmh = stub!.speedLimitKmh;
  // 清掉横移、控制点回到原来那一段上的位置，三截才能合回原来的一段。
  // 原来那一段（加辅路之前）在路网上已经不在了，只能记着它：加辅路时把它的两个控制点存在 `originalCurve` 里，
  // 去辅路时照着放回去。由控制点反推、按 t 范围重切都只差 1e-14，合出来的曲线不是逐位相同的。
  // 记下的是原曲线的控制点（相对两端平地段里的节点，按起点切向换算），中间一截横移、清掉横移都只是平移，控制点到节点的差不变。
  const original = originalCurve(seg as RoadSegment);
  if (original) {
    after.c1 = original[0];
    after.c2 = original[1];
  }

  const reset: Changeset = {
    nodes: { added: [], removed: [], modified: [] },
    segments: { added: [], removed: [], modified: [{ before, after }] },
  };
  const view = new OverlayView(base, reset);
  const merge = mergeSeams(view, [seg.start, seg.end], extendBase(networkBase(network), reset).peekNextSegmentId());
  // 三截合回一段时照记下的原曲线写，不用接缝合并算出来的曲线：合并按控制柄长度比还原参数，两侧平地段和中间一截的端点是
  // 同一批浮点数算出来的，接缝处控制柄长度差 1e-14，还原出来的控制点就不是原来那两个
  const joined = original ? welded(merge, reset, original[0], original[1]) : undefined;
  const changeset = joined ?? (isEmptyChangeset(merge) ? reset : combineChangesets(reset, merge));

  const errors: string[] = [];
  const warnings: string[] = [];
  const ids = changeset.segments.added.map((s) => s.id);
  checkPlannedChange(base, changeset, ids.length > 0 ? ids : [segmentId], errors, warnings);
  if (errors.length > 0) return failPart(...errors);
  const res = done(changeset, warnings);
  if (!res.ok) return failPart(...res.errors);
  return { ok: true, changeset, segmentIds: res.changeset.segments.added.map((s) => s.id), warnings: res.warnings, laneLinksReset: res.laneLinksReset, controlReset: res.controlReset };
}
