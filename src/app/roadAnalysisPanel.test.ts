import { describe, expect, it } from 'vitest';
import { approachName, headingName, junctionPanel, roadUsePanel } from './roadAnalysisPanel';

describe('方位命名', () => {
  const east = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 }];
  it('有向路段按行驶方向命名，进口按臂伸出的方向命名', () => {
    expect(headingName(east, 0)).toBe('向东');
    expect(headingName(east, 1)).toBe('向西');
    // direction 0 驶入节点在 end（东端），臂向西伸出 → 西进口
    expect(approachName(east, 0)).toBe('西进口');
    expect(approachName(east, 1)).toBe('东进口');
  });
});

describe('面板数据', () => {
  it('路段用车：占比取整，各组颜色按顺序', () => {
    const p = roadUsePanel(
      {
        segment: 3,
        totalVehicles: 8,
        directions: [{ direction: 0, count: 3, groups: [{ originNode: 1, destNode: 2, originDoor: -1, destDoor: -1, count: 2, route: [] }, { originNode: -1, destNode: 4, originDoor: -1, destDoor: -1, count: 1, route: [] }] }],
      },
      () => '向东',
    );
    expect(p.directions[0]!.percent).toBe(38);
    expect(p.directions[0]!.groups.map((g) => g.count)).toEqual([2, 1]);
    expect(p.directions[0]!.groups[0]!.color).not.toBe(p.directions[0]!.groups[1]!.color);
  });

  it('路口统计：只有排队最长的进口标 worst；没有排队时都不标', () => {
    const base = { queueCount: 0, delay: null, left: 0, straight: 0, right: 0, uturn: 0 };
    const some = junctionPanel(
      { node: 1, approaches: [{ ...base, segment: 1, direction: 0, queueLength: 10 }, { ...base, segment: 2, direction: 0, queueLength: 30 }, { ...base, segment: 3, direction: 0, queueLength: 30 }] },
      (s) => `进口${s}`,
    );
    expect(some.approaches.map((a) => a.worst)).toEqual([false, true, false]);
    const none = junctionPanel({ node: 1, approaches: [{ ...base, segment: 1, direction: 0, queueLength: 0 }] }, () => 'x');
    expect(none.approaches[0]!.worst).toBe(false);
  });
});
