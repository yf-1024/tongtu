import { describe, expect, it } from 'vitest';
import { bezierTangent } from './bezier';
import { buildSampledCurve } from './curve';
import type { Vec2 } from './types';
import { distance, signedAngle } from './vec';
import { type TangentCandidate, type TangentCandidatesInput, type TangentPathInput, pickTangentCandidate, tangentCandidates, tangentPath, vertexArc } from './tangentPath';

const v = (x: number, y: number): Vec2 => ({ x, y });
const EAST = v(1, 0);
const NORTH = v(0, 1);
const WEST = v(-1, 0);
const deg = (r: number) => (r * 180) / Math.PI;

function solve(over: Partial<TangentPathInput> & Pick<TangentPathInput, 'end' | 'endDirection'>) {
  return tangentPath({ start: v(0, 0), startDirection: EAST, minRadius: 60, floorRadius: 6, ...over });
}

type Ok = Extract<ReturnType<typeof tangentPath>, { ok: true }>;

/** 检查两端位置、方向，以及各段接缝处位置相同、方向连续；返回最小曲率半径。 */
function check(r: ReturnType<typeof tangentPath>, p0: Vec2, d0: Vec2, p1: Vec2, d1: Vec2, radiusTol = 1e-3): Ok {
  if (!r.ok) throw new Error(r.error);
  const ps = r.pieces;
  expect(distance(ps[0]!.p0, p0)).toBeLessThan(1e-9);
  expect(distance(ps[ps.length - 1]!.p3, p1)).toBe(0);
  expect(Math.abs(signedAngle(bezierTangent(ps[0]!, 0), d0))).toBeLessThan(1e-9);
  expect(Math.abs(signedAngle(bezierTangent(ps[ps.length - 1]!, 1), d1))).toBeLessThan(1e-6);
  for (let i = 1; i < ps.length; i++) {
    expect(distance(ps[i - 1]!.p3, ps[i]!.p0)).toBeLessThan(1e-6);
    expect(Math.abs(signedAngle(bezierTangent(ps[i - 1]!, 1), bezierTangent(ps[i]!, 0)))).toBeLessThan(1e-6);
  }
  // 贝塞尔近似圆弧的半径与名义半径差不超过 0.1%（有短段并入时放宽）
  const minR = Math.min(...ps.map((b) => 1 / Math.max(buildSampledCurve(b).maxCurvature, 1e-12)));
  if (Number.isFinite(r.radius)) expect(Math.abs(minR - r.radius) / r.radius).toBeLessThan(radiusTol);
  return r;
}

describe('tangentPath 两端相切连接', () => {
  it('终点在起点切线正前方、方向相同：直线', () => {
    const r = check(solve({ end: v(100, 0), endDirection: EAST }), v(0, 0), EAST, v(100, 0), EAST);
    expect(r.shape).toBe('line');
    expect(r.length).toBeCloseTo(100, 9);
  });

  it('两端切线交于前方：取最大半径的单圆弧，较短一侧没有直线', () => {
    // 切线交点 (100, 0)：起点一侧 100 m、终点一侧 300 m，转 90° → 半径 100 m，圆弧后接 200 m 直线
    const r = check(solve({ end: v(100, 300), endDirection: NORTH }), v(0, 0), EAST, v(100, 300), NORTH);
    expect(r.shape).toBe('arc');
    expect(r.radius).toBeCloseTo(100, 9);
    expect(r.elements.map((e) => e.kind)).toEqual(['arc', 'line']);
    expect(deg(r.turnAngle)).toBeCloseTo(90, 9);
    expect(r.belowMin).toBe(false);
  });

  it('平行横移：两段反向圆弧直接相接（S 形），半径与解析值一致', () => {
    // 横移 h = 5、前进 L = 100：tan(φ/2) = h/L，R = L / (2 sin φ)
    const r = check(solve({ end: v(100, 5), endDirection: EAST }), v(0, 0), EAST, v(100, 5), EAST);
    const phi = 2 * Math.atan(5 / 100);
    expect(r.shape).toBe('reverse');
    expect(r.radius).toBeCloseTo(100 / (2 * Math.sin(phi)), 6);
    expect(r.elements.map((e) => e.kind)).toEqual(['arc', 'arc']);
    expect(r.turnAngle).toBeCloseTo(2 * phi, 6);
  });

  it('掉头（方向相反、横移 100 m）：半径 50 m 的半圆', () => {
    const r = check(solve({ end: v(0, 100), endDirection: WEST, minRadius: 40 }), v(0, 0), EAST, v(0, 100), WEST);
    expect(r.shape).toBe('same');
    expect(r.radius).toBeCloseTo(50, 3);
    expect(deg(r.turnAngle)).toBeCloseTo(180, 6);
  });

  it('同向转弯但单圆弧放不下规范半径时，改用半径达标的形状', () => {
    // 交点 (30, 0)：单圆弧最大半径 30 m，低于 60 m；方向相差 60°，用两段圆弧加直线达到 60 m 以上
    const end = v(30 + 200 * Math.cos(Math.PI / 3), 200 * Math.sin(Math.PI / 3));
    const d1 = v(Math.cos(Math.PI / 3), Math.sin(Math.PI / 3));
    const r = check(solve({ end, endDirection: d1 }), v(0, 0), EAST, end, d1);
    expect(r.radius).toBeGreaterThanOrEqual(60);
    expect(r.belowMin).toBe(false);
  });

  it('怎么都达不到规范半径：取半径最大的一种并标明低于最小半径', () => {
    // 转 90°、两侧切线长都是 10 m：最大只能 10 m
    const r = check(solve({ end: v(10, 10), endDirection: NORTH }), v(0, 0), EAST, v(10, 10), NORTH);
    expect(r.belowMin).toBe(true);
    expect(r.radius).toBeCloseTo(10, 3);
  });

  it('给固定半径：所有圆弧都用这个半径，单圆弧前后带直线', () => {
    const r = check(solve({ end: v(100, 300), endDirection: NORTH, radius: 60 }), v(0, 0), EAST, v(100, 300), NORTH);
    expect(r.shape).toBe('arc');
    expect(r.radius).toBe(60);
    expect(r.elements.map((e) => e.kind)).toEqual(['line', 'arc', 'line']);
    for (const e of r.elements) if (e.kind === 'arc') expect(e.radius).toBe(60);
  });

  it('给固定半径：横移用两段 60 m 反向圆弧，中间带直线', () => {
    const r = check(solve({ end: v(200, 30), endDirection: EAST, radius: 60 }), v(0, 0), EAST, v(200, 30), EAST);
    expect(r.shape).toBe('reverse');
    expect(r.elements.map((e) => e.kind)).toEqual(['arc', 'line', 'arc']);
  });

  it('圆弧不绕圈：默认每段不超过 180°，放宽后可以修 270° 的环形', () => {
    // 起点向东，终点在右后下方、向北，半径 30 m：不绕圈接不上；允许绕圈时右转约 252° 的环形
    const end = v(60, -60);
    expect(solve({ end, endDirection: NORTH, radius: 30 }).ok).toBe(false);
    const r = check(solve({ end, endDirection: NORTH, radius: 30, maxArcAngle: 2 * Math.PI }), v(0, 0), EAST, end, NORTH);
    expect(deg(r.turnAngle)).toBeCloseTo(270, 6);
    expect(Math.max(...r.elements.map((e) => (e.kind === 'arc' ? e.angle : 0)))).toBeGreaterThan(Math.PI);
  });

  it('分段不短于 minPieceLength：短直线并进相邻圆弧，接缝仍相切', () => {
    // 半径 20 m 的单圆弧后接 3 m 直线：直线并进圆弧最后一段，那一段的最小半径比名义半径小约 10%
    const end = v(20, 23);
    const r = check(solve({ end, endDirection: NORTH, minRadius: 20, minPieceLength: 8 }), v(0, 0), EAST, end, NORTH, 0.12);
    for (const b of r.pieces) expect(buildSampledCurve(b).length).toBeGreaterThanOrEqual(8 - 1e-6);
  });

  it('两端太近、方向相背时说明原因', () => {
    const r = solve({ end: v(-2, 3), endDirection: WEST });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain('接不上');
      expect(r.error).toContain('至少要 6.0 m');
      expect(r.error).toContain('方向相差 180°');
    }
  });

  it('起点终点重合时求不出', () => {
    const r = solve({ end: v(0, 0), endDirection: NORTH });
    expect(r).toEqual({ ok: false, error: '起点和终点重合' });
  });

  it('各种方向组合都求得出且两端相切（正前方迎面除外）', () => {
    for (let a = 0; a < 360; a += 30) {
      for (const [x, y] of [
        [150, 40],
        [80, -120],
        [-60, 200],
        [300, 0],
      ] as const) {
        const d1 = v(Math.cos((a * Math.PI) / 180), Math.sin((a * Math.PI) / 180));
        const r = solve({ end: v(x, y), endDirection: d1, floorRadius: 1 });
        // 正前方迎面：要先越过终点再掉头，后一段圆弧超过 180°，不绕圈时求不出
        if (a === 180 && x === 300) expect(r.ok).toBe(false);
        else check(r, v(0, 0), EAST, v(x, y), d1);
      }
    }
  });
});

describe('tangentCandidates 候选列表', () => {
  const base = { start: v(0, 0), minRadius: 60, floorRadius: 6 };
  const list = (over: Partial<TangentCandidatesInput> & Pick<TangentCandidatesInput, 'end'>) => tangentCandidates({ ...base, ...over });

  /** 位置、方向、接缝连续；半径和转角与候选自带的字段一致。 */
  function verify(c: TangentCandidate, p0: Vec2, p1: Vec2) {
    const ps = c.pieces;
    expect(distance(ps[0]!.p0, p0)).toBeLessThan(1e-9);
    expect(distance(ps[ps.length - 1]!.p3, p1)).toBe(0);
    expect(Math.abs(signedAngle(bezierTangent(ps[0]!, 0), c.startDirection))).toBeLessThan(1e-6);
    expect(Math.abs(signedAngle(bezierTangent(ps[ps.length - 1]!, 1), c.endDirection))).toBeLessThan(1e-6);
    for (let i = 1; i < ps.length; i++) {
      expect(distance(ps[i - 1]!.p3, ps[i]!.p0)).toBeLessThan(1e-6);
      expect(Math.abs(signedAngle(bezierTangent(ps[i - 1]!, 1), bezierTangent(ps[i]!, 0)))).toBeLessThan(1e-6);
    }
  }

  it('两端都没有方向：一条直线', () => {
    const l = list({ end: v(30, 40) });
    expect(l).toHaveLength(1);
    expect(l[0]!.shape).toBe('line');
    expect(l[0]!.length).toBeCloseTo(50, 9);
    expect(l[0]!.belowMin).toBe(false);
  });

  it('只有起向：单圆弧过终点，半径和转角与解析值一致', () => {
    // 终点 (100, 100)：圆心 (0, 100)，半径 100，左转 90°
    const l = list({ startDirection: EAST, end: v(100, 100) });
    expect(l).toHaveLength(1);
    const c = l[0]!;
    verify(c, v(0, 0), v(100, 100));
    expect(c.shape).toBe('arc');
    expect(c.radius).toBeCloseTo(100, 9);
    expect(deg(c.turnAngle)).toBeCloseTo(90, 9);
    expect(c.endDirection.y).toBeCloseTo(1, 9);
  });

  it('只有起向：终点在身后时单圆弧超过 180°（环形），半径过小的不返回', () => {
    const l = list({ startDirection: EAST, end: v(-20, 50) });
    expect(l).toHaveLength(1);
    verify(l[0]!, v(0, 0), v(-20, 50));
    expect(l[0]!.shape).toBe('loop');
    expect(deg(l[0]!.turnAngle)).toBeGreaterThan(180);
    expect(list({ startDirection: EAST, end: v(1, 4) })).toEqual([]);
  });

  it('只有起向、半径低于规范：标 belowMin', () => {
    const c = list({ startDirection: EAST, end: v(20, 20) })[0]!;
    expect(c.radius).toBeCloseTo(20, 9);
    expect(c.belowMin).toBe(true);
  });

  it('只有起向、锁定半径：直线 + 圆弧，半径不变，终向由程序算', () => {
    const l = list({ startDirection: EAST, end: v(100, 50), radius: 50 });
    expect(l.length).toBeGreaterThan(0);
    for (const c of l) {
      verify(c, v(0, 0), v(100, 50));
      expect(c.radius).toBe(50);
    }
    expect(l.some((c) => c.elements.map((e) => e.kind).join() === 'arc,line')).toBe(true);
    // 左转 90° 到 (100, 50)：直线 100 m 后圆弧终向向北
    const first = l.find((c) => c.elements[0]!.kind === 'line')!;
    expect(deg(first.turnAngle)).toBeCloseTo(90, 6);
    expect(first.endDirection.y).toBeCloseTo(1, 9);
  });

  it('只有起向、锁定半径且终点超出直线 + 圆弧的范围：只有圆弧 + 直线', () => {
    const l = list({ startDirection: EAST, end: v(100, 200), radius: 20 });
    expect(l.length).toBeGreaterThan(0);
    for (const c of l) {
      verify(c, v(0, 0), v(100, 200));
      expect(c.elements.map((e) => e.kind)).toEqual(['arc', 'line']);
      expect(c.radius).toBe(20);
    }
  });

  it('只有终向：反过来求，起向由程序算', () => {
    // 终点 (100, 100) 向东，起点在其右下方：对称于只有起向的情形
    const l = list({ end: v(100, 100), endDirection: NORTH });
    expect(l.length).toBeGreaterThan(0);
    const c = l[0]!;
    verify(c, v(0, 0), v(100, 100));
    expect(c.endDirection.y).toBeCloseTo(1, 9);
    expect(c.radius).toBeCloseTo(100, 6);
    expect(c.startDirection.x).toBeCloseTo(1, 9);
  });

  it('两端有方向：列出单圆弧、同向、反向、绕圈，按转角升序，每个候选两端相切', () => {
    const end = v(100, 100);
    const l = list({ startDirection: EAST, end, endDirection: NORTH });
    verify(l[0]!, v(0, 0), end);
    expect(l[0]!.shape).toBe('arc');
    for (let i = 1; i < l.length; i++) expect(l[i]!.turnAngle).toBeGreaterThanOrEqual(l[i - 1]!.turnAngle - 1e-5);
    const shapes = new Set(l.map((c) => c.shape));
    // 左转 90°：多绕的候选总转角都超过 360°，是绕圈
    expect(shapes.has('circle')).toBe(true);
    for (const c of l) verify(c, v(0, 0), end);
  });

  it('平行横移：S 形与 tangentPath 的结果一致，列表里还有环形', () => {
    const l = list({ startDirection: EAST, end: v(100, 5), endDirection: EAST });
    const ref = check(solve({ end: v(100, 5), endDirection: EAST }), v(0, 0), EAST, v(100, 5), EAST);
    const s = l.find((c) => c.shape === 'reverse')!;
    expect(s.radius).toBeCloseTo(ref.radius, 9);
    expect(s.turnAngle).toBeCloseTo(ref.turnAngle, 9);
  });

  it('环形匝道：向右转约 270° 落在候选里，锁定半径时圆弧超过 180°', () => {
    const end = v(60, -60);
    const l = list({ startDirection: EAST, end, endDirection: NORTH, radius: 30 });
    const loop = l.find((c) => c.shape === 'loop')!;
    verify(loop, v(0, 0), end);
    expect(deg(loop.turnAngle)).toBeCloseTo(270, 6);
    expect(loop.radius).toBe(30);
  });

  it('环形按同一方向连续转角分类：两段同向圆弧合计约 270° 是环形，超过 360° 是绕圈（M5-P175）', () => {
    // 苜蓿叶的环形匝道：向东驶出，右转 270° 后向北
    const end = v(-70, -80);
    const l = list({ startDirection: EAST, end, endDirection: NORTH });
    const right270 = l.find((c) => c.elements.every((e) => e.kind !== 'arc' || e.turn === -1) && Math.abs(deg(c.turnAngle) - 270) < 1e-3);
    expect(right270).toBeDefined();
    expect(right270!.shape).toBe('loop');
    expect(right270!.elements.filter((e) => e.kind === 'arc').every((e) => e.kind === 'arc' && e.angle <= Math.PI + 1e-6)).toBe(true);
    expect(l.some((c) => c.shape === 'circle')).toBe(true);
  });

  it('pickTangentCandidate：达标的取转角最小，都低于规范取半径最大', () => {
    const l = list({ startDirection: EAST, end: v(100, 100), endDirection: NORTH });
    expect(pickTangentCandidate(l)).toBe(l[0]);
    const low = tangentCandidates({ ...base, minRadius: 500, startDirection: EAST, end: v(100, 100), endDirection: NORTH });
    const best = pickTangentCandidate(low)!;
    expect(best.belowMin).toBe(true);
    expect(best.radius).toBe(Math.max(...low.filter((c) => c.shape !== 'loop' && c.shape !== 'circle').map((c) => c.radius)));
    expect(pickTangentCandidate([])).toBeNull();
  });

  it('不锁定半径、起点终点方向都给：默认候选与 tangentPath 逐位一致', () => {
    for (const [x, y, d] of [
      [100, 300, NORTH],
      [100, 5, EAST],
      [80, -40, WEST],
      [150, 60, NORTH],
    ] as const) {
      const ref = tangentPath({ start: v(0, 0), startDirection: EAST, end: v(x, y), endDirection: d, minRadius: 60, floorRadius: 6 });
      if (!ref.ok) continue;
      const c = pickTangentCandidate(list({ startDirection: EAST, end: v(x, y), endDirection: d }))!;
      expect(c.radius).toBe(ref.radius);
      expect(c.turnAngle).toBe(ref.turnAngle);
    }
  });
});

describe('tangentCandidates 绕行候选（M5-P187）', () => {
  // 苜蓿叶东南象限的外侧匝道：从北行 (37, −340) 向北出发，到东行 (340, −37) 向东；环形匝道中心线是绕 (97, −97)、半径 70 的圆
  const SOUTH_EAST = { start: v(37, -340), startDirection: NORTH, end: v(340, -37), endDirection: EAST, minRadius: 150, floorRadius: 6, minPieceLength: 8 };
  const ring = Array.from({ length: 120 }, (_, i) => ({ center: v(97 + 70 * Math.cos((i * Math.PI) / 60), -97 + 70 * Math.sin((i * Math.PI) / 60)), radius: 11 }));
  /** 圆弧元素上取点（每段 50 个）。 */
  const samples = (c: TangentCandidate): Vec2[] =>
    c.pieces.flatMap((b) => Array.from({ length: 51 }, (_, k) => buildSampledCurve(b).points[Math.round((k / 50) * (buildSampledCurve(b).points.length - 1))]!));

  it('不给 avoid 时列表不变；给了时原有候选逐位不变，绕行排在最后，不当默认候选', () => {
    const plain = tangentCandidates(SOUTH_EAST);
    const withBypass = tangentCandidates({ ...SOUTH_EAST, avoid: ring });
    expect(plain.some((c) => c.shape === 'bypass')).toBe(false);
    expect(withBypass.slice(0, -1)).toEqual(plain);
    expect(withBypass[withBypass.length - 1]!.shape).toBe('bypass');
    expect(pickTangentCandidate(withBypass)).toEqual(pickTangentCandidate(plain));
  });

  it('绕过环形匝道：不进入障碍，三段圆弧都是给定半径，两端相切，比四分之一圆短', () => {
    const list = tangentCandidates({ ...SOUTH_EAST, avoid: ring });
    const c = list[list.length - 1]!;
    expect(c.shape).toBe('bypass');
    expect(c.radius).toBe(150);
    expect(c.belowMin).toBe(false);
    for (const e of c.elements) if (e.kind === 'arc') expect(e.radius).toBe(150);
    // 中间一段反向：线形绕着环形匝道转
    const turns = c.elements.filter((e) => e.kind === 'arc').map((e) => (e.kind === 'arc' ? e.turn : 0));
    expect(turns[0]).toBe(-1);
    expect(turns[turns.length - 1]).toBe(-1);
    for (const p of samples(c)) for (const a of ring) expect(distance(p, a.center)).toBeGreaterThan(a.radius - 0.05);
    expect(distance(c.pieces[c.pieces.length - 1]!.p3, SOUTH_EAST.end)).toBe(0);
    expect(Math.abs(signedAngle(bezierTangent(c.pieces[0]!, 0), NORTH))).toBeLessThan(1e-9);
    expect(Math.abs(signedAngle(bezierTangent(c.pieces[c.pieces.length - 1]!, 1), EAST))).toBeLessThan(1e-6);
    // 首尾圆弧走完离两端切线至少 10 m：匝道很快离开主线
    const arcs = c.elements.filter((e) => e.kind === 'arc');
    for (const e of [arcs[0]!, arcs[arcs.length - 1]!]) if (e.kind === 'arc') expect(150 * (1 - Math.cos(e.angle))).toBeGreaterThan(10 - 1e-6);
  });

  it('锁定半径时绕行用锁定的半径；放不下时没有绕行候选', () => {
    const locked = tangentCandidates({ ...SOUTH_EAST, radius: 120, avoid: ring });
    expect(locked[locked.length - 1]!.shape).toBe('bypass');
    expect(locked[locked.length - 1]!.radius).toBe(120);
    // 分合流点离环形匝道太近（240 m），半径 150 m 绕不过去
    const tight = tangentCandidates({ ...SOUTH_EAST, start: v(37, -240), end: v(240, -37), avoid: ring });
    expect(tight.some((c) => c.shape === 'bypass')).toBe(false);
  });

  it('只有一端有方向、或两端方向几乎相同时不求绕行', () => {
    expect(tangentCandidates({ ...SOUTH_EAST, endDirection: undefined, avoid: ring }).some((c) => c.shape === 'bypass')).toBe(false);
    expect(tangentCandidates({ ...SOUTH_EAST, end: v(37, 200), endDirection: NORTH, avoid: ring }).some((c) => c.shape === 'bypass')).toBe(false);
  });
});

describe('vertexArc 交点法圆弧（M5.7-P14a）', () => {
  const ends = (c: TangentCandidate) => {
    const ps = c.pieces;
    return { d0: bezierTangent(ps[0]!, 0), d1: bezierTangent(ps[ps.length - 1]!, 1), p0: ps[0]!.p0, p1: ps[ps.length - 1]!.p3 };
  };

  it('两条切线等长：整条是一段圆弧，半径 = T / tan(Δ/2)，两端沿切线方向', () => {
    const c = vertexArc({ start: v(0, 0), vertex: v(100, 0), end: v(100, 100), minRadius: 60 })!;
    expect(c.shape).toBe('arc');
    expect(c.radius).toBeCloseTo(100 / Math.tan(Math.PI / 4), 6);
    expect(c.elements.filter((e) => e.kind === 'line' && e.length > 1e-6)).toEqual([]);
    const e = ends(c);
    expect(Math.abs(deg(signedAngle(e.d0, EAST)))).toBeLessThan(1e-6);
    expect(Math.abs(deg(signedAngle(e.d1, NORTH)))).toBeLessThan(1e-6);
    expect(distance(e.p1, v(100, 100))).toBe(0);
  });

  it('切线不等长：较短一侧整条用作切线长，较长一侧多出直线', () => {
    const c = vertexArc({ start: v(0, 0), vertex: v(200, 0), end: v(200, 50), minRadius: 60 })!;
    expect(c.radius).toBeCloseTo(50, 6);
    expect(c.elements[0]).toMatchObject({ kind: 'line' });
    expect((c.elements[0] as { length: number }).length).toBeCloseTo(150, 6);
    expect(c.belowMin).toBe(true);
  });

  it('锁定半径：切线长由半径算出，够长时两侧都有直线；超过某一侧时求不出', () => {
    const c = vertexArc({ start: v(0, 0), vertex: v(100, 0), end: v(100, 100), minRadius: 60, radius: 40 })!;
    expect(c.radius).toBe(40);
    const e = ends(c);
    expect(Math.abs(deg(signedAngle(e.d0, EAST)))).toBeLessThan(1e-6);
    expect(Math.abs(deg(signedAngle(e.d1, NORTH)))).toBeLessThan(1e-6);
    expect(vertexArc({ start: v(0, 0), vertex: v(100, 0), end: v(100, 100), minRadius: 60, radius: 150 })).toBeNull();
  });

  it('三点共线、交点在中间：直线；交点与端点重合或方向折返：求不出', () => {
    expect(vertexArc({ start: v(0, 0), vertex: v(50, 0), end: v(100, 0), minRadius: 60 })!.shape).toBe('line');
    expect(vertexArc({ start: v(0, 0), vertex: v(0, 0), end: v(100, 0), minRadius: 60 })).toBeNull();
    expect(vertexArc({ start: v(0, 0), vertex: v(100, 0), end: v(50, 0), minRadius: 60 })).toBeNull();
  });
});
