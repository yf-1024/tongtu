import { describe, expect, it } from 'vitest';
import { compileScenario } from './testing';

// 车道图里的舒适车速（LaneGraph.comfortSpeed，docs/modules/sim-graph.md"舒适车速"）。

/** 有舒适车速采样点的车道边，及其采样点里的最小值（m/s）。 */
function slowEdges(name: Parameters<typeof compileScenario>[0]) {
  const { g } = compileScenario(name);
  const out: { e: number; min: number; count: number }[] = [];
  for (let e = 0; e < g.laneEdgeCount; e++) {
    const a = g.edgeComfortStart[e]!;
    const b = g.edgeComfortStart[e + 1]!;
    if (a === b) continue;
    out.push({ e, min: Math.min(...g.comfortSpeed.subarray(a, b)), count: b - a });
  }
  return { g, out };
}

describe('舒适车速', () => {
  it('规范一般值以内的弯道和坡道：没有采样点（curved 场景）', () => {
    expect(slowEdges('curved').out).toEqual([]);
  });

  it('涡轮形立交的小半径匝道：有采样点，最小值低于限速，采样点数 ≥ 3', () => {
    const { g, out } = slowEdges('turbine');
    expect(out.length).toBeGreaterThan(0);
    for (const s of out) {
      expect(s.min).toBeLessThan(g.edgeSpeed[s.e]!);
      expect(s.count).toBeGreaterThanOrEqual(3);
    }
  });

  it('连接边没有采样点', () => {
    const { g } = compileScenario('turbine');
    for (let e = g.laneEdgeCount; e < g.edgeCount; e++) expect(g.edgeComfortStart[e + 1]! - g.edgeComfortStart[e]!).toBe(0);
  });
});
