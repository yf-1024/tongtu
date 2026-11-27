import { describe, expect, it } from 'vitest';
import { pedestrianSetting } from '../../core/geometry/constants';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { addRoad, v } from '../../core/testing/scenarios';
import { compileNetwork, compileScenario, junctionNode } from './testing';
import { WALK_CORNER, WALK_CROSSWALK, WALK_SIDEWALK, type WalkGraph } from './walkTypes';

/** 点到多边形边界的距离。 */
function distanceToOutline(pts: readonly { x: number; y: number }[], p: { x: number; y: number }): number {
  let best = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y));
  }
  return best;
}

/** 连通区域数（只数连着边的顶点）。 */
function components(w: WalkGraph): number {
  const seen = new Uint8Array(w.vertexCount);
  let count = 0;
  for (let s = 0; s < w.vertexCount; s++) {
    if (seen[s] || w.vertexEdgeStart[s] === w.vertexEdgeStart[s + 1]) continue;
    count++;
    const stack = [s];
    seen[s] = 1;
    while (stack.length > 0) {
      const u = stack.pop()!;
      for (let k = w.vertexEdgeStart[u]!; k < w.vertexEdgeStart[u + 1]!; k++) {
        const e = w.vertexEdges[k]!;
        const o = w.edgeFrom[e] === u ? w.edgeTo[e]! : w.edgeFrom[e]!;
        if (!seen[o]) {
          seen[o] = 1;
          stack.push(o);
        }
      }
    }
  }
  return count;
}

const count = (w: WalkGraph, kind: number) => w.edgeKind.filter((k) => k === kind).length;
const degree = (w: WalkGraph, u: number) => w.vertexEdgeStart[u + 1]! - w.vertexEdgeStart[u]!;

/** 边的首末点与两端顶点重合。 */
function expectEndsOnVertices(w: WalkGraph): void {
  for (let e = 0; e < w.edgeCount; e++) {
    const p0 = w.pointStart[e]!;
    const p1 = w.pointStart[e + 1]! - 1;
    for (const [p, u] of [
      [p0, w.edgeFrom[e]!],
      [p1, w.edgeTo[e]!],
    ] as const) {
      expect(Math.hypot(w.points[p * 3]! - w.vertexPoints[u * 3]!, w.points[p * 3 + 1]! - w.vertexPoints[u * 3 + 1]!)).toBeLessThan(1e-9);
    }
  }
}

describe('步行网络', () => {
  it('单独一条路：两侧人行道在两端断头处相连，成一个环', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    const w = compileNetwork(net).g.walk!;
    expect(count(w, WALK_SIDEWALK)).toBe(2);
    expect(count(w, WALK_CORNER)).toBe(2);
    expect(w.vertexCount).toBe(4);
    for (let u = 0; u < w.vertexCount; u++) expect(degree(w, u)).toBe(2);
    expect(components(w)).toBe(1);
    expectEndsOnVertices(w);
    expect([...w.keys].sort()).toEqual(['ws1:L', 'ws1:R', expect.stringMatching(/^wc\d+:1s:AB$/), expect.stringMatching(/^wc\d+:1e:AB$/)].sort());
  });

  it('十字路口：8 条人行道、4 条横道，横道对应车道图的横道，全图连通', () => {
    const c = compileScenario('cross');
    const { g } = c;
    const w = g.walk!;
    const node = junctionNode(c);
    expect(count(w, WALK_SIDEWALK)).toBe(8);
    expect(count(w, WALK_CROSSWALK)).toBe(4);
    expect(components(w)).toBe(1);
    expectEndsOnVertices(w);
    for (let e = 0; e < w.edgeCount; e++) {
      if (w.edgeKind[e] !== WALK_CROSSWALK) continue;
      const k = w.edgeCrosswalk[e]!;
      expect(g.crosswalkNode[k]).toBe(node);
      expect(g.crosswalkSegment[k]).toBe(w.edgeSegment[e]);
      // 横道边只算路缘到路缘：两端在横道带轮廓上；横道在转角圆弧范围内，路缘比车行道在路段上的半宽靠外
      expect(w.edgeLength[e]).toBeGreaterThan(g.crosswalkLength[k]! + 0.1);
      const band = c.cache.getCrossingBands(node).find((b) => b.segmentId === w.edgeSegment[e])!;
      for (const u of [w.edgeFrom[e]!, w.edgeTo[e]!]) {
        const p = { x: w.vertexPoints[u * 3]!, y: w.vertexPoints[u * 3 + 1]! };
        expect(distanceToOutline(band.outline, p)).toBeLessThan(1e-6);
      }
      // 横道两端各连一段转角边（到转角线上的投影）和横道本身
      expect(degree(w, w.edgeFrom[e]!)).toBe(2);
      expect(degree(w, w.edgeTo[e]!)).toBe(2);
    }
    // 每个转角：A、a、b、B 四个顶点三条边，加两段到路缘的边
    const cornerKeys = w.keys.filter((k) => k.startsWith(`wc${node}:`));
    expect(cornerKeys.length).toBe(4 * 5);
    expect(new Set(cornerKeys.map((k) => k.split(':')[2]))).toEqual(new Set(['Aa', 'ab', 'bB', 'ka', 'kb']));
    // 转角边沿人行道走，长度不超过几十米
    for (let e = 0; e < w.edgeCount; e++) if (w.edgeKind[e] === WALK_CORNER) expect(w.edgeLength[e]).toBeLessThan(30);
  });

  it('延续节点：前后两段的同侧人行道直接相连', () => {
    const c = compileScenario('continuation');
    const w = c.g.walk!;
    expect(count(w, WALK_SIDEWALK)).toBe(4);
    expect(components(w)).toBe(1);
    // 延续节点上的转角边长度接近 0
    const node = c.net.nodeIds().find((id) => c.net.getNode(id)!.segments.length === 2)!;
    for (let e = 0; e < w.edgeCount; e++) if (w.edgeNode[e] === node) expect(w.edgeLength[e]).toBeLessThan(0.5);
  });

  it('快速路没有人行道：只有地面道路进步行网络', () => {
    const c = compileScenario('overpass');
    const w = c.g.walk!;
    const expressway = c.net.segmentIds().filter((id) => c.net.getSegment(id)!.crossSectionId.startsWith('expressway'));
    expect(expressway.length).toBeGreaterThan(0);
    for (let e = 0; e < w.edgeCount; e++) expect(expressway).not.toContain(w.edgeSegment[e]);
    expect(count(w, WALK_SIDEWALK)).toBe(2);
  });

  it('不考虑行人时车道图没有 walk 字段', () => {
    pedestrianSetting.enabled = false;
    try {
      const { g } = compileScenario('cross');
      expect('walk' in g).toBe(false);
    } finally {
      pedestrianSetting.enabled = true;
    }
  });
});
