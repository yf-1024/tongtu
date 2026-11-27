import type { JunctionGeometry, SegmentGeometry } from '../core/geometry/types';
import type { Vec2, Vec3 } from '../core/math/types';

// 镜头避让（EditorContext.reveal）要看到的点：选中的路口、路段和绿波路口。

/** 绿波每选一个路口，沿路往前也要看到这么远（米），下一个路口通常就在这个范围里。 */
export const WAVE_LOOKAHEAD = 300;
/** 选中路段时，点击处前后各看到这么远（米）。 */
const SEGMENT_SPAN = 15;

/** 路口的车行道多边形；没有多边形时是节点位置。 */
export function junctionRevealPoints(j: Pick<JunctionGeometry, 'polygon' | 'position'> | undefined): Vec3[] {
  if (!j) return [];
  return j.polygon.length > 0 ? [...j.polygon] : [j.position];
}

/** 路段中心线上离点击处最近的采样点和前后 SEGMENT_SPAN 以内的采样点：长路段只看点到的那一截。 */
export function segmentRevealPoints(g: Pick<SegmentGeometry, 'centerline'> | undefined, click: Vec2 | null): Vec3[] {
  const pts = g?.centerline.points ?? [];
  if (pts.length === 0) return [];
  if (!click) return [pts[Math.floor(pts.length / 2)]!];
  let best = 0;
  let bestD = Infinity;
  pts.forEach((p, i) => {
    const d = Math.hypot(p.x - click.x, p.y - click.y);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  const at = g!.centerline.lengths[best]!;
  return pts.filter((_, i) => Math.abs(g!.centerline.lengths[i]! - at) <= SEGMENT_SPAN);
}

/**
 * 绿波最后选的路口和沿路往前 WAVE_LOOKAHEAD 的点。"往前"是从倒数第二个路口到最后一个路口的方向；
 * 只选了一个时只看这个路口。
 */
export function waveRevealPoints(junctions: readonly Pick<JunctionGeometry, 'polygon' | 'position'>[]): Vec3[] {
  const last = junctions[junctions.length - 1];
  if (!last) return [];
  const pts = junctionRevealPoints(last);
  const prev = junctions[junctions.length - 2];
  if (prev) {
    const dx = last.position.x - prev.position.x;
    const dy = last.position.y - prev.position.y;
    const len = Math.hypot(dx, dy);
    if (len > 1e-6) {
      const k = WAVE_LOOKAHEAD / len;
      pts.push({ x: last.position.x + dx * k, y: last.position.y + dy * k, z: last.position.z });
    }
  }
  return pts;
}
