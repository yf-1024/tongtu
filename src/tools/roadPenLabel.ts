import type { TangentCandidate } from '../core/math/tangentPath';
import { TANGENT_SHAPE_NAMES } from '../core/math/tangentPath';
import type { Vec2 } from '../core/math/types';
import { distance, normalize, signedAngle, sub } from '../core/math/vec';
import { RADIUS_TOLERANCE, urbanCurveLength, urbanCurveRadius, urbanMaxGrade } from '../core/network/alignment';
import { CROSSING_MODE_NAMES } from '../core/network/crossingRoad';
import { totalWidth } from '../core/network/crossSections';
import type { PlanResult } from '../core/network/operations';
import type { ParallelPlanResult } from '../core/network/parallelRoad';
import { GRADE_MAX, GRADE_WARN, MIN_CLEARANCE, STANDARD_CLEARANCE } from '../core/network/rules';
import { ALIGN_NOTES, measureRoad } from '../core/snapping/snap';
import type { PlacedPoint, RoadCrossing, SnapResult } from '../core/snapping/types';
import { GROUND_BAND } from '../core/geometry/tunnel';
import { DECK_THICKNESS } from '../core/geometry/constants';
import { TUNNEL_BELOW_BED } from '../core/water';
import { heightAboveGround, waterDepthAt } from '../core/ground';
import type { LabelLine } from './EditorContext';
import { angleText, bearingText, clearanceText, gradeText, lengthText, limitLine, radiusText, turnText } from './format';
import { type CrossingNotes } from './roadPenPlan';
import { curvePieces, freeOn, innerLimit, parallelOn, parallelRoads, parallelTotalWidth, penRole, penSpeed, penWaterSpans, rampPenOn } from './roadPenQueries';
import { MIN_PICK_DISTANCE, type PenState } from './roadPenTypes';
import { startDirection } from './roadCurveSolve';

/** 折角超过此值（度）时标签提示车辆在节点处减速。 */
const FOLD_WARN_DEG = 15;
/** 折角小于此值（度）时不写折角。 */
const FOLD_SHOW_DEG = 0.5;

/** R、G 键入框的提示，以及半径锁定、按坡度建造的状态（匝道笔的标签也用）。 */
export function entryLines(p: PenState, showGrade = true): LabelLine[] {
  const lines: LabelLine[] = [];
  if (p.entry?.kind === 'grade') lines.push({ text: `输入坡度 ${p.entry.text}% · 回车确认，空值回车取消按坡度建造 · R 改输半径`, tone: 'info' });
  else if (p.entry?.kind === 'radius') {
    const preset = p.entry.preset ? `（${p.entry.preset}）` : '';
    lines.push({ text: `输入半径 ${p.entry.text} m${preset} · 回车锁定 · R 在规范档位间切换 · G 改输坡度`, tone: 'info' });
  } else if (p.lockedRadius !== null && (p.settings.mode === 'curve' || rampPenOn(p))) {
    lines.push({ text: `半径已锁定 ${p.lockedRadius.toFixed(0)} m（R 取消锁定）`, tone: 'info' });
  }
  // 匝道笔的标签自己写"按坡度建造"
  if (!p.entry && p.gradePercent !== null && showGrade && !rampPenOn(p)) lines.push({ text: `按坡度建造 ${gradeText(p.gradePercent)}（G 修改）`, tone: 'info' });
  return lines;
}

/** 起点有方向、控制点不在切线上（Shift 折角）时的折角一行；超过 FOLD_WARN_DEG 加减速提示。 */
function foldLine(p: PenState, s: PlacedPoint, control: Vec2): LabelLine | null {
  const dir = startDirection(p, s);
  if (!dir || distance(s.position, control) < MIN_PICK_DISTANCE) return null;
  const deg = Math.abs((signedAngle(dir, normalize(sub(control, s.position))) * 180) / Math.PI);
  if (deg < FOLD_SHOW_DEG) return null;
  return deg > FOLD_WARN_DEG
    ? { text: `节点处折角 ${deg.toFixed(0)}°，车辆在这里会减速`, tone: 'warn' }
    : { text: `节点处折角 ${deg.toFixed(0)}°`, tone: 'info' };
}

/** 自由子模式的线形标签：半径、切线长；半径低于一般值时写出达到一般值要的切线长；本笔折角。 */
function freeLines(p: PenState, s: PlacedPoint, c: TangentCandidate): LabelLine[] {
  const out: LabelLine[] = [];
  const fold = foldLine(p, s, p.control!);
  if (!Number.isFinite(c.radius)) {
    out.push({ text: '自由曲线 · 直线（控制点在两点连线上）', tone: 'info' });
    return fold ? [...out, fold] : out;
  }
  const half = Math.tan(c.turnAngle / 2);
  out.push({ text: `自由曲线 · 交点法圆弧 · 半径 ${c.radius.toFixed(0)} m · 切线长 ${(c.radius * half).toFixed(1)} m`, tone: 'info' });
  const parallel = parallelOn(p);
  const inner = innerLimit(p, signedAngle(c.startDirection, c.endDirection) > 0);
  // 平行时中心线半径不是各路的半径：按最内侧那条路（笔线半径减内侧偏移）对照
  const innerRadius = c.radius - inner.offset;
  if (parallel && inner.offset > 0) out.push({ text: `最内侧路半径 ${innerRadius.toFixed(0)} m`, tone: 'info' });
  if (c.belowMin) {
    const tone = limitLine('半径', innerRadius, 'm', inner.limit, RADIUS_TOLERANCE).tone;
    const need = inner.limit.general + inner.offset;
    out.push({ text: `控制点离起点、终点各至少 ${(need * half).toFixed(0)} m 才能达到${parallel ? '最内侧路的' : ''}一般值 ${inner.limit.general} m`, tone });
  }
  if (fold) out.push(fold);
  return out;
}

/**
 * 笔线过水的提示：水段长度、最大水深，以及按两端高程连直线算的桥底净空（桥）或隧道覆土；不够写红色并写差多少。
 * 用了桥 / 隧道快捷按钮时纵断面由规划定，只提示按什么算。length 是笔线弧长。
 */
function waterLines(p: PenState, s: PlacedPoint, h: SnapResult, length: number): LabelLine[] {
  const spans = penWaterSpans(p, s, h);
  if (spans.length === 0) return [];
  const out: LabelLine[] = [];
  const wetLength = spans.reduce((a, x) => a + (x.s1 - x.s0), 0);
  out.push({ text: `过水 ${wetLength.toFixed(0)} m · 最大水深 ${Math.max(...spans.map((x) => x.maxDepth)).toFixed(1)} m`, tone: 'info' });
  const quick = p.settings.waterCrossing;
  // 用了下穿 / 上跨时纵断面也由规划定，两端连直线的算法不适用
  if (quick || p.settings.crossing !== 'level') {
    if (quick) out.push({ text: quick === 'bridge' ? '桥：过水段按最低净空抬高，两岸之间自动起坡' : '隧道：过水段按最低覆土压低，两岸之间自动下坡', tone: 'info' });
    return out;
  }
  const zAt = (x: number) => s.elevation + ((h.elevation - s.elevation) * x) / Math.max(length, 1e-9);
  for (const span of spans) {
    const zLow = Math.min(zAt(span.s0), zAt(span.s1));
    const zHigh = Math.max(zAt(span.s0), zAt(span.s1));
    if (zHigh < span.minBed - GROUND_BAND) {
      const cover = span.minBed - zHigh;
      out.push(cover >= TUNNEL_BELOW_BED ? { text: `隧道路面低于河床 ${cover.toFixed(1)} m`, tone: 'info' } : { text: `隧道路面低于河床 ${cover.toFixed(1)} m，要 ≥ ${TUNNEL_BELOW_BED} m，还差 ${(TUNNEL_BELOW_BED - cover).toFixed(1)} m`, tone: 'error' });
      continue;
    }
    const gap = zLow - DECK_THICKNESS - span.maxLevel;
    if (gap >= span.clearance) out.push({ text: `桥底离水面 ${gap.toFixed(1)} m`, tone: 'info' });
    else out.push({ text: `${gap >= 0 ? `桥底离水面 ${gap.toFixed(1)} m` : `桥底在水面下 ${(-gap).toFixed(1)} m`}，要 ≥ ${span.clearance} m，还差 ${(span.clearance - gap).toFixed(1)} m`, tone: 'error' });
  }
  return out;
}

/** 浮动标签的内容，以及标签里要标的交叉点（name 为下穿、上跨时的叫法，平交时不给）。 */
export interface PenLabel {
  readonly lines: LabelLine[];
  readonly crossings: readonly RoadCrossing[];
  readonly crossingName?: string;
}

/** 光标处的浮动标签：测量读数、规范对照、规划的警告和错误。h 是当前吸附结果。 */
export function penLabel(p: PenState, h: SnapResult, plan: PlanResult | ParallelPlanResult | null, notes: CrossingNotes, tapers: readonly number[]): PenLabel {
  const lines: LabelLine[] = [];
  let crossings: readonly RoadCrossing[] = [];
  const s = p.actualStart;
  const role = penRole(p);
  const path = p.alongPath ?? curvePieces(p);
  if (s && role === 'control' && distance(s.position, h.position) >= MIN_PICK_DISTANCE) {
    // 放控制点：只有第一条切线
    lines.push({ text: `切线长 ${lengthText(distance(s.position, h.position))}` });
    lines.push({ text: `方向 ${bearingText((Math.atan2(h.position.x - s.position.x, h.position.y - s.position.y) * 180) / Math.PI)}` });
    const fold = foldLine(p, s, h.position);
    if (fold) lines.push(fold);
  } else if (s && distance(s.position, h.position) >= MIN_PICK_DISTANCE && !(p.curve && !p.curve.ok)) {
    const curve = null;
    const m = measureRoad(p.editor.network, {
      start: s,
      end: { position: h.position, elevation: h.elevation, target: h.target },
      control: curve,
      previousDirection: p.prevDir,
      ...(path ? { path } : {}),
    });
    // 曲线的 length 本来就是采样弧长（P65 交付说明），曲线时写成"弧长"，并补圆心角
    const isCurve = m.minRadius !== null;
    lines.push({ text: `${isCurve ? '弧长' : '长度'} ${lengthText(m.length)}` });
    const cs = p.editor.network.getCrossSection(p.settings.crossSectionId);
    // 平行时红线宽度是整组的总宽
    if (cs) lines.push({ text: `宽度 ${lengthText(parallelOn(p) ? parallelTotalWidth(p) : totalWidth(cs))}` });
    const dir = curve || path
      ? `${bearingText(m.startBearing)} → ${bearingText(m.endBearing)}`
      : bearingText(m.startBearing);
    lines.push({ text: `方向 ${dir}` });
    const solved = p.curve?.ok ? p.curve : null;
    if (isCurve && !solved) lines.push({ text: `圆心角 ${angleText(m.includedAngle)}` });
    if (solved && freeOn(p) && !p.freeFallback) lines.push(...freeLines(p, s, solved.cand));
    else if (solved) {
      const c = solved.cand;
      const radius = Number.isFinite(c.radius) ? ` · 半径 ${c.radius.toFixed(0)} m` : '';
      const turn = c.turnAngle > 0 ? ` · 总转角 ${angleText((c.turnAngle * 180) / Math.PI)}` : '';
      const tab = solved.count > 1 ? ` · 线形 ${solved.index + 1}/${solved.count}（Tab 切换）` : '';
      lines.push({ text: `曲线 · ${TANGENT_SHAPE_NAMES[c.shape]}${radius}${turn}${tab}`, tone: 'info' });
    }
    const angles = [m.startJunctionAngle, m.endJunctionAngle].filter((a): a is number => a !== null);
    if (angles.length > 0) {
      const a = Math.min(...angles);
      lines.push({ text: `交角 ${a.toFixed(0)}°`, });
    }
    // 交角和转角是两个量：接上路口时也要让玩家看到这一笔转了多少
    if (m.turnAngle !== null) lines.push({ text: `转角 ${turnText(m.turnAngle)}` });
    if (isCurve) {
      if (cs && cs.roadClass !== 'ramp') {
        const speed = penSpeed(p, cs);
        const radius = solved && Number.isFinite(solved.cand.radius) ? solved.cand.radius : m.minRadius!;
        lines.push(limitLine(solved ? '半径' : '最小半径', radius, 'm', urbanCurveRadius(speed), RADIUS_TOLERANCE));
        lines.push(limitLine('平曲线长度', m.length, 'm', urbanCurveLength(speed)));
      } else {
        lines.push({ text: `最小半径 ${radiusText(m.minRadius!)}` });
      }
    }
    const gradeWarn = cs && cs.roadClass !== 'ramp' ? urbanMaxGrade(penSpeed(p, cs)).general : GRADE_WARN * 100;
    const gradeTone = Math.abs(m.grade) / 100 > GRADE_MAX ? 'error' : Math.abs(m.grade) > gradeWarn ? 'warn' : undefined;
    lines.push({ text: `坡度 ${gradeText(m.grade)}`, tone: gradeTone });
    if (m.clearance !== null) lines.push({ text: `净空 ${clearanceText(m.clearance, MIN_CLEARANCE, STANDARD_CLEARANCE)}` });
    lines.push(...waterLines(p, s, h, m.length));
    crossings = m.crossings;
  }
  lines.push(...entryLines(p, role === 'end'));
  const attached = h.target.kind !== 'point';
  const above = heightAboveGround(p.editor.network, h.position, h.elevation);
  lines.push({ text: `离地 ${above.toFixed(1)} m${attached ? '（吸附）' : ''}` });
  const depth = waterDepthAt(p.editor.network.ground, h.position.x, h.position.y);
  if (depth > 0) lines.push({ text: `此处水深 ${depth.toFixed(1)} m`, tone: 'info' });
  if (s && s !== p.start) lines.push({ text: '从路端延长', tone: 'info' });
  if (s?.align && role !== 'start') lines.push({ text: `起点${ALIGN_NOTES[s.align]}`, tone: 'info' });
  for (const t of tapers) lines.push({ text: `渐变段 ${t.toFixed(0)} m`, tone: 'info' });
  if (parallelOn(p) && s) lines.push({ text: `平行 ${parallelRoads(p).length} 条${p.startGroup ? ' · 从已有路端续画整组' : ` · 间距 ${p.settings.parallelGap} m`}`, tone: 'info' });
  for (const n of h.notes) lines.push({ text: n, tone: 'info' });
  if (p.freeFallback && role === 'end') lines.push({ text: '终点接路端：两端相切，按自动求', tone: 'info' });
  if (p.alongSkipped) lines.push({ text: '自由曲线不沿已有路走（2 切回自动可沿线修）', tone: 'info' });
  if (plan) {
    if (!plan.ok) {
      // 有冲突对象时写差值和方向，地图上圈出对象；没有就写规划的原因
      const blocker = 'blocker' in plan ? plan.blocker : undefined;
      if (blocker) lines.push({ text: blocker.text, tone: 'error', ...(blocker.detail ? { detail: blocker.detail } : {}) });
      else for (const e of plan.errors) lines.push({ text: e, tone: 'error' });
    }
    for (const w of plan.warnings) {
      // 半径、平曲线长度的对照已经在上面按档位上了色，不再重复贴同一句规划警告；其它警告照常显示。
      // 平行时上面按笔线对照，规划按每条路判（内侧那条半径更小），句子要留着
      if (!parallelOn(p) && (w.startsWith('最小半径 ') || w.startsWith('平曲线长度 '))) continue;
      lines.push({ text: w, tone: 'warn' });
    }
  }
  const marks = notes.marks;
  if (marks.length > 0) {
    const name = CROSSING_MODE_NAMES[marks[0]!.kind];
    lines.push({ text: `${name} ${marks.length} 处（3 切换交叉方式）`, tone: 'info' });
    const marked = marks.map((m) => ({ position: m.position, newElevation: m.newElevation, otherElevation: m.otherElevation, clearance: Math.abs(m.newElevation - m.otherElevation) }));
    return { lines, crossings: marked, crossingName: name };
  }
  if (notes.none && plan) lines.push({ text: `交叉方式 ${CROSSING_MODE_NAMES[p.settings.crossing]}：这一笔没有要立体交叉的交点`, tone: 'info' });
  return { lines, crossings };
}
