import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { buildScenario } from '../../core/testing/scenarios';
import { sideOpeningSignBase } from './sideOpeningSignPlacements';

// 主辅路进出口标志的立柱不压在车道上（含分隔带里的变速车道），立在绿化分隔带的条带范围里。

describe('主辅路进出口标志的立柱位置', () => {
  for (const name of ['sideRoadLanes', 'sideRoadOpening'] as const) {
    it(`${name}：每块标志都在绿化分隔带条带里`, () => {
      const cache = new GeometryCache(buildScenario(name));
      const signs = cache.sideOpeningSigns();
      expect(signs.length).toBeGreaterThan(0);
      for (const sign of signs) {
        const g = cache.getSegment(sign.segmentId)!;
        const base = sideOpeningSignBase(sign, g)!;
        let i = 0;
        while (i < g.stations.length - 2 && g.stations[i + 1]! < sign.station) i++;
        // 立柱在哪条条带的左右边缘之间（按采样点 i 处的横截线投影）
        const a = g.centerline.points[i]!;
        const b = g.centerline.points[i + 1]!;
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        const lateral = (p: { x: number; y: number }) => ((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / len;
        const at = lateral(base);
        const strip = g.surfaces.find((s) => {
          const l = lateral(s.left[i]!);
          const r = lateral(s.right[i]!);
          return at > Math.min(l, r) && at < Math.max(l, r);
        });
        expect(strip?.element).toMatchObject({ kind: 'median', style: 'green' });
      }
    });
  }
});
