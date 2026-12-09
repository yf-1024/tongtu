import { distance, normalize, sub } from '../core/math/vec';
import { alongRoadPath } from '../core/snapping/alongRoad';
import { alignHalfCellStart, computeSnap, extendFromRoadEnd, measureRoad } from '../core/snapping/snap';
import type { PlacedPoint, SnapResult, SnapSettings } from '../core/snapping/types';
import type { CubicBezier } from '../core/math/bezier';
import type { EditorContext } from './EditorContext';
import { projectOntoRay } from './drawConstraints';
import { type RefLineCache, endRoadEnd, offsetPathTo, solveCurve, solveFree, startDirection } from './roadCurveSolve';
import { curvePieces, freeOn, isRamp, parallelOn, parallelTotalWidth, penRole } from './roadPenQueries';
import { type CurveSolve, MIN_PICK_DISTANCE, type PenState, type PointerState } from './roadPenTypes';
import type { ToolContext } from './Tool';

/** 吸附半径（米）：随相机距离变化，屏幕上大致是固定的像素数。 */
export function snapRadius(editor: EditorContext): number {
  return Math.min(30, Math.max(3, editor.camera.distance * 0.02));
}

export interface HoverInput {
  readonly pointer: PointerState | null;
  readonly ctx: ToolContext | null;
  readonly snap: SnapSettings;
  /** 起点吸在空地格点上（半格宽的单幅路方向定下来后起点可能横向挪半格）。 */
  readonly startOnGrid: boolean;
  readonly refLineCache: RefLineCache;
}

/** 光标移动后重新算出的吸附结果和由它定下的线形。 */
export interface HoverResult {
  readonly actualStart: PlacedPoint | null;
  readonly hover: SnapResult | null;
  readonly alongPath: CubicBezier[] | null;
  readonly curve: CurveSolve | null;
  readonly alongSkipped: boolean;
  readonly freeFallback: boolean;
}

type Work = { -readonly [K in keyof PenState]: PenState[K] };

/** 按坡度建造：终点是自由点时，把终点高程改成起点高程加坡度乘弧长（吸附到已有道路或节点的终点保持原高程）。 */
function applyGrade(w: Work): void {
  const s = w.actualStart;
  const h = w.hover;
  if (w.gradePercent === null || !s || !h || penRole(w) !== 'end' || h.target.kind !== 'point') return;
  if (distance(s.position, h.position) < MIN_PICK_DISTANCE) return;
  const path = w.alongPath ?? curvePieces(w);
  const m = measureRoad(w.editor.network, {
    start: s,
    end: { position: h.position, elevation: h.elevation, target: h.target },
    control: null,
    previousDirection: w.prevDir,
    ...(path ? { path } : {}),
  });
  w.hover = { ...h, elevation: s.elevation + (w.gradePercent / 100) * m.length };
}

/**
 * 按光标位置重新吸附：定出实际起点、吸附点，以及沿已有路、偏移线或曲线求解的线形。
 * 吸附引擎只管位置；平行匝道不吸已有道路、从平行路端续画时终点约束在已有路方向上等规则在这里处理。
 */
export function computeHover(pen: PenState, input: HoverInput): HoverResult {
const { pointer: p, ctx } = input;
const w: Work = { ...pen, actualStart: pen.start, alongPath: null, curve: null };
if (!p || !ctx) {
  w.hover = null;
  return w;
}
  const cursor = ctx.pickAboveGround(p.x, p.y, w.settings.height);
  if (!cursor) {
    w.hover = null;
    return w;
  }
  const z = w.editor.network.ground.heightAt(cursor.x, cursor.y) + w.settings.height;
  const role = penRole(w);
  const parallel = parallelOn(w);
  // 拖终点方向时光标不再代表终点位置，终点固定在按下处
  const dragEnd = w.dragEnd;
  if (dragEnd) {
    const d = sub(cursor, dragEnd.hover.position);
    dragEnd.dir = Math.hypot(d.x, d.y) > snapRadius(w.editor) ? normalize(d) : null;
  }
  // Alt 只保留对已有道路的吸附，不挪起点；平行路的起点是整组中心线上的点，不换成断头
  if (w.start && !p.alt && !parallel) {
    const toward = dragEnd?.hover.position ?? w.control ?? cursor;
    const net = w.editor.network;
    w.actualStart =
      extendFromRoadEnd(net, w.start, toward) ??
      (input.startOnGrid ? alignHalfCellStart(net, w.start, toward, w.settings.crossSectionId) : null) ??
      w.start;
  }
  w.hover = dragEnd?.hover ?? computeSnap(w.editor.network, {
    cursor,
    elevation: z,
    radius: snapRadius(w.editor),
    role,
    crossSectionId: w.settings.crossSectionId,
    start: w.actualStart,
    control: w.control,
    // 控制点：起点有方向时吸在切线射线上（吸附引擎的 tangent 锁定）；Shift 本笔折角，不给方向
    previousDirection: role === 'control' ? (p.shift || !w.actualStart ? null : startDirection(w, w.actualStart)) : w.prevDir,
    settings: input.snap,
    free: p.alt,
    ...(parallel ? { width: parallelTotalWidth(w) } : {}),
  });
  // 吸附引擎的切线锁定只在角度吸附打开、没按 Alt 时生效，吸到已有道路时也不在射线上：相切是硬约束，这里再投一次
  if (role === 'control' && !p.shift && w.actualStart) {
    const s = w.actualStart;
    const dir = startDirection(w, s);
    const q = dir ? projectOntoRay(s.position, dir, w.hover.position, MIN_PICK_DISTANCE) : null;
    if (q && distance(q, w.hover.position) > 1e-6) {
      const net = w.editor.network;
      w.hover = {
        position: q,
        elevation: net.ground.heightAt(q.x, q.y) + w.settings.height,
        kind: 'extension',
        target: { kind: 'point', position: q },
        guides: [{ kind: 'extension', from: s.position, to: q, label: '与上一段相切' }],
        notes: [],
      };
    }
  }
  // 平行匝道：笔线是整组中心线，吸到已有路上会让贴主线那条压进主线中间；端点要落在主线右侧边缘才修出入口，所以不吸已有道路
  if (parallel && isRamp(w) && (w.hover.kind === 'node' || w.hover.kind === 'segment' || w.hover.kind === 'junction-align')) {
    w.hover = { position: cursor, elevation: z, kind: 'free', target: { kind: 'point', position: cursor }, guides: [], notes: [] };
  }
  // 从一组平行路续画、直线模式：终点约束在已有路的方向上，各条路才能接上
  const g = w.startGroup;
  if (g && parallel && role === 'end' && w.settings.mode === 'straight' && !dragEnd) {
    const net = w.editor.network;
    const q = projectOntoRay(g.position, g.direction, w.hover.position, MIN_PICK_DISTANCE);
    w.hover = {
      position: q,
      elevation: net.ground.heightAt(q.x, q.y) + (w.hover.elevation - net.ground.heightAt(w.hover.position.x, w.hover.position.y)),
      kind: 'extension',
      target: { kind: 'point', position: q },
      guides: [{ kind: 'extension', from: g.position, to: q, label: '沿已有路的方向' }],
      notes: [],
    };
  }
  // 起点、终点都在已有道路正上方（起点没有换成断头）：沿那条路走，不用直线或控制点
  const endAlong = role === 'end' ? w.hover.along : undefined;
  const offsetPath = role === 'end' && w.actualStart === w.start ? offsetPathTo(w, input.refLineCache, w.hover) : null;
  const alongRoad = !!endAlong && !!w.startAlong && w.actualStart === w.start && !parallel;
  const free = freeOn(w);
  // 自由子模式：控制点是玩家放的，不沿已有路或偏移线走
  w.alongSkipped = free && (alongRoad || !!offsetPath);
  // 平行修路不接单个路端（solveCurve 同样不取路端方向），没有"终点接路端按自动"
  const fallback = free && !parallel && role === 'end' && endRoadEnd(w, w.hover) !== null;
  if (alongRoad && !free) {
    w.alongPath = alongRoadPath(w.editor.network, w.startAlong!, endAlong!);
  } else if (offsetPath && !free) {
    w.alongPath = offsetPath;
  } else if (w.settings.mode === 'curve' && role === 'end' && w.actualStart) {
    w.curve = free ? solveFree(w, w.actualStart, w.hover, fallback) : solveCurve(w, w.actualStart, w.hover, p.shift);
  }
  w.freeFallback = fallback;
  applyGrade(w);
  return w;
}
