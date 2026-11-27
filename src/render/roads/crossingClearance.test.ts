import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { junctionCrossings } from '../../core/geometry/crossings';
import { computeJunctionLayout } from '../../core/geometry/junctionLayout';
import { distanceToPolygonBoundary, pointInPolygon } from '../../core/math/polygon';
import type { Vec2 } from '../../core/math/types';
import { type ScenarioName, buildScenario } from '../../core/testing/scenarios';
import { scenarioInTier } from '../../core/testing/tier';
import { approachPoleOptions } from '../signals/signalPoles';
import { approachPostBase } from '../signs/approachPost';

// 信号灯杆、让行和禁行标志立柱不落在路口里的横道带上（docs/modules/junction-signs.md"共同规则"）。

describe('灯杆和标志立柱不在横道带上', () => {
  for (const name of ['cross', 'tee', 'fiveWay', 'skew', 'threeBoard', 'mixedClass', 'corridor', 'demo'] as ScenarioName[]) {
    it.runIf(scenarioInTier(name))(name, () => {
      const net = buildScenario(name);
      const cache = new GeometryCache(net);
      let checked = 0;
      for (const id of net.nodeIds()) {
        const j = cache.getJunction(id);
        if (!j || j.kind !== 'junction' || j.arms.length < 3) continue;
        const bands = junctionCrossings(computeJunctionLayout(net, id)!).bands.map((b) => b.outline as Vec2[]);
        // 立柱底部离横道带至少 0.3 m（灯杆、立柱本身有粗细）
        const clear = (p: Vec2) => bands.every((o) => !pointInPolygon(p, o) && distanceToPolygonBoundary(p, o) > 0.3);
        for (const arm of j.arms) {
          expect(clear(approachPostBase(arm)), `路口 ${id} 路段 ${arm.segmentId} 的标志立柱`).toBe(true);
          const opts = approachPoleOptions(j, arm.segmentId, (s) => cache.getSegment(s));
          if (!opts) continue;
          for (const p of [...opts.main, opts.near]) {
            expect(clear(p.base), `路口 ${id} 路段 ${arm.segmentId} 的灯杆`).toBe(true);
            checked++;
          }
        }
      }
      expect(checked).toBeGreaterThan(0);
    });
  }
});
