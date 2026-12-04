import type { SideOpeningSign } from '../../core/geometry/sideOpeningSigns';
import type { SegmentGeometry } from '../../core/geometry/types';
import type { Vec3 } from '../../core/math/types';
import { elementLook } from '../roads/palette';

// 主辅路进出口标志立柱的三维位置（core 的 sideOpeningSigns 给路段、弧长和横向位置）：
// 路段中心线在弧长处的点沿右侧法向移 offset，立在绿化分隔带顶面上。

const MEDIAN_HEIGHT = elementLook({ kind: 'median', style: 'green', width: 1 }).height;

export function sideOpeningSignBase(sign: SideOpeningSign, seg: SegmentGeometry | undefined): Vec3 | null {
  if (!seg) return null;
  const st = seg.stations;
  const pts = seg.centerline.points;
  if (st.length < 2 || sign.station < st[0]! - 1e-6 || sign.station > st[st.length - 1]! + 1e-6) return null;
  let i = 0;
  while (i < st.length - 2 && st[i + 1]! < sign.station) i++;
  const a = pts[i]!;
  const b = pts[i + 1]!;
  const span = st[i + 1]! - st[i]!;
  const f = span > 1e-9 ? Math.min(1, Math.max(0, (sign.station - st[i]!) / span)) : 0;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  // 右侧法向 = (d.y, -d.x)
  const nx = dy / len;
  const ny = -dx / len;
  return {
    x: a.x + dx * f + nx * sign.offset,
    y: a.y + dy * f + ny * sign.offset,
    z: a.z + (b.z - a.z) * f + MEDIAN_HEIGHT,
  };
}
