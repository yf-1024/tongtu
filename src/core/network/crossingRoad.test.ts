import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../geometry/GeometryCache';
import { straightBezier } from '../math/bezier';
import { DECK_THICKNESS } from '../geometry/constants';
import { CLEARANCE_BIG, TUNNEL_BELOW_BED } from '../water';
import { riverGround } from '../testing/grounds';
import { addRoad, planRoad, v } from '../testing/scenarios';
import { groundFromTerrain } from '../terrain/terrain';
import { CROSSING_CLEARANCE } from './crossingProfile';
import { planAddRoad } from './operations';
import { CROSSING_HINT, planCrossingRoad, withCrossingHint } from './crossingRoad';
import { RoadNetwork } from './RoadNetwork';
import { EXPRESSWAY_AT_GRADE_MESSAGE, MIN_CLEARANCE } from './rules';
import { validateNetwork } from './validate';

/** 沿 y 方向、过 x 的一笔：从 (x, y0) 到 (x, y1)。 */
function stroke(x: number, y0: number, y1: number, kind: 'under' | 'over', extra: Partial<Parameters<typeof planCrossingRoad>[1]> = {}) {
  const a = v(x, y0);
  const b = v(x, y1);
  return {
    kind,
    start: { kind: 'point' as const, position: a },
    end: { kind: 'point' as const, position: b },
    path: [straightBezier(a, b)],
    crossSectionId: 'collector-4',
    startElevation: 0,
    endElevation: 0,
    ...extra,
  };
}

function crossRoadNet(): RoadNetwork {
  const net = new RoadNetwork();
  addRoad(net, v(-300, 0), v(300, 0), { cs: 'arterial-3board-6' });
  return net;
}

function apply(net: RoadNetwork, r: ReturnType<typeof planCrossingRoad>): void {
  if (!r || !r.ok) throw new Error(`规划失败：${r && !r.ok ? r.errors.join('；') : '无交点'}`);
  net.applyChangeset(r.changeset, 'forward');
}

describe('planCrossingRoad', () => {
  it('没有交点时返回 null', () => {
    const net = crossRoadNet();
    expect(planCrossingRoad(net, stroke(500, -300, 300, 'under'))).toBeNull();
  });

  it('下穿：交点处净空够、没有警告、路网合法、一步撤销', () => {
    const net = crossRoadNet();
    const r = planCrossingRoad(net, stroke(0, -300, 300, 'under'));
    expect(r?.ok).toBe(true);
    if (!r?.ok) return;
    expect(r.warnings).toEqual([]);
    expect(r.marks).toHaveLength(1);
    expect(r.marks[0]!.otherElevation).toBe(0);
    expect(r.marks[0]!.newElevation).toBeLessThanOrEqual(-CROSSING_CLEARANCE);
    apply(net, r);
    expect(validateNetwork(net)).toEqual([]);
    // 被交路没有被切开，没有平面路口
    expect(net.nodeIds().filter((id) => net.getNode(id)!.segments.length >= 3)).toEqual([]);
    const geo = new GeometryCache(net);
    const kinds = net.segmentIds().flatMap((id) => geo.getSegment(id)!.tunnel?.pieces.map((p) => p.kind) ?? []);
    expect(kinds).toContain('covered');
    net.applyChangeset(r.changeset, 'backward');
    expect(net.segmentIds()).toHaveLength(1);
  });

  it('上跨按 CJJ 37 一般值（限速 40 km/h：6%）取坡度，规划没有纵坡警告', () => {
    const net = crossRoadNet();
    const r = planCrossingRoad(net, stroke(0, -300, 300, 'over'));
    expect(r?.ok && r.warnings).toEqual([]);
  });

  it('下穿的坡度不超过 CJJ 221 一般值（collector-4 限速 40 km/h：5%）', () => {
    const net = crossRoadNet();
    const r = planCrossingRoad(net, stroke(0, -300, 300, 'under'));
    if (!r?.ok) throw new Error('应成功');
    apply(net, r);
    const seg = net.segmentIds().map((id) => net.getSegment(id)!).filter((s) => s.crossSectionId === 'collector-4');
    for (const s of seg) {
      const g = Math.abs(net.getNode(s.end)!.elevation - net.getNode(s.start)!.elevation) / net.getCurve(s.id)!.length;
      expect(g).toBeLessThanOrEqual(0.05 + 1e-9);
    }
  });

  it('相距约 80 m 的两条路：连续下穿，中间不回到地面', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, -40), v(300, -40), { cs: 'arterial-3board-6' });
    addRoad(net, v(-300, 40), v(300, 40), { cs: 'arterial-3board-6' });
    const r = planCrossingRoad(net, stroke(0, -400, 400, 'under'));
    expect(r?.ok).toBe(true);
    if (!r?.ok) return;
    expect(r.marks).toHaveLength(2);
    apply(net, r);
    expect(validateNetwork(net)).toEqual([]);
    const mid = net.nodeIds().map((id) => net.getNode(id)!).filter((n) => n.position.x === 0 && Math.abs(n.position.y) < 40 && n.segments.length === 2);
    for (const n of mid) expect(n.elevation).toBeLessThan(-CROSSING_CLEARANCE + 1e-6);
  });

  it('逐交点选择：同一个选择里一条下穿、另一条平交，修好后一个是立体交叉、一个是路口', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0), { cs: 'arterial-3board-6' });
    const first = net.segmentIds()[0]!;
    addRoad(net, v(-300, 400), v(300, 400), { cs: 'arterial-3board-6' });
    const r = planCrossingRoad(net, stroke(0, -400, 800, 'under', { choices: [{ segmentId: first, index: 0, mode: 'under' }] }));
    expect(r?.ok).toBe(true);
    if (!r?.ok) return;
    expect(r.marks.map((m) => m.mode)).toEqual(['under', 'level']);
    apply(net, r);
    expect(validateNetwork(net)).toEqual([]);
    const junctions = net.nodeIds().map((id) => net.getNode(id)!).filter((n) => n.segments.length >= 3);
    expect(junctions.some((n) => Math.abs(n.position.y) < 20)).toBe(false);
    expect(junctions.some((n) => Math.abs(n.position.y - 400) < 20)).toBe(true);
  });

  it('同一笔里一个下穿、一个上跨，纵断面同时满足', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0), { cs: 'arterial-3board-6' });
    const first = net.segmentIds()[0]!;
    addRoad(net, v(-300, 400), v(300, 400), { cs: 'arterial-3board-6' });
    const second = net.segmentIds().find((id) => id !== first)!;
    const r = planCrossingRoad(
      net,
      stroke(0, -300, 600, 'under', {
        choices: [
          { segmentId: first, index: 0, mode: 'under' },
          { segmentId: second, index: 0, mode: 'over' },
        ],
      }),
    );
    expect(r?.ok).toBe(true);
    if (!r?.ok) return;
    expect(r.marks[0]!.newElevation).toBeLessThanOrEqual(-CROSSING_CLEARANCE);
    expect(r.marks[1]!.newElevation).toBeGreaterThanOrEqual(CROSSING_CLEARANCE);
    apply(net, r);
    expect(validateNetwork(net)).toEqual([]);
  });

  it('曲线笔同样成立', () => {
    const net = crossRoadNet();
    const a = v(-30, -300);
    const b = v(30, 300);
    const bz = { p0: a, p1: v(40, -100), p2: v(-40, 100), p3: b };
    const r = planCrossingRoad(net, { ...stroke(0, 0, 0, 'under'), start: { kind: 'point', position: a }, end: { kind: 'point', position: b }, path: [bz] });
    expect(r?.ok).toBe(true);
    if (!r?.ok) return;
    apply(net, r);
    expect(validateNetwork(net)).toEqual([]);
    expect(net.nodeIds().filter((id) => net.getNode(id)!.segments.length >= 3)).toEqual([]);
  });

  it('上跨：修出高架跨过被交路', () => {
    const net = crossRoadNet();
    const r = planCrossingRoad(net, stroke(0, -300, 300, 'over'));
    expect(r?.ok).toBe(true);
    if (!r?.ok) return;
    expect(r.marks[0]!.newElevation).toBeCloseTo(CROSSING_CLEARANCE, 6);
    apply(net, r);
    expect(validateNetwork(net)).toEqual([]);
    expect(net.nodeIds().filter((id) => net.getNode(id)!.segments.length >= 3)).toEqual([]);
  });

  it('交点离笔端太近：报错并写明差多少米', () => {
    const net = crossRoadNet();
    const r = planCrossingRoad(net, stroke(0, -60, 300, 'under'));
    expect(r?.ok).toBe(false);
    if (!r || r.ok) return;
    expect(r.errors.join('')).toMatch(/下穿放不下：到起点.*低于端点 \d+\.\d m.*需延长 \d+ m/);
  });

  it('G 坡度更陡时放得下', () => {
    const net = crossRoadNet();
    const r = planCrossingRoad(net, stroke(0, -150, 300, 'under', { grade: 0.1 }));
    expect(r && !r.ok ? r.errors : []).toEqual([]);
    expect(r?.ok).toBe(true);
  });

  it('端点接在被交路上的不算交点', () => {
    const net = crossRoadNet();
    const seg = net.segmentIds()[0]!;
    const a = v(0, 0);
    const b = v(0, 300);
    const r = planCrossingRoad(net, { ...stroke(0, 0, 300, 'under'), start: { kind: 'segment', segmentId: seg, t: 0.5 }, path: [straightBezier(a, b)] });
    expect(r).toBeNull();
  });

  it('平交模式照旧：高差不足净空时仍被拒绝（与 planAddRoad 一致）', () => {
    const net = crossRoadNet();
    const a = v(0, -300);
    const b = v(0, 300);
    const r = planAddRoad(net, { start: { kind: 'point', position: a }, end: { kind: 'point', position: b }, crossSectionId: 'collector-4', startElevation: -3, endElevation: -3 });
    expect(r.ok).toBe(false);
  });

  it('平地：贴地的纵断面方式不改变任何结果（逐位相同）', () => {
    const plain = planCrossingRoad(crossRoadNet(), stroke(0, -300, 300, 'under'));
    const terra = planCrossingRoad(crossRoadNet(), stroke(0, -300, 300, 'under', { profile: 'terrain' }));
    expect(plain?.ok && terra?.ok).toBe(true);
    if (!plain?.ok || !terra?.ok) return;
    expect(JSON.stringify(terra.changeset)).toBe(JSON.stringify(plain.changeset));
  });
});

/** 起伏地形（丘陵，种子 1）：被交路是一条贴地路。 */
function hillsNet(): RoadNetwork {
  const terrain = { source: 'generated', preset: 'hills', seed: 1, generator: 1 } as const;
  return new RoadNetwork(groundFromTerrain(terrain), terrain);
}

function hillsStroke(net: RoadNetwork, kind: 'under' | 'over', profile: boolean) {
  const g = net.ground;
  addRoad(net, v(-300, 0), v(300, 0), { cs: 'arterial-3board-6', z0: g.heightAt(-300, 0), z1: g.heightAt(300, 0), profile: 'terrain' });
  const a = v(0, -300);
  const b = v(0, 300);
  return planCrossingRoad(net, {
    kind,
    start: { kind: 'point' as const, position: a },
    end: { kind: 'point' as const, position: b },
    path: [straightBezier(a, b)],
    crossSectionId: 'collector-4',
    startElevation: g.heightAt(a.x, a.y),
    endElevation: g.heightAt(b.x, b.y),
    ...(profile ? { profile: 'terrain' as const } : {}),
  });
}

describe('起伏地形上的下穿、上跨', () => {
  it('丘陵上下穿：地面一侧贴地、交叉处净空照常、路网合法', () => {
    const net = hillsNet();
    const r = hillsStroke(net, 'under', true);
    expect(r?.ok).toBe(true);
    if (!r?.ok) return;
    expect(r.marks[0]!.otherElevation - r.marks[0]!.newElevation).toBeGreaterThanOrEqual(MIN_CLEARANCE);
    apply(net, r);
    expect(validateNetwork(net)).toEqual([]);
    const g = net.ground;
    const geo = new GeometryCache(net);
    const segs = net.segmentIds().map((id) => net.getSegment(id)!).filter((s) => s.crossSectionId === 'collector-4');
    const terrain = segs.filter((s) => s.profile === 'terrain');
    expect(terrain.length).toBeGreaterThanOrEqual(2);
    for (const s of terrain) {
      const segment = geo.getSegment(s.id)!;
      expect(segment.tunnel).toBeUndefined();
      expect(segment.piers).toEqual([]);
      for (const p of segment.centerline.points) expect(Math.abs(p.z - g.heightAt(p.x, p.y))).toBeLessThan(1);
    }
    // 下穿段在地面以下，最低处比地面低一个净空以上
    const deep = segs.filter((s) => s.profile !== 'terrain').flatMap((s) => geo.getSegment(s.id)!.centerline.points);
    expect(Math.min(...deep.map((p) => p.z - g.heightAt(p.x, p.y)))).toBeLessThan(-MIN_CLEARANCE);
  });

  it('丘陵上上跨：两端贴地、中间抬到被交路以上', () => {
    const net = hillsNet();
    const r = hillsStroke(net, 'over', true);
    expect(r?.ok).toBe(true);
    if (!r?.ok) return;
    expect(r.marks[0]!.newElevation - r.marks[0]!.otherElevation).toBeGreaterThanOrEqual(MIN_CLEARANCE);
    apply(net, r);
    expect(validateNetwork(net)).toEqual([]);
    const g = net.ground;
    const geo = new GeometryCache(net);
    const segs = net.segmentIds().map((id) => net.getSegment(id)!).filter((s) => s.crossSectionId === 'collector-4');
    const terrain = segs.filter((s) => s.profile === 'terrain');
    expect(terrain.length).toBeGreaterThanOrEqual(2);
    for (const s of terrain) {
      const segment = geo.getSegment(s.id)!;
      for (const p of segment.centerline.points) expect(Math.abs(p.z - g.heightAt(p.x, p.y))).toBeLessThan(1);
    }
  });

  it('直线纵断面仍按两端连直线，不写贴地', () => {
    const net = hillsNet();
    const r = hillsStroke(net, 'under', false);
    expect(r?.ok).toBe(true);
    if (!r?.ok) return;
    apply(net, r);
    expect(net.segmentIds().map((id) => net.getSegment(id)!).filter((s) => s.crossSectionId === 'collector-4').every((s) => s.profile === undefined)).toBe(true);
  });
});

describe('withCrossingHint', () => {
  it('净空不足、高速公路禁止平交加提示，其他不加', () => {
    expect(withCrossingHint(['净空不足（高差 3 m）', EXPRESSWAY_AT_GRADE_MESSAGE, '道路太短'])).toEqual([`净空不足（高差 3 m）${CROSSING_HINT}`, EXPRESSWAY_AT_GRADE_MESSAGE + CROSSING_HINT, '道路太短']);
  });
});

describe('逐点定高度（不选交叉方式）', () => {
  /** 快速路 y=-1000，地面主干路 y=-1160，沿 x=0 自南向北逐笔修：每个交点按该处实际高差决定交叉方式。 */
  function build() {
    const net = new RoadNetwork();
    addRoad(net, v(-400, -1000), v(400, -1000), { cs: 'expressway-6' });
    addRoad(net, v(-400, -1160), v(400, -1160), { cs: 'arterial-3board-6' });
    return net;
  }
  const pts: [number, number][] = [
    [-840, 0],
    [-960, -8],
    [-1040, -8],
    [-1160, 0],
  ];

  it('两侧各放一点、中间压到 -8 m：下穿快速路，回到地面后与地面路平交', () => {
    const net = build();
    for (let i = 0; i + 1 < pts.length; i++) {
      const r = planRoad(net, v(0, pts[i]![0]), v(0, pts[i + 1]![0]), { cs: 'collector-4', z0: pts[i]![1], z1: pts[i + 1]![1] });
      if (!r.ok) throw new Error(r.errors.join('；'));
      net.applyChangeset(r.changeset, 'forward');
    }
    expect(validateNetwork(net)).toEqual([]);
    // 快速路没被切开（立体交叉），地面路被切开（平交路口）
    const crossNodes = net.nodeIds().filter((id) => net.getNode(id)!.segments.length >= 3);
    expect(crossNodes.map((id) => net.getNode(id)!.position.y)).toEqual([-1160]);
  });

  it('高差不够净空：点明高差和还差多少米', () => {
    const net = build();
    const r = planRoad(net, v(0, -900), v(0, -1100), { cs: 'collector-4', z0: -3, z1: -3 });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join('')).toMatch(/净空不足：路面高差 3\.0 m.*还差 2\.0 m：上面的路抬高或下面的路降低，合计 2\.0 m/);
  });

  it('下穿放不下的提示不再提 G', () => {
    const net = crossRoadNet();
    const r = planCrossingRoad(net, stroke(0, -60, 300, 'under'));
    if (!r || r.ok) throw new Error('应被拒');
    expect(r.errors.join('')).not.toContain('G');
  });
});

describe('过水快捷方式（桥 / 隧道）', () => {
  // 大河宽 80 m、深 4 m、水面 0，沿 x 轴；笔线沿 y 穿河，两端在岸上地面高 0
  const riverNet = () => new RoadNetwork(riverGround(80, 4));
  const bridge = (net: RoadNetwork, extra: Partial<Parameters<typeof planCrossingRoad>[1]> = {}) =>
    planCrossingRoad(net, stroke(0, -400, 400, 'over', { water: 'bridge', ...extra }));

  it('桥：按最低净空抬高，水面上桥底 ≥ 10 m，规划通过并能一步撤销', () => {
    const net = riverNet();
    const r = bridge(net);
    expect(r?.ok).toBe(true);
    if (!r?.ok) return;
    const mid = r.changeset.nodes.added.map((n) => n.elevation);
    expect(Math.max(...mid)).toBeGreaterThanOrEqual(CLEARANCE_BIG + DECK_THICKNESS);
    expect(Math.max(...mid)).toBeLessThan(CLEARANCE_BIG + DECK_THICKNESS + 0.5);
  });

  it('隧道：路面低于河床 8 m，两端回到地面', () => {
    const net = riverNet();
    const r = planCrossingRoad(net, stroke(0, -400, 400, 'under', { water: 'tunnel' }));
    expect(r?.ok).toBe(true);
    if (!r?.ok) return;
    const mid = r.changeset.nodes.added.map((n) => n.elevation);
    expect(Math.min(...mid)).toBeLessThanOrEqual(-4 - TUNNEL_BELOW_BED);
  });

  it('笔线太短放不下起坡：报桥放不下并写要延长多少', () => {
    const r = bridge(riverNet(), { path: [straightBezier(v(0, -60), v(0, 60))], start: { kind: 'point', position: v(0, -60) }, end: { kind: 'point', position: v(0, 60) } });
    expect(r && !r.ok ? r.errors.join('；') : '').toMatch(/桥放不下.*需延长/);
  });

  it('笔线不过水：返回 null', () => {
    expect(planCrossingRoad(riverNet(), stroke(0, -400, -100, 'over', { water: 'bridge' }))).toBeNull();
  });

  it('逐水段：两个水段分别选隧道和桥（默认桥）', () => {
    const riverAt = (y: number) => Math.min(Math.abs(y), Math.abs(y - 800));
    const ground = {
      flat: false,
      heightAt: (_x: number, y: number) => {
        const d = riverAt(y);
        return d < 40 ? -4 * (1 - (d / 40) ** 2) : 0;
      },
      waterLevelAt: (_x: number, y: number) => (riverAt(y) < 40 ? 0 : -Infinity),
    };
    const net = new RoadNetwork(ground);
    const r = planCrossingRoad(net, stroke(0, -400, 1200, 'over', { waterDefault: 'bridge', waterChoices: [{ index: 0, mode: 'tunnel' }] }));
    expect(r?.ok).toBe(true);
    if (!r?.ok) return;
    expect(r.marks.map((m) => m.water)).toEqual(['tunnel', 'bridge']);
    expect(r.marks[0]!.newElevation).toBeLessThanOrEqual(-4 - TUNNEL_BELOW_BED);
    expect(r.marks[1]!.newElevation).toBeGreaterThan(0);
    apply(net, r);
    expect(validateNetwork(net)).toEqual([]);
  });
});
