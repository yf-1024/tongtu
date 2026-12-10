import { type Changeset, combineChangesets } from '../commands/Changeset';
import { type CubicBezier, reverseBezier } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { totalWidth } from './crossSections';
import { type PlanBase, extendBase, toPlanBase } from './planBase';
import { rampCodeOf } from './rampCode';
import { type RampStroke, splitMiddle } from './rampPath';
import { planRamp } from './rampPlan';
import { waterProfileAt } from './rampWater';
import { findRampSite } from './rampSite';
import type { JunctionLanes, RampLaneSetting, RampPlanResult, RampSide } from './rampTypes';
import type { RoadNetwork } from './RoadNetwork';
import type { SegmentId } from './types';

// 连接匝道（docs/design/roads.md"立交与匝道"）：从分流点到合流点的一条两端相切的线形，在中间节点分成出口和入口，
// 数据与分两次修出口、入口相同，不新增存档字段。修路笔选匝道横断面时点两处主线，和平行开关里两端都落在主线侧的匝道共用。

export interface ConnectRampRequest {
  /** 分流点：主线路段和离路段起点的弧长（RampRequest.segmentId / s）。 */
  readonly exitSegmentId: SegmentId;
  readonly exitS: number;
  /** 合流点所在主线上的点：出口修出后主线被切开，按这个位置重新找合流点。 */
  readonly entryPosition: Vec2;
  /** 出口一侧已放下的中间点各笔（都带终点），没有时为空。 */
  readonly strokes: readonly RampStroke[];
  /** 最后一个中间点（没有时是分流处的匝道起点）到合流处匝道起点的线形，绘制顺序。 */
  readonly pieces: readonly CubicBezier[];
  /** pieces 两端的高程。 */
  readonly startElevation: number;
  readonly endElevation: number;
  readonly crossSectionId: string;
  readonly junctionLanes?: JunctionLanes;
  /** 匝道设计速度，含义同 RampRequest.designSpeedKmh。 */
  readonly designSpeedKmh?: number;
  /** 分流点、合流点各在主线哪一侧，缺省为右侧。 */
  readonly exitSide?: RampSide;
  readonly entrySide?: RampSide;
  /** 出口、入口一端的变速车道设定。 */
  readonly exitLane?: RampLaneSetting;
  readonly entryLane?: RampLaneSetting;
  /** 过水快捷方式，含义同 RampRequest.water：两半各自按水段求纵断面。 */
  readonly water?: 'bridge' | 'tunnel';
}

type OkRamp = Extract<RampPlanResult, { ok: true }>;

export type ConnectRampResult =
  | { readonly ok: true; readonly changeset: Changeset; readonly warnings: string[]; readonly first: OkRamp; readonly second: OkRamp }
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[] };

/** 规划连接匝道：先修出口（分流点到中间节点），在它的变更集之上修入口（合流点到同一个节点），合成一个变更集。 */
export function planConnectRamp(network: RoadNetwork | PlanBase, req: ConnectRampRequest): ConnectRampResult {
  const base = toPlanBase(network);
  const { first, second, ratio, at } = splitMiddle(req.pieces);
  const mid = first[first.length - 1]!.p3;
  const entryMain = findRampSite(base, req.entryPosition, 0.5);
  let z = req.startElevation + (req.endElevation - req.startElevation) * ratio;
  // 中点过水时按整条线的过水纵断面取高程，两半才能在桥面或隧道里接上
  const cs = base.getCrossSection(req.crossSectionId);
  if (req.water && cs) {
    const code = rampCodeOf(base, [req.exitSegmentId, ...(entryMain ? [entryMain.segmentId] : [])]);
    const whole = waterProfileAt(
      base.ground,
      req.pieces.map((bezier) => ({ bezier, z0: req.startElevation, z1: req.endElevation, stroke: 0 })),
      totalWidth(cs) / 2,
      req.water,
      req.startElevation,
      req.endElevation,
      req.designSpeedKmh ?? cs.speedLimitKmh,
      'exit',
      code,
      at,
    );
    if (!whole.ok) return { ok: false, errors: [whole.error], warnings: [] };
    if (whole.elevation !== null) z = whole.elevation;
  }
  // 出口一半的远端是空地：按合流处的主线一起判定用哪本规范，与入口一半（远端节点连着出口一半）一致
  const r1 = planRamp(base, {
    kind: 'exit',
    segmentId: req.exitSegmentId,
    s: req.exitS,
    far: { kind: 'point', position: mid },
    farElevation: z,
    strokes: [...req.strokes, { type: 'path', beziers: first }],
    ...(entryMain ? { codeRoads: [entryMain.segmentId] } : {}),
    crossSectionId: req.crossSectionId,
    ...(req.junctionLanes ? { junctionLanes: req.junctionLanes } : {}),
    ...(req.designSpeedKmh !== undefined ? { designSpeedKmh: req.designSpeedKmh } : {}),
    ...(req.exitSide ? { side: req.exitSide } : {}),
    ...(req.exitLane ? { lane: req.exitLane } : {}),
    ...(req.water ? { water: req.water } : {}),
  });
  if (!r1.ok) return { ok: false, errors: r1.errors.map((e) => `出口一侧：${e}`), warnings: r1.warnings };
  // 出口把主线切开后，合流点所在路段的编号和弧长可能变了：在出口之后的路网上按位置重新找
  const base2 = extendBase(base, r1.changeset);
  const again = findRampSite(base2, req.entryPosition, 0.5);
  if (!again) return { ok: false, errors: ['出口修出后找不到合流点所在的主线'], warnings: r1.warnings };
  const r2 = planRamp(base2, {
    kind: 'entry',
    segmentId: again.segmentId,
    s: again.s,
    far: { kind: 'node', nodeId: r1.farNodeId },
    farElevation: z,
    strokes: [{ type: 'path', beziers: second.map(reverseBezier).reverse() }],
    crossSectionId: req.crossSectionId,
    ...(req.junctionLanes ? { junctionLanes: req.junctionLanes } : {}),
    ...(req.designSpeedKmh !== undefined ? { designSpeedKmh: req.designSpeedKmh } : {}),
    ...(req.entrySide ? { side: req.entrySide } : {}),
    ...(req.entryLane ? { lane: req.entryLane } : {}),
    ...(req.water ? { water: req.water } : {}),
  });
  if (!r2.ok) return { ok: false, errors: r2.errors.map((e) => `入口一侧：${e}`), warnings: [...r1.warnings, ...r2.warnings] };
  return { ok: true, changeset: combineChangesets(r1.changeset, r2.changeset), warnings: [...new Set([...r1.warnings, ...r2.warnings])], first: r1, second: r2 };
}
