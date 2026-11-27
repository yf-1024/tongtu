import { BufferAttribute, BufferGeometry } from 'three';
import type { JunctionGeometry, SegmentGeometry } from '../../core/geometry/types';
import type { Ground } from '../../core/ground';
import { buildJunctionPiece, buildSegmentPiece, type RoadPiece, type SegmentNeighbors } from './roadPieces';

/**
 * 单条路段的覆盖层网格（修路虚影、删除高亮）：与正式路面同形，不含标线，只有位置和法向。
 * neighbors 给出两端按弯道画的路口时，那一端与正式路面一样不画端面（修路预览）。调用方负责 dispose。
 */
export function segmentOverlayGeometry(g: SegmentGeometry, ground: Ground, neighbors?: SegmentNeighbors): BufferGeometry {
  return pieceOverlayGeometry(buildSegmentPiece(g, ground, neighbors));
}

/** 单个路口的覆盖层网格（交通工具里悬停、选中的路口）：车行道多边形和人行道转角。调用方负责 dispose。 */
export function junctionOverlayGeometry(j: JunctionGeometry, ground: Ground): BufferGeometry {
  return pieceOverlayGeometry(buildJunctionPiece(j, ground));
}

function pieceOverlayGeometry(piece: RoadPiece): BufferGeometry {
  const parts = [piece.surface, piece.structure];
  let count = 0;
  for (const p of parts) count += p.count;
  const position = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  let v = 0;
  for (const p of parts) {
    position.set(p.position, v * 3);
    normal.set(p.normal, v * 3);
    v += p.count;
  }
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(position, 3));
  geom.setAttribute('normal', new BufferAttribute(normal, 3));
  geom.computeBoundingSphere();
  return geom;
}
