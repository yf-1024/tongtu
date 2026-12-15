import type { RampStroke } from '../core/network/rampPath';
import { planRampFork } from '../core/network/rampFork';
import { planRamp } from '../core/network/rampPlan';
import type { RampPlanResult } from '../core/network/rampTypes';
import type { SnapResult } from '../core/snapping/types';
import type { SnapTarget } from '../core/network/operations';
import { resetNotice } from './hints';
import { chainStart, checkSite, endDirectionAt, farElevation, path, solvePath } from './rampPenLine';
import { clearLane, pathPieces } from './rampPenPlan';
import { entryRequest, exitRequest, forkRequest, planConnect, planDraft } from './rampPenRequest';
import { LANE_CHANGE_TEXT, type RampPenState } from './rampPenState';

/** 起点：点主线是出口（左侧是左侧出口），点断头是分岔。 */
export function pickStart(pen: RampPenState): void {
  if (pen.hoverFork) {
    pen.fork = pen.hoverFork;
    pen.forkFirst = null;
    pen.strokes = [];
    pen.viaDirections = [];
    pen.siteCheck = null;
    clearLane(pen);
    pen.markDirty();
    return;
  }
  const s = pen.hoverSite;
  if (!s) return;
  // 选点阶段就能判断的错误：不进入下一步
  const check = checkSite(pen, s, 'exit');
  if (check.errors.length > 0) {
    pen.siteCheck = check;
    pen.editor.notify(check.errors.join('；'), 'error');
    return;
  }
  pen.site = s;
  pen.strokes = [];
  pen.viaDirections = [];
  pen.siteCheck = null;
  clearLane(pen);
  pen.markDirty();
}

/** 在空地上放中间点：这一笔画不出来时提示，不放。 */
export function addVia(pen: RampPenState, far: SnapResult): void {
  const from = chainStart(pen);
  if (!from) return;
  const solved = solvePath(pen, from, far.position, undefined);
  if (!solved.ok) {
    pen.editor.notify(solved.error, 'error');
    return;
  }
  const z = farElevation(pen, far, from, solved.cand.length);
  const strokes = [...pen.strokes, { ...path(pen, solved.cand.pieces), end: { position: far.position, elevation: z } }];
  // 先试画：整条放不下（半径太小等）时不放
  const check = pathPieces(pen, strokes, { position: far.position, elevation: z }, 'exit');
  if (check && !check.ok) {
    pen.editor.notify(check.error, 'error');
    return;
  }
  pen.strokes = strokes;
  pen.viaDirections = [...pen.viaDirections, solved.cand.endDirection];
  pen.lastViaCursor = pen.hoverCursor;
  pen.markDirty();
}

export function finishAtLastVia(pen: RampPenState): void {
  const last = pen.strokes[pen.strokes.length - 1]!.end!;
  const far: SnapResult = { kind: 'free', guides: [], notes: [], position: last.position, elevation: last.elevation, target: { kind: 'point', position: last.position } };
  if (pen.fork) {
    confirmFork(pen, far.target, far.elevation, pen.strokes);
    return;
  }
  if (pen.mode === 'draft') {
    confirmDraft(pen, far.target, far.elevation, pen.strokes);
    return;
  }
  confirmExit(pen, far.target, far.elevation, pen.strokes);
}

/** 画完一笔：远端是已有道路的端头、路段，或空地（Enter）。 */
export function confirmFar(pen: RampPenState, far: SnapResult): void {
  const from = chainStart(pen);
  if (!from) return;
  const solved = solvePath(pen, from, far.position, endDirectionAt(pen, far.target), far.elevation);
  if (!solved.ok) {
    pen.editor.notify(solved.error, 'error');
    return;
  }
  const strokes = [...pen.strokes, path(pen, solved.cand.pieces)];
  const z = farElevation(pen, far, from, solved.cand.length);
  if (pen.fork) confirmFork(pen, far.target, z, strokes);
  else if (pen.mode === 'draft') confirmDraft(pen, far.target, z, strokes);
  else confirmExit(pen, far.target, z, strokes);
}

export function confirmDraft(pen: RampPenState, far: SnapTarget, farElevation: number, strokes: readonly RampStroke[]): void {
  const result = planDraft(pen, far, farElevation, strokes);
  pen.draftPlan = result;
  pen.planDirty = false;
  if (!result.ok) {
    pen.editor.notify(result.errors.join('；'), 'error');
    return;
  }
  pen.editor.execute('修路', result.changeset);
  const reset = resetNotice(result as Parameters<typeof resetNotice>[0]);
  const notes = [...result.warnings, ...(reset ? [reset] : [])];
  if (notes.length > 0) pen.editor.notify(`已修路：${notes.join('；')}`, result.warnings.length > 0 ? 'warn' : 'info');
  pen.reset();
  pen.host.done();
}

export function confirmExit(pen: RampPenState, far: SnapResult['target'], farElevation: number, strokes: readonly RampStroke[]): void {
  const result = planRamp(pen.editor.network, exitRequest(pen, far, farElevation, strokes));
  pen.plan = result;
  pen.planDirty = false;
  commitRamp(pen, result, '出口');
}

export function commitRamp(pen: RampPenState, result: RampPlanResult, name: string): void {
  if (!result.ok) {
    pen.editor.notify(result.errors.join('；'), 'error');
    return;
  }
  pen.editor.execute(`修${name}`, result.changeset);
  const notes = [...result.warnings];
  if (result.through) notes.unshift('已与相邻匝道贯通为辅助车道');
  if (result.laneChange) notes.unshift(LANE_CHANGE_TEXT[result.laneChange]);
  const reset = resetNotice(result);
  if (reset) notes.push(reset);
  notifyBuilt(pen, name, notes, result.warnings.length > 0);
  pen.reset();
  pen.host.done();
}

export function notifyBuilt(pen: RampPenState, name: string, notes: readonly string[], hasWarning: boolean): void {
  pen.editor.notify(`已修${name}（Ctrl+Z 撤销）${notes.length > 0 ? `：${notes.join('；')}` : ''}`, hasWarning ? 'warn' : 'info');
}

export function confirmEntry(pen: RampPenState): void {
  const req = entryRequest(pen);
  if (!req || !req.ok) {
    if (req && !req.ok) pen.editor.notify(req.error, 'error');
    return;
  }
  const result = planRamp(pen.editor.network, req.request);
  pen.plan = result;
  commitRamp(pen, result, '入口');
}

export function confirmFork(pen: RampPenState, far: SnapResult['target'], farElevation: number, strokes: readonly RampStroke[]): void {
  const req = forkRequest(pen, far, farElevation, strokes);
  if (!req) return;
  const result = planRampFork(pen.editor.network, req);
  pen.forkPlan = result;
  pen.planDirty = false;
  if (!result.ok) {
    pen.editor.notify(result.errors.join('；'), 'error');
    return;
  }
  if (!pen.forkFirst) {
    pen.forkFirst = req.branches[0]!;
    pen.strokes = [];
    pen.viaDirections = [];
    pen.lastViaCursor = null;
    pen.waterChoices = [];
    pen.waterMarks = [];
    pen.markDirty();
    return;
  }
  const what = pen.fork!.kind === 'exit' ? '匝道分岔' : '匝道汇合';
  pen.editor.execute(`修${what}`, result.changeset);
  const reset = resetNotice(result);
  const notes = [...result.warnings, ...(reset ? [reset] : [])];
  notifyBuilt(pen, what, notes, result.warnings.length > 0);
  pen.reset();
  pen.host.done();
}

export function confirmConnect(pen: RampPenState): void {
  const result = planConnect(pen);
  pen.connectPlan = result;
  pen.planDirty = false;
  if (!result.ok) {
    pen.editor.notify(result.errors.join('；'), 'error');
    return;
  }
  const name = pen.hoverSite && pen.isCollector(pen.hoverSite) ? '集散车道' : '连接匝道';
  pen.editor.execute(`修${name}`, result.changeset);
  const notes = [...result.warnings];
  const reset = resetNotice({ laneLinksReset: [...result.first.laneLinksReset, ...result.second.laneLinksReset], controlReset: [...result.first.controlReset, ...result.second.controlReset] });
  if (reset) notes.push(reset);
  notifyBuilt(pen, name, notes, result.warnings.length > 0);
  pen.reset();
  pen.host.done();
}
