import type { CurveFrame } from '../math/curve';
import type { Vec2, Vec3 } from '../math/types';
import { withZ } from '../math/vec';
import type { NodeId } from '../network/types';
import type { NetworkView } from '../network/view';
import { PIER_MIN_ELEVATION } from './constants';
import { endFrame, lateralPoint } from './frames';
import { type GoreLayout, outerEdgeAt } from './gore';
import type { ArmContext } from './junctionArms';
import { junctionCornerShapes, sidewalkStarts } from './junctionCorners';
import { type JunctionLayout, computeJunctionLayout } from './junctionLayout';
import { crosswalkMarkings } from './crossings';
import { junctionMarkings } from './junctionMarkings';
import { ringIslandStrip } from './ringIsland';
import { junctionOutlines, makePort } from './junctionOutline';
import { idealJunctionPier } from './piers';
import { junctionLaneRules } from './laneRules';
import { type ArmLanes, armLanes } from './laneConnections';
import type { JunctionArm, JunctionGeometry, Miter } from './types';
import type { UturnZoneShape } from './uturnZone';

export function buildJunctionGeometry(view: NetworkView, nodeId: NodeId): JunctionGeometry | null {
  const layout = computeJunctionLayout(view, nodeId);
  if (!layout) return null;
  return junctionGeometryFromLayout(layout);
}

/** withMarkings 为 false 时路口里面的标线（markings）为空，省掉排人行横道线：规划检查只用路面、连接和桥墩。 */
export function junctionGeometryFromLayout(layout: JunctionLayout, withMarkings = true): JunctionGeometry {
  const { node, arms, cuts, kind, gore } = layout;
  const z = layout.surfaceZ;
  const ports = arms.map((a, i) => makePort(a, cuts[i]!.cutback, layout.miters[i]!));
  const starts = sidewalkStarts(layout);
  const sidePoint = (a: ArmContext, s: number, outer: number, inner: number) => {
    const f = endFrame(a.curve, a.end, s);
    return { outer: withZ(lateralPoint(f, outer, null), z), inner: withZ(lateralPoint(f, inner, null), z) };
  };
  const armOut: JunctionArm[] = arms.map((a, i) => {
    const p = ports[i]!;
    const c = cuts[i]!;
    const st = starts[i]!;
    const arm: JunctionArm = {
      segmentId: a.segmentId,
      end: a.end,
      angle: a.angle,
      cutback: c.cutback,
      requiredCutback: c.required,
      capped: c.capped,
      portCenter: withZ(p.frame.point, z),
      direction: p.direction,
      portLeft: withZ(p.outerLeft, z),
      portRight: withZ(p.outerRight, z),
      carriagewayLeft: withZ(p.carriageLeft, z),
      carriagewayRight: withZ(p.carriageRight, z),
      sidewalkStartLeft:
        st.left === c.cutback ? { outer: withZ(p.outerLeft, z), inner: withZ(p.carriageLeft, z) } : sidePoint(a, st.left, a.outerLeftOffset, a.carriageLeftOffset),
      sidewalkStartRight:
        st.right === c.cutback ? { outer: withZ(p.outerRight, z), inner: withZ(p.carriageRight, z) } : sidePoint(a, st.right, a.outerRightOffset, a.carriageRightOffset),
      ...(layout.zones[i] ? { uturnZone: true as const } : {}),
    };
    return gore ? withShoulderPort(withGorePort(arm, a, i, gore), a, i, gore, p.frame, layout.miters[i]!) : arm;
  });

  const outlines = kind === 'junction' ? junctionOutlines(layout, ports) : { polygon: [], sidewalkCorners: [], degraded: false, bend: null };
  const bend = outlines.bend;
  const polygon = gore ? gore.polygon : outlines.polygon.map((v) => withZ(v, z));
  const sidewalkCorners = outlines.sidewalkCorners.map((c) => c.map((v) => withZ(v, z)));

  const rules = junctionLaneRules(layout, ports.map((p) => p.frame), outlines.polygon, bend?.motorPolygon ?? null);

  // 转弯的节点可能在路面以外（折角大时离弯道很远），桥墩立在弯道中点
  const pier =
    kind === 'junction' && !layout.onGround && z - layout.groundHeight > PIER_MIN_ELEVATION
      ? bend
        ? idealJunctionPier(bend.mid.point, z, bend.mid.direction, arms[0]!.halfWidth * 2)
        : idealJunctionPier(node.position, z, arms[0]?.outward ?? { x: 1, y: 0 }, Math.max(...arms.map((a) => a.halfWidth * 2)))
      : null;


  const islandStrip = kind === 'junction' && !bend ? ringIslandStrip(layout) : null;

  return {
    nodeId: node.id,
    kind,
    position: withZ(node.position, z),
    arms: armOut,
    polygon,
    sidewalkCorners,
    cornerEdges:
      kind === 'junction' && layout.sideJoin
        ? sideJoinCornerEdges(layout, armOut, z)
        : kind === 'junction' && !bend
          ? junctionCornerShapes(layout).map((c) => c.outer.map((v) => withZ(v, z)))
          : [],
    ...(islandStrip ? { islandStrip } : {}),
    connections: rules.connections,
    degraded: outlines.degraded,
    pier,
    ...(layout.onGround ? { onGround: true as const } : {}),
    approachBans: rules.approachBans,
    movements: rules.movements,
    movementConflicts: rules.movementConflicts,
    oppositePairs: rules.oppositePairs,
    control: rules.control,
    straightZoneIssues: rules.straightZoneIssues,
    markings: !withMarkings
      ? []
      : bend
        ? [...bend.markings, ...(layout.crossing || layout.sideJoin ? crosswalkMarkings(layout) : [])]
        : junctionMarkings(layout, rules.connections),
    bend: bend
      ? {
          surfaces: bend.surfaces,
          ...(bend.openedMedians ? { openedMedians: bend.openedMedians } : {}),
          ...(bend.sidePieces ? { sidePieces: bend.sidePieces.map((p) => ({ element: p.element, polygon: p.polygon })) } : {}),
          ...(bend.sideArea ? { sideArea: bend.sideArea } : {}),
          ...(bend.sideGoreLength !== undefined ? { sideGoreLength: bend.sideGoreLength } : {}),
          ...(bend.sideChannel ? { sideChannel: bend.sideChannel } : {}),
        }
      : null,
    gore: gore
      ? {
          kind: gore.kind,
          mainArm: gore.mainArm,
          rampArm: gore.rampArm,
          nose: gore.nose,
          mainClip: gore.mainClip,
          rampClip: gore.rampClip,
        }
      : null,
    ...(layout.sideJoin
      ? {
          sideJoin: {
            through: [arms[layout.sideJoin.through[0]]!.segmentId, arms[layout.sideJoin.through[1]]!.segmentId] as const,
            sides: layout.sideJoin.sides.map((s) => s.side),
            drop: layout.sideJoin.drop,
            throughLinks: rules.throughLinks,
            throughBikeLinks: rules.throughBikeLinks,
          },
        }
      : {}),
  };
}

/**
 * 接入口的转角外缘按转角序号放（转角 c 在臂 c 与臂 c+1 之间），没有转角的臂给空数组。
 * 方向照 cornerEdges 的约定：从臂 c 的左侧外缘点到臂 c+1 的右侧外缘点（街坊、边坡按这个方向取内外侧）。
 */
function sideJoinCornerEdges(layout: JunctionLayout, arms: readonly JunctionArm[], z: number): (readonly Vec3[])[] {
  const sj = layout.sideJoin!;
  const n = layout.arms.length;
  const out: (readonly Vec3[])[] = layout.arms.map(() => []);
  const dist2 = (p: Vec2, q: Vec2) => (p.x - q.x) ** 2 + (p.y - q.y) ** 2;
  for (const { through, cross, edge } of sj.outerEdges) {
    if (edge.length < 2) continue;
    const a = through;
    const c = cross;
    const corner = (a + 1) % n === c ? a : (c + 1) % n === a ? c : a;
    const from = arms[corner]!.sidewalkStartLeft.outer;
    const next = arms[(corner + 1) % n]!.sidewalkStartRight.outer;
    const head = edge[0]!;
    const tail = edge[edge.length - 1]!;
    const ordered = dist2(head, next) + dist2(tail, from) < dist2(head, from) + dist2(tail, next) ? [...edge].reverse() : edge;
    out[corner] = ordered.map((v) => withZ(v, z));
  }
  return out;
}

/**
 * 分合流节点上靠三角区一侧的臂：外缘端口点取鼻端处的外缘点（街坊在鼻端闭合）。
 * 主线臂的三角区在路段右侧，匝道臂在路段左侧（左侧出入口相反）；end 端的离开方向与路段方向相反，左右互换。
 */
function withGorePort(arm: JunctionArm, a: ArmContext, i: number, gore: GoreLayout): JunctionArm {
  const segSide = i === gore.mainArm ? (gore.left ? 'left' : 'right') : i === gore.rampArm ? (gore.left ? 'right' : 'left') : null;
  if (segSide === null) return arm;
  const p = i === gore.mainArm ? gore.mainOuter : gore.rampOuter;
  const outwardLeft = (segSide === 'left') === (a.end === 'start');
  return outwardLeft
    ? { ...arm, portLeft: p, sidewalkStartLeft: { ...arm.sidewalkStartLeft, outer: p } }
    : { ...arm, portRight: p, sidewalkStartRight: { ...arm.sidewalkStartRight, outer: p } };
}

/**
 * 外侧路肩在节点处加宽的臂（ramp-geometry.md"路肩加宽"）：外缘端口点按加宽后的外缘取，与路段外缘端点相同。
 * 三角区一侧的鼻端偏置加宽从鼻端开始，端口点已由 withGorePort 取到鼻端处，不再改。
 */
function withShoulderPort(arm: JunctionArm, a: ArmContext, i: number, gore: GoreLayout, frame: CurveFrame, miter: Miter | null): JunctionArm {
  const goreSide = i === gore.mainArm ? (gore.left ? 'left' : 'right') : i === gore.rampArm ? (gore.left ? 'right' : 'left') : null;
  let out = arm;
  for (const { arm: k, widening: w } of gore.shoulders) {
    if (k !== i || w.side === goreSide) continue;
    // 外缘按路段的算法取（含左侧附加车道把元素往左推的量），与路段外缘端点相同
    const edge = outerEdgeAt(a, w.side)(a.end === 'start' ? 0 : a.curve.length);
    const off = w.side === 'right' ? edge + w.width : edge - w.width;
    const p = withZ(lateralPoint(frame, off, miter), arm.portCenter.z);
    const outwardLeft = (w.side === 'left') === (a.end === 'start');
    out = outwardLeft
      ? { ...out, portLeft: p, sidewalkStartLeft: { ...out.sidewalkStartLeft, outer: p } }
      : { ...out, portRight: p, sidewalkStartRight: { ...out.sidewalkStartRight, outer: p } };
  }
  return out;
}

/**
 * ≥ 3 条臂的路口里每条臂的车道端点和进出方向、车行道多边形，以及每条臂放得下的掉头段（与 lanes 对应，放不下为 null）。
 * 车道连接的编辑操作用它判断转向、找最近的出口车道、检查掉头放不放得下（有掉头段的臂按掉头段查）。其他节点返回 null。
 */
export function junctionLaneData(
  view: NetworkView,
  nodeId: NodeId,
): { lanes: ArmLanes[]; polygon: Vec2[]; zones: readonly (UturnZoneShape | null)[] } | null {
  const layout = computeJunctionLayout(view, nodeId);
  if (!layout || layout.kind !== 'junction' || layout.arms.length < 3) return null;
  const ports = layout.arms.map((a, i) => makePort(a, layout.cuts[i]!.cutback, layout.miters[i]!));
  const lanes = layout.arms.map((a, i) => armLanes(a, ports[i]!.frame, layout.miters[i]!));
  return { lanes, polygon: junctionOutlines(layout, ports).polygon, zones: layout.node.uturnMode ? layout.zoneRoom.map(() => null) : layout.zoneRoom };
}
