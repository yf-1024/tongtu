import { bezierCurvature, tAtLength } from '../math/bezier';
import { defaultControlKindBy } from '../geometry/junctionControl';
import { findOppositePairs } from '../geometry/movements';
import { nodeType } from '../geometry/nodeType';
import { GROUND_BAND } from '../geometry/tunnel';
import { portalMergeDistance, stoppingDistance } from './alignment';
import { type CutbackOf, plannedCutbackOf } from './coverRanges';
import { isMotorUse, laneInfos } from './crossSections';
import { plannedLayout } from './planLayouts';
import { speedOf } from './segmentSpeed';
import { coveredRanges, heights } from './tunnelRules';
import type { NodeId, SegmentId } from './types';
import { curveMeetsGeneral, nodeVerticalCurve } from './verticalCurve';
import type { NetworkView, ReadonlyRoadSegment } from './view';

// 洞口附近的规范提示（CJJ 221-2015，只警告、不拒绝）：洞口内外 3 s 线形一致（第 5.2.6 条）、
// 洞口与汇流鼻端的距离（表 6.3.5）、接地点与路口的距离（第 6.5.1 条条文说明表 17）。
// 沿线用路网数据：洞口位置和高程按路段两端节点线性插值（不含竖曲线）；竖曲线只在判断变坡点有没有达到一般值时读取。

/** 洞口内外各取这么多秒设计速度的行程检查线形（CJJ 221 第 5.2.6 条）。 */
export const PORTAL_SECONDS = 3;
/** 洞口内外 3 s 范围内相邻两段的纵坡差超过此值（比值，0.02 = 2%）、且变坡点没有达到一般值的竖曲线时警告：规范只要求"一致"，没有数值，游戏取值。 */
export const PORTAL_GRADE_DIFF = 0.02;
/** 半径不小于此值（米）按直线看待：规范没有数值，游戏取值。 */
export const STRAIGHT_RADIUS = 2000;
/** 洞口内外都是曲线时，最小半径之比超过此值算不一致：游戏取值。 */
export const PORTAL_RADIUS_RATIO = 2;
/** 无信号路口按 2 倍停车视距；视线条件好、标志明显时可降到 1.5 倍（表 17，不单独判断）。 */
export const UNSIGNALIZED_SIGHT_FACTOR = 2;

/** 沿道路走出的一小段：在路段 seg 上从弧长 s0 走到 s1（弧长从路段 start 算起）。 */
interface Piece {
  readonly seg: ReadonlyRoadSegment;
  readonly s0: number;
  readonly s1: number;
  /** 进入这一小段时经过的节点；从洞口起走的第一段为 null。 */
  readonly entry: NodeId | null;
}

interface Walk {
  readonly pieces: Piece[];
  /** 因为走到不是两条臂的节点而停下时的节点和走过的距离；走满 limit 时为 null。 */
  readonly end: { readonly node: NodeId; readonly dist: number } | null;
}

/** 沿路从路段 seg 的弧长 s 处往 dir 方向（1 朝 end，−1 朝 start）走 limit 米，经过两条臂的节点接着走。 */
function walkFrom(view: NetworkView, seg: ReadonlyRoadSegment, s: number, dir: 1 | -1, limit: number): Walk {
  const pieces: Piece[] = [];
  const visited = new Set<SegmentId>();
  let acc = 0;
  let cur = seg;
  let pos = s;
  let d = dir;
  let entry: NodeId | null = null;
  for (;;) {
    visited.add(cur.id);
    const len = view.getCurve(cur.id)!.length;
    const room = d > 0 ? len - pos : pos;
    const take = Math.min(room, limit - acc);
    if (take > 0) pieces.push({ seg: cur, s0: pos, s1: pos + d * take, entry });
    acc += take;
    if (take < room) return { pieces, end: null };
    const node = d > 0 ? cur.end : cur.start;
    const n = view.getNode(node)!;
    if (n.segments.length !== 2) return { pieces, end: { node, dist: acc } };
    const next = view.getSegment(n.segments[0] === cur.id ? n.segments[1]! : n.segments[0]!)!;
    if (visited.has(next.id)) return { pieces, end: null };
    cur = next;
    d = next.start === node ? 1 : -1;
    pos = d > 0 ? 0 : view.getCurve(next.id)!.length;
    entry = node;
  }
}

/** 一小段沿走向的纵坡（上坡为正，按路段两端节点高程线性插值）。 */
function pieceGrade(view: NetworkView, p: Piece): number {
  const L = view.getCurve(p.seg.id)!.length;
  const rise = view.getNode(p.seg.end)!.elevation - view.getNode(p.seg.start)!.elevation;
  return ((p.s1 >= p.s0 ? 1 : -1) * rise) / L;
}

/** 一些小段里中心线曲率（1/米，逆时针为正）绝对值最大的点；全是直线时为 0。 */
function maxCurvature(view: NetworkView, pieces: readonly Piece[]): number {
  let best = 0;
  for (const p of pieces) {
    const c = view.getCurve(p.seg.id)!;
    const a = Math.min(p.s0, p.s1);
    const b = Math.max(p.s0, p.s1);
    const n = Math.max(1, Math.ceil((b - a) / 2));
    for (let i = 0; i <= n; i++) {
      const k = bezierCurvature(c.bezier, tAtLength(c.table, a + ((b - a) * i) / n));
      if (Math.abs(k) > Math.abs(best)) best = k;
    }
  }
  return best;
}

interface Portal {
  readonly seg: ReadonlyRoadSegment;
  /** 洞口在路段上的弧长。 */
  readonly s: number;
  /** 朝隧道里的走向。 */
  readonly into: 1 | -1;
}

/** 路段上离地高度穿过 −depth 的位置（高程按两端节点线性插值）。 */
function crossings(view: NetworkView, seg: ReadonlyRoadSegment, depth: number): Portal[] {
  const { s, h } = heights(view, seg);
  const out: Portal[] = [];
  for (let i = 0; i + 1 < s.length; i++) {
    const a = h[i]! + depth;
    const b = h[i + 1]! + depth;
    if (a > 0 === b > 0) continue;
    out.push({ seg, s: s[i]! + ((s[i + 1]! - s[i]!) * a) / (a - b), into: b < a ? 1 : -1 });
  }
  return out;
}

/**
 * 洞口：暗埋段区间的端点。暗埋段 = 离地低于 −COVER_MIN_DEPTH 且落在可盖范围内（tunnelRules.coveredRanges），
 * 主路下穿链路的可盖范围是两条辅路臂端口线之间再各往外 COVER_PAST_PORTAL（22.2 m）。区间落在路段端点上时不算洞口（相邻路段接着算）。
 */
function coverPortals(view: NetworkView, seg: ReadonlyRoadSegment, cutbackOf: CutbackOf): Portal[] {
  const out: Portal[] = [];
  const length = view.getCurve(seg.id)!.length;
  for (const [a, b] of coveredRanges(view, seg, cutbackOf)) {
    if (a > 1e-9) out.push({ seg, s: a, into: 1 });
    if (b < length - 1e-9) out.push({ seg, s: b, into: -1 });
  }
  return out;
}

const kmh = (v: number) => v / 3.6;

/** 节点上的竖曲线是否达到一般值（与 verticalCurveWarnings 同一判定）；没有竖曲线时为 false。 */
function generalCurveAt(view: NetworkView, nodeId: NodeId): boolean {
  const c = nodeVerticalCurve(view, nodeId);
  return c !== null && curveMeetsGeneral(c);
}

/**
 * 洞口内外 3 s 行程范围内平面、纵断面线形一致（第 5.2.6 条）。纵坡只比较由没有竖曲线、或竖曲线低于一般值的
 * 变坡点相连的相邻两段：有不低于一般值竖曲线的变坡点，两侧坡差由竖曲线平顺过渡，按条文说明不算线形突变。
 */
function alignmentWarnings(view: NetworkView, p: Portal): string[] {
  const speed = speedOf(view, p.seg);
  const limit = kmh(speed) * PORTAL_SECONDS;
  const inside = walkFrom(view, p.seg, p.s, p.into, limit).pieces;
  const outside = walkFrom(view, p.seg, p.s, p.into === 1 ? -1 : 1, limit).pieces;
  const out: string[] = [];
  // 纵坡都按进隧道的走向：洞外那一侧是反向走的，坡度取反
  const outsideInto = outside.map((piece) => ({ piece, grade: -pieceGrade(view, piece) }));
  const insideInto = inside.map((piece) => ({ piece, grade: pieceGrade(view, piece) }));
  // 相邻两段的接缝是后一段进入时经过的节点
  const seams: { a: number; b: number; node: NodeId }[] = [];
  for (const list of [outsideInto, insideInto]) {
    for (let i = 0; i + 1 < list.length; i++) {
      const later = list[i + 1]!;
      if (later.piece.entry !== null) seams.push({ a: list[i]!.grade, b: later.grade, node: later.piece.entry });
    }
  }
  // 洞口正好落在节点上时，洞外、洞内是两段不同路段，接缝就是洞口所在的节点
  const portalOut = outsideInto[0];
  const portalIn = insideInto[0];
  if (portalOut && portalIn && portalOut.piece.seg.id !== portalIn.piece.seg.id) {
    const p = portalIn.piece;
    seams.push({ a: portalOut.grade, b: portalIn.grade, node: p.s1 >= p.s0 ? p.seg.start : p.seg.end });
  }
  // 取坡差最大的一处没有一般值竖曲线过渡的变坡点
  let worst: { lo: number; hi: number } | null = null;
  for (const seam of seams) {
    if (generalCurveAt(view, seam.node)) continue;
    const diff = Math.abs(seam.b - seam.a);
    if (diff > PORTAL_GRADE_DIFF && (!worst || diff > worst.hi - worst.lo)) worst = { lo: Math.min(seam.a, seam.b), hi: Math.max(seam.a, seam.b) };
  }
  if (worst) {
    out.push(
      `洞口前后 ${PORTAL_SECONDS} s 行程（${Math.round(limit)} m）内纵坡不一致（${(worst.lo * 100).toFixed(1)}%～${(worst.hi * 100).toFixed(1)}%，变坡点没有达到一般值的竖曲线过渡），CJJ 221 第 5.2.6 条要求线形一致，条件困难时需采取安全措施`,
    );
  }
  const kIn = maxCurvature(view, inside);
  const kOut = maxCurvature(view, outside);
  const curved = (k: number) => Math.abs(k) > 1 / STRAIGHT_RADIUS;
  const radiusBad = curved(kIn) && curved(kOut) && (Math.max(Math.abs(kIn), Math.abs(kOut)) / Math.min(Math.abs(kIn), Math.abs(kOut)) > PORTAL_RADIUS_RATIO || kIn * kOut < 0);
  if (curved(kIn) !== curved(kOut) || radiusBad) {
    const text = (k: number) => (curved(k) ? `半径 ${Math.round(1 / Math.abs(k))} m 的弯道` : '直线');
    out.push(`洞口前后 ${PORTAL_SECONDS} s 行程（${Math.round(limit)} m）内平面线形不一致（洞外${text(kOut)}，洞内${text(kIn)}），CJJ 221 第 5.2.6 条要求线形一致，条件困难时需采取安全措施`);
  }
  return out;
}

/** 路段 seg 沿 dir 方向有机动车道行驶（朝 end 看 forward 车道，朝 start 看 backward 车道）。 */
function flowsAlong(view: NetworkView, seg: ReadonlyRoadSegment, dir: 1 | -1): boolean {
  const want = dir > 0 ? 'forward' : 'backward';
  return laneInfos(view.getCrossSection(seg.crossSectionId)!).some((l) => l.direction === want && isMotorUse(l.use));
}

/** 进洞口后的汇流鼻端离洞口的距离不小于表 6.3.5。 */
function mergeWarnings(view: NetworkView, p: Portal): string[] {
  const required = portalMergeDistance(speedOf(view, p.seg));
  const walk = walkFrom(view, p.seg, p.s, p.into, required);
  const last = walk.pieces[walk.pieces.length - 1]!;
  if (!walk.end || walk.end.dist >= required || nodeType(view, walk.end.node)?.kind !== 'merge') return [];
  // 汇流点前的主线路段要朝洞里的走向有行车道：驶出隧道方向的汇流不在"进入洞口后的适应范围"里
  if (!flowsAlong(view, last.seg, last.s1 >= last.s0 ? 1 : -1)) return [];
  return [`进洞后汇流鼻端离洞口只有 ${Math.round(walk.end.dist)} m，不足 ${required} m（CJJ 221 表 6.3.5）`];
}

/** 路口是不是信号控制（玩家设定的，没设定时按道路等级自动决定）。 */
function isSignalControlled(view: NetworkView, nid: NodeId): boolean {
  const control = view.getNode(nid)!.control;
  if (control) return control.kind === 'signal';
  const layout = plannedLayout(view, nid);
  if (!layout) return false;
  const classes = new Map(layout.arms.map((a) => [a.segmentId, a.crossSection.roadClass]));
  return defaultControlKindBy({ arms: layout.arms, oppositePairs: findOppositePairs(layout.arms) }, (s) => classes.get(s)) === 'signal';
}

/**
 * 接地点到相邻平面路口的距离：信号路口不小于 1 倍停车视距，无信号路口 2 倍（表 17）。
 * 从接地点沿地面上的路往外走，遇到平面路口为止；走满要求的距离、遇到分合流节点或路的尽头时没有问题。
 */
function junctionWarnings(view: NetworkView, p: Portal): string[] {
  const speed = speedOf(view, p.seg);
  const sight = stoppingDistance(speed);
  const walk = walkFrom(view, p.seg, p.s, p.into === 1 ? -1 : 1, sight * UNSIGNALIZED_SIGHT_FACTOR);
  if (!walk.end || nodeType(view, walk.end.node)?.kind !== 'junction') return [];
  const signal = isSignalControlled(view, walk.end.node);
  const required = sight * (signal ? 1 : UNSIGNALIZED_SIGHT_FACTOR);
  if (walk.end.dist >= required) return [];
  return [
    `隧道接地点离${signal ? '信号' : '无信号'}路口只有 ${Math.round(walk.end.dist)} m，不足 ${signal ? 1 : UNSIGNALIZED_SIGHT_FACTOR} 倍停车视距 ${Math.round(required)} m（CJJ 221 第 6.5.1 条条文说明表 17）`,
  ];
}

/** 隧道（tunnelRun 给出的路段）的洞口和接地点检查，返回警告。 */
export function portalWarnings(view: NetworkView, run: readonly SegmentId[]): string[] {
  const out = new Set<string>();
  const cutbackOf = plannedCutbackOf(view);
  for (const id of run) {
    const seg = view.getSegment(id)!;
    for (const p of coverPortals(view, seg, cutbackOf)) {
      for (const w of [...alignmentWarnings(view, p), ...mergeWarnings(view, p)]) out.add(w);
    }
    for (const p of crossings(view, seg, GROUND_BAND)) for (const w of junctionWarnings(view, p)) out.add(w);
  }
  return [...out];
}
