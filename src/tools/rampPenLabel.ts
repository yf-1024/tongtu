import { CircleGeometry, Mesh } from 'three';
import { heightAboveGround } from '../core/ground';
import { TANGENT_SHAPE_NAMES } from '../core/math/tangentPath';
import type { Vec2 } from '../core/math/types';
import { addScaled, rightNormal } from '../core/math/vec';
import { RADIUS_TOLERANCE, rampCurveRadius, rampMaxGrade } from '../core/network/alignment';
import { isMotorUse, laneInfos, totalWidth } from '../core/network/crossSections';
import type { RampSite } from '../core/network/rampSite';
import type { RampKind } from '../core/network/rampTypes';
import { MIN_CLEARANCE } from '../core/network/rules';
import { layFlat, toThreeXY } from '../render/coords';
import type { LabelLine } from './EditorContext';
import { angleText, clearanceText, gradeLimitLine, gradeText, lengthText, limitLine } from './format';
import { KIND_NAMES, LANE_CHANGE_TEXT, OVERLAY_LIFT, type RampPenState } from './rampPenState';

export function placeMarker(pen: RampPenState, m: Mesh, p: Vec2 | null, elevation: number): void {
  m.visible = p !== null;
  if (!p) return;
  toThreeXY(p, elevation + OVERLAY_LIFT, m.position);
  m.scale.setScalar(Math.min(12, Math.max(1, pen.editor.camera.distance * 0.012)) * 1.6);
}

export function attachPoint(pen: RampPenState, site: RampSite): Vec2 {
  const net = pen.editor.network;
  const cs = net.getCrossSection(net.getSegment(site.segmentId)?.crossSectionId ?? '');
  return addScaled(site.position, rightNormal(site.tangent), (cs ? totalWidth(cs) / 2 : 0) * (site.rightSide ? 1 : -1));
}

export function refreshMarkers(pen: RampPenState): void {
  const fork = pen.fork ?? (pen.site ? null : pen.hoverFork);
  const site = fork ? null : pen.mode === 'entry' ? pen.hoverSite : (pen.site ?? pen.hoverSite);
  const at = fork ? fork.position : site ? attachPoint(pen, site) : null;
  placeMarker(pen, pen.markers.site, at, (fork ?? site)?.elevation ?? 0);
  const bad = site && pen.mode === 'site' && (pen.siteCheck?.errors.length ?? 0) > 0;
  pen.markers.site.material = bad ? pen.errorMarkerMaterial : pen.markerMaterial;
  const end = pen.mode === 'connect' ? pen.hoverSite : null;
  placeMarker(pen, pen.markers.end, end ? attachPoint(pen, end) : null, end?.elevation ?? 0);
  const far = pen.hoverFar;
  placeMarker(pen, pen.markers.far, far && far.kind !== 'free' ? far.position : null, far?.elevation ?? 0);
  while (pen.viaMarkers.length < pen.strokes.length) {
    const m = new Mesh(layFlat(new CircleGeometry(0.45, 16)), pen.markerMaterial);
    m.renderOrder = 10;
    pen.ctx?.overlay.add(m);
    pen.viaMarkers.push(m);
  }
  pen.viaMarkers.forEach((m, i) => {
    const e = pen.strokes[i]?.end;
    placeMarker(pen, m, e?.position ?? null, e?.elevation ?? 0);
  });
}

/** 变速车道的名字：两条车道宽时带"双车道"。 */
export function laneName(pen: RampPenState, kind: RampKind): string {
  const cs = pen.editor.network.getCrossSection(pen.cs());
  const double = pen.host.inputs().junctionLanes === 'double' && cs !== undefined && laneInfos(cs).filter((l) => isMotorUse(l.use)).length === 2;
  if (double) return kind === 'exit' ? '双车道减速车道' : '双车道加速车道';
  return kind === 'exit' ? '减速车道渐变段' : '加速车道';
}

export function refreshLabel(pen: RampPenState): void {
  const p = pen.pointer;
  if (!p) {
    pen.editor.hideLabel();
    return;
  }
  const net = pen.editor.network;
  const lines: LabelLine[] = [];
  if (pen.mode === 'site') {
    if (pen.hoverFork) {
      lines.push({ text: `双车道匝道${pen.hoverFork.kind === 'exit' ? '终点' : '起点'}的断头：修匝道${pen.hoverFork.kind === 'exit' ? '分岔' : '汇合'}（两条单车道分支）` });
    } else {
      siteLines(pen, lines, pen.hoverSite, 'exit');
    }
  } else if (pen.mode === 'fork') {
    forkLabel(pen, lines);
  } else if (pen.mode === 'connect') {
    connectLines(pen, lines);
  } else if (pen.mode === 'draft') {
    draftLines(pen, lines);
  } else {
    const kind: RampKind = pen.mode === 'entry' ? 'entry' : 'exit';
    const far = pen.mode === 'entry' ? null : pen.hoverFar;
    const cs = net.getCrossSection(pen.cs());
    if (pen.mode === 'entry') {
      lines.push({ text: `入口 · 匝道 ${cs?.name ?? ''}` });
      siteLines(pen, lines, pen.hoverSite, 'entry', true);
    } else {
      lines.push({ text: `出口 · 匝道 ${cs?.name ?? ''}${pen.strokes.length > 0 ? ` · 第 ${pen.strokes.length + 1} 笔` : ''}` });
      if (pen.collectorStart() && pen.strokes.length === 0) lines.push({ text: '集散车道：在同一条主线右侧下游点终点', tone: 'info' });
      if (far) {
        const attached = far.target.kind !== 'point';
        lines.push({ text: `${attached ? '终点' : '光标处'}离地 ${heightAboveGround(net, far.position, far.elevation).toFixed(1)} m${attached ? '（吸附）' : ''}` });
      }
      overLines(pen, lines);
    }
    solveLines(pen, lines);
    spanLines(pen, lines);
    const plan = pen.plan;
    if (plan?.ok) {
      const sh = plan.shape;
      lines.push({ text: `匝道长度 ${lengthText(sh.length)}` });
      if (sh.minRadius !== null) {
        lines.push({ text: `转角 ${angleText(sh.turnDeg)}` });
        lines.push(limitLine('最小半径', sh.minRadius, 'm', rampCurveRadius(sh.speedKmh, sh.code), RADIUS_TOLERANCE));
      } else {
        lines.push({ text: '最小半径 直线' });
      }
      lines.push(gradeLimitLine(sh.grade, rampMaxGrade(sh.speedKmh, kind, sh.code), kind));
      lines.push({ text: `出入口 ${sh.junctionLanes === 'double' ? '双车道' : '单车道'}变速车道` });
      lines.push({ text: `${laneName(pen, kind)} ${plan.length.toFixed(0)} m` });
      if (plan.through) lines.push({ text: '与相邻匝道贯通成辅助车道', tone: 'info' });
      if (plan.laneChange) lines.push({ text: LANE_CHANGE_TEXT[plan.laneChange], tone: 'info' });
    }
    if (plan) {
      if (!plan.ok) for (const e of plan.errors) lines.push({ text: e, tone: 'error' });
      for (const w of plan.warnings) {
        // 半径、纵坡的对照已经在上面按档位上了色，不再重复贴同一句规划警告
        if (w.startsWith('最小半径 ') || w.startsWith('纵坡 ')) continue;
        lines.push({ text: w, tone: 'warn' });
      }
    }
  }
  if (pen.clearance !== null && pen.mode !== 'site') lines.push({ text: `净空 ${clearanceText(pen.clearance, MIN_CLEARANCE)}` });
  if (pen.waterSpans.length > 0) waterLines(pen, lines);
  lines.push(...pen.host.inputs().extraLines);
  pen.editor.showLabel(p.x, p.y, lines);
}

/** 匝道过水：水段长度、最大水深；用了桥 / 隧道快捷方式时说明纵断面按什么求。 */
function waterLines(pen: RampPenState, lines: LabelLine[]): void {
  const wet = pen.waterSpans.reduce((sum, span) => sum + (span.s1 - span.s0), 0);
  const depth = Math.max(...pen.waterSpans.map((span) => span.maxDepth));
  lines.push({ text: `过水 ${wet.toFixed(0)} m · 最大水深 ${depth.toFixed(1)} m`, tone: 'info' });
  const quick = pen.host.inputs().waterCrossing;
  if (!quick) return;
  lines.push({ text: quick === 'bridge' ? '桥：过水段按最低净空抬高，两岸之间自动起坡' : '隧道：过水段按最低覆土压低，两岸之间自动下坡', tone: 'info' });
}

/** draft 模式：中间点笔数、远端离地高度、线形和不接主线时的规划结果。 */
export function draftLines(pen: RampPenState, lines: LabelLine[]): void {
  const cs = pen.editor.network.getCrossSection(pen.cs());
  lines.push({ text: `匝道 ${cs?.name ?? ''}${pen.strokes.length > 0 ? ` · 第 ${pen.strokes.length + 1} 笔` : ''} · 点主线修入口` });
  const far = pen.hoverFar;
  if (far) {
    const attached = far.target.kind !== 'point';
    lines.push({ text: `${attached ? '终点' : '光标处'}离地 ${heightAboveGround(pen.editor.network, far.position, far.elevation).toFixed(1)} m${attached ? '（吸附）' : ''}` });
  }
  overLines(pen, lines);
  solveLines(pen, lines);
  const plan = pen.draftPlan;
  if (!plan) return;
  if (!plan.ok) for (const e of plan.errors) lines.push({ text: e, tone: 'error' });
  for (const w of plan.warnings) lines.push({ text: w, tone: 'warn' });
}

/** 光标在主线上方或下方、高差够净空：说明这一点是中间点，以及怎样改成接主线。 */
export function overLines(pen: RampPenState, lines: LabelLine[]): void {
  const o = pen.hoverOver;
  if (!o) return;
  const cs = pen.editor.network.getCrossSection(pen.editor.network.getSegment(o.site.segmentId)?.crossSectionId ?? '');
  const where = o.dz > 0 ? '上方' : '下方';
  lines.push({ text: `中间点：在「${cs?.name ?? '主线'}」${where} ${Math.abs(o.dz).toFixed(1)} m（不小于净空 ${MIN_CLEARANCE} m）`, tone: 'info' });
  lines.push({ text: `要接这条主线，把光标直接点在它的路面上`, tone: 'info' });
}

/** 分合流点的校验、附加车道长度和主线车道数增减。 */
export function siteLines(pen: RampPenState, lines: LabelLine[], s: RampSite | null, kind: RampKind, hasStart = false): void {
  const n = KIND_NAMES[kind];
  if (!s) {
    lines.push({ text: `移到单幅快速路上选${n.point}`, tone: 'info' });
    return;
  }
  lines.push({ text: `${n.point} · 离地 ${heightAboveGround(pen.editor.network, s.position, s.elevation).toFixed(1)} m` });
  if (pen.hoverAligned) lines.push({ text: '对齐对面匝道口', tone: 'info' });
  const check = pen.siteCheck;
  if (check?.length != null) lines.push({ text: `${laneName(pen, kind)} ${check.length.toFixed(0)} m` });
  if (check?.laneChange && !hasStart) lines.push({ text: LANE_CHANGE_TEXT[check.laneChange], tone: 'info' });
  for (const e of check?.errors ?? []) lines.push({ text: e, tone: 'error' });
  if (!hasStart) for (const w of check?.warnings ?? []) lines.push({ text: w, tone: 'warn' });
}

export function solveLines(pen: RampPenState, lines: LabelLine[]): void {
  const solved = pen.solve;
  if (!solved?.ok) return;
  const c = solved.cand;
  const radius = Number.isFinite(c.radius) ? ` · 半径 ${c.radius.toFixed(0)} m` : '';
  const turn = c.turnAngle > 0 ? ` · 总转角 ${angleText((c.turnAngle * 180) / Math.PI)}` : '';
  lines.push({ text: `曲线 · ${TANGENT_SHAPE_NAMES[c.shape]}${radius}${turn}`, tone: 'info' });
  if (pen.host.inputs().gradePercent !== null) lines.push({ text: `按坡度建造 ${gradeText(pen.host.inputs().gradePercent!)}（G 修改）`, tone: 'info' });
}

export function spanLines(pen: RampPenState, lines: LabelLine[]): void {
  const levels = new Set(pen.radiusSpans.map((x) => x.level));
  if (levels.size > 0) {
    const parts = [...(levels.has('general') ? ['琥珀色：半径低于一般值'] : []), ...(levels.has('limit') ? ['红色：半径低于极限值'] : [])];
    lines.push({ text: `预览条带 ${parts.join(' · ')}`, tone: levels.has('limit') ? 'error' : 'warn' });
  }
}

export function connectLines(pen: RampPenState, lines: LabelLine[]): void {
  const plan = pen.connectPlan;
  const collector = pen.hoverSite !== null && pen.isCollector(pen.hoverSite);
  lines.push({ text: collector ? '集散车道 · 隔 2 m 分隔带沿主线，两端以出口、入口接主线' : '连接匝道 · 出口 + 入口，中间节点相接' });
  siteLines(pen, lines, pen.hoverSite, 'entry', true);
  solveLines(pen, lines);
  spanLines(pen, lines);
  if (!plan) return;
  if (plan.ok) {
    const shapes = [plan.first.shape, plan.second.shape];
    lines.push({ text: `${collector ? '集散车道' : '匝道'}长度 ${lengthText(shapes[0]!.length + shapes[1]!.length)}` });
    const radii = shapes.map((s) => s.minRadius).filter((x): x is number => x !== null);
    if (radii.length > 0) {
      lines.push({ text: `转角 ${angleText(shapes[0]!.turnDeg + shapes[1]!.turnDeg)}` });
      lines.push(limitLine('最小半径', Math.min(...radii), 'm', rampCurveRadius(shapes[0]!.speedKmh, shapes[0]!.code), RADIUS_TOLERANCE));
    } else {
      lines.push({ text: '最小半径 直线' });
    }
    lines.push({ text: `${laneName(pen, 'exit')} ${plan.first.length.toFixed(0)} m · ${laneName(pen, 'entry')} ${plan.second.length.toFixed(0)} m` });
  } else {
    for (const e of plan.errors) lines.push({ text: e, tone: 'error' });
  }
  for (const w of plan.warnings) {
    if (w.startsWith('最小半径 ') || w.startsWith('纵坡 ')) continue;
    lines.push({ text: w, tone: 'warn' });
  }
}

/** 修分岔时的浮动标签：第几条分支、在哪一侧、这条分支的线形和规划的错误、警告。 */
export function forkLabel(pen: RampPenState, lines: LabelLine[]): void {
  const fork = pen.fork!;
  const second = pen.forkFirst !== null;
  const side = second ? (pen.forkFirst!.side === 'left' ? 'right' : 'left') : pen.forkSide;
  lines.push({ text: `匝道${fork.kind === 'exit' ? '分岔' : '汇合'} · 第 ${second ? 2 : 1} 条分支（${side === 'left' ? '左' : '右'}侧，单车道匝道）` });
  solveLines(pen, lines);
  spanLines(pen, lines);
  const plan = pen.forkPlan;
  if (!plan) return;
  if (plan.ok) {
    const sh = plan.shapes[plan.shapes.length - 1]!;
    lines.push({ text: `分支长度 ${lengthText(sh.length)}` });
    if (sh.minRadius !== null) lines.push(limitLine('最小半径', sh.minRadius, 'm', rampCurveRadius(sh.speedKmh, sh.code), RADIUS_TOLERANCE));
    lines.push(gradeLimitLine(sh.grade, rampMaxGrade(sh.speedKmh, fork.kind, sh.code), fork.kind));
  } else {
    for (const e of plan.errors) lines.push({ text: e, tone: 'error' });
  }
  for (const w of plan.warnings) {
    if (w.startsWith('最小半径 ') || w.startsWith('纵坡 ')) continue;
    lines.push({ text: w, tone: 'warn' });
  }
}
