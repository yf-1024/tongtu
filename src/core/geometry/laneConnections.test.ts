import { describe, expect, it } from 'vitest';
import { junctionFrom } from '../testing/junctions';

// 连接路径的形状（connectionPath）。

describe('连接路径', () => {
  it('停止线退后很远的臂，左转、右转路径不向转弯的反方向鼓出', () => {
    // 示例城市节点 50 的形状：四条三块板次干路十字相交，东北方向再接一条 31° 斜交的支路。
    // 北臂与支路夹角小，停止线退后约 78 m；右转路径进口一侧 70 多米、出口一侧不到 20 m。
    const { j } = junctionFrom([
      [-200, 0, 0, 0, 'collector-3board-4'],
      [0, 0, 200, 0, 'collector-3board-4'],
      [0, -200, 0, 0, 'collector-3board-4'],
      [0, 0, 0, 200, 'collector-3board-4'],
      [0, 0, 120, 200, 'local-2'],
    ]);
    const turns = j.connections.filter((c) => c.turn === 'left' || c.turn === 'right');
    expect(turns.length).toBeGreaterThan(0);
    let longest = 0;
    let worst = 0;
    for (const c of turns) {
      const pts = c.path.points;
      const p0 = pts[0]!;
      const d = { x: pts[1]!.x - p0.x, y: pts[1]!.y - p0.y };
      const n = Math.hypot(d.x, d.y);
      // 进口方向右侧为正；右转路径全程在进口车道中心线右侧（含线上），左转在左侧
      const sign = c.turn === 'right' ? 1 : -1;
      for (const p of pts) {
        const side = ((p.x - p0.x) * d.y - (p.y - p0.y) * d.x) / n;
        worst = Math.min(worst, side * sign);
      }
      longest = Math.max(longest, c.path.lengths[c.path.lengths.length - 1]!);
    }
    expect(worst).toBeGreaterThan(-0.01);
    // 场景确实有退后很远的臂
    expect(longest).toBeGreaterThan(70);
  });
});
