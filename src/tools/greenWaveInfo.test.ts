import { describe, expect, it } from 'vitest';
import { planGreenWave } from '../core/network/greenWave';
import type { NodeId } from '../core/network/types';
import { CORRIDOR_SPACING, buildScenario } from '../core/testing/scenarios';
import { defaultWaveSpeed, greenWaveInfo, repeatInWindow } from './greenWaveInfo';

function corridor() {
  const net = buildScenario('corridor');
  const ids: NodeId[] = net
    .nodeIds()
    .filter((id) => net.getNode(id)!.segments.length >= 3)
    .sort((a, b) => net.getNode(a)!.position.x - net.getNode(b)!.position.x);
  return { net, ids };
}

/** 时刻 t 落在某个绿灯时段里（容差 tol 秒）。 */
const inGreen = (greens: readonly (readonly [number, number])[], t: number, tol: number) =>
  greens.some(([a, b]) => t >= a - tol && t <= b + tol);

describe('绿波面板数据', () => {
  it('按周期重复的时段裁剪到窗口里', () => {
    expect(repeatInWindow(10, 20, 50, 100)).toEqual([
      [10, 30],
      [60, 80],
    ]);
    // 跨过窗口起点的那一段只留后半截
    expect(repeatInWindow(40, 20, 50, 100)).toEqual([
      [0, 10],
      [40, 60],
      [90, 100],
    ]);
  });

  it('不到 2 个、不相邻时说明原因，没有时距图', () => {
    const { net, ids } = corridor();
    expect(greenWaveInfo(net, [], 60).problem).toMatch(/依次点选/);
    expect(greenWaveInfo(net, [ids[0]!], 60).diagram).toBeNull();
    const skip = greenWaveInfo(net, [ids[0]!, ids[2]!], 60);
    expect(skip.problem).toMatch(/不沿路相邻/);
    expect(skip.diagram).toBeNull();
  });

  it('corridor：默认车速是主干路限速；生成绿波后绿波带经过每个路口的绿灯', () => {
    const { net, ids } = corridor();
    expect(defaultWaveSpeed(net, ids)).toBe(60);
    const before = greenWaveInfo(net, ids, 60);
    expect(before.problem).toBeNull();
    const d = before.diagram!;
    expect(d.rows.map((r) => r.distance)).toEqual(ids.map((_, i) => expect.closeTo(i * CORRIDOR_SPACING, 3)) as number[]);
    expect(d.window).toBe(2 * d.rows[0]!.cycle);
    for (const r of d.rows) expect(r.greens.length).toBeGreaterThanOrEqual(2);

    const r = planGreenWave(net, ids, 60);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const after = greenWaveInfo(net, ids, 60).diagram!;
    const band = after.band!;
    // 绿波带的起点（第一个路口绿灯开始）沿线推进到每个路口时，那里正好亮绿灯（相位差取整到 1 s）
    for (const row of after.rows) {
      const t = (((band.start + row.distance / band.speed) % band.period) + band.period) % band.period;
      expect(inGreen(row.greens, t, 0.6) || inGreen(row.greens, t + band.period, 0.6)).toBe(true);
    }
    expect(after.rows.map((x) => x.offset)).not.toEqual(d.rows.map((x) => x.offset));
  });
});
