import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import type { SegmentEnd } from '../../core/geometry/types';
import { junctionOf } from '../../core/testing/junctions';
import { buildScenario, v } from '../../core/testing/scenarios';
import type { CrossingBand } from '../../core/geometry/crossings';
import { type CrosswalkFrame, PERSON_POSE_FLOATS, type PeopleSource, type WalkerSource, crosswalkFrames, placePeople, placeWalkers } from './peoplePlacement';
import { PERSON_GAIT_FLOATS, STRIDE_LENGTH } from './gait';

// 横道：端口车行道中点在原点，inward 朝 +y（路口在北），横道长 20 m，近边 2 m、远边 6 m，路缘在 x = ±10。
// 左向 = (−1, 0)：x = 0 一端在东边（x 坐标 +10），x = 20 一端在西边（−10）。两端路缘外各一块 4 m 宽的人行道。
const BAND: CrossingBand = {
  arm: 0,
  segmentId: 7,
  end: 'start',
  origin: { x: 0, y: 0 },
  inward: { x: 0, y: 1 },
  near: 2,
  far: 6,
  outline: [v(10, 2), v(10, 6), v(-10, 6), v(-10, 2)],
  cuts: [],
};
const EAST = [v(10, -4), v(14, -4), v(14, 12), v(10, 12)];
const WEST = [v(-14, -4), v(-10, -4), v(-10, 12), v(-14, 12)];
const FRAME: CrosswalkFrame = crosswalkFrames([BAND], [20], 5, [EAST, WEST])[0]!;

interface P {
  dir: 0 | 1;
  arrive: number;
  start: number;
  look?: number;
  speed?: number;
}

function source(people: P[]): PeopleSource {
  return {
    personCount: people.length,
    personNode: () => 1,
    personSegment: () => 7,
    personEnd: (): SegmentEnd => 'start',
    personLeg: () => 0,
    personDir: (p) => people[p]!.dir,
    personArrive: (p) => people[p]!.arrive,
    personStart: (p) => people[p]!.start,
    personLook: (p) => people[p]!.look ?? p * 7919,
    personSpeed: (p) => people[p]!.speed ?? 1,
    personId: (p) => p,
  };
}

function place(people: P[], t: number) {
  const poses = new Float32Array(people.length * PERSON_POSE_FLOATS);
  const looks = new Uint32Array(people.length);
  const gaits = new Float32Array(people.length * PERSON_GAIT_FLOATS);
  const n = placePeople(source(people), t, () => FRAME, 0.15, poses, looks, new Int32Array(people.length), gaits);
  return Array.from({ length: n }, (_, i) => ({
    x: poses[i * 4]!,
    y: poses[i * 4 + 1]!,
    z: poses[i * 4 + 2]!,
    heading: poses[i * 4 + 3]!,
    phase: gaits[i * PERSON_GAIT_FLOATS]!,
    amplitude: gaits[i * PERSON_GAIT_FLOATS + 1]!,
  }));
}

describe('横道上的人摆在哪里', () => {
  it('在走的人按 1.0 m/s 从出发端走向对端，走完不画；在横道宽度内', () => {
    const [a, b] = place(
      [
        { dir: 0, arrive: 0, start: 10 },
        { dir: 1, arrive: 0, start: 15 },
      ],
      20,
    );
    // dir 0 走了 10 m：x = 10，正好在中线上
    expect(a!.x).toBeCloseTo(0, 6);
    expect(a!.y).toBeGreaterThanOrEqual(2);
    expect(a!.y).toBeLessThanOrEqual(6);
    expect(a!.z).toBe(5);
    // 朝 −x（左向）
    expect(Math.cos(a!.heading)).toBeCloseTo(-1, 6);
    // dir 1 走了 5 m：x = 15，在西边 5 m
    expect(b!.x).toBeCloseTo(-5, 6);
    expect(Math.cos(b!.heading)).toBeCloseTo(1, 6);
    expect(place([{ dir: 0, arrive: 0, start: 0 }], 20.5)).toHaveLength(0);
  });

  it('还没到达的人不画；在等的人在出发端路缘外的人行道上铺成一群，抬高路缘高度，彼此不重叠', () => {
    expect(place([{ dir: 0, arrive: 30, start: Infinity }], 20)).toHaveLength(0);
    const waiting = Array.from({ length: 12 }, (_, i): P => ({ dir: 0, arrive: i, start: Infinity }));
    // 快照里已起步、起步时刻晚于显示时间的人也按在等画
    waiting.push({ dir: 1, arrive: 1, start: 21 });
    const out = place(waiting, 20);
    expect(out).toHaveLength(13);
    const ys = out.slice(0, 12).map((p) => p.y);
    for (const p of out.slice(0, 12)) {
      // x = 0 一端在东边 +10，站在人行道上，离边线至少 0.3 m
      expect(p.x).toBeGreaterThan(10.25);
      expect(p.x).toBeLessThan(13.75);
      expect(p.z).toBeCloseTo(5.15, 6);
    }
    // 铺开：沿横道方向和往外都不止一个人宽
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(1.5);
    expect(Math.max(...out.slice(0, 12).map((p) => p.x)) - Math.min(...out.slice(0, 12).map((p) => p.x))).toBeGreaterThan(1);
    expect(out[12]!.x).toBeLessThan(-10);
    for (let i = 0; i < 12; i++) {
      for (let k = i + 1; k < 12; k++) expect(Math.hypot(out[i]!.x - out[k]!.x, out[i]!.y - out[k]!.y)).toBeGreaterThanOrEqual(0.6);
    }
  });

  it('刚到的人从横道端路缘走到站位，不瞬移', () => {
    const at = (t: number) => place([{ dir: 0, arrive: 10, start: Infinity }], t)[0]!;
    const first = at(10);
    // 横道端：中线深度 4 m 处的路缘 (10, 4)
    expect(first.x).toBeCloseTo(10, 6);
    expect(first.y).toBeCloseTo(4, 6);
    for (let t = 10; t < 14; t += 0.1) {
      const a = at(t);
      const b = at(t + 0.1);
      expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeLessThan(0.14);
    }
  });

  it('同时起步的一批人分道过街，彼此不重叠；从站位走上横道不瞬移，之后与模拟位置一致', () => {
    const group = Array.from({ length: 8 }, (_, i): P => ({ dir: 0, arrive: i * 0.5, start: 20 }));
    const at = (t: number) => place(group, t);
    for (let t = 20; t < 30; t += 0.1) {
      const a = at(t);
      const b = at(t + 0.1);
      for (let i = 0; i < 8; i++) expect(Math.hypot(b[i]!.x - a[i]!.x, b[i]!.y - a[i]!.y), `t=${t.toFixed(1)} 第 ${i} 人`).toBeLessThan(0.17);
    }
    // 起步那一刻在各自的站位上，与排队时一样
    const queued = place(group.map((p) => ({ ...p, start: Infinity })), 20);
    const started = at(20);
    for (let i = 0; i < 8; i++) expect(Math.hypot(started[i]!.x - queued[i]!.x, started[i]!.y - queued[i]!.y)).toBeLessThan(1e-6);
    // 追上以后：第一排（横道宽 4 m 放得下 6 人）在模拟位置 x = 走了的距离 上，后面的落后 0.7 m；两两相距至少 0.5 m
    const later = at(32);
    for (let i = 0; i < 8; i++) {
      const behind = i < 6 ? 0 : 0.7;
      expect(later[i]!.x).toBeCloseTo(10 - (12 - behind), 4);
      expect(later[i]!.y).toBeGreaterThanOrEqual(2);
      expect(later[i]!.y).toBeLessThanOrEqual(6);
      expect(later[i]!.z).toBe(5);
      for (let k = i + 1; k < 8; k++) expect(Math.hypot(later[i]!.x - later[k]!.x, later[i]!.y - later[k]!.y)).toBeGreaterThan(0.49);
    }
  });
});

describe('排队和起步的衔接', () => {
  const pairs = (ps: { x: number; y: number }[], min: number, label: string) => {
    for (let i = 0; i < ps.length; i++) {
      for (let k = i + 1; k < ps.length; k++) expect(Math.hypot(ps[i]!.x - ps[k]!.x, ps[i]!.y - ps[k]!.y), `${label} 第 ${i}、${k} 人`).toBeGreaterThanOrEqual(min);
    }
  };
  const steps = (people: P[], from: number, to: number, max: number) => {
    for (let t = from; t < to; t += 0.1) {
      const a = place(people, t);
      const b = place(people, t + 0.1);
      expect(b.length).toBe(a.length);
      for (let i = 0; i < a.length; i++) expect(Math.hypot(b[i]!.x - a[i]!.x, b[i]!.y - a[i]!.y), `t=${t.toFixed(1)} 第 ${i} 人`).toBeLessThan(max);
    }
  };

  it('放行没放完：已起步还没到起步时刻的人站在前面，还在等的人不和他们重叠；前面起步后往前挪，不瞬移', () => {
    // 快照记录顺序：先在等的，再在走的
    const people: P[] = [
      ...Array.from({ length: 4 }, (_, i): P => ({ dir: 0, arrive: 4 + i, start: Infinity })),
      ...Array.from({ length: 4 }, (_, i): P => ({ dir: 0, arrive: i, start: 21 })),
    ];
    pairs(place(people, 20.5), 0.6, 't=20.5');
    steps(people, 15, 30, 0.17);
  });

  it('刚到就起步的人从走向站位的路上直接走上横道，不先跳到站位', () => {
    steps([{ dir: 0, arrive: 10, start: 10.4 }], 10, 16, 0.17);
  });

  it('落后的排走完横道时追平到对端路缘，接着在人行道上画时不跳', () => {
    const group = Array.from({ length: 8 }, (): P => ({ dir: 0, arrive: 0, start: 20 }));
    const end = place(group, 39.95);
    // 对端路缘 x = −10
    for (const p of end) expect(p.x).toBeLessThan(-9.9);
  });

  it('同一方向一批人多到要排好几排时，两两不重叠', () => {
    for (const dir of [0, 1] as const) {
      const group = Array.from({ length: 14 }, (): P => ({ dir, arrive: 0, start: 20 }));
      pairs(place(group, 30), 0.5, `dir ${dir}`);
    }
  });
});

describe('真实路口里排队的人不站进车行道', () => {
  for (const name of ['cross', 'tee', 'skew', 'mixedClass', 'fiveWay', 'threeBoard'] as const) {
    it(name, () => {
      const { net, j } = junctionOf(name);
      const cache = new GeometryCache(net);
      const bands = cache.getCrossingBands(j.nodeId);
      expect(bands.length).toBeGreaterThan(0);
      const frames = crosswalkFrames(bands, cache.getCrosswalks(j.nodeId).map((c) => c.length), 0, j.sidewalkCorners);
      bands.forEach((_, i) => {
        const frame = frames[i]!;
        // 两个方向各 20 人排队
        const people: P[] = Array.from({ length: 40 }, (_, k) => ({ dir: (k % 2) as 0 | 1, arrive: k, start: Infinity, look: k * 2654435761 }));
        const poses = new Float32Array(40 * PERSON_POSE_FLOATS);
        const n = placePeople(source(people), 100, () => frame, 0.15, poses, new Uint32Array(40), new Int32Array(40), new Float32Array(40 * PERSON_GAIT_FLOATS));
        expect(n).toBe(40);
        // 在走的人：起步时在 x = 0 一端的路缘上，快走完时离另一端路缘不到 0.2 m（按所在深度的路缘，不按 长度 / 2）
        const walkers: P[] = [0, 1, 2, 3].map((k) => ({ dir: 0, arrive: 0, start: 100 - frame.length + 0.1, look: k * 40503 }));
        const wp = new Float32Array(4 * PERSON_POSE_FLOATS);
        expect(placePeople(source(walkers), 100, () => frame, 0.15, wp, new Uint32Array(4), new Int32Array(4), new Float32Array(4 * PERSON_GAIT_FLOATS))).toBe(4);
        for (let k = 0; k < 4; k++) {
          const q = { x: wp[k * 4]!, y: wp[k * 4 + 1]! };
          expect(inside(q, j.polygon)).toBe(true);
          const ox = q.x - frame.originX;
          const oy = q.y - frame.originY;
          const out = { x: q.x + -frame.inY * 0.2, y: q.y + frame.inX * 0.2 };
          expect(inside(out, j.polygon), `${name} 横道 ${i} 快走完的人 ${ox.toFixed(1)},${oy.toFixed(1)}`).toBe(false);
        }
        for (let k = 0; k < n; k++) {
          const p = { x: poses[k * 4]!, y: poses[k * 4 + 1]! };
          // 人身半宽约 0.25 m：中心和四周 0.25 m 处都不在车行道多边形里
          for (const [dx, dy] of [[0, 0], [0.25, 0], [-0.25, 0], [0, 0.25], [0, -0.25]] as const) {
            expect(inside({ x: p.x + dx, y: p.y + dy }, j.polygon), `${name} 横道 ${i} 第 ${k} 人`).toBe(false);
          }
        }
      });
    });
  }
});

describe('密集时排队的人留在自己横道端的人行道上', () => {
  for (const name of ['cross', 'tee', 'skew', 'fiveWay'] as const) {
    it(name, () => {
      const { net, j } = junctionOf(name);
      const cache = new GeometryCache(net);
      const bands = cache.getCrossingBands(j.nodeId);
      const frames = crosswalkFrames(bands, cache.getCrosswalks(j.nodeId).map((c) => c.length), 0, j.sidewalkCorners);
      const ends = frames.flatMap((f) => [...f.ends]);
      frames.forEach((frame, i) => {
        // 每个方向的人数够把站位叠放三轮（叠放错开的三种偏移都用到），至少 200 人：仍在转角人行道里，离自己横道端比离别的横道端近
        expect(frame.waits[0].length * frame.waits[1].length).toBeGreaterThan(0);
        const n = 2 * Math.max(200, (3 * Math.max(frame.waits[0].length, frame.waits[1].length)) / 2);
        const people: P[] = Array.from({ length: n }, (_, k) => ({ dir: (k % 2) as 0 | 1, arrive: k * 0.01, start: Infinity, look: k * 2654435761 }));
        const poses = new Float32Array(n * PERSON_POSE_FLOATS);
        expect(placePeople(source(people), 100, () => frame, 0.15, poses, new Uint32Array(n), new Int32Array(n), new Float32Array(n * PERSON_GAIT_FLOATS))).toBe(n);
        const ps = Array.from({ length: n }, (_, k) => ({ x: poses[k * 4]!, y: poses[k * 4 + 1]!, dir: people[k]!.dir }));
        for (const [k, p] of ps.entries()) {
          expect(j.sidewalkCorners.some((poly) => inside(p, poly)), `${name} 横道 ${i} 第 ${k} 人不在人行道上`).toBe(true);
          const own = frame.ends[p.dir];
          const mine = Math.hypot(p.x - own.x, p.y - own.y);
          for (const o of ends) if (o !== own) expect(Math.hypot(p.x - o.x, p.y - o.y), `${name} 横道 ${i} 第 ${k} 人离别的横道端更近`).toBeGreaterThan(mine);
        }
        // 人少时彼此不重叠（格点沿弯曲的路缘排，人距略小于 0.75 m）
        const few = ps.filter((p) => p.dir === 0).slice(0, 10);
        for (let a = 0; a < few.length; a++) {
          for (let b = a + 1; b < few.length; b++) expect(Math.hypot(few[a]!.x - few[b]!.x, few[a]!.y - few[b]!.y)).toBeGreaterThanOrEqual(0.45);
        }
      });
    });
  }
});

describe('示例城市每个横道端都有排队站位', () => {
  it('按离横道端远近划分后，每条横道两端的站位都不为空', () => {
    const net = buildScenario('demo');
    const cache = new GeometryCache(net);
    let checked = 0;
    for (const id of net.nodeIds()) {
      const j = cache.getJunction(id);
      if (!j) continue;
      const bands = cache.getCrossingBands(id);
      if (bands.length === 0) continue;
      const frames = crosswalkFrames(bands, cache.getCrosswalks(id).map((c) => c.length), 0, j.sidewalkCorners);
      for (const f of frames) {
        expect(f.waits[0].length, `节点 ${id}`).toBeGreaterThan(0);
        expect(f.waits[1].length, `节点 ${id}`).toBeGreaterThan(0);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
});

describe('人行道上的人', () => {
  // 快照时刻 50 s：一人在 (10, 0) 向北走（朝向 π/2），1.2 m/s，在这条边上已走 3 m；一人停着
  const src: WalkerSource = {
    time: 50,
    walkerCount: 2,
    walkerId: (k) => [4, 9][k]!,
    walkerX: () => 10,
    walkerY: () => 0,
    walkerZ: () => 2,
    walkerHeading: () => Math.PI / 2,
    walkerSpeed: (k) => [1.2, 0][k]!,
    walkerBack: () => 3,
    walkerLook: (k) => [77, 88][k]!,
  };

  it('显示时间早于快照时刻时沿走向往回推，不超过在这条边上已走的距离；接在横道上的人后面，抬高到人行道上', () => {
    const poses = new Float32Array(3 * PERSON_POSE_FLOATS);
    const looks = new Uint32Array(3);
    const ids = new Int32Array(3);
    const gaits = new Float32Array(3 * PERSON_GAIT_FLOATS);
    expect(placeWalkers(src, 49.5, 0.15, 1, poses, looks, ids, gaits)).toBe(3);
    expect(poses[4]).toBeCloseTo(10, 5);
    expect(poses[5]).toBeCloseTo(-0.6, 5);
    expect(poses[6]).toBeCloseTo(2.15, 5);
    expect(poses[7]).toBeCloseTo(Math.PI / 2, 6);
    expect(poses[9]).toBeCloseTo(0, 5);
    expect(Array.from(ids)).toEqual([0, 4, 9]);
    expect(Array.from(looks)).toEqual([0, 77, 88]);
    // 在走的人摆幅大于 0；速度为 0 的人站着不动
    expect(gaits[1 * PERSON_GAIT_FLOATS + 1]).toBeGreaterThan(0);
    expect(gaits[2 * PERSON_GAIT_FLOATS + 1]).toBe(0);
    // 快照时刻已在这条边上走了 2.4 m：相位 = 2π × 2.4 / 步长（外观编号 77 的偏移为 0）
    expect(gaits[1 * PERSON_GAIT_FLOATS]).toBeCloseTo((2.4 / STRIDE_LENGTH) * Math.PI * 2, 6);
    placeWalkers(src, 40, 0.15, 0, poses, looks, ids, gaits);
    expect(poses[1]).toBeCloseTo(-3, 5);
    // 显示时间晚于快照时刻时停在快照位置
    placeWalkers(src, 51, 0.15, 0, poses, looks, ids, gaits);
    expect(poses[1]).toBeCloseTo(0, 5);
  });
});

describe('步态', () => {
  it('在走的人摆幅大于 0；在等、还没起步的人摆幅为 0，腿并拢站着', () => {
    const walking = place([{ dir: 0, arrive: 0, start: 0, look: 12345 }], 6)[0]!;
    expect(walking.amplitude).toBeGreaterThan(0);
    expect(walking.amplitude).toBeLessThanOrEqual(0.42);
    expect(place([{ dir: 0, arrive: 0, start: Infinity, look: 12345 }], 6)[0]!.amplitude).toBe(0);
    // 快照里已起步、显示时间还没到起步时刻的人站在队列里
    expect(place([{ dir: 0, arrive: 0, start: 7, look: 12345 }], 6)[0]!.amplitude).toBe(0);
  });

  it('相位跟着走的路程走：走一个步长转一圈，走得快的人转得快', () => {
    const slow = place([{ dir: 0, arrive: 0, start: 0, look: 0, speed: 1 }], 5)[0]!;
    const fast = place([{ dir: 0, arrive: 0, start: 0, look: 0, speed: 2 }], 5)[0]!;
    // 5 s 里慢的走 5 m、快的走 10 m
    expect(fast.phase - slow.phase).toBeCloseTo((Math.PI * 2 * 5) / STRIDE_LENGTH, 6);
    expect(fast.amplitude).toBeGreaterThan(slow.amplitude);
  });

  it('刚起步的头 0.4 m 从站姿摆开，之后到全幅', () => {
    const at = (distance: number) => place([{ dir: 0, arrive: 0, start: 0, look: 0, speed: 1 }], distance)[0]!;
    expect(at(0).amplitude).toBe(0);
    expect(at(0.2).amplitude).toBeCloseTo(at(1).amplitude / 2, 6);
    expect(at(2).amplitude).toBeCloseTo(at(1).amplitude, 6);
  });
});

function inside(p: { x: number; y: number }, poly: readonly { x: number; y: number }[]): boolean {
  let hit = false;
  for (let i = 0, k = poly.length - 1; i < poly.length; k = i++) {
    const a = poly[i]!;
    const b = poly[k]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}
