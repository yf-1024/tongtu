import { type Changeset, combineChangesets } from '../core/commands/Changeset';
import { type CubicBezier, reverseBezier } from '../core/math/bezier';
import { buildSampledCurve } from '../core/math/curve';
import type { Vec2 } from '../core/math/types';
import { scale } from '../core/math/vec';
import { planCollectorLane } from '../core/network/collectorLane';
import { controlResetBy } from '../core/network/controlLinkage';
import { totalWidth } from '../core/network/crossSections';
import type { WaterChoice } from '../core/network/waterCrossing';
import { pathWaterSpans } from '../core/network/waterCrossing';
import { laneLinksResetBy } from '../core/network/laneLinks';
import { extendBase, toPlanBase } from '../core/network/planBase';
import { planConnectRamp } from '../core/network/rampConnect';
import type { RampStroke } from '../core/network/rampPath';
import { waterAdjustedPath } from '../core/network/rampWater';
import type { ForkSide, RampForkBranch } from '../core/network/rampFork';
import { canHugTerrain } from '../core/network/terrainSegment';
import { type RampSite, rampDrawStart } from '../core/network/rampSite';
import type { RampRequest } from '../core/network/rampTypes';
import { planAlongRoad } from '../core/snapping/alongRoad';
import type { SnapResult } from '../core/snapping/types';
import type { SnapTarget } from '../core/network/operations';
import { chainStart, draftStart, drawSite, endDirectionAt, path, rampCode, solvePath } from './rampPenLine';
import { sideOf } from './rampPenShape';
import type { ConnectPlan, DraftPlan, DrawPoint, RampPenState } from './rampPenState';

/**
 * draft 模式不接主线就完成：沿各笔修一条匝道类路，每笔一次 planAlongRoad（中间点的高程各自保留），合成一个变更集。
 * strokes 里除最后一笔外都带终点，最后一笔的终点是 far。
 */
export function planDraft(pen: RampPenState, far: SnapTarget, farElevation: number, strokes: readonly RampStroke[]): DraftPlan {
  const from = draftStart(pen);
  const s = pen.start;
  if (!from || !s) return { ok: false, errors: ['没有起点'], warnings: [] };
  let current = toPlanBase(pen.editor.network);
  let changeset: Changeset | null = null;
  let prev: SnapTarget = s.target;
  let z0 = from.elevation;
  const warnings: string[] = [];
  const inputs = pen.host.inputs();
  // 不接主线的匝道类路：选的设计速度写成路段限速
  const designSpeed = inputs.designSpeedKmh;
  const speed = designSpeed !== null ? { speedLimitKmh: designSpeed } : {};
  // 过水默认按桥求纵断面；不过水时 waterAdjustedPath 原样返回
  const waterCs = current.getCrossSection(pen.cs());
  const waterCode = rampCode(pen);
  const strokeWater = waterCs ? draftWaterChoices(current.ground, strokes, totalWidth(waterCs) / 2, pen.waterChoices) : null;
  for (let k = 0; k < strokes.length; k++) {
    const st = strokes[k]!;
    const last = k === strokes.length - 1;
    const end: SnapTarget = last ? far : { kind: 'point', position: st.end!.position };
    const z1 = last ? farElevation : st.end!.elevation;
    const bz = st.beziers!;
    const hug = canHugTerrain(current.ground, [{ position: bz[0]!.p0, elevation: z0 }, { position: bz[bz.length - 1]!.p3, elevation: z1 }]);
    // 规划一段：成功时接进变更集，失败时返回要交给调用方的结果
    const add = (res: ReturnType<typeof planAlongRoad>): DraftPlan | null => {
      warnings.push(...res.warnings);
      if (!res.ok) return { ok: false, errors: res.errors, warnings: [...new Set(warnings)] };
      changeset = changeset ? combineChangesets(changeset, res.changeset) : res.changeset;
      current = extendBase(current, res.changeset);
      prev = { kind: 'node', nodeId: res.endNodeId };
      return null;
    };
    // 过水快捷方式：这一笔按水段求纵断面，在变坡点切开逐段规划。坡度按设计速度算，与 planRamp 相同
    const waterPlan = waterCode && waterCs && strokeWater
      ? waterAdjustedPath(
          current.ground,
          bz.map((bezier) => ({ bezier, z0, z1, stroke: 0 })),
          totalWidth(waterCs) / 2,
          { waterDefault: 'bridge', waterChoices: strokeWater[k]! },
          z0,
          z1,
          designSpeed ?? waterCs.speedLimitKmh,
          'exit',
          waterCode,
        )
      : null;
    if (waterPlan && !waterPlan.ok) return { ok: false, errors: [waterPlan.error], warnings: [...new Set(warnings)] };
    // 过水时这一笔按水段求出的各段和逐段高程规划，段间节点落在变坡点上；不过水时按原样一笔
    const applied = waterPlan?.applied ?? false;
    const path = applied ? waterPlan!.pieces.map((piece) => piece.bezier) : bz;
    const elevations = applied ? [...waterPlan!.pieces.map((piece) => piece.z0), waterPlan!.pieces[waterPlan!.pieces.length - 1]!.z1] : undefined;
    const fail = add(
      planAlongRoad(current, {
        start: prev,
        end,
        path,
        crossSectionId: pen.cs(),
        startElevation: z0,
        endElevation: z1,
        ...(elevations ? { elevations } : {}),
        ...speed,
        ...(hug && !applied ? { profile: 'terrain' as const } : {}),
      }),
    );
    if (fail) return fail;
    z0 = z1;
  }
  return { ok: true, changeset: changeset!, warnings: [...new Set(warnings)], laneLinksReset: laneLinksResetBy(changeset!), controlReset: controlResetBy(changeset!) };
}

export function exitRequest(pen: RampPenState, far: SnapResult['target'], farElevation: number, strokes: readonly RampStroke[]): RampRequest {
  const inputs = pen.host.inputs();
  const site = pen.site!;
  return {
    kind: 'exit',
    segmentId: site.segmentId,
    s: site.s,
    far,
    farElevation,
    strokes,
    crossSectionId: inputs.crossSectionId,
    junctionLanes: inputs.junctionLanes,
    side: sideOf(site),
    ...pen.speedField(),
    waterDefault: 'bridge',
    waterChoices: pen.waterChoices,
  };
}

/** draft 模式按整条线（各笔绘制顺序）的水段序号，换成每一笔自己的水段序号。 */
function draftWaterChoices(ground: ReturnType<typeof toPlanBase>['ground'], strokes: readonly RampStroke[], halfWidth: number, choices: readonly WaterChoice[]): WaterChoice[][] {
  const all = strokes.flatMap((st) => st.beziers ?? []);
  const local: WaterChoice[][] = strokes.map(() => []);
  if (all.length === 0) return local;
  const spans = pathWaterSpans(ground, all, halfWidth);
  const bounds: number[] = [];
  let acc = 0;
  for (const st of strokes) {
    for (const bz of st.beziers ?? []) acc += buildSampledCurve(bz).length;
    bounds.push(acc);
  }
  spans.forEach((span, globalIndex) => {
    const mid = (span.s0 + span.s1) / 2;
    let k = bounds.findIndex((b) => b > mid);
    if (k < 0) k = strokes.length - 1;
    const mode = choices.find((c) => c.index === globalIndex)?.mode ?? 'bridge';
    local[k]!.push({ index: local[k]!.length, mode });
  });
  return local;
}

/**
 * 入口的请求：主线上的合流点作为匝道起点（绘制顺序从合流点往远端），远端是 RoadTool 放下的起点。
 * 没有中间点时从合流点往远端求一笔；有中间点时按放的顺序从远端求到合流点（最后一笔两端相切），再整串倒过来。
 */
export function entryRequest(pen: RampPenState): { ok: true; request: RampRequest; pieces: CubicBezier[]; from: DrawPoint } | { ok: false; error: string } | null {
  const site = pen.hoverSite;
  const start = pen.start;
  if (!site || !start) return null;
  const inputs = pen.host.inputs();
  const from = rampDrawStart(pen.editor.network, drawSite(pen, site, 'entry'), 'entry', inputs.crossSectionId, inputs.junctionLanes);
  if (!from) return null;
  const request = (strokes: RampStroke[]): RampRequest => ({
    kind: 'entry',
    segmentId: site.segmentId,
    s: site.s,
    far: start.target,
    farElevation: draftStart(pen)!.elevation,
    strokes,
    crossSectionId: inputs.crossSectionId,
    junctionLanes: inputs.junctionLanes,
    ...pen.speedField(),
    side: sideOf(site),
    waterDefault: 'bridge',
    waterChoices: pen.waterChoices,
  });
  if (pen.strokes.length === 0) {
    // 起点吸在对齐点上时位置不是节点位置，线形终点要落在远端节点上
    const solved = solvePath(pen, from, draftStart(pen)!.position, endDirectionAt(pen, start.target), draftStart(pen)!.elevation);
    pen.solve = solved;
    if (!solved.ok) return { ok: false, error: solved.error };
    return { ok: true, pieces: [...solved.cand.pieces], from, request: request([path(pen, solved.cand.pieces)]) };
  }
  const solved = solvePath(pen, chainStart(pen)!, from.position, scale(from.direction, -1), from.elevation);
  pen.solve = solved;
  if (!solved.ok) return { ok: false, error: solved.error };
  const forward = [...pen.strokes.map((st) => st.beziers!), solved.cand.pieces];
  const strokes = forward
    .map((bz, j): RampStroke => ({ type: 'path', beziers: [...bz].reverse().map(reverseBezier), ...(j > 0 ? { end: pen.strokes[j - 1]!.end! } : {}) }))
    .reverse();
  return { ok: true, pieces: forward.flat(), from, request: request(strokes) };
}

export function forkRequest(pen: RampPenState, far: SnapResult['target'], farElevation: number, strokes: readonly RampStroke[]) {
  const fork = pen.fork;
  if (!fork) return null;
  const side: ForkSide = pen.forkFirst ? (pen.forkFirst.side === 'left' ? 'right' : 'left') : pen.forkSide;
  const branch: RampForkBranch = { side, far, farElevation, strokes, waterChoices: [...pen.waterChoices] };
  return { kind: fork.kind, nodeId: fork.nodeId, branches: pen.forkFirst ? [pen.forkFirst, branch] : [branch], ...pen.speedField(), waterDefault: 'bridge' as const };
}

/**
 * 连接匝道：从分流点 A 到合流点 B 求一条两端相切的线形，在中间节点分成出口（A 到中间节点）和入口（B 到中间节点）两条，
 * 依次规划（入口在出口的变更集之上规划）、合并成一个变更集。数据与分两次修出口、入口相同，不新增存档字段。
 */
export function connectRequest(pen: RampPenState): { from: DrawPoint; end: DrawPoint & { direction: Vec2 }; endSite: RampSite } | null {
  const a = chainStart(pen);
  const b = pen.hoverSite;
  if (!a || !b) return null;
  const inputs = pen.host.inputs();
  const end = rampDrawStart(pen.editor.network, drawSite(pen, b, 'entry'), 'entry', inputs.crossSectionId, inputs.junctionLanes);
  return end ? { from: a, end, endSite: b } : null;
}

export function planConnect(pen: RampPenState): ConnectPlan {
  const inputs = pen.host.inputs();
  if (pen.hoverSite && pen.isCollector(pen.hoverSite)) {
    pen.solve = null;
    return planCollectorLane(pen.editor.network, { exit: pen.site!, entry: pen.hoverSite, crossSectionId: inputs.crossSectionId, junctionLanes: inputs.junctionLanes });
  }
  const req = connectRequest(pen);
  if (!req) return { ok: false, errors: ['连接匝道缺少起点或终点'], warnings: [] };
  const solved = solvePath(pen, req.from, req.end.position, scale(req.end.direction, -1), req.end.elevation);
  pen.solve = solved;
  if (!solved.ok) return { ok: false, errors: [solved.error], warnings: [] };
  const site = pen.site!;
  return planConnectRamp(pen.editor.network, {
    exitSegmentId: site.segmentId,
    exitS: site.s,
    entryPosition: req.endSite.position,
    strokes: pen.strokes,
    pieces: solved.cand.pieces,
    startElevation: req.from.elevation,
    endElevation: req.end.elevation,
    crossSectionId: inputs.crossSectionId,
    junctionLanes: inputs.junctionLanes,
    ...pen.speedField(),
    exitSide: sideOf(site),
    entrySide: sideOf(req.endSite),
    waterDefault: 'bridge',
    waterChoices: pen.waterChoices,
  });
}
