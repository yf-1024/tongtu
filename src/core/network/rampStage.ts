import { type Changeset } from '../commands/Changeset';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { setAuxLanes } from './auxSplit';
import { isMotorUse, isSingleCarriageway, laneInfos } from './crossSections';
import { type PlanBase } from './planBase';
import { AUX_FULL_MIN, AUX_TAPER_MIN, RAMP_MERGE_AUX, RAMP_MERGE_AUX_DOUBLE, SHORT_LANE_MIN_RATIO, rampBranchTaper, speedChangeGradeFactor, speedChangeLength, throughAuxLength } from './rampConstants';
import { onlyTransitionShifts } from './rampRules';
import { MIN_SEGMENT_LENGTH, NODE_REUSE_DISTANCE } from './rules';
import { type MergedRoad, mergeRoad } from './seamMerge';
import type { CrossSection, NodeId, SegmentId } from './types';
import { type NetworkView, type ReadonlyRoadSegment } from './view';
import { type JunctionLanes, LEFT_RAMP_WARNING, type LaneChange, type LaneForm, type RampKind, type RampRequest, type RampShape, SINGLE_LANE_RAMP, U_EPS, fmt } from './rampTypes';
import { Draft, PlanError } from './rampDraft';
import { type AuxRun, type ChainNode, type ChainPiece, type MainChain, auxRuns, curveLength, goreIntervals, isRampClass, isRampMain, walkChain } from './rampChain';
import { speedOf } from './segmentSpeed';

// 匝道规划的选址阶段：算出分合流点在主线链上的位置、变速车道长度和范围（SiteStage），并生成主线一侧的草稿（mainDraft）。
// 规划（rampPlan.ts）、选点校验（rampSite.ts）和拆除修补（rampRemoval.ts）共用。

/**
 * 实际采用的出入口车道数。接在匝道上时：父匝道有 2 条机动车道且选双车道时是双车道（2 + 2 条分成 2 和 2，车道平衡，
 * JTG/T D21-2014 第 10.4.1 条第 1 款；合流按第 10.4.2 条第 3 款加辅助车道），否则单车道（双车道匝道先按单车道分流再加宽、
 * 先收成单车道再合流，第 10.4.1 条第 3 款、第 10.4.2 条第 4 款）。
 */
export function effectiveJunctionLanes(view: NetworkView, segmentId: SegmentId, junctionLanes: JunctionLanes | undefined): JunctionLanes | undefined {
  const seg = view.getSegment(segmentId);
  if (!seg || !isRampClass(view, seg)) return junctionLanes;
  const parentLanes = laneInfos(view.getCrossSection(seg.crossSectionId)!).filter((l) => isMotorUse(l.use)).length;
  return parentLanes === 2 && junctionLanes === 'double' ? 'double' : 'single';
}

/** 匝道在主线一端的横断面：多车道匝道换成单车道。 */
export function nearRampSection(base: NetworkView, cs: CrossSection, junctionLanes: JunctionLanes | undefined): CrossSection {
  const motor = laneInfos(cs).filter((l) => isMotorUse(l.use));
  if (motor.length === 2 && junctionLanes === 'double') return cs;
  return motor.length > 1 ? base.getCrossSection(SINGLE_LANE_RAMP)! : cs;
}

/** 变速车道长度（含主线纵坡修正，摘要表 2.3、2.4）：出口的渐变段 L2；入口的全长 L 和渐变段 L2。 */
export function rampLaneLengths(kind: RampKind, speedKmh: number, grade: number, lanes: 1 | 2 = 1, form: LaneForm = defaultLaneForm(kind, lanes)): { total: number; taper: number; span: number } {
  const k = kind === 'exit' ? 'decel' : 'accel';
  const t = speedChangeLength(k, speedKmh, lanes);
  const f = speedChangeGradeFactor(k, grade);
  if (kind === 'exit') {
    // 直接式：渐变段占满整条附加车道；平行式：渐变段之后有满宽的减速车道（双车道取辅助车道 L3，单车道取表中的变速段）
    const span = form === 'direct' ? t.taper * f : (t.taper + (t.aux ?? t.change)) * f;
    return { total: span, taper: t.taper * f, span };
  }
  // 入口：平行式满宽段加渐变段；直接式整条是渐变段，长度同全长
  const span = t.total * f;
  return { total: span, taper: form === 'direct' ? span : t.taper * f, span };
}

/** 自动取的变速车道形式：单车道出口直接式，其余平行式（JTG/T D21-2014 表 10.2.5，CJJ 37 第 7.3.6 条）。 */
export function defaultLaneForm(kind: RampKind, lanes: 1 | 2): LaneForm {
  return kind === 'exit' && lanes === 1 ? 'direct' : 'parallel';
}

/**
 * 主线（或父匝道）seg 上变速车道的长度。父匝道是匝道时按 JTG/T D21-2014 表 10.4.3（按宽度渐变设计，不做纵坡修正）：
 * 分流整条是渐变段（双车道出口车道平衡，也是这样）；合流满宽 RAMP_MERGE_AUX（双车道入口 RAMP_MERGE_AUX_DOUBLE）再渐变。
 * 其余按 rampLaneLengths。
 */
export function laneLengthsOn(view: NetworkView, seg: ReadonlyRoadSegment, kind: RampKind, grade: number, lanes: 1 | 2 = 1, form?: LaneForm): { total: number; taper: number; span: number } {
  const speed = speedOf(view, seg);
  if (!isRampClass(view, seg)) return rampLaneLengths(kind, speed, grade, lanes, form);
  if (kind === 'exit') {
    const t = rampBranchTaper('diverge', speed);
    return { total: t, taper: t, span: t };
  }
  const t = rampBranchTaper('merge', speed);
  const aux = lanes === 2 ? RAMP_MERGE_AUX_DOUBLE : RAMP_MERGE_AUX;
  return { total: aux + t, taper: t, span: aux + t };
}

export interface OncePlan {
  readonly changeset: Changeset;
  readonly nodeId: NodeId;
  readonly rampSegmentIds: SegmentId[];
  readonly farNodeId: NodeId;
  readonly auxSegmentIds: SegmentId[];
  readonly through: boolean;
  readonly laneChange: LaneChange | null;
  readonly length: number;
  readonly shape: RampShape;
}

/** 选分合流点阶段就能定下来的东西：主线链、分合流点、变速车道长度和在主线上的范围（与远端无关）。 */
export interface SiteStage {
  readonly exit: boolean;
  /** 附加车道在主线左侧（左侧出入口）。 */
  readonly left: boolean;
  readonly width: number;
  /** 变速车道条数（= 近主线一端匝道的机动车道数）。 */
  readonly count: 1 | 2;
  readonly chain: MainChain;
  readonly uN: number;
  readonly nodeAt: ChainNode | null;
  readonly lengths: { total: number; taper: number; span: number };
  readonly runs: AuxRun[];
  readonly gores: { node: NodeId; u0: number; u1: number }[];
  readonly r0: number;
  readonly r1: number;
  /**
   * 贯通的另一个匝道的变速车道（出口时是上游入口的加速车道，入口时是下游出口的减速车道）。新附加车道的范围 [r0, r1]
   * 就是两个分合流点之间；这条变速车道伸出范围的部分（分合流点落在它上面时）去掉。
   */
  readonly through: AuxRun | null;
  /** 主线车道数增减（laneChangeSite）：附加车道范围的另一端是这个变宽点，不切开主线。 */
  readonly basic: { readonly kind: LaneChange; readonly node: ChainNode } | null;
  readonly farCutNode: ChainNode | null;
  readonly seams: Set<NodeId>;
  readonly first: ChainPiece;
  readonly last: ChainPiece;
  /** 变速车道形式：直接式时附加车道的渐变段占满整条。 */
  readonly form: LaneForm;
  /** 变速车道短于规范长度（玩家设定或拆除后恢复时放不下）：规范长度和实际长度（lengths 是实际的）。 */
  readonly shortened: { readonly need: number; readonly actual: number } | null;
  /** 选点阶段自动处理后给玩家的警告（变速车道缩短、分合流点吸附到接缝）。 */
  readonly warnings: string[];
}

/** 选点阶段的请求：没有远端。 */
type SiteRequest = Pick<RampRequest, 'kind' | 'segmentId' | 's' | 'side' | 'lane'>;

/** 分合流点的名字、附加车道的名字和朝哪个方向量（出口在分流点上游，入口在合流点下游）。 */
function siteNames(exit: boolean): { point: string; lane: string; dir: string; end: string } {
  return exit
    ? { point: '分流点', lane: '减速车道渐变段', dir: '上游', end: '主线起点' }
    : { point: '合流点', lane: '加速车道', dir: '下游', end: '主线尽头' };
}

/** "分合流点上游 / 下游要有 x m 主线放 xx（主线 v km/h）"：变速车道一类错误的前半句，写明需要多长；纵坡修正过的注明坡度。 */
function laneNeedText(exit: boolean, need: number, speedKmh: number, grade: number, corrected: boolean, onRamp = false): string {
  const n = siteNames(exit);
  if (onRamp) {
    const lane = exit ? '分流渐变段' : '合流的辅助车道和渐变段';
    return `${n.point}${n.dir}要有 ${fmt(need, 0)} m 匝道放${lane}（匝道 ${speedKmh} km/h，参照公路规范 JTG/T D21 表 10.4.3）`;
  }
  const slope = corrected ? `、纵坡 ${fmt(grade * 100)}%` : '';
  return `${n.point}${n.dir}要有 ${fmt(need, 0)} m 主线放${n.lane}（主线 ${speedKmh} km/h${slope}）`;
}

/**
 * 选点阶段的校验：分合流点离节点、已有匝道、附加车道是否太近，变速车道在主线上放不放得下，范围里有没有别的匝道。
 * 不合格时抛 PlanError，文字写明需要多长、现在有多长。
 * existing：分合流节点已经存在（拆掉贯通的另一端后恢复变速车道），req.segmentId 是它带附加车道一侧的主线路段，不看 req.s。
 */
export function siteStage(base: PlanBase, req: SiteRequest, nearCs: CrossSection, extraSeams: readonly NodeId[] = [], existing: NodeId | null = null): SiteStage {
  const exit = req.kind === 'exit';
  const left = req.side === 'left';
  const names = siteNames(exit);
  const mainSeg = base.getSegment(req.segmentId);
  if (!mainSeg) throw new PlanError('主线路段不存在');
  const mainCs = base.getCrossSection(mainSeg.crossSectionId)!;
  // 父匝道接主线的一段带匝道偏移，也能在上面修分合流（切开时偏移只留在接主线的一段，Draft.split）
  const onRamp = mainCs.roadClass === 'ramp';
  if (!isRampMain(mainCs) || (!onRamp && !onlyTransitionShifts(base, mainSeg))) {
    throw new PlanError('匝道只能接在单幅快速路或单向匝道上');
  }
  const rampLanes = laneInfos(nearCs).filter((l) => isMotorUse(l.use));
  if (rampLanes.length < 1 || rampLanes.length > 2 || laneInfos(nearCs).some((l) => l.direction !== 'forward')) throw new PlanError('匝道必须是单向路');
  const width = rampLanes[0]!.width;
  const count = rampLanes.length as 1 | 2;
  if (rampLanes.some((l) => l.width !== width)) throw new PlanError('匝道的机动车道宽度必须相同');

  // ---- 主线链和分合流点 ----
  const chain = walkChain(base, req.segmentId);
  const mainLen = base.getCurve(req.segmentId)!.length;
  let uN = req.s;
  let nodeAt: ChainNode | null = null;
  if (existing !== null) {
    nodeAt = chain.nodes.find((n) => n.id === existing) ?? null;
    if (!nodeAt) throw new PlanError(`${names.point}不在主线上`);
    uN = nodeAt.u;
  } else if (!(req.s > 0 && req.s < mainLen)) throw new PlanError('分合流点不在主线路段上');
  // 离分合流点 3～8 m 的看不见的接缝（延续节点）能无损合成时合掉，不报"离节点太近"（docs/modules/road-planning.md"接缝和断头附近"）
  const siteSeams: NodeId[] = [];
  const warnings: string[] = [];
  for (const n of chain.nodes) {
    if (existing !== null) break;
    const d = Math.abs(n.u - uN);
    if (d > MIN_SEGMENT_LENGTH) continue;
    if (d <= NODE_REUSE_DISTANCE && n.kind === 'continuation') {
      nodeAt = n;
      uN = n.u;
      break;
    }
    if (n.kind === 'merge' || n.kind === 'diverge') throw new PlanError(`离已有匝道的分合流点太近（${fmt(d)} m，至少 ${MIN_SEGMENT_LENGTH} m）`);
    if (n.kind === 'continuation' && mergeRoad(base, n.id, new Set(), -1)) {
      siteSeams.push(n.id);
      continue;
    }
    // 接缝合不成一段、但两侧横断面相同：分合流点吸附到接缝上（三档处理的"自动处理"一档）
    if (n.kind === 'continuation') {
      const arms = base.getNode(n.id)!.segments.map((id) => base.getSegment(id)!.crossSectionId);
      if (arms.length === 2 && arms[0] === arms[1]) {
        warnings.push(`${names.point}离主线上的接缝 ${fmt(d)} m，已吸附到接缝上`);
        nodeAt = n;
        uN = n.u;
        siteSeams.length = 0;
        break;
      }
    }
    throw new PlanError(`离主线上的节点太近（${fmt(d)} m，至少 ${MIN_SEGMENT_LENGTH} m）`);
  }
  const first = chain.pieces[0]!;
  const last = chain.pieces[chain.pieces.length - 1]!;
  const chainEnd = last.u0 + last.length;

  // ---- 变速车道长度 ----
  const pieceAt = (u: number): ChainPiece => {
    for (const p of chain.pieces) if (u >= p.u0 - U_EPS && u <= p.u0 + p.length + U_EPS) return p;
    throw new PlanError(`${names.point}不在主线上`);
  };
  const sitePiece = pieceAt(uN);
  const zOf = (id: NodeId) => base.getNode(id)!.elevation;
  const grade = (zOf(sitePiece.seg.end) - zOf(sitePiece.seg.start)) / sitePiece.length;
  const speed = speedOf(base, sitePiece.seg);
  const setting = req.lane ?? {};
  const form: LaneForm = setting.form ?? defaultLaneForm(req.kind, count);
  /** 这种形式按规范查表的长度（自动取值，也是"短于规范"的比较基准）。 */
  const nominal = laneLengthsOn(base, sitePiece.seg, req.kind, grade, count, form);
  const wanted = setting.length === undefined ? nominal : lengthsForSetting(nominal, form, setting.length, names.lane);
  let lengths = wanted;
  let shortened: SiteStage['shortened'] = null;
  const flat = laneLengthsOn(base, sitePiece.seg, req.kind, 0, count, form);
  const need = nominal.span;
  const needText = laneNeedText(exit, need, speed, grade, Math.abs(flat.total - nominal.total) > 1e-9, onRamp);
  /** 从分合流点沿附加车道的方向量到 u 的距离。 */
  const away = (u: number) => (exit ? uN - u : u - uN);

  // ---- 已有的附加车道、三角区 ----
  const runs = auxRuns(base, chain);
  const gores = goreIntervals(base, chain);
  for (const g of gores) {
    if (g.node !== existing && uN > g.u0 - U_EPS && uN < g.u1 + U_EPS) throw new PlanError(`${names.point}落在已有匝道的三角区内`);
  }
  const partner = setting.through === false ? null : throughPartner(chain, runs, uN, exit, width, count, speed, mainSeg.crossSectionId, left, setting.through === true);
  for (const r of runs) {
    if (r === partner || uN <= r.u0 + U_EPS || uN >= r.u1 - U_EPS) continue;
    const inTaper = (r.startTaper > 0 && uN < r.u0 + r.startTaper) || (r.endTaper > 0 && uN > r.u1 - r.endTaper);
    throw new PlanError(inTaper ? `${names.point}落在已有附加车道的渐变段内` : `${names.point}落在已有的附加车道上`);
  }

  // ---- 新附加车道的范围 [r0, r1]：与相邻匝道贯通时是两个分合流点之间，否则是自己的变速车道 ----
  let r0: number;
  let r1: number;
  const through = partner;
  // 主线车道数增减只做右侧（变宽点按左红线对齐，收掉、新增的是最右侧车道）
  const basic = through || left || setting.laneChange === false ? null : laneChangeSite(base, chain, runs, uN, exit, count, speed, grade);
  if (through) {
    r0 = exit ? through.u0 : uN;
    r1 = exit ? uN : through.u1;
  } else if (basic) {
    r0 = exit ? basic.node.u : uN;
    r1 = exit ? uN : basic.node.u;
  } else {
    // 放不下时拒绝；只有拆除后恢复已有的变速车道（existing 非空）缩短到刚好放下，缩到下限仍放不下才拒绝
    const room = roomOnMain(base, chain, runs, gores, uN, exit);
    // 规范长度只伸出断头不到一个最小路段长时，终点直接收到断头上，长度不缩（与旧行为相同）
    const edge = exit ? chain.nodes[0]! : chain.nodes[chain.nodes.length - 1]!;
    const edgeDead = edge.kind === 'end' && base.getNode(edge.id)!.segments.length === 1;
    const overshoot = lengths.span - (exit ? uN - first.u0 : chainEnd - uN);
    const intoDeadEnd = edgeDead && overshoot > U_EPS && overshoot < MIN_SEGMENT_LENGTH && Math.abs(room - (exit ? uN - first.u0 : chainEnd - uN)) < U_EPS;
    if (room < lengths.span - U_EPS && !intoDeadEnd) {
      // 放不下：拒绝并写明还差多少、往哪挪、也可以改短变速车道；拆除后恢复已有的变速车道时缩短到放下
      if (existing === null || setting.length !== undefined) {
        const have = Math.max(0, room);
        const lack = fmt(lengths.span - have, 0);
        const own = setting.length === undefined ? '' : `（已设长度 ${fmt(lengths.span, 0)} m）`;
        throw new PlanError(`${needText}${own}，${names.point}${names.dir}到障碍只有 ${fmt(have, 0)} m，还差 ${lack} m：把${names.point}往${exit ? '下游' : '上游'}挪至少 ${lack} m，或把变速车道改短`);
      }
      const floor = shortLaneFloor(nominal);
      if (room < floor - U_EPS) {
        throw new PlanError(`${needText}，缩短到下限 ${fmt(floor, 0)} m 也放不下，${names.point}${names.dir}到障碍只有 ${fmt(Math.max(0, room), 0)} m`);
      }
      lengths = shrinkLengths(nominal, room);
      shortened = { need: nominal.span, actual: room };
    }
    r0 = exit ? uN - lengths.span : uN;
    r1 = exit ? uN : uN + lengths.span;
  }
  // 没有贯通的一端要切开主线：离节点不到一个最小路段长时直接用那个节点
  let farCutNode: ChainNode | null = basic ? basic.node : null;
  if (!through && !basic) {
    const uc = exit ? r0 : r1;
    let best: ChainNode | null = null;
    for (const n of chain.nodes) if (Math.abs(n.u - uc) < MIN_SEGMENT_LENGTH && (!best || Math.abs(n.u - uc) < Math.abs(best.u - uc))) best = n;
    if (best) {
      // 渐变到 0 的一端只能接延续节点或断头
      const deadEnd = best.kind === 'end' && base.getNode(best.id)!.segments.length === 1;
      if (best.kind !== 'continuation' && !deadEnd) {
        const what = exit ? '渐变段起点' : '加速车道末端';
        throw new PlanError(`${needText}，${what}离主线端点或已有匝道只有 ${fmt(Math.abs(best.u - uc))} m（至少 ${MIN_SEGMENT_LENGTH} m）`);
      }
      farCutNode = best;
      if (exit) r0 = best.u;
      else r1 = best.u;
    }
  }
  // 终点吸附到 8 m 内的节点后实际长度可能比设定的（或拆除后恢复时缩短的）更短：按实际长度重算渐变段，短于绝对最小值时拒绝
  if (!through && !basic && (shortened || setting.length !== undefined)) {
    const actual = r1 - r0;
    const least = laneLeast(form);
    if (actual < Math.min(least, nominal.span) - U_EPS) {
      throw new PlanError(`${needText}，${names.lane}离主线节点太近，吸附后只有 ${fmt(actual, 0)} m，至少 ${fmt(least, 0)} m`);
    }
    if (Math.abs(actual - lengths.span) > U_EPS) lengths = shortened ? shrinkLengths(nominal, actual) : lengthsForSetting(nominal, form, actual, names.lane);
    if (lengths.span < nominal.span - U_EPS) {
      shortened = { need: nominal.span, actual: lengths.span };
      warnings.push(`${names.lane}只有 ${fmt(lengths.span, 0)} m，短于规范的 ${fmt(nominal.span, 0)} m（${laneSource(onRamp, speed)}），${exit ? '驶出' : '汇入'}更难、容易排队`);
    }
  }
  // 放不下：范围伸出主线两端（伸出不到一个最小路段长、那一端是断头时上面已经收到断头上）
  if (r0 < first.u0 - U_EPS) throw new PlanError(`${needText}，到${names.end}只有 ${fmt(uN - first.u0, 0)} m`);
  if (r1 > chainEnd + U_EPS) throw new PlanError(`${needText}，到${names.end}只有 ${fmt(chainEnd - uN, 0)} m`);
  // 范围内的节点只能是延续节点。渐变段必须在一条路段里：渐变段内的接缝先合掉（合不成时拒绝）
  const seams = new Set<NodeId>([...extraSeams, ...siteSeams]);
  for (const n of chain.nodes) {
    if (n.u <= r0 + U_EPS || n.u >= r1 - U_EPS) continue;
    if (n.kind !== 'continuation') {
      const what = n.kind === 'end' ? '主线端点' : '别的匝道';
      throw new PlanError(`${needText}，${names.point}${names.dir} ${fmt(away(n.u), 0)} m 处有${what}`);
    }
    if (!through) {
      // 主线车道数增减时只有双车道的外侧一条在变宽点一端渐变
      const nearTaper = exit ? n.u < r0 + lengths.taper - U_EPS : n.u > r1 - lengths.taper + U_EPS;
      const inTaper = basic ? count === 2 && nearTaper : (exit && form === 'direct') || nearTaper;
      if (inTaper) seams.add(n.id);
    }
  }
  if (nodeAt) seams.delete(nodeAt.id);
  if (farCutNode) seams.delete(farCutNode.id);
  for (const g of gores) {
    if (g.u1 > r0 + U_EPS && g.u0 < r1 - U_EPS) {
      throw new PlanError(`${needText}，${names.point}${names.dir} ${fmt(Math.max(0, away(exit ? g.u1 : g.u0)), 0)} m 处是已有匝道的三角区`);
    }
  }
  // 新切点离已有三角区至少留一个最小路段长：三角区所在的主线臂要比三角区长（鼻端离路段另一端 ≥ 8 m）
  const cutsU = [...(nodeAt ? [] : [uN]), ...(!through && !farCutNode ? [exit ? r0 : r1] : [])];
  for (const u of cutsU) {
    for (const g of gores) {
      if (u > g.u0 - MIN_SEGMENT_LENGTH && u < g.u1 + MIN_SEGMENT_LENGTH) {
        const d = Math.max(0, u < g.u0 ? g.u0 - u : u - g.u1);
        throw new PlanError(`离已有匝道的三角区太近（${fmt(d)} m，至少 ${MIN_SEGMENT_LENGTH} m）`);
      }
    }
  }
  if (left) warnings.push(LEFT_RAMP_WARNING);
  return { exit, left, width, count, chain, uN, nodeAt, lengths, runs, gores, r0, r1, through, basic, farCutNode, seams, first, last, form, shortened, warnings };
}

/** 变速车道规范来源的说明，写进警告。 */
function laneSource(onRamp: boolean, speedKmh: number): string {
  return onRamp ? `匝道 ${speedKmh} km/h，参照公路规范 JTG/T D21 表 10.4.3` : `主线 ${speedKmh} km/h，参照公路规范 JTG/T D21 表 10.2.5`;
}

/** 新切点离障碍（别的匝道、三角区、附加车道、非断头的端点）至少留的距离：一个最小路段长，加一点余量避免浮点边界。 */
const CUT_GAP = MIN_SEGMENT_LENGTH + 0.01;

/**
 * 分合流点沿附加车道方向（出口往上游、入口往下游）到第一个障碍的可用长度（已扣掉新切点离障碍的间隙）：
 * 别的分合流节点、主线端点、已有三角区、已有附加车道。断头上可以渐变到 0，不留间隙。
 */
function roomOnMain(base: PlanBase, chain: MainChain, runs: readonly AuxRun[], gores: readonly { u0: number; u1: number }[], uN: number, exit: boolean): number {
  const first = chain.pieces[0]!;
  const last = chain.pieces[chain.pieces.length - 1]!;
  const edge = exit ? chain.nodes[0]! : chain.nodes[chain.nodes.length - 1]!;
  const deadEnd = edge.kind === 'end' && base.getNode(edge.id)!.segments.length === 1;
  // 按行车方向反方向量到障碍的距离（正数）
  let room = exit ? uN - first.u0 : last.u0 + last.length - uN;
  if (!deadEnd) room -= CUT_GAP;
  const take = (d: number) => {
    room = Math.min(room, d);
  };
  for (const n of chain.nodes) {
    if (n.kind === 'continuation' || n.kind === 'end') continue;
    if (exit ? n.u < uN - U_EPS : n.u > uN + U_EPS) take(Math.abs(n.u - uN) - CUT_GAP);
  }
  for (const g of gores) {
    if (exit ? g.u1 <= uN + U_EPS : g.u0 >= uN - U_EPS) take(exit ? uN - g.u1 - CUT_GAP : g.u0 - uN - CUT_GAP);
  }
  for (const r of runs) {
    if (exit ? r.u1 <= uN + U_EPS : r.u0 >= uN - U_EPS) take(exit ? uN - r.u1 - CUT_GAP : r.u0 - uN - CUT_GAP);
  }
  return room;
}

/** 变速车道缩短的下限（span 的长度）：规范长度的 SHORT_LANE_MIN_RATIO，且渐变段不短于 AUX_TAPER_MIN、有满宽段时它不短于 AUX_FULL_MIN。 */
export function shortLaneFloor(l: { total: number; taper: number; span: number }): number {
  return Math.min(l.span, Math.max(SHORT_LANE_MIN_RATIO * l.span, shortLaneLeast(l)));
}

/** 变速车道不论比例的绝对最短长度：渐变段 AUX_TAPER_MIN，有满宽段时再加 AUX_FULL_MIN。 */
function shortLaneLeast(l: { total: number; taper: number }): number {
  return AUX_TAPER_MIN + (l.total - l.taper > 0 ? AUX_FULL_MIN : 0);
}

/**
 * 玩家设定长度 span 时的各段长度：直接式整条是渐变段；平行式渐变段取规范值，放不下满宽段（AUX_FULL_MIN）时缩小，
 * 不短于 AUX_TAPER_MIN。短于绝对最小值（laneLeast）时拒绝。
 */
function lengthsForSetting(nominal: { total: number; taper: number; span: number }, form: LaneForm, span: number, lane: string): { total: number; taper: number; span: number } {
  const least = laneLeast(form);
  if (span < least - U_EPS) throw new PlanError(`${lane}长度 ${fmt(span, 0)} m 太短，${form === 'direct' ? '直接式' : '平行式'}至少 ${fmt(least, 0)} m`);
  if (form === 'direct') return { total: span, taper: span, span };
  return { total: span, taper: Math.min(Math.max(nominal.taper, AUX_TAPER_MIN), span - AUX_FULL_MIN), span };
}

/** 变速车道的绝对最短长度：直接式只有渐变段，平行式再加满宽段。 */
function laneLeast(form: LaneForm): number {
  return AUX_TAPER_MIN + (form === 'parallel' ? AUX_FULL_MIN : 0);
}

/** 拆除后恢复时缩短到 span：渐变段按比例缩但不短于 AUX_TAPER_MIN，也给满宽段留出 AUX_FULL_MIN。 */
export function shrinkLengths(l: { total: number; taper: number; span: number }, span: number): { total: number; taper: number; span: number } {
  const full = l.total - l.taper > 0 ? AUX_FULL_MIN : 0;
  const taper = Math.min(Math.max(l.taper * (span / l.span), AUX_TAPER_MIN), span - full);
  return { total: span, taper, span };
}

/**
 * 主线车道数增减（摘要 3.2 节；JTG/T D21-2014 第 10.6.4 条，GB 51038-2015 第 12.11.4 条）：不与别的匝道贯通时，主线链在附加车道
 * 方向的尽头（入口往下游、出口往上游）离分合流点不到 throughAuxLength、中间没有别的匝道和附加车道，并且是两条单幅快速路
 * 接成的、左红线对齐的变宽点，入口处车道数加一（较窄一条在上游）、出口处减一（较宽一条在上游）时，附加车道满宽到这个变宽点：
 * 入口的附加车道延伸成新增的车道，出口处收掉的车道延续成减速车道。双车道时外侧一条在变宽点一端渐变，放不下它的
 * 变速段加渐变段时拒绝。不满足时返回 null，按普通变速车道修。
 */
function laneChangeSite(
  base: PlanBase,
  chain: MainChain,
  runs: readonly AuxRun[],
  uN: number,
  exit: boolean,
  count: 1 | 2,
  speedKmh: number,
  grade: number,
): { kind: LaneChange; node: ChainNode } | null {
  if (exit ? chain.truncatedStart : chain.truncatedEnd) return null;
  const node = exit ? chain.nodes[0]! : chain.nodes[chain.nodes.length - 1]!;
  const piece = exit ? chain.pieces[0]! : chain.pieces[chain.pieces.length - 1]!;
  const d = Math.abs(node.u - uN);
  if (!(d < throughAuxLength(speedKmh))) return null;
  const layout = computeJunctionLayout(base, node.id);
  const t = layout?.transition;
  if (!layout || layout.kind !== 'transition' || !t) return null;
  const narrow = layout.arms[t.narrow]!;
  const wide = layout.arms[t.wide]!;
  if (narrow.segmentId !== piece.seg.id || !t.sameDirection || t.align !== 'left') return null;
  if (!isSingleCarriageway(narrow.crossSection) || !isSingleCarriageway(wide.crossSection)) return null;
  const kind: LaneChange = exit ? 'drop' : 'add';
  if (t.lanes.length !== 1 || t.lanes[0]!.kind !== kind) return null;
  const lo = Math.min(uN, node.u);
  const hi = Math.max(uN, node.u);
  if (chain.nodes.some((n) => (n.kind === 'merge' || n.kind === 'diverge') && n.u > lo + U_EPS && n.u < hi - U_EPS)) return null;
  if (runs.some((r) => r.u0 < hi - U_EPS && r.u1 > lo + U_EPS)) return null;
  if (count === 2) {
    const k = exit ? 'decel' : 'accel';
    const l = speedChangeLength(k, speedKmh, 2);
    const need = (l.change + l.taper) * speedChangeGradeFactor(k, grade);
    if (d < need - U_EPS) {
      const what = exit ? '变宽点到分流点' : '合流点到变宽点';
      throw new PlanError(
        `双车道${exit ? '出口外侧的减速' : '入口外侧的加速'}车道要 ${fmt(need, 0)} m（主线 ${speedKmh} km/h，参照公路规范 JTG/T D21 表 10.2.5），${what}只有 ${fmt(d, 0)} m`,
      );
    }
  }
  return { kind, node };
}

/**
 * 与新分合流点贯通的变速车道（M5-T15）：出口找上游最近的匝道、入口找下游最近的匝道，它是另一种（入口、出口），
 * 两个分合流点之间的主线距离小于 JTG/T D21 表 10.6.3 的一般值，它的变速车道还没贯通（另一端是渐变）、宽度相同，
 * 两点之间主线横断面相同、没有别的附加车道。新分合流点可以落在这条变速车道上（先修入口、后修下游出口时）。
 * 不满足时返回 null，按各自的变速车道修。
 */
function throughPartner(
  chain: MainChain,
  runs: readonly AuxRun[],
  uN: number,
  exit: boolean,
  width: number,
  count: number,
  speedKmh: number,
  csId: string,
  left: boolean,
  /** 玩家要求贯通：两点距离超过自动贯通距离时仍贯通。 */
  force = false,
): AuxRun | null {
  const ramps = chain.nodes.filter((n) => n.kind === 'merge' || n.kind === 'diverge');
  const near = exit ? ramps.filter((n) => n.u < uN - U_EPS).pop() : ramps.find((n) => n.u > uN + U_EPS);
  if (!near || near.kind !== (exit ? 'merge' : 'diverge')) return null;
  if (!force && Math.abs(uN - near.u) >= throughAuxLength(speedKmh)) return null;
  const run = runs.find((r) => (exit ? r.startKind === 'ramp' && Math.abs(r.u0 - near.u) < U_EPS : r.endKind === 'ramp' && Math.abs(r.u1 - near.u) < U_EPS));
  if (!run || run.width !== width || run.count !== count || run.left !== left || (exit ? run.endKind : run.startKind) !== 'taper') return null;
  const lo = Math.min(uN, near.u);
  const hi = Math.max(uN, near.u);
  if (chain.pieces.some((p) => p.u0 < hi - U_EPS && p.u0 + p.length > lo + U_EPS && p.seg.crossSectionId !== csId)) return null;
  if (runs.some((r) => r !== run && r.u0 < hi - U_EPS && r.u1 > lo + U_EPS)) return null;
  return run;
}

/** 主线草稿：合掉渐变段内的接缝、在分合流点和附加车道另一端切开主线、加附加车道。与远端无关。 */
export function mainDraft(base: PlanBase, st: SiteStage): { draft: Draft; nodeId: NodeId; auxSegmentIds: SegmentId[] } {
  const { exit, chain, uN, nodeAt, lengths, r0, r1, through, farCutNode, seams, width, count } = st;
  const draft = new Draft(base);
  // 链上的路段，合掉接缝的几段算一段
  interface VPiece {
    readonly seg: ReadonlyRoadSegment;
    readonly merged: MergedRoad | null;
    readonly u0: number;
    readonly length: number;
  }
  const vpieces: VPiece[] = [];
  for (let i = 0; i < chain.pieces.length; i++) {
    const p = chain.pieces[i]!;
    if (!seams.has(p.seg.end) || i + 1 === chain.pieces.length) {
      vpieces.push({ seg: p.seg, merged: null, u0: p.u0, length: p.length });
      continue;
    }
    const m = mergeRoad(base, p.seg.end, seams, -1);
    if (!m || m.parts.some((x) => x.reversed) || m.parts[0]!.segmentId !== p.seg.id) {
      throw new PlanError('渐变段或三角区跨过了主线上的接缝，接缝两侧合不成一段，请把匝道挪开一点');
    }
    vpieces.push({ seg: m.segment, merged: m, u0: p.u0, length: m.curve.length });
    i += m.parts.length - 1;
  }
  const vpieceAt = (u: number): number => {
    for (let i = 0; i < vpieces.length; i++) {
      const p = vpieces[i]!;
      if (u >= p.u0 - U_EPS && u <= p.u0 + p.length + U_EPS) return i;
    }
    throw new PlanError(exit ? '主线太短，放不下减速车道' : '主线太短，放不下加速车道');
  };
  const cutsByPiece = new Map<number, { local: number; u: number }[]>();
  const wantCut = (u: number) => {
    const i = vpieceAt(u);
    const list = cutsByPiece.get(i) ?? [];
    list.push({ local: u - vpieces[i]!.u0, u });
    cutsByPiece.set(i, list);
  };
  if (!nodeAt) wantCut(uN);
  if (!through && !farCutNode) wantCut(exit ? r0 : r1);
  // 链上路段（切开后）及其 u 范围
  const nodeAtU = new Map<number, NodeId>();
  if (nodeAt) nodeAtU.set(uN, nodeAt.id);
  const span: { id: SegmentId; u0: number; u1: number }[] = [];
  vpieces.forEach((p, i) => {
    const cuts = (cutsByPiece.get(i) ?? []).sort((a, b) => a.local - b.local);
    if (!cuts.length && !p.merged) {
      span.push({ id: p.seg.id, u0: p.u0, u1: p.u0 + p.length });
      return;
    }
    for (const c of cuts) {
      const d = Math.min(c.local, p.length - c.local);
      if (d < MIN_SEGMENT_LENGTH) throw new PlanError(`离主线上的节点太近（${fmt(d)} m，至少 ${MIN_SEGMENT_LENGTH} m）`);
    }
    const at = cuts.map((c) => c.local);
    // 贯通时切开的只可能是另一个匝道的变速车道（或没有附加车道的主线），切开后按满宽重写
    const res = p.merged ? draft.replaceMerged(p.merged, at) : draft.split(p.seg.id, at, !!through);
    const bounds = [p.u0, ...cuts.map((c) => c.u), p.u0 + p.length];
    res.pieces.forEach((id, k) => span.push({ id, u0: bounds[k]!, u1: bounds[k + 1]! }));
    cuts.forEach((c, k) => nodeAtU.set(c.u, res.nodes[k]!));
  });
  const nodeId = nodeAtU.get(uN)!;

  // ---- 附加车道 ----
  const auxSegmentIds: SegmentId[] = [];
  for (const sp of span) {
    if (sp.u0 < r0 - U_EPS || sp.u1 > r1 + U_EPS) {
      // 贯通时另一个匝道的变速车道伸出 [r0, r1] 的部分（分合流点落在它上面）去掉
      if (through && sp.u0 > through.u0 - U_EPS && sp.u1 < through.u1 + U_EPS && draft.segment(sp.id)?.auxLanes) delete draft.edit(sp.id).auxLanes;
      continue;
    }
    auxSegmentIds.push(sp.id);
    const seg = draft.edit(sp.id);
    const len = curveLength(draft.bezier(sp.id));
    // 贯通时整段满宽：已有加速车道（起点接合流点）末端、减速车道（终点接分流点）起点的渐变都在中间，去掉
    const lane: { width: number; startTaper?: number; endTaper?: number; left?: true } = st.left ? { width, left: true } : { width };
    if (st.basic) {
      // 主线车道数增减：内侧一条满宽接变宽点的基本车道，双车道的外侧一条在变宽点一端渐变
      const outer: { width: number; startTaper?: number; endTaper?: number } = { width };
      if (exit && Math.abs(sp.u0 - r0) < U_EPS) outer.startTaper = Math.min(lengths.taper, len);
      if (!exit && Math.abs(sp.u1 - r1) < U_EPS) outer.endTaper = Math.min(lengths.taper, len);
      setAuxLanes(seg, count === 2 ? [lane, outer] : [lane]);
      continue;
    }
    if (!through && exit && Math.abs(sp.u0 - r0) < U_EPS) lane.startTaper = st.form === 'direct' ? len : Math.min(lengths.taper, len);
    if (!through && !exit && Math.abs(sp.u1 - r1) < U_EPS) lane.endTaper = Math.min(lengths.taper, len);
    if (lane.startTaper !== undefined && lane.endTaper !== undefined && lane.startTaper + lane.endTaper > len) {
      throw new PlanError('附加车道太短，放不下两端的渐变段');
    }
    setAuxLanes(seg, count === 2 ? [lane, { ...lane }] : [lane]);
  }
  if (auxSegmentIds.length === 0) throw new PlanError('主线太短，放不下变速车道');
  return { draft, nodeId, auxSegmentIds };
}

/**
 * 新附加车道范围 (r0, r1) 里的延续节点，贯通时再加上另一个匝道的变速车道伸出范围、去掉附加车道的那部分的节点：
 * 这些接缝合掉后路段划分与修的顺序无关。
 */
export function laneSeams(st: SiteStage): NodeId[] {
  const { exit, chain, uN, r0, r1, through } = st;
  const removed = (u: number) => !!through && (exit ? u > uN + U_EPS && u < through.u1 + U_EPS : u > through.u0 - U_EPS && u < uN - U_EPS);
  return chain.nodes.filter((n) => n.kind === 'continuation' && ((n.u > r0 + U_EPS && n.u < r1 - U_EPS) || removed(n.u))).map((n) => n.id);
}
