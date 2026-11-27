import { pickTangentCandidate, tangentCandidates } from '../math/tangentPath';
import type { Vec2 } from '../math/types';
import { planAlongRoad } from '../snapping/alongRoad';
import { planAddRoad } from './operations';
import { RoadNetwork } from './RoadNetwork';

// 重画、拖节点测试用的手工路网（只给测试用）。

const v = (x: number, y: number): Vec2 => ({ x, y });

/** 在空地上修一条路（单幅普通路 local-2）：先一段直路，再接一段相切的圆弧，得到多段路链。 */
export function curvedRoad(): RoadNetwork {
  const net = new RoadNetwork();
  const first = planAddRoad(net, { start: { kind: 'point', position: v(0, 0) }, end: { kind: 'point', position: v(80, 0) }, crossSectionId: 'local-2', startElevation: 0, endElevation: 0 });
  if (!first.ok) throw new Error(first.errors.join());
  net.applyChangeset(first.changeset, 'forward');
  const list = tangentCandidates({ start: v(80, 0), startDirection: v(1, 0), end: v(220, 90), minRadius: 20, floorRadius: 6, minPieceLength: 8 });
  const pick = pickTangentCandidate(list)!;
  const second = planAlongRoad(net, { start: { kind: 'node', nodeId: first.endNodeId }, end: { kind: 'point', position: v(220, 90) }, path: pick.pieces, crossSectionId: 'local-2', startElevation: 0, endElevation: 0 });
  if (!second.ok) throw new Error(second.errors.join());
  net.applyChangeset(second.changeset, 'forward');
  return net;
}

