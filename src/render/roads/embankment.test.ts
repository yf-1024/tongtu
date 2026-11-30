import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { groundFromTerrain } from '../../core/terrain/terrain';
import { FLAT_GROUND } from '../../core/ground';
import { tiltedGround } from '../../core/testing/grounds';
import { planRoad, v } from '../../core/testing/scenarios';
import { MeshBuilder } from './MeshBuilder';
import { SLOPE_RATIO, addEmbankment, slopeWidth } from './embankment';
import { buildJunctionPiece, buildSegmentPiece } from './roadPieces';

describe('路基边坡', () => {
  it('填方：边坡水平宽度是高差的 1.5 倍；挖方同理', () => {
    const ground = tiltedGround(0, 0, 0);
    expect(slopeWidth(ground, { x: 0, y: 0, z: 2 }, { x: 1, y: 0 })).toBeCloseTo(2 * SLOPE_RATIO, 1);
    expect(slopeWidth(ground, { x: 0, y: 0, z: -2 }, { x: 1, y: 0 })).toBeCloseTo(2 * SLOPE_RATIO, 1);
  });

  it('倾斜地面上：坡脚落在地形上', () => {
    const ground = tiltedGround(0, 0.1, 0.05);
    for (const [z, n] of [
      [3, { x: 1, y: 0 }],
      [-3, { x: 0, y: 1 }],
    ] as const) {
      const p = { x: 10, y: 10, z: z + ground.heightAt(10, 10) };
      const d = slopeWidth(ground, p, n);
      const toeZ = p.z - (Math.sign(z) * d) / SLOPE_RATIO;
      expect(toeZ).toBeCloseTo(ground.heightAt(p.x + n.x * d, p.y + n.y * d), 1);
    }
  });

  it('路面与地形没有高差、或地面是平地：不写任何网格', () => {
    const edge = [
      { x: 0, y: 0, z: 0 },
      { x: 20, y: 0, z: 0 },
    ];
    for (const ground of [tiltedGround(0, 0, 0), FLAT_GROUND]) {
      const surface = new MeshBuilder();
      const cutout = new MeshBuilder();
      addEmbankment(edge, 1, ground, surface, cutout);
      expect(surface.count + cutout.count).toBe(0);
    }
  });

  it('坡地上的贴地路段：路面两侧有边坡和挖开范围；平地上没有挖开范围', () => {
    const terrain = { source: 'generated', preset: 'hills', seed: 1, generator: 1 } as const;
    const net = new RoadNetwork(groundFromTerrain(terrain), terrain);
    const a = v(-300, 0);
    const b = v(300, 0);
    const r = planRoad(net, a, b, { z0: net.ground.heightAt(a.x, a.y), z1: net.ground.heightAt(b.x, b.y), profile: 'terrain' });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const cache = new GeometryCache(net);
    const g = cache.getSegment(net.segmentIds()[0]!)!;
    const hills = buildSegmentPiece(g, net.ground);
    const flat = buildSegmentPiece(g, FLAT_GROUND);
    expect(hills.cutout.count).toBeGreaterThan(0);
    expect(hills.surface.count).toBeGreaterThan(flat.surface.count);
    expect(flat.cutout.count).toBe(0);
  });

  it('坡地上的地面路口：转角外缘有边坡和挖开范围', () => {
    const terrain = { source: 'generated', preset: 'hills', seed: 1, generator: 1 } as const;
    const net = new RoadNetwork(groundFromTerrain(terrain), terrain);
    for (const [a, b] of [
      [v(-200, 0), v(0, 0)],
      [v(0, 0), v(200, 0)],
      [v(0, -200), v(0, 0)],
      [v(0, 0), v(0, 200)],
    ] as const) {
      const r = planRoad(net, a, b, { z0: net.ground.heightAt(a.x, a.y), z1: net.ground.heightAt(b.x, b.y), profile: 'terrain' });
      if (!r.ok) throw new Error(r.errors.join('；'));
      net.applyChangeset(r.changeset, 'forward');
    }
    const cache = new GeometryCache(net);
    const j = cache.nodeIds().map((id) => cache.getJunction(id)!).find((x) => x.arms.length === 4)!;
    expect(j.onGround).toBe(true);
    const piece = buildJunctionPiece(j, net.ground);
    expect(piece.cutout.count).toBeGreaterThan(0);
    expect(buildJunctionPiece(j, FLAT_GROUND).cutout.count).toBe(0);
  });
});
