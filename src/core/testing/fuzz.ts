import type { Vec2 } from '../math/types';
import { BUILTIN_CROSS_SECTIONS } from '../network/crossSections';
import type { AddRoadRequest, SnapTarget } from '../network/operations';
import type { RoadNetwork } from '../network/RoadNetwork';

// 随机修路请求（模糊测试用）。带种子，结果可复现。

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomRequest(net: RoadNetwork, rnd: () => number, area = 300): AddRoadRequest {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const elevated = rnd() < 0.15;
  const z = elevated ? 6 + Math.round(rnd() * 4) : 0;
  const nodes = net.nodeIds().filter((id) => Math.abs(net.getNode(id)!.elevation - z) < 0.5);
  const segs = net.segmentIds();
  const endpoint = (): { target: SnapTarget; pos: Vec2 } => {
    const r = rnd();
    if (r < 0.35 && nodes.length) {
      const id = pick(nodes);
      return { target: { kind: 'node', nodeId: id }, pos: net.getNode(id)!.position };
    }
    if (r < 0.55 && segs.length) {
      const id = pick(segs);
      const t = 0.15 + rnd() * 0.7;
      const s = net.getSegment(id)!;
      // 位置只用于选控制点，粗略即可
      const a = net.getNode(s.start)!.position;
      const b = net.getNode(s.end)!.position;
      return { target: { kind: 'segment', segmentId: id, t }, pos: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t } };
    }
    const p = { x: Math.round((rnd() * 2 - 1) * area), y: Math.round((rnd() * 2 - 1) * area) };
    return { target: { kind: 'point', position: p }, pos: p };
  };
  const a = endpoint();
  let b = endpoint();
  if (rnd() < 0.5) {
    // 常见情况：从 a 出发朝随机方向画 40–250 m
    const ang = rnd() * Math.PI * 2;
    const len = 40 + rnd() * 210;
    const p = { x: Math.round(a.pos.x + Math.cos(ang) * len), y: Math.round(a.pos.y + Math.sin(ang) * len) };
    b = { target: { kind: 'point', position: p }, pos: p };
  }
  let control: Vec2 | null = null;
  if (rnd() < 0.3) {
    const mx = (a.pos.x + b.pos.x) / 2;
    const my = (a.pos.y + b.pos.y) / 2;
    const dx = b.pos.y - a.pos.y;
    const dy = a.pos.x - b.pos.x;
    const k = (rnd() * 2 - 1) * 0.6;
    control = { x: mx + dx * k, y: my + dy * k };
  }
  return {
    start: a.target,
    end: b.target,
    control,
    crossSectionId: pick(BUILTIN_CROSS_SECTIONS).id,
    startElevation: z,
    endElevation: z,
  };
}
