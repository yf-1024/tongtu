import { describe, expect, it } from 'vitest';
import { FLAT_GROUND, type Ground, heightAboveGround, rayGroundHit } from './ground';
import type { Vec2, Vec3 } from './math/types';
import type { PlanResult } from './network/operations';
import { RoadNetwork } from './network/RoadNetwork';
import { validateNetwork } from './network/validate';
import { computeSnap } from './snapping/snap';
import type { SnapQuery } from './snapping/types';
import { hillyGround, raisedGround, tiltedGround } from './testing/grounds';
import { addRoad, planRoad, v } from './testing/scenarios';

// 地面高度抽象：平地时行为不变；地面抬高、倾斜、起伏时，"与地面比"的判断都跟着地面走，没有写死的 0。

const errorsOf = (r: PlanResult): string => (r.ok ? '' : r.errors.join('；'));
const at = (g: Ground, p: Vec2, lift = 0) => g.heightAt(p.x, p.y) + lift;

/** 贴着地面（或离地 lift 米）修一条直路。 */
function roadOnGround(net: RoadNetwork, a: Vec2, b: Vec2, lift = 0, cs = 'collector-4') {
  // 格点处故意留节点贴地：不自动合成一段（高程偏差在合成容差 0.1 m 以内时会合掉）
  return addRoad(net, a, b, { cs, z0: at(net.ground, a, lift), z1: at(net.ground, b, lift), mergeSeams: false });
}

describe('Ground 和射线求交', () => {
  it('平地处处为 0', () => {
    expect(FLAT_GROUND.flat).toBe(true);
    expect(FLAT_GROUND.heightAt(123, -456)).toBe(0);
    const net = new RoadNetwork();
    expect(net.ground).toBe(FLAT_GROUND);
    expect(heightAboveGround(net, v(5, 5), 7)).toBe(7);
  });

  it('平地上与水平面求交；射线平行或朝上时没有交点', () => {
    const o: Vec3 = { x: 0, y: 0, z: 100 };
    const hit = rayGroundHit(o, { x: 1, y: 2, z: -1 }, FLAT_GROUND)!;
    expect(hit.x).toBeCloseTo(100, 9);
    expect(hit.y).toBeCloseTo(200, 9);
    expect(hit.z).toBe(0);
    const high = rayGroundHit(o, { x: 1, y: 2, z: -1 }, FLAT_GROUND, 10)!;
    expect(high.x).toBeCloseTo(90, 9);
    expect(high.z).toBe(10);
    expect(rayGroundHit(o, { x: 1, y: 0, z: 0 }, FLAT_GROUND)).toBeNull();
    expect(rayGroundHit(o, { x: 1, y: 0, z: 1 }, FLAT_GROUND)).toBeNull();
  });

  it('抬高的平地：交点在抬高后的水平面上', () => {
    const hit = rayGroundHit({ x: 0, y: 0, z: 100 }, { x: 1, y: 0, z: -1 }, raisedGround(20), 5)!;
    expect(hit.x).toBeCloseTo(75, 9);
    expect(hit.z).toBe(25);
  });

  for (const [name, g] of [
    ['倾斜平面', tiltedGround(3, 0.08, -0.05)],
    ['起伏地面', hillyGround(12, 300)],
  ] as const) {
    it(`${name}：交点落在曲面上，且是射线第一次碰到曲面的位置`, () => {
      const o: Vec3 = { x: -400, y: 250, z: 300 };
      for (const d of [
        { x: 1, y: -0.3, z: -0.6 },
        { x: 0.2, y: -1, z: -0.4 },
        { x: 1, y: 0.1, z: -0.15 },
      ]) {
        for (const height of [0, 6]) {
          const hit = rayGroundHit(o, d, g, height)!;
          expect(hit).not.toBeNull();
          expect(Math.abs(hit.z - at(g, hit, height))).toBeLessThan(1e-6);
          // 交点在射线上
          const t = (hit.x - o.x) / d.x;
          expect(Math.abs(o.y + d.y * t - hit.y)).toBeLessThan(1e-6);
          expect(Math.abs(o.z + d.z * t - hit.z)).toBeLessThan(1e-6);
          // 交点之前的射线都在曲面之上
          for (let k = 1; k < 200; k++) {
            const s = (t * k) / 200;
            const p = { x: o.x + d.x * s, y: o.y + d.y * s };
            expect(o.z + d.z * s - at(g, p, height)).toBeGreaterThan(-1e-6);
          }
        }
      }
    });
  }

  it('起点在曲面之下时没有交点', () => {
    expect(rayGroundHit({ x: 0, y: 0, z: 1 }, { x: 1, y: 0, z: -1 }, tiltedGround(5, 0, 0))).toBeNull();
  });
});

describe('路网的地面：不进存档，视图透传', () => {
  it('只给地面、不给 terrain 的路网：存档里没有地面，读档得到平地', () => {
    const g = tiltedGround(0, 0.02, 0);
    const net = new RoadNetwork(g);
    roadOnGround(net, v(0, 0), v(200, 0));
    const json = net.toJSON();
    expect(JSON.stringify(json)).toEqual(JSON.stringify(RoadNetwork.fromJSON(json).toJSON()));
    expect(Object.keys(json)).not.toContain('ground');
    expect(RoadNetwork.fromJSON(json).ground).toBe(FLAT_GROUND);
  });
});

describe('高程下限：离地不低于 −20 m（隧道）', () => {
  it('平地：高程 −20 合法、−21 报错', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(400, 0), { z0: -20 });
    expect(validateNetwork(net)).toEqual([]);
    expect(errorsOf(planRoad(net, v(0, 50), v(400, 50), { z0: -21, z1: -20 }))).toMatch(/离地不能低于 -20 m/);
  });

  it('地面抬高 25 m：高程 5 合法；在平地上修好的路换成丘陵地形后报"太深"', () => {
    const net = new RoadNetwork(raisedGround(25));
    addRoad(net, v(0, 0), v(400, 0), { z0: 5 });
    expect(validateNetwork(net)).toEqual([]);
    expect(errorsOf(planRoad(net, v(0, 50), v(400, 50), { z0: 4, z1: 5 }))).toMatch(/离地不能低于 -20 m/);
    expect(errorsOf(planRoad(net, v(0, 50), v(400, 50), { z0: 5, z1: 4 }))).toMatch(/离地不能低于 -20 m/);

    const flat = new RoadNetwork();
    addRoad(flat, v(0, 0), v(100, 0));
    // 平地存档加上地形字段：丘陵种子 1 在 (0, 0) 高 20 m 以上，在 (100, 0) 不到 20 m
    const moved = RoadNetwork.fromJSON({ ...flat.toJSON(), terrain: { source: 'generated', preset: 'hills', seed: 1, generator: 1 } });
    expect(validateNetwork(moved).filter((e) => e.includes('太深')).length).toBe(1);
  });

  it('倾斜地面：端点按各自位置的地面判断', () => {
    const g = tiltedGround(0, 0.05, 0);
    const net = new RoadNetwork(g);
    // 终点处地面 5 m：高程 −16 太深，高程 5 合法
    expect(errorsOf(planRoad(net, v(0, 0), v(100, 0), { z0: 0, z1: -16 }))).toMatch(/离地不能低于 -20 m/);
    roadOnGround(net, v(0, 0), v(100, 0));
    // 起点处地面 −5 m：高程 −5 合法（绝对高程可以是负的）
    roadOnGround(net, v(-100, 30), v(0, 30));
    expect(validateNetwork(net)).toEqual([]);
  });

  it('切分已有路段时在路段中间新建的节点也不能低于下限', () => {
    // (50, 0) 一带隆起 25 m 的地面：南北向的已有道路两端贴地、中段在地面以下 25 m（模型层高程是两端插值）
    const bump: Ground = { heightAt: (x, y) => (Math.hypot(x - 50, y) < 10 ? 25 : 0), flat: false };
    const net = new RoadNetwork(bump);
    addRoad(net, v(50, -100), v(50, 100));
    expect(validateNetwork(net)).toEqual([]);
    // 新路两端贴地、高程 0，与已有道路平交，交点节点在隆起处离地 −25 m
    const r = planRoad(net, v(0, 0), v(100, 0));
    expect(r.ok).toBe(false);
    // 交点在隧道里：先报"不能修平面路口"，不再报"道路太深"
    expect(errorsOf(r)).toMatch(/隧道内不能设平面路口/);
  });
});

describe('吸附：空地上的点保持光标处的离地高度', () => {
  const query = (net: RoadNetwork, cursor: Vec2, elevation: number): SnapQuery => ({
    cursor,
    elevation,
    radius: 3,
    role: 'start',
    crossSectionId: 'collector-4',
    start: null,
    control: null,
    previousDirection: null,
    settings: { grid: true, align: false, angle: false },
    free: false,
  });

  it('平地：吸到格点后高程不变', () => {
    const net = new RoadNetwork();
    const r = computeSnap(net, query(net, v(13, 5), 6));
    expect(r.kind).toBe('grid');
    expect(r.elevation).toBe(6);
  });

  it('倾斜地面：吸到格点后高程 = 格点处地面 + 光标处的离地高度', () => {
    const g = tiltedGround(2, 0.05, -0.03);
    const net = new RoadNetwork(g);
    const cursor = v(13, 5);
    const r = computeSnap(net, query(net, cursor, at(g, cursor, 6)));
    expect(r.kind).toBe('grid');
    expect(r.position).not.toEqual(cursor);
    expect(heightAboveGround(net, r.position, r.elevation)).toBeCloseTo(6, 9);
  });
});

describe('rayGroundHit 在水面上', () => {
  // 河床 −4 m，水面 0 m，处处有水
  const wet: Ground = { heightAt: () => -4, flat: false, waterLevelAt: () => 0 };
  const down = { x: 0, y: 0, z: 10 };

  it('离地高度 0：交点取水面', () => {
    expect(rayGroundHit(down, { x: 0, y: 0, z: -1 }, wet)!.z).toBeCloseTo(0, 9);
  });

  it('抬高的拾取仍按河床算', () => {
    expect(rayGroundHit(down, { x: 0, y: 0, z: -1 }, wet, 6)!.z).toBeCloseTo(2, 9);
  });
});
