import { type Changeset, cloneSegment, combineChangesets, emptyChangeset } from '../commands/Changeset';
import { type PlanBase, checkPlannedChange, extendBase, toPlanBase } from './planBase';
import { auxRuns, walkChain } from './rampChain';
import { PlanError } from './rampDraft';
import { rampJunction, rampProblems } from './rampRules';
import { laneSeams, mainDraft, siteStage } from './rampStage';
import type { LaneForm, RampKind, RampLaneSetting } from './rampTypes';
import type { RoadNetwork } from './RoadNetwork';
import { mergeSeams } from './seamCleanup';
import type { NodeId, RoadSegment, SegmentId } from './types';
import { type NetworkView, OverlayView } from './view';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { pointAtLength, projectOnPolyline } from '../math/polyline';
import type { Vec2 } from '../math/types';

// 分合流点上变速车道的读取和修改（#153）：形式、长度、贯通、主线车道数增减都由玩家改，改完就是数据，不另存。
// 修改只重排这条变速车道（去掉再按设定重新放），匝道本身和三角区不动。

/** 分合流点上变速车道现在的样子，全部从附加车道数据读出。 */
export interface RampLaneState {
  readonly kind: RampKind;
  /** 变速车道形式；贯通和主线车道数增减时没有这个概念，为 null。 */
  readonly form: LaneForm | null;
  /** 变速车道全长（米）；贯通和主线车道数增减时为 null。 */
  readonly length: number | null;
  /** 与另一端的匝道贯通成辅助车道。 */
  readonly through: boolean;
  /** 附加车道满宽接到变宽点（主线车道数增减）。 */
  readonly laneChange: boolean;
}

interface LaneSite {
  readonly junction: NonNullable<ReturnType<typeof rampJunction>>;
  readonly exit: boolean;
  readonly left: boolean;
  readonly segs: readonly Readonly<{ id: SegmentId; start: NodeId; end: NodeId }>[];
  readonly state: RampLaneState;
  /** 贯通时另一端的分合流节点。 */
  readonly partner: NodeId | null;
}

function laneSite(view: NetworkView, nodeId: NodeId): LaneSite | null {
  const j = rampJunction(view, nodeId);
  if (!j || !view.getSegment(j.auxSide)?.auxLanes) return null;
  const chain = walkChain(view, j.auxSide, Infinity);
  const run = auxRuns(view, chain).find((r) => chain.pieces.slice(r.first, r.last + 1).some((p) => p.seg.id === j.auxSide));
  if (!run) return null;
  const exit = j.kind === 'diverge';
  const segs = chain.pieces.slice(run.first, run.last + 1).map((p) => p.seg);
  // 取到微米：长度由弧长算出，带浮点误差，改回去时不能因为误差放不下
  const length = Math.round((run.u1 - run.u0) * 1e6) / 1e6;
  const other = exit ? run.startKind : run.endKind;
  const through = other === 'ramp';
  const laneChange = other === 'basic';
  const taper = exit ? run.startTaper : run.endTaper;
  const plain = !through && !laneChange;
  const state: RampLaneState = {
    kind: exit ? 'exit' : 'entry',
    form: plain ? (taper >= length - 1e-6 ? 'direct' : 'parallel') : null,
    length: plain ? length : null,
    through,
    laneChange,
  };
  const partner = through ? (exit ? segs[0]!.start : segs[segs.length - 1]!.end) : null;
  return { junction: j, exit, left: run.left, segs, state, partner };
}

/** 分合流点上变速车道的现状；节点不是分合流点或没有变速车道时为 null。 */
export function rampLaneOf(view: NetworkView, nodeId: NodeId): RampLaneState | null {
  return laneSite(view, nodeId)?.state ?? null;
}

/** 修改的内容：值是设定，null 是这一项恢复自动，没写的保持现状。 */
export type RampLanePatch = { readonly [K in keyof RampLaneSetting]?: RampLaneSetting[K] | null };

export type EditRampLaneResult = { readonly ok: true; readonly changeset: Changeset; readonly warnings: string[] } | { readonly ok: false; readonly errors: string[] };

/**
 * 改分合流点上的变速车道。先把这条变速车道（贯通时是整条辅助车道）的附加车道去掉，再按"现状 + 修改"重新放：
 * 放不下拒绝（不自动缩短），短于规范长度给建议。贯通断开后，另一端的匝道恢复成自己的变速车道。
 */
export function planEditRampLane(network: RoadNetwork | PlanBase, nodeId: NodeId, patch: RampLanePatch): EditRampLaneResult {
  try {
    return edit(toPlanBase(network), nodeId, patch);
  } catch (e) {
    if (e instanceof PlanError) return { ok: false, errors: [e.message] };
    throw e;
  }
}

function edit(base: PlanBase, nodeId: NodeId, patch: RampLanePatch): EditRampLaneResult {
  const site = laneSite(base, nodeId);
  if (!site) throw new PlanError('这里没有变速车道');
  const { junction: j, exit, state } = site;
  // 先按现状钉住每一项，再套上修改
  const pinned: { form?: LaneForm; length?: number; through?: boolean; laneChange?: boolean } = { through: state.through, laneChange: state.laneChange };
  if (state.form) pinned.form = state.form;
  if (state.length !== null) pinned.length = state.length;
  const setting: { form?: LaneForm; length?: number; through?: boolean; laneChange?: boolean } = { ...pinned };
  for (const key of ['form', 'length', 'through', 'laneChange'] as const) {
    const v = patch[key];
    if (v === undefined) continue;
    if (v === null) delete setting[key];
    else Object.assign(setting, { [key]: v });
  }
  // 改了形式但没改长度：长度回到这种形式的规范长度
  if (patch.form !== undefined && patch.length === undefined) delete setting.length;
  // 贯通的辅助车道只有断开才有可改的
  if (state.through && setting.through !== false) return { ok: true, changeset: emptyChangeset(), warnings: [] };

  const strip: Changeset = {
    nodes: { added: [], removed: [], modified: [] },
    segments: {
      added: [],
      removed: [],
      modified: site.segs.map((s) => {
        const before = base.getSegment(s.id)! as RoadSegment;
        const after = cloneSegment(before);
        delete after.auxLanes;
        return { before: cloneSegment(before), after };
      }),
    },
  };
  const base2 = extendBase(base, strip);
  const side = site.left ? 'left' : 'right';
  const nearCs = base.getCrossSection(base.getSegment(j.ramp)!.crossSectionId)!;
  const st = siteStage(base2, { kind: exit ? 'exit' : 'entry', segmentId: j.auxSide, s: 0, side, lane: setting }, nearCs, [], nodeId);
  if (setting.laneChange === true && !st.basic) throw new PlanError('这里不能做主线车道数增减：变速车道另一端要在自动贯通距离内有左红线对齐、车道数相差一条的变宽点，且中间没有别的匝道');
  if (setting.through === true && !st.through) throw new PlanError('这里没有可以贯通的变速车道：入口下游要有一个还没贯通的出口（或出口上游有入口），且两点之间主线横断面相同');
  const warnings = [...st.warnings];
  const { draft } = mainDraft(base2, st);
  let cs = combineChangesets(strip, draft.changeset());
  const seamNodes = new Set<NodeId>([...site.segs.flatMap((s) => [s.start, s.end]), ...laneSeams(st)]);
  seamNodes.delete(nodeId);

  // 贯通断开：另一端的匝道恢复成自己的变速车道
  if (site.partner !== null && !st.through) {
    const other = site.partner;
    const base3 = extendBase(base2, draft.changeset());
    const jo = rampJunction(base3, other)!;
    const nearCsO = base3.getCrossSection(base3.getSegment(jo.ramp)!.crossSectionId)!;
    const sto = siteStage(base3, { kind: exit ? 'entry' : 'exit', segmentId: jo.auxSide, s: 0, side, lane: { through: false } }, nearCsO, [], other);
    warnings.push(...sto.warnings);
    cs = combineChangesets(cs, mainDraft(base3, sto).draft.changeset());
    for (const n of laneSeams(sto)) seamNodes.add(n);
    seamNodes.delete(other);
  }

  // 合掉去掉附加车道后留下的接缝
  const view = new OverlayView(base, cs);
  const seams = [...seamNodes].filter((n) => view.getNode(n)?.segments.length === 2 && !rampJunction(view, n));
  if (seams.length) {
    const m = mergeSeams(view, seams.sort((a, b) => a - b), extendBase(base, cs).peekNextSegmentId());
    cs = combineChangesets(cs, m);
  }

  const errors: string[] = [];
  checkPlannedChange(base, cs, [], errors, warnings);
  if (errors.length) throw new PlanError(errors[0]!);
  const after = new OverlayView(base, cs);
  const touchedSegs = [...cs.segments.added, ...cs.segments.modified.map((m) => m.after)].map((s) => s.id);
  const touchedNodes = [...cs.nodes.added, ...cs.nodes.modified.map((m) => m.after)].map((n) => n.id);
  const problems = rampProblems(after, touchedSegs, touchedNodes);
  if (problems.length) throw new PlanError(`改完后附加车道不合法：${problems[0]}`);
  const layout = computeJunctionLayout(after, nodeId);
  if (!layout?.gore) throw new PlanError(layout?.problem ?? '改完后分合流点做不出三角区');
  return { ok: true, changeset: cs, warnings: [...new Set(warnings)] };
}

const AUTO_ALL: RampLanePatch = { form: null, length: null, through: null, laneChange: null };

/**
 * 玩家改过的项：现状与自动结果不同的那几项（通过按自动设定重放一遍得到自动结果）。
 * 重画匝道、拖分合流点时沿用它们，没改过的项重新自动取值；面板据此深色标出，"恢复自动"就是把它们全部清掉。
 */
export function customRampLane(base: PlanBase, nodeId: NodeId): RampLaneSetting {
  const state = rampLaneOf(base, nodeId);
  if (!state) return {};
  const auto = planEditRampLane(base, nodeId, AUTO_ALL);
  const autoState = auto.ok ? rampLaneOf(new OverlayView(base, auto.changeset), nodeId) : null;
  const out: { form?: LaneForm; length?: number; through?: boolean; laneChange?: boolean } = {};
  // 自动重放失败（现状本身是玩家设的、自动放不下）：现状全部按玩家设定保留
  if (!autoState) {
    if (state.form) out.form = state.form;
    if (state.length !== null) out.length = state.length;
    out.through = state.through;
    out.laneChange = state.laneChange;
    return out;
  }
  if (state.through !== autoState.through) out.through = state.through;
  if (state.laneChange !== autoState.laneChange) out.laneChange = state.laneChange;
  if (state.form !== null && state.form !== autoState.form) out.form = state.form;
  if (state.length !== null && (autoState.length === null || Math.abs(state.length - autoState.length) > 1e-3)) out.length = state.length;
  return out;
}

/** 变速车道自由端把手的位置：出口在上游端、入口在下游端；贯通时是另一端的分合流点。主线车道数增减（自由端是变宽点）没有这个把手。 */
export function rampLaneEnd(view: NetworkView, nodeId: NodeId): { readonly position: Vec2; readonly elevation: number; readonly through: boolean } | null {
  const site = laneSite(view, nodeId);
  if (!site || site.state.laneChange) return null;
  const free = site.exit ? site.segs[0]!.start : site.segs[site.segs.length - 1]!.end;
  const n = view.getNode(free);
  const gore = view.getNode(nodeId);
  if (!n || !gore) return null;
  if (!site.state.through) return { position: n.position, elevation: n.elevation, through: false };
  // 贯通时自由端落在另一端的分合流点上，与那里的节点把手重合：向本端移开一点
  const d = Math.hypot(gore.position.x - n.position.x, gore.position.y - n.position.y);
  const k = d > 2 * THROUGH_HANDLE_GAP ? THROUGH_HANDLE_GAP / d : 0;
  return {
    position: { x: n.position.x + (gore.position.x - n.position.x) * k, y: n.position.y + (gore.position.y - n.position.y) * k },
    elevation: n.elevation,
    through: true,
  };
}

/** 贯通时把手离另一端分合流点的距离（米），要大于手柄拾取半径的两倍。 */
const THROUGH_HANDLE_GAP = 14;

/** 拖得离分合流点不到这个距离（米）不算拖动。 */
const DRAG_LANE_MIN = 10;

export type DragRampLaneResult =
  | { readonly ok: true; readonly changeset: Changeset; readonly warnings: string[]; readonly end: Vec2; readonly patch: RampLanePatch }
  | { readonly ok: false; readonly errors: string[]; readonly end: Vec2 | null };

/**
 * 把变速车道的自由端拖到 point：point 投影到主线链上，到分合流点的距离取整米作为长度；
 * 到达（或越过）沿拖动方向上最近的另一类分合流点（出口往上游找入口、入口往下游找出口）时改成贯通；
 * 贯通的车道拖回没到那里则断开，长度取到分合流点的距离。
 */
export function planDragRampLane(network: RoadNetwork | PlanBase, nodeId: NodeId, point: Vec2): DragRampLaneResult {
  const base = toPlanBase(network);
  const site = laneSite(base, nodeId);
  if (!site || site.state.laneChange) return { ok: false, errors: ['这里没有可拖的变速车道'], end: null };
  const chain = walkChain(base, site.junction.auxSide, Infinity);
  const pts: Vec2[] = [];
  const cum: number[] = [];
  const u0 = chain.pieces[0]!.u0;
  for (const piece of chain.pieces) {
    const c = base.getCurve(piece.seg.id)!;
    c.points.forEach((p, i) => {
      if (pts.length > 0 && i === 0) return;
      pts.push(p);
      cum.push(piece.u0 - u0 + c.stations[i]!);
    });
  }
  const gore = chain.nodes.find((n) => n.id === nodeId)!.u - u0;
  const s = projectOnPolyline(pts, cum, point).s;
  const total = cum[cum.length - 1]!;
  const dist = Math.round(site.exit ? gore - s : s - gore);
  const clamped = Math.max(0, Math.min(total, site.exit ? gore - Math.max(dist, 0) : gore + Math.max(dist, 0)));
  const end = pointAtLength(pts, cum, clamped).point;
  const wantKind = site.exit ? 'merge' : 'diverge';
  const partners = chain.nodes.filter((n) => n.kind === wantKind && (site.exit ? n.u - u0 < gore : n.u - u0 > gore));
  const near = partners.length === 0 ? null : site.exit ? Math.max(...partners.map((n) => n.u - u0)) : Math.min(...partners.map((n) => n.u - u0));
  const reach = near === null ? Infinity : Math.abs(near - gore);
  const toPartner = dist >= reach - 1;
  if (toPartner && site.state.through) return { ok: false, errors: ['已经贯通'], end };
  if (!toPartner && dist < DRAG_LANE_MIN) return { ok: false, errors: [`变速车道最短 ${DRAG_LANE_MIN} m`], end };
  const patch: RampLanePatch = toPartner ? { through: true } : site.state.through ? { through: false, length: dist } : { length: dist };
  const r = planEditRampLane(base, nodeId, patch);
  return r.ok ? { ok: true, changeset: r.changeset, warnings: r.warnings, end, patch } : { ok: false, errors: r.errors, end };
}
