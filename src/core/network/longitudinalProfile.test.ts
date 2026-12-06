import { describe, expect, it } from 'vitest';
import { straightBezier } from '../math/bezier';
import { addRoad, v } from '../testing/scenarios';
import { CROSSING_CLEARANCE } from './crossingProfile';
import { planCrossingRoad } from './crossingRoad';
import { buildProfile, chainFromSegments, profileOffGround } from './longitudinalProfile';
import { RoadNetwork } from './RoadNetwork';
import { findRoadChain } from './roadChain';

function stroke(kind: 'under' | 'over') {
  const a = v(0, -300);
  const b = v(0, 300);
  return {
    kind,
    start: { kind: 'point' as const, position: a },
    end: { kind: 'point' as const, position: b },
    path: [straightBezier(a, b)],
    crossSectionId: 'collector-4',
    startElevation: 0,
    endElevation: 0,
  };
}

/** 一条东西向主干路，上面按交叉方式修一笔南北向的路，返回路网和新路的纵断面。 */
function crossed(kind: 'under' | 'over', roadsAt: readonly number[] = [0]) {
  const net = new RoadNetwork();
  for (const y of roadsAt) addRoad(net, v(-300, y), v(300, y), { cs: 'arterial-3board-6' });
  const r = planCrossingRoad(net, stroke(kind));
  if (!r || !r.ok) throw new Error('规划失败');
  net.applyChangeset(r.changeset, 'forward');
  const chain = chainFromSegments(net, r.newSegmentIds)!;
  return { net, chain, data: buildProfile(net, chain, (box) => net.querySegments(box)) };
}

describe('buildProfile', () => {
  it('下穿：有暗埋段、两个洞口、交点净空不小于净空要求，路面线两端回到地面', () => {
    const { data } = crossed('under');
    expect(data.layers.map((l) => l.layer)).toContain('covered');
    expect(data.portals).toHaveLength(2);
    expect(data.crossings).toHaveLength(1);
    const c = data.crossings[0]!;
    expect(c.over).toBe(false);
    expect(c.clearance).toBeGreaterThanOrEqual(CROSSING_CLEARANCE - 0.05);
    expect(c.insufficient).toBe(false);
    expect(data.samples[0]!.road).toBeCloseTo(0, 6);
    expect(data.samples[data.samples.length - 1]!.road).toBeCloseTo(0, 6);
    expect(profileOffGround(data)).toBe(true);
  });

  it('下穿：坡度按地下道路对照，不超过一般值', () => {
    // 下穿一条路的暗埋段不到 100 m（V 形坡底，#262），纵坡按地面道路对照（CJJ 221 第 5.2.2 条第 3 款）；
    // 相距 80 m 的两条路并成一段平底，暗埋段超过 100 m，才按地下道路对照
    const { data } = crossed('under', [-40, 40]);
    expect(data.segments.some((s) => s.tunnelRule)).toBe(true);
    expect(data.segments.every((s) => s.level === 'ok')).toBe(true);
  });

  it('上跨：高架分层，本路在对方之上', () => {
    const { data } = crossed('over');
    expect(data.layers.map((l) => l.layer)).toContain('elevated');
    expect(data.crossings[0]!.over).toBe(true);
    expect(data.portals).toEqual([]);
  });

  it('平路：没有交点、没有洞口、不需要显示', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(200, 0), { cs: 'collector-4' });
    const chain = findRoadChain(net, net.segmentIds()[0]!)!;
    const data = buildProfile(net, chain, (box) => net.querySegments(box));
    expect(data.crossings).toEqual([]);
    expect(data.portals).toEqual([]);
    expect(profileOffGround(data)).toBe(false);
    expect(data.length).toBeCloseTo(400, 3);
  });

  it('陡坡超过最大值时标红，超过一般值标琥珀', () => {
    const net = new RoadNetwork();
    // 集散路限速 40 km/h：一般值 6%、最大值 7%（CJJ 37 表 6.3.1）
    addRoad(net, v(0, 0), v(100, 0), { cs: 'collector-4', z0: 0, z1: 6.5 });
    addRoad(net, v(200, 0), v(300, 0), { cs: 'collector-4', z0: 0, z1: 9 });
    const grades = net.segmentIds().map((id) => buildProfile(net, findRoadChain(net, id)!, () => []).segments[0]!);
    expect(grades[0]!.level).toBe('warn');
    expect(grades[1]!.level).toBe('bad');
  });
});
