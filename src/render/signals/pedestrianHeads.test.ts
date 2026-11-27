import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { junctionOf } from '../../core/testing/junctions';
import { PED_HEAD_CURB_OFFSET, pedestrianHeadPlacements } from './pedestrianHeads';

function inside(p: { x: number; y: number }, poly: readonly { x: number; y: number }[]): boolean {
  let hit = false;
  for (let i = 0, k = poly.length - 1; i < poly.length; k = i++) {
    const a = poly[i]!;
    const b = poly[k]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

describe('行人灯头的位置（GB 14886-2016 第 7.4.3.1 条）', () => {
  it('十字路口每条横道两端各一个：在横道外沿延长线上、路缘外 1 m，不在车行道上，面向对端', () => {
    const { net, j } = junctionOf('cross');
    const cache = new GeometryCache(net);
    const bands = cache.getCrossingBands(j.nodeId);
    const crosswalks = cache.getCrosswalks(j.nodeId);
    const heads = pedestrianHeadPlacements(bands, crosswalks, j.position.z);
    expect(heads).toHaveLength(8);
    heads.forEach((h, i) => {
      const b = bands[Math.floor(i / 2)]!;
      const c = crosswalks[Math.floor(i / 2)]!;
      expect(h.segmentId).toBe(b.segmentId);
      const dx = h.x - b.origin.x;
      const dy = h.y - b.origin.y;
      // 沿 inward 的深度是横道近边；横向离车行道中线 长度 / 2 + 1 m
      expect(dx * b.inward.x + dy * b.inward.y).toBeCloseTo(b.near, 6);
      // 横向离路缘 1 m：往回 0.8 m 还在车行道外，再往回 1.05 m 就进了车行道
      expect(Math.abs(-dx * b.inward.y + dy * b.inward.x)).toBeGreaterThanOrEqual(c.length / 2 + PED_HEAD_CURB_OFFSET - 1e-6);
      expect(inside(h, j.polygon)).toBe(false);
      const toward = (m: number) => ({ x: h.x - (dx * m) / Math.hypot(dx, dy), y: h.y - (dy * m) / Math.hypot(dx, dy) });
      expect(inside(toward(0.8), j.polygon)).toBe(false);
      expect(inside(toward(1.05), j.polygon)).toBe(true);
      // 灯面朝向横道中点
      expect(Math.cos(h.heading) * -dx + Math.sin(h.heading) * -dy).toBeGreaterThan(0);
    });
  });

  it('过街流量为 0 的横道不装', () => {
    const { net, j } = junctionOf('cross');
    const cache = new GeometryCache(net);
    const crosswalks = cache.getCrosswalks(j.nodeId).map((c, i) => (i === 0 ? { ...c, flow: 0 } : c));
    expect(pedestrianHeadPlacements(cache.getCrossingBands(j.nodeId), crosswalks, 0)).toHaveLength(6);
  });
});
