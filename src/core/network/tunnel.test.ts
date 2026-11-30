import { describe, expect, it } from 'vitest';
import { BlockCache } from '../blocks/BlockCache';
import { checkBlockInvariants } from '../blocks/invariants';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { segmentObstacles } from '../geometry/piers';
import { COVER_MIN_DEPTH, surfaceLayer } from '../geometry/tunnel';
import { addRoad, buildScenario, planRoad, v } from '../testing/scenarios';
import { planAddMidCrossing } from './midCrossings';
import { planMoveNode } from './moveNode';
import { RoadNetwork } from './RoadNetwork';
import { TUNNEL_JUNCTION_MESSAGE } from './tunnelRules';
import { validateNetwork } from './validate';

// 下穿隧道（决策记录"下穿隧道"）：离地高度为负的路，敞开段、暗埋段由深度推出。

const errorsOf = (r: { ok: boolean; errors?: readonly string[] }) => (r.ok ? '' : (r.errors ?? []).join('；'));

/** 从 x0 沿东西向按三笔修一条下穿：地面 → depth → 平穿 → 地面。 */
function underpassAlongX(net: RoadNetwork, y: number, depth: number, cs = 'collector-4'): void {
  addRoad(net, v(-300, y), v(-100, y), { z0: 0, z1: depth, cs });
  addRoad(net, v(-100, y), v(100, y), { z0: depth, cs });
  addRoad(net, v(100, y), v(300, y), { z0: depth, z1: 0, cs });
}

describe('分层', () => {
  it('按离地高度分高架、地面、敞开段、暗埋段', () => {
    expect(surfaceLayer(2)).toBe('elevated');
    expect(surfaceLayer(-0.5)).toBe('ground');
    expect(surfaceLayer(-3)).toBe('open');
    expect(surfaceLayer(-COVER_MIN_DEPTH)).toBe('covered');
  });
});

describe('underpass 场景', () => {
  it('路网合法、几何不变量为空、街坊不把隧道当地面路；三笔规划都没有警告', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-250, 0), v(250, 0));
    addRoad(net, v(0, -250), v(0, 250));
    const strokes: [number, number, number, number, number, number][] = [
      [-300, -300, -100, -100, 0, -7],
      [-100, -100, 100, 100, -7, -7],
      [100, 100, 300, 300, -7, 0],
    ];
    for (const [x0, y0, x1, y1, z0, z1] of strokes) {
      const r = addRoad(net, v(x0, y0), v(x1, y1), { z0, z1 });
      expect(r.warnings).toEqual([]);
    }
    expect(JSON.stringify(net.toJSON())).toBe(JSON.stringify(buildScenario('underpass').toJSON()));
    expect(validateNetwork(net)).toEqual([]);
    const geo = new GeometryCache(net);
    expect(checkGeometryInvariants(net, geo)).toEqual([]);
    const blocks = new BlockCache(net, geo);
    expect(checkBlockInvariants(net, blocks.blocks())).toEqual([]);
    // 地面十字把地图分成 4 个街坊以外没有别的：隧道不围合
    for (const b of blocks.blocks()) for (const e of b.boundary) expect(net.getNode(net.getSegment(e.segmentId)!.start)!.elevation).toBe(0);
  });

  it('几何：两头各一段敞开段，中间是暗埋段，洞口在离地 −4.7 m 处', () => {
    const net = buildScenario('underpass');
    const geo = new GeometryCache(net);
    const kinds = net.segmentIds().flatMap((id) => geo.getSegment(id)!.tunnel?.pieces.map((p) => p.kind) ?? []);
    expect(kinds).toEqual(['open', 'covered', 'covered', 'covered', 'open']);
    const first = geo.getSegment(net.segmentIds().find((id) => geo.getSegment(id)!.tunnel)!)!.tunnel!;
    const portal = first.pieces[0]!;
    expect(portal.endPortal).toBe(true);
    expect(portal.left[portal.left.length - 1]!.z).toBeCloseTo(-COVER_MIN_DEPTH, 6);
    // 没有隧道的路段几何不带 tunnel 字段（旧场景几何哈希不变）
    expect('tunnel' in geo.getSegment(net.segmentIds()[0]!)!).toBe(false);
  });
});

describe('洞口前后的实线车道分界线', () => {
  it('洞口前后各 50 m 的同向车道分界线是实线，其余是虚线；没有隧道的路段没有 portalSolids', () => {
    const net = buildScenario('underpass');
    const geo = new GeometryCache(net);
    const ids = net.segmentIds().filter((id) => geo.getSegment(id)!.tunnel);
    expect(ids.length).toBeGreaterThan(0);
    const first = geo.getSegment(ids[0]!)!;
    const portal = first.tunnel!.pieces[0]!.to;
    expect(first.portalSolids).toEqual([[portal - 50, portal + 50]]);
    // 同向车道分界线（白色）每条的长度：范围内是一整条实线，范围外是 3 m 的短虚线
    const dividers = first.markings.filter((m) => m.kind === 'lane-divider');
    const arc = (m: (typeof dividers)[number]) => m.points.reduce((sum, p, i) => (i ? sum + Math.hypot(p.x - m.points[i - 1]!.x, p.y - m.points[i - 1]!.y) : 0), 0);
    expect(dividers.filter((m) => arc(m) > 90).length).toBeGreaterThan(0);
    expect('portalSolids' in geo.getSegment(net.segmentIds().find((id) => !geo.getSegment(id)!.tunnel)!)!).toBe(false);
  });
});

describe('接着地面路往下修', () => {
  it('延续节点的竖曲线把地面路段拉到地面以下时，这段也有隧道部分（渲染从这里挖开地面，路面不被草地盖住）', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(-100, 0));
    addRoad(net, v(-100, 0), v(100, 0), { z0: 0, z1: -7 });
    const geo = new GeometryCache(net);
    const ground = net.segmentIds().find((id) => net.getNode(net.getSegment(id)!.end)!.elevation === 0 && net.getNode(net.getSegment(id)!.start)!.elevation === 0)!;
    const g = geo.getSegment(ground)!;
    // 3.5% 的坡：路面最低约 −0.4 m，还在地面层，没有敞开段
    expect(Math.min(...g.centerline.points.map((p) => p.z))).toBeLessThan(-0.3);
    expect(g.tunnel?.pieces).toEqual([]);
  });
});

describe('修路规则', () => {
  it('离地 −20 m 是下限', () => {
    const net = new RoadNetwork();
    expect(planRoad(net, v(0, 0), v(400, 0), { z0: -20, z1: -20 }).ok).toBe(true);
    expect(errorsOf(planRoad(net, v(0, 0), v(400, 0), { z0: -21, z1: -20 }))).toMatch(/起点太深/);
  });

  it('隧道比地面路浅于 5 m 时净空不足；7 m 时立体交叉', () => {
    const shallow = new RoadNetwork();
    addRoad(shallow, v(0, -200), v(0, 200));
    expect(errorsOf(planRoad(shallow, v(-100, 0), v(100, 0), { z0: -3 }))).toMatch(/净空不足/);
    const deep = new RoadNetwork();
    addRoad(deep, v(0, -200), v(0, 200));
    expect(planRoad(deep, v(-100, 0), v(100, 0), { z0: -7 }).ok).toBe(true);
  });

  it('地面路面压在敞开段上时拒绝', () => {
    const net = new RoadNetwork();
    underpassAlongX(net, 0, -7);
    // x = −200 处路面离地约 −3.5 m（敞开段）
    expect(errorsOf(planRoad(net, v(-200, -100), v(-200, 100)))).toMatch(/净空不足|重叠/);
    // 只擦到挡墙外缘也不行：沿隧道平行、路面边缘离隧道路面边缘 0.6 m
    expect(planRoad(net, v(-250, 30), v(-150, 30)).ok).toBe(true);
    expect(planRoad(net, v(-250, 20.6), v(-150, 20.6)).ok).toBe(false);
  });

  it('隧道里修平面路口时拒绝；分流合流不算', () => {
    const net = new RoadNetwork();
    underpassAlongX(net, 0, -7);
    expect(errorsOf(planRoad(net, v(0, 0), v(0, -150), { z0: -7 }))).toBe(TUNNEL_JUNCTION_MESSAGE);
    expect(errorsOf(planRoad(net, v(0, 100), v(0, -100), { z0: -7 }))).toBe(TUNNEL_JUNCTION_MESSAGE);
    // 调整工具把地面路口压到隧道里
    const g = new RoadNetwork();
    addRoad(g, v(-200, 0), v(200, 0));
    addRoad(g, v(0, -200), v(0, 200));
    const center = g.nodeIds().find((id) => g.getNode(id)!.segments.length === 4)!;
    expect(errorsOf(planMoveNode(g, { nodeId: center, elevation: -7 }))).toBe(TUNNEL_JUNCTION_MESSAGE);
  });

  it('隧道里不能设路段人行横道', () => {
    const net = new RoadNetwork();
    underpassAlongX(net, 0, -7);
    const mid = net.segmentIds().find((id) => net.getNode(net.getSegment(id)!.start)!.elevation === -7 && net.getNode(net.getSegment(id)!.end)!.elevation === -7)!;
    expect(errorsOf(planAddMidCrossing(net, mid, 100, 'zebra'))).toBe('隧道里不能设路段人行横道');
  });

  it('隧道纵坡按 CJJ 221 表 5.2.2 警告；暗埋段不足 100 m 时按 CJJ 37', () => {
    // 次干路 40 km/h：CJJ 221 一般值 5%，CJJ 37 一般值 6%。5.8% 的坡
    const long = new RoadNetwork();
    addRoad(long, v(-280, 0), v(-160, 0), { z0: 0, z1: -7 });
    addRoad(long, v(-160, 0), v(160, 0), { z0: -7 });
    const r = planRoad(long, v(160, 0), v(280, 0), { z0: -7, z1: 0 });
    expect(r.ok && r.warnings.join()).toMatch(/纵坡 5\.8%，超过地下道路一般值 5%/);
    const short = new RoadNetwork();
    addRoad(short, v(-280, 0), v(-160, 0), { z0: 0, z1: -7 });
    addRoad(short, v(-160, 0), v(-150, 0), { z0: -7 });
    // 暗埋段约 40 + 10 + 40 m，不足 100 m：按 CJJ 37，5.8% 不超过一般值
    const s = planRoad(short, v(-150, 0), v(-30, 0), { z0: -7, z1: 0 });
    expect(s.ok && s.warnings.join()).not.toMatch(/纵坡/);
  });

  it('接地点离路口不足 3 s 行程时警告', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(200, 0));
    addRoad(net, v(0, -200), v(0, 0));
    // 从路口往北下坡：接地点就在路口边上
    const r = planRoad(net, v(0, 0), v(0, 200), { z0: 0, z1: -7 });
    expect(r.ok && r.warnings.join()).toMatch(/接地点离信号路口只有 14 m，不足 1 倍停车视距 40 m/);
  });

  it('带人行道的隧道：暗埋段超过 500 m 警告，超过 1000 m 拒绝；快速路横断面不受限', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-1300, 0), v(-1100, 0), { z0: 0, z1: -7 });
    addRoad(net, v(-1100, 0), v(-500, 0), { z0: -7 });
    const warn = planRoad(net, v(-500, 0), v(-300, 0), { z0: -7, z1: 0 });
    expect(warn.ok && warn.warnings.join()).toMatch(/宜不超过 500 m/);
    expect(errorsOf(planRoad(net, v(-500, 0), v(100, 0), { z0: -7 }))).toMatch(/超过 1000 m 时不能设人行道/);
  });
});

describe('桥墩', () => {
  it('暗埋段上方能立墩，敞开段的挖开范围不能', () => {
    const net = buildScenario('underpass');
    const geo = new GeometryCache(net);
    for (const id of net.segmentIds()) {
      const g = geo.getSegment(id)!;
      if (!g.tunnel) continue;
      const obs = segmentObstacles(g);
      const open = g.tunnel.pieces.some((p) => p.kind === 'open');
      // 暗埋段的条带不算；敞开段多出挖开范围
      const quads = g.surfaces.reduce((n, s) => n + s.left.length - 1, 0);
      if (open) expect(obs.length).toBeGreaterThan(0);
      else expect(obs.length).toBeLessThan(quads);
    }
  });
});

describe('存档', () => {
  it('有隧道的路网存读后相同', () => {
    const net = buildScenario('underpass');
    const json = JSON.stringify(net.toJSON());
    const back = RoadNetwork.fromJSON(JSON.parse(json));
    expect(JSON.stringify(back.toJSON())).toBe(json);
    expect(validateNetwork(back)).toEqual([]);
  });
});
