import { buildJunctionGeometry } from '../geometry/junction';
import type { JunctionGeometry, TurnType } from '../geometry/types';
import { isIntersectionNode } from '../network/laneLinks';
import { RoadNetwork } from '../network/RoadNetwork';
import type { SegmentId } from '../network/types';
import { type ScenarioName, addRoad, buildScenario, v } from './scenarios';

// 路口控制测试用的小工具（只给测试用）。

/** 路网里唯一的路口（isIntersection，分合流点、分幅点不算）；不是正好一个时抛错。 */
export function onlyJunction(net: RoadNetwork): JunctionGeometry {
  const ids = net.nodeIds().filter((id) => isIntersectionNode(net, id));
  if (ids.length !== 1) throw new Error(`路口数 ${ids.length}，应为 1`);
  return buildJunctionGeometry(net, ids[0]!)!;
}

export function junctionOf(name: ScenarioName): { net: RoadNetwork; j: JunctionGeometry } {
  const net = buildScenario(name);
  return { net, j: onlyJunction(net) };
}

/** 道路列表 [x0, y0, x1, y1, 横断面] 依次修出路网，返回唯一的路口。 */
export function junctionFrom(roads: readonly (readonly [number, number, number, number, string])[]): { net: RoadNetwork; j: JunctionGeometry } {
  const net = new RoadNetwork();
  for (const [x0, y0, x1, y1, cs] of roads) addRoad(net, v(x0, y0), v(x1, y1), { cs });
  return { net, j: onlyJunction(net) };
}

/** 方位角最接近 deg 的臂。 */
export function armAt(j: JunctionGeometry, deg: number): SegmentId {
  const t = (deg * Math.PI) / 180;
  const d = (a: number) => Math.abs(Math.atan2(Math.sin(a - t), Math.cos(a - t)));
  return [...j.arms].sort((a, b) => d(a.angle) - d(b.angle))[0]!.segmentId;
}

/** 从 from 臂驶入、转向为 turn 的流向在 movements 里的序号；没有时抛错。 */
export function movementOf(j: JunctionGeometry, from: SegmentId, turn: TurnType): number {
  const i = j.movements.findIndex((m) => m.from === from && m.turn === turn);
  if (i < 0) throw new Error(`路段 ${from} 没有${turn}流向`);
  return i;
}

/** 流向 i 的 { from, to }。 */
export function mv(j: JunctionGeometry, from: SegmentId, turn: TurnType): { from: SegmentId; to: SegmentId } {
  const m = j.movements[movementOf(j, from, turn)]!;
  return { from: m.from, to: m.to };
}
