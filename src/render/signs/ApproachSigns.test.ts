import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import type { JunctionGeometry } from '../../core/geometry/types';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { addRoad, buildScenario, v } from '../../core/testing/scenarios';
import { approachSignPlacements } from './ApproachSigns';
import { uturnSetting } from '../../core/geometry/constants';
import type { Vec3 } from '../../core/math/types';
import { approachPostBase } from './approachPost';

function junctionOf(name: 'tee' | 'cross') {
  const cache = new GeometryCache(buildScenario(name));
  const j = cache.nodeIds().map((id) => cache.getJunction(id)!).find((g) => g.kind === 'junction' && g.arms.length >= 3)!;
  return { cache, j };
}

/** 给每个进口都设上让行标志和禁行。 */
function withSignsAndBans(j: JunctionGeometry, noLeft: boolean, noUturn: boolean): JunctionGeometry {
  return {
    ...j,
    control: { kind: 'unsignalized', auto: false, signs: j.approachBans.map((b) => ({ approach: b.segmentId, sign: 'yield' as const })) },
    approachBans: j.approachBans.map((b) => ({ ...b, noLeft, noUturn })),
  };
}

/** 只看让行、禁行标志的测试不给人行横道，不挂"让行人"。 */
const NO_CROSSWALKS: ReadonlySet<number> = new Set();

const crosswalkArms = (cache: GeometryCache, j: JunctionGeometry) => new Set(cache.getCrosswalks(j.nodeId).map((c) => c.segmentId));

describe('让行人标志', () => {
  it('无信号路口：有人行横道的进口挂减速让行加"让行人"；已有停车让行时挂在它下面', () => {
    const { cache, j } = junctionOf('cross');
    const arms = crosswalkArms(cache, j);
    expect(arms.size).toBe(4);
    const g: JunctionGeometry = { ...j, control: { kind: 'unsignalized', auto: false, signs: [{ approach: j.arms[0]!.segmentId, sign: 'stop' }] } };
    const posts = approachSignPlacements(g, (id) => cache.getSegment(id), arms);
    for (const arm of g.arms) {
      const curb = approachPostBase(arm);
      const post = posts.find((p) => Math.hypot(p.base.x - curb.x, p.base.y - curb.y) < 1e-6)!;
      expect(post.faces).toEqual([arm === g.arms[0] ? 'stop' : 'yield', 'pedestrianAux']);
    }
  });

  it('信号路口：右转不受灯控的进口挂减速让行加"让行人"，右转受灯控的不挂', () => {
    const { cache, j } = junctionOf('cross');
    expect(j.control?.kind).toBe('signal');
    const arms = crosswalkArms(cache, j);
    const plan = j.control!.kind === 'signal' ? j.control!.plan : null;
    const first = j.arms[0]!.segmentId;
    const g: JunctionGeometry = { ...j, control: { kind: 'signal', auto: false, autoPlan: false, plan: { ...plan!, controlledRight: [first] } } };
    const posts = approachSignPlacements(g, (id) => cache.getSegment(id), arms);
    for (const arm of g.arms) {
      const curb = approachPostBase(arm);
      const post = posts.find((p) => Math.hypot(p.base.x - curb.x, p.base.y - curb.y) < 1e-6);
      if (arm.segmentId === first) expect(post).toBeUndefined();
      else expect(post!.faces).toEqual(['yield', 'pedestrianAux']);
    }
    // 只剩非机动车道右转时不挂
    const motorRight = (c: (typeof g.connections)[number]) =>
      c.turn === 'right' && cache.getSegment(c.from.segment)!.lanes.find((l) => l.laneIndex === c.from.laneIndex)!.use !== 'bike';
    const bikeOnly: JunctionGeometry = { ...g, connections: g.connections.filter((c) => !motorRight(c)) };
    expect(g.connections.length).toBeGreaterThan(bikeOnly.connections.length);
    expect(bikeOnly.connections.some((c) => c.turn === 'right' && c.from.segment !== first)).toBe(true);
    expect(approachSignPlacements(bikeOnly, (id) => cache.getSegment(id), arms).some((p) => p.faces.includes('pedestrianAux'))).toBe(false);
  });

  it('挂"让行人"的进口：禁止左转立在它上游另一根立柱上', () => {
    const { cache, j } = junctionOf('cross');
    const g: JunctionGeometry = { ...withSignsAndBans(j, true, false), control: { kind: 'unsignalized', auto: false, signs: [] } };
    const posts = approachSignPlacements(g, (id) => cache.getSegment(id), crosswalkArms(cache, j));
    for (const arm of g.arms) {
      const curb = approachPostBase(arm);
      const at = (p: (typeof posts)[number]) => (p.base.x - curb.x) * arm.direction.x + (p.base.y - curb.y) * arm.direction.y;
      const near = posts.filter((p) => Math.hypot(p.base.x - curb.x, p.base.y - curb.y) < 5);
      expect(near.find((p) => at(p) < 1e-6)!.faces).toEqual(['yield', 'pedestrianAux']);
      expect(at(near.find((p) => p.faces.includes('noLeft'))!)).toBeGreaterThan(3);
    }
  });
});

describe('进口道标志的立柱', () => {
  it('让行标志单独一根立柱，禁止左转在上游另立一根；有禁止左转时不挂禁止掉头', () => {
    const { cache, j } = junctionOf('cross');
    const g = withSignsAndBans(j, true, true);
    const posts = approachSignPlacements(g, (id) => cache.getSegment(id), NO_CROSSWALKS);
    expect(posts.every((p) => p.faces.length <= 2)).toBe(true);
    expect(posts.some((p) => p.faces.includes('noUturn'))).toBe(false);
    for (const b of g.approachBans) {
      const arm = g.arms.find((a) => a.segmentId === b.segmentId)!;
      const curb = approachPostBase(arm);
      const yieldPost = posts.find((p) => p.faces.includes('yield') && Math.hypot(p.base.x - curb.x, p.base.y - curb.y) < 1e-6)!;
      expect(yieldPost.faces).toEqual(['yield']);
      const banPost = posts.find((p) => p.faces.includes('noLeft') && Math.hypot(p.base.x - curb.x, p.base.y - curb.y) < 5)!;
      expect(banPost.faces).toEqual(['noLeft']);
      // 上游：沿离开节点方向
      const along = (banPost.base.x - curb.x) * arm.direction.x + (banPost.base.y - curb.y) * arm.direction.y;
      expect(along).toBeGreaterThan(3);
    }
  });

  it('只禁止掉头：有中央分隔带的进口立在分隔带末端，没有的立在路边', () => {
    // T 形：东西向是带中央分隔带的主干路（arterial-4board-6），北边是支路
    const net = new RoadNetwork();
    addRoad(net, v(-150, 0), v(150, 0), { cs: 'arterial-4board-6' });
    addRoad(net, v(0, 0), v(0, 120), { cs: 'local-2' });
    const cache = new GeometryCache(net);
    const j = cache.nodeIds().map((id) => cache.getJunction(id)!).find((g) => g.kind === 'junction' && g.arms.length >= 3)!;
    // 去掉支路进口的默认停车让行，只看禁止掉头的立柱
    const g = {
      ...j,
      control: { kind: 'unsignalized' as const, auto: false, signs: [] },
      approachBans: j.approachBans.map((b) => ({ ...b, noLeft: false, noUturn: true })),
    };
    const posts = approachSignPlacements(g, (id) => cache.getSegment(id), NO_CROSSWALKS);
    expect(posts.length).toBe(g.approachBans.length);
    for (const b of g.approachBans) {
      const arm = g.arms.find((a) => a.segmentId === b.segmentId)!;
      const gap = (p: (typeof posts)[number]) => Math.hypot(p.base.x - arm.portCenter.x, p.base.y - arm.portCenter.y);
      const post = posts.reduce((a, b) => (gap(b) < gap(a) ? b : a));
      expect(post.faces).toEqual(['noUturn']);
      // 离端口中心的横向距离：分隔带在中心线上，路边在车行道外
      const lateral = Math.abs((post.base.x - arm.portCenter.x) * -arm.direction.y + (post.base.y - arm.portCenter.y) * arm.direction.x);
      const mainRoad = Math.abs(arm.direction.y) < 0.5;
      if (mainRoad) {
        expect(lateral).toBeLessThan(1);
        expect(post.base.z).toBeGreaterThan(0);
      } else {
        expect(lateral).toBeGreaterThan(3);
      }
    }
  });

  it('暗埋段顶上的进口：没有台面可立，禁止掉头退回路边（#329）', () => {
    const cache = new GeometryCache(buildScenario('mainSideUnderpass'));
    const j = cache.nodeIds().map((id) => cache.getJunction(id)!).find((g) =>
      g.kind === 'junction' &&
      g.approachBans.some((b) => {
        const seg = cache.getSegment(b.segmentId);
        return seg !== undefined && (seg.coveredStrips ?? []).some((c) => c.from === 0 || c.to >= seg.stations.length - 1);
      }),
    )!;
    const g = {
      ...j,
      control: { kind: 'unsignalized' as const, auto: false, signs: [] },
      approachBans: j.approachBans.map((b) => ({ ...b, noLeft: false, noUturn: true })),
    };
    const posts = approachSignPlacements(g, (id) => cache.getSegment(id), NO_CROSSWALKS);
    let checked = 0;
    for (const b of g.approachBans) {
      const seg = cache.getSegment(b.segmentId)!;
      if (!(seg.coveredStrips ?? []).some((c) => c.from === 0 || c.to === seg.stations.length)) continue;
      const arm = g.arms.find((a) => a.segmentId === b.segmentId)!;
      const gap = (p: (typeof posts)[number]): number => Math.hypot(p.base.x - arm.portCenter.x, p.base.y - arm.portCenter.y);
      const post = posts.reduce((a, c) => (gap(c) < gap(a) ? c : a));
      expect(post.faces).toEqual(['noUturn']);
      // 离端口中心的横向距离：分隔带在中心线上，路边在车行道外
      const lateral = Math.abs((post.base.x - arm.portCenter.x) * -arm.direction.y + (post.base.y - arm.portCenter.y) * arm.direction.x);
      expect(lateral).toBeGreaterThan(3);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('不能掉头的主干路：禁止掉头立在中央分隔带半圆端面的底边，不在半圆上', () => {
    const saved = uturnSetting.defaultEnabled;
    uturnSetting.defaultEnabled = false;
    try {
      const net = new RoadNetwork();
      addRoad(net, v(-150, 0), v(150, 0), { cs: 'arterial-4board-6' });
      addRoad(net, v(0, 0), v(0, 120), { cs: 'local-2' });
      const cache = new GeometryCache(net);
      const j = cache.nodeIds().map((id) => cache.getJunction(id)!).find((g) => g.kind === 'junction' && g.arms.length >= 3)!;
      const g = {
        ...j,
        control: { kind: 'unsignalized' as const, auto: false, signs: [] },
        approachBans: j.approachBans.map((b) => ({ ...b, noLeft: false, noUturn: true })),
      };
      const posts = approachSignPlacements(g, (id) => cache.getSegment(id), NO_CROSSWALKS);
      let checked = 0;
      for (const arm of g.arms) {
        if (Math.abs(arm.direction.y) > 0.5) continue;
        const along = (p: Vec3) => (p.x - arm.portCenter.x) * arm.direction.x + (p.y - arm.portCenter.y) * arm.direction.y;
        const lateral = (p: Vec3) => Math.abs((p.x - arm.portCenter.x) * -arm.direction.y + (p.y - arm.portCenter.y) * arm.direction.x);
        const post = posts.find((p) => p.faces.includes('noUturn') && lateral(p.base) < 1 && along(p.base) > 0 && along(p.base) < 10)!;
        // 中央绿化带 4 m 宽：半圆半径 2 m；底边取到外侧最近的路段采样点
        expect(along(post.base)).toBeGreaterThanOrEqual(2 - 1e-6);
        expect(along(post.base)).toBeLessThan(5);
        checked++;
      }
      expect(checked).toBe(2);
    } finally {
      uturnSetting.defaultEnabled = saved;
    }
  });
});
