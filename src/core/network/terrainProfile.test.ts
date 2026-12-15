import { describe, expect, it } from 'vitest';
import type { Ground } from '../ground';
import { GeometryCache } from '../geometry/GeometryCache';
import { groundFromTerrain } from '../terrain/terrain';
import { tiltedGround } from '../testing/grounds';
import { addRoad, planRoad, v } from '../testing/scenarios';
import { RoadNetwork } from './RoadNetwork';
import { validateNetwork } from './validate';
import { segmentElevationAt } from './view';

// 贴地路段（terrainSegment.ts、terrainRules.ts）：丘陵、山地用 #88 的生成地形，坐标取自生成结果。

function terrainNet(preset: 'hills' | 'mountains'): RoadNetwork {
  const terrain = { source: 'generated', preset, seed: 1, generator: 1 } as const;
  return new RoadNetwork(groundFromTerrain(terrain), terrain);
}

/** 沿地面的一笔：两端离地 0，profile 为 terrain 时贴地。 */
function strokeOf(net: RoadNetwork, a: { x: number; y: number }, b: { x: number; y: number }, terrain: boolean, cs?: string) {
  return planRoad(net, a, b, { z0: net.ground.heightAt(a.x, a.y), z1: net.ground.heightAt(b.x, b.y), ...(terrain ? { profile: 'terrain' as const } : {}), ...(cs ? { cs } : {}) });
}

function build(net: RoadNetwork, a: { x: number; y: number }, b: { x: number; y: number }, terrain: boolean): void {
  const r = strokeOf(net, a, b, terrain);
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
}

describe('贴地路段', () => {
  it('丘陵上贴地：路面跟着地形，无桥墩和隧道；同样两端用直线，中段钻进地里分出隧道', () => {
    const a = v(-300, 0);
    const b = v(300, 0);
    for (const terrain of [true, false]) {
      const net = terrainNet('hills');
      build(net, a, b, terrain);
      const sid = net.segmentIds()[0]!;
      const seg = net.getSegment(sid)!;
      const L = net.getCurve(sid)!.length;
      let worst = 0;
      for (let s = 0; s <= L; s += 20) {
        const x = a.x + s;
        worst = Math.max(worst, Math.abs(segmentElevationAt(net, seg, s, L) - net.ground.heightAt(x, 0)));
      }
      const geo = new GeometryCache(net).getSegment(sid)!;
      expect(seg.profile).toBe(terrain ? 'terrain' : undefined);
      expect(geo.onGround).toBe(terrain ? true : undefined);
      expect(geo.piers).toEqual([]);
      if (terrain) {
        expect(worst).toBeLessThan(1);
        expect(geo.tunnel).toBeUndefined();
      } else {
        expect(worst).toBeGreaterThan(2);
        expect(geo.tunnel).toBeDefined();
      }
    }
  });

  it('端点高程等于节点高程', () => {
    const net = terrainNet('hills');
    build(net, v(-300, 0), v(300, 0), true);
    const sid = net.segmentIds()[0]!;
    const seg = net.getSegment(sid)!;
    const L = net.getCurve(sid)!.length;
    expect(segmentElevationAt(net, seg, 0, L)).toBe(net.getNode(seg.start)!.elevation);
    expect(segmentElevationAt(net, seg, L, L)).toBe(net.getNode(seg.end)!.elevation);
  });

  it('平地上 profile 不落字段，节点高程与以前相同', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(100, 0), { profile: 'terrain' });
    expect(net.getSegment(net.segmentIds()[0]!)!.profile).toBeUndefined();
  });

  it('存档往返保留 profile', () => {
    const net = terrainNet('hills');
    build(net, v(-300, 0), v(300, 0), true);
    const back = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    expect(back.getSegment(back.segmentIds()[0]!)!.profile).toBe('terrain');
  });

  it('山地：贴地校验被拒（坡度超过 12%）时自动按直线重试，建成直线路段', () => {
    const net = terrainNet('mountains');
    const a = v(-1500, 116);
    const b = v(-1250, 116);
    const r = strokeOf(net, a, b, true);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    expect(net.getSegment(net.segmentIds()[0]!)!.profile).toBeUndefined();
  });

  it('横坡大的宽路：贴地路基太高时自动按直线重试', () => {
    const net = new RoadNetwork(tiltedGround(0, 0, 0.4));
    const r = strokeOf(net, v(0, 0), v(200, 0), true, 'arterial-3board-6');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    expect(net.getSegment(net.segmentIds()[0]!)!.profile).toBeUndefined();
  });

  it('坡上路口：进口道纵坡超过 3% 警告，2.5%～3% 提示', () => {
    const cross = (x: number, y: number) => {
      const net = terrainNet('mountains');
      build(net, v(x - 150, y), v(x + 150, y), true);
      const r = strokeOf(net, v(x, y - 150), v(x, y + 150), true);
      if (!r.ok) return r.errors;
      net.applyChangeset(r.changeset, 'forward');
      // 切开后的四段都继承贴地，节点在路面上
      expect(net.segmentIds().map((id) => net.getSegment(id)!.profile)).toEqual(['terrain', 'terrain', 'terrain', 'terrain']);
      expect(validateNetwork(net)).toEqual([]);
      return r.warnings.filter((m) => m.includes('进口道'));
    };
    expect(cross(-1500, -254)).toEqual(['路口进口道纵坡 3.5%，超过困难情况的 3%（CJJ 152 第 4.3.4 条）']);
    expect(cross(-1500, 1259)).toEqual(['路口进口道纵坡 2.6%，超过一般值 2.5%，属困难情况（CJJ 152 第 4.3.4 条）']);
  });

  it('丘陵上两条贴地路相交：规划按贴地路面判断，切开后四段都是贴地且路网合法', () => {
    const net = terrainNet('hills');
    build(net, v(-300, 0), v(300, 0), true);
    const r = strokeOf(net, v(0, -300), v(0, 300), true);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    expect(net.segmentIds()).toHaveLength(4);
    expect(validateNetwork(net)).toEqual([]);
    const geo = new GeometryCache(net);
    for (const id of net.segmentIds()) expect(geo.getSegment(id)!.tunnel).toBeUndefined();
  });

  it('新路切开旧的贴地路后，旧路各段也要检查坡度', () => {
    // 地形的起伏在旧路修好后加大（只为让旧路切开后的各段超限）：新路的两端不在旧路上，只切开旧路
    let amp = 0;
    const k = (2 * Math.PI) / 100;
    const ground: Ground = { heightAt: (x, y) => amp * Math.sin(k * x) * Math.cos(k * y), flat: false };
    const net = new RoadNetwork(ground);
    const old = planRoad(net, v(-300, 0), v(300, 0), { z0: 0, z1: 0, profile: 'terrain' });
    expect(old.ok).toBe(true);
    if (!old.ok) return;
    net.applyChangeset(old.changeset, 'forward');
    amp = 5;
    const r = planRoad(net, v(-100, -200), v(-100, 200), { z0: 0, z1: 0, profile: 'terrain' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join()).toMatch(/切开或改动后的已有道路：地形太陡/);
  });
});
