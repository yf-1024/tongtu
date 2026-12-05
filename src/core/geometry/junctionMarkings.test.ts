import { describe, expect, it } from 'vitest';
import { pointInPolygon } from '../math/polygon';
import { buildScenario } from '../testing/scenarios';
import { GeometryCache } from './GeometryCache';
import type { JunctionGeometry } from './types';

// 掉头导向线（docs/modules/junction-markings.md"导向线"）：掉头段里的掉头画在停止线前的路段上，
// 放不下掉头段的臂在路口里掉头，导向线在路口里；退回时的提示在路口标记页里（issue #239）。

const yellow = (j: JunctionGeometry) => j.markings.filter((m) => m.kind === 'guide-line' && m.color === 'yellow');

describe('掉头导向线的位置', () => {
  it('掉头段里的掉头：黄色导向线整条在停止线前的路段上，不进路口', () => {
    const net = buildScenario('mainSideUnderpass');
    const cache = new GeometryCache(net);
    let checked = 0;
    for (const id of net.nodeIds()) {
      const j = cache.getJunction(id);
      if (!j) continue;
      const lines = yellow(j);
      if (lines.length === 0) continue;
      // 宽分隔带（桥下掉头）才有黄色导向线；这个路口每条能掉头的臂都有掉头段
      expect(j.connections.some((c) => c.turn === 'uturn' && !c.uturnZone)).toBe(false);
      for (const m of lines) for (const p of m.points) expect(pointInPolygon(p, j.polygon)).toBe(false);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('放不下掉头段的臂：掉头在路口里，黄色导向线在路口里，画法和路口内掉头相同', () => {
    const net = buildScenario('demo');
    const cache = new GeometryCache(net);
    let checked = 0;
    for (const id of net.nodeIds()) {
      const j = cache.getJunction(id);
      if (!j || !j.connections.some((c) => c.turn === 'uturn' && !c.uturnZone)) continue;
      for (const m of yellow(j)) {
        for (const p of m.points) expect(pointInPolygon(p, j.polygon)).toBe(true);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});
