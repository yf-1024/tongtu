import { describe, expect, it } from 'vitest';
import { UndoStack } from '../commands/UndoStack';
import { cornerRadiusForSpeed } from '../geometry/constants';
import { GeometryCache } from '../geometry/GeometryCache';
import { bezierPoint } from '../math/bezier';
import { distanceToSegment, pointInPolygon, signedArea } from '../math/polygon';
import type { Vec2 } from '../math/types';
import { totalWidth } from '../network/crossSections';
import { planRemoveSegment } from '../network/operations';
import { nodeHeightAboveGround } from '../ground';
import { RoadNetwork } from '../network/RoadNetwork';
import { segmentBezier } from '../network/view';
import { hillyGround } from '../testing/grounds';
import { addRoad, buildGrid, planRoad, v } from '../testing/scenarios';
import { BlockCache, computeBlocks } from './BlockCache';
import { checkBlockInvariants, checkBlocksClearOfRoads } from './invariants';
import type { Block, BlockChangeEvent } from './types';

function setup(build: (net: RoadNetwork) => void) {
  const net = new RoadNetwork();
  build(net);
  const geo = new GeometryCache(net);
  const blocks = new BlockCache(net, geo);
  return { net, geo, blocks };
}

const halfWidth = (net: RoadNetwork, cs: string) => totalWidth(net.getCrossSection(cs)!) / 2;

/** 用 4 条互相穿过的直路围出一个矩形街坊（外侧伸出的路头是断头路，不围合任何面）。 */
function tictactoe(net: RoadNetwork, x0: number, y0: number, x1: number, y1: number, cs: [string, string, string, string]) {
  const ext = 80;
  addRoad(net, v(x0 - ext, y0), v(x1 + ext, y0), { cs: cs[0] }); // 下
  addRoad(net, v(x0 - ext, y1), v(x1 + ext, y1), { cs: cs[2] }); // 上
  addRoad(net, v(x1, y0 - ext), v(x1, y1 + ext), { cs: cs[1] }); // 右
  addRoad(net, v(x0, y0 - ext), v(x0, y1 + ext), { cs: cs[3] }); // 左
}

function expectValid(net: RoadNetwork, bs: readonly Block[], geo?: GeometryCache) {
  expect(checkBlockInvariants(net, bs)).toEqual([]);
  expect(checkBlocksClearOfRoads(net, geo ?? new GeometryCache(net), bs)).toEqual([]);
}

/** 点到折线的最短距离。 */
function distToPolyline(p: Vec2, pts: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) best = Math.min(best, distanceToSegment(p, pts[i]!, pts[i + 1]!));
  return best;
}

describe('街坊识别', () => {
  it('3 × 3 网格：2 × 2 个街坊，面积 = (间距 − 路宽)² − 四个圆角', () => {
    const spacing = 100;
    const { net, blocks } = setup((n) => buildGrid(n, 3, spacing));
    const bs = blocks.blocks();
    expect(bs.length).toBe(4);
    expectValid(net, bs);
    const cs = net.getCrossSection('collector-4')!;
    const w = totalWidth(cs);
    const r = cornerRadiusForSpeed(cs.speedLimitKmh);
    const expected = (spacing - w) ** 2 - 4 * r * r * (1 - Math.PI / 4);
    for (const b of bs) {
      expect(Math.abs(b.area - expected) / expected).toBeLessThan(0.01);
      expect(b.holes).toEqual([]);
      expect(b.boundary.length).toBe(4);
      expect(b.corners.length).toBe(4);
      // 每个街坊的四个角各有一段圆角：顶点数明显多于 4
      expect(b.polygon.length).toBeGreaterThan(12);
    }
    // 四个街坊各占一个象限
    const quadrants = bs.map((b) => {
      const cx = (b.bounds.minX + b.bounds.maxX) / 2;
      const cy = (b.bounds.minY + b.bounds.maxY) / 2;
      return `${Math.sign(cx)},${Math.sign(cy)}`;
    });
    expect(new Set(quadrants).size).toBe(4);
    expect(blocks.blockAt(v(-50, -50))?.key).toBe(bs.find((b) => b.bounds.maxX < 0 && b.bounds.maxY < 0)!.key);
    expect(blocks.blockAt(v(0, -50))).toBeUndefined(); // 在路上
    expect(blocks.blockAt(v(500, 500))).toBeUndefined();
  });

  it('宽窄不同的道路围合：每条直边到对应道路中心线的距离等于该道路的半宽', () => {
    const cs: [string, string, string, string] = ['arterial-3board-6', 'local-2', 'collector-4', 'arterial-3board-6'];
    const { net, blocks } = setup((n) => tictactoe(n, 0, 0, 240, 200, cs));
    const bs = blocks.blocks();
    expect(bs.length).toBe(1);
    expectValid(net, bs);
    const b = bs[0]!;
    // 道路中心线：下 y=0，右 x=240，上 y=200，左 x=0
    const dist = [(p: Vec2) => Math.abs(p.y), (p: Vec2) => Math.abs(p.x - 240), (p: Vec2) => Math.abs(p.y - 200), (p: Vec2) => Math.abs(p.x)];
    const hw = cs.map((c) => halfWidth(net, c));
    const longEdges = [0, 0, 0, 0];
    const poly = b.polygon;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!;
      const q = poly[(i + 1) % poly.length]!;
      // 红线不压到任何道路上
      for (let k = 0; k < 4; k++) expect(dist[k]!(p)).toBeGreaterThan(hw[k]! - 1e-6);
      if (Math.hypot(q.x - p.x, q.y - p.y) < 20) continue;
      // 长直边：两端点到同一条道路中心线的距离都等于该道路的半宽
      const k = [0, 1, 2, 3].find((k) => Math.abs(dist[k]!(p) - hw[k]!) < 1e-6 && Math.abs(dist[k]!(q) - hw[k]!) < 1e-6);
      expect(k).toBeDefined();
      longEdges[k!]!++;
    }
    expect(longEdges).toEqual([1, 1, 1, 1]);
    // 边界路段的一侧：逆时针绕行，下边的路（自西向东）街坊在左侧，上边的路在右侧
    const side = (y: number) => b.boundary.find((e) => {
      const s = net.getSegment(e.segmentId)!;
      return net.getNode(s.start)!.position.y === y && net.getNode(s.end)!.position.y === y;
    })!.side;
    expect(side(0)).toBe('left');
    expect(side(200)).toBe('right');
  });

  it('断头路伸进街坊：只有一个街坊，多边形带凹口，凹口宽度等于断头路的宽度', () => {
    const { net, blocks } = setup((n) => tictactoe(n, 0, 0, 200, 200, ['collector-4', 'collector-4', 'collector-4', 'collector-4']));
    const before = blocks.blocks()[0]!;
    const r = addRoad(net, v(100, 0), v(100, 120), { cs: 'local-2' });
    const bs = blocks.blocks();
    expect(bs.length).toBe(1);
    expectValid(net, bs);
    const b = bs[0]!;
    expect(b.area).toBeLessThan(before.area);
    const spur = r.newSegmentIds[0]!;
    // 断头路两侧都在边界上
    expect(b.boundary.filter((e) => e.segmentId === spur).map((e) => e.side).sort()).toEqual(['left', 'right']);
    // 端口横线：两个相邻顶点都在 y = 120，相距 = 断头路宽度
    const w = 2 * halfWidth(net, 'local-2');
    const poly = b.polygon;
    let found = 0;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!;
      const q = poly[(i + 1) % poly.length]!;
      if (Math.abs(p.y - 120) < 1e-6 && Math.abs(q.y - 120) < 1e-6) {
        expect(Math.hypot(q.x - p.x, q.y - p.y)).toBeCloseTo(w, 6);
        found++;
      }
    }
    expect(found).toBe(1);
    // 凹口两侧是到断头路中心线 x = 100 的距离等于半宽的两条直边（端口横线两端 + 路口端口各一个顶点）
    const sides = poly.filter((p) => p.y > 5 && Math.abs(Math.abs(p.x - 100) - w / 2) < 1e-6);
    expect(sides.length).toBe(4);
    expect(sides.filter((p) => p.x < 100).length).toBe(2);
    // 断头路上的点不属于街坊
    expect(blocks.blockAt(v(100, 60))).toBeUndefined();
    expect(blocks.blockAt(v(60, 60))?.key).toBe(b.key);
  });

  it('弯道围合的街坊：多边形沿弯道外缘采样、不自相交', () => {
    const { net, blocks } = setup((n) => {
      addRoad(n, v(-80, 0), v(280, 0));
      addRoad(n, v(-80, 200), v(280, 200), { control: v(100, 300) });
      addRoad(n, v(0, -80), v(0, 330));
      addRoad(n, v(200, -80), v(200, 330));
    });
    const bs = blocks.blocks();
    expect(bs.length).toBe(1);
    expectValid(net, bs);
    const b = bs[0]!;
    // 弯道那一段：找到 y 最大的边界路段
    const curved = b.boundary
      .map((e) => net.getSegment(e.segmentId)!)
      .find((s) => net.getNode(s.start)!.position.y > 150 && net.getNode(s.end)!.position.y > 150)!;
    const bez = segmentBezier(net, curved);
    const dense: Vec2[] = [];
    for (let i = 0; i <= 2000; i++) dense.push(bezierPoint(bez, i / 2000));
    const hw = halfWidth(net, 'collector-4');
    const onCurve = b.polygon.filter((p) => Math.abs(distToPolyline(p, dense) - hw) < 0.01);
    // 弯道外缘每 ≤ 2 m 一个采样点（弯道上不会被当成共线点删掉）
    expect(onCurve.length).toBeGreaterThan(60);
    // 弯道部分高出直线部分：街坊面积大于直边围成的矩形
    expect(b.area).toBeGreaterThan((200 - 2 * hw) ** 2);
  });

  it('高架跨过街坊：不分割街坊，坡道也不参与围合', () => {
    const grid = setup((n) => buildGrid(n, 3, 100));
    const withViaduct = setup((n) => {
      buildGrid(n, 3, 100);
      addRoad(n, v(-200, -30), v(200, 40), { cs: 'expressway-6', z0: 8, z1: 8 });
      addRoad(n, v(-30, -200), v(-60, 200), { cs: 'expressway-6', z0: 8, z1: 8 });
    });
    expect(withViaduct.blocks.blocks()).toEqual(grid.blocks.blocks());
    // 坡道从地面路口伸进街坊升高：坡道不参与围合，街坊仍是 4 个，红线在路口处横穿坡道的端口
    const ramp = setup((n) => {
      buildGrid(n, 3, 100);
      addRoad(n, v(-50, -100), v(-50, -20), { cs: 'ramp-1', z0: 0, z1: 8 });
    });
    const rb = ramp.blocks.blocks();
    expect(rb.length).toBe(4);
    expectValid(ramp.net, rb);
    const sw = rb.find((b) => b.bounds.maxX < 0 && b.bounds.maxY < 0)!;
    const gridSw = grid.blocks.blocks().find((b) => b.bounds.maxX < 0 && b.bounds.maxY < 0)!;
    expect(sw.area).toBeLessThan(gridSw.area);
    expect(sw.area).toBeGreaterThan(gridSw.area - 200);
  });

  it('隧道从街坊下面穿过：不分割街坊，下穿坡道也不参与围合', () => {
    const grid = setup((n) => buildGrid(n, 3, 100));
    // 东西向一条次干路在街坊外降到 −7 m，从两排街坊下面穿过（与南北向道路不成路口），再升回地面
    const withTunnel = setup((n) => {
      buildGrid(n, 3, 100);
      addRoad(n, v(-400, 50), v(-200, 50), { z0: 0, z1: -7 });
      addRoad(n, v(-200, 50), v(200, 50), { z0: -7 });
      addRoad(n, v(200, 50), v(400, 50), { z0: -7, z1: 0 });
    });
    expect(withTunnel.geo.getSegment(withTunnel.net.segmentIds().at(-2)!)!.tunnel).toBeDefined();
    expect(withTunnel.blocks.blocks()).toEqual(grid.blocks.blocks());
  });

  it('街坊里的孤立环路产生洞；环路内部是另一个街坊；孤立的一段路也产生洞', () => {
    const { net, blocks } = setup((n) => {
      tictactoe(n, 0, 0, 400, 400, ['collector-4', 'collector-4', 'collector-4', 'collector-4']);
      addRoad(n, v(120, 120), v(260, 120), { cs: 'local-2' });
      addRoad(n, v(260, 120), v(260, 260), { cs: 'local-2' });
      addRoad(n, v(260, 260), v(120, 260), { cs: 'local-2' });
      addRoad(n, v(120, 260), v(120, 120), { cs: 'local-2' });
    });
    let bs = blocks.blocks();
    expect(bs.length).toBe(2);
    expectValid(net, bs);
    const outer = bs.find((b) => b.holes.length === 1)!;
    const inner = bs.find((b) => b.holes.length === 0)!;
    expect(outer).toBeDefined();
    expect(inner).toBeDefined();
    const hole = outer.holes[0]!;
    expect(signedArea(hole)).toBeLessThan(0);
    expect(outer.area).toBeCloseTo(signedArea(outer.polygon) + signedArea(hole), 6);
    // 洞的外轮廓 = 环路的外缘，比环路内部的街坊大一圈路宽
    expect(-signedArea(hole)).toBeGreaterThan(inner.area);
    expect(outer.holeBoundaries[0]!.length).toBe(4);
    expect(blocks.blockAt(v(190, 190))?.key).toBe(inner.key);
    expect(blocks.blockAt(v(120, 190))).toBeUndefined(); // 环路的路面
    expect(blocks.blockAt(v(60, 60))?.key).toBe(outer.key);

    // 再加一段孤立的路：外层街坊有两个洞，key 不变
    const events: BlockChangeEvent[] = [];
    blocks.events.on('change', (e) => events.push(e));
    addRoad(net, v(60, 320), v(100, 330), { cs: 'local-2' });
    bs = blocks.blocks();
    expectValid(net, bs);
    const outer2 = blocks.getBlock(outer.key)!;
    expect(outer2.holes.length).toBe(2);
    expect(events).toEqual([{ added: [], removed: [], changed: [outer.key] }]);
  });

  it('连到外围的内部环路不是洞：外轮廓沿连接路绕进去、绕着环路外侧走一圈再出来', () => {
    const { net, blocks } = setup((n) => {
      tictactoe(n, 0, 0, 400, 400, ['collector-4', 'collector-4', 'collector-4', 'collector-4']);
      addRoad(n, v(120, 120), v(260, 120), { cs: 'local-2' });
      addRoad(n, v(260, 120), v(260, 260), { cs: 'local-2' });
      addRoad(n, v(260, 260), v(120, 260), { cs: 'local-2' });
      addRoad(n, v(120, 260), v(120, 120), { cs: 'local-2' });
      addRoad(n, v(190, 0), v(190, 120), { cs: 'local-2' });
    });
    const bs = blocks.blocks();
    expectValid(net, bs);
    expect(bs.length).toBe(2);
    for (const b of bs) expect(b.holes).toEqual([]);
    const outer = blocks.blockAt(v(60, 60))!;
    // 连接路两侧都在外层街坊的边界上
    const link = net.segmentIds().find((id) => {
      const s = net.getSegment(id)!;
      return Math.abs(net.getNode(s.start)!.position.x - 190) < 1e-6 && Math.abs(net.getNode(s.end)!.position.x - 190) < 1e-6;
    })!;
    expect(outer.boundary.filter((e) => e.segmentId === link).length).toBe(2);
    expect(blocks.blockAt(v(190, 190))).toBeDefined();
  });

  it('嵌套孤岛：洞属于直接包含它的街坊', () => {
    const { net, blocks } = setup((n) => {
      tictactoe(n, 0, 0, 600, 600, ['collector-4', 'collector-4', 'collector-4', 'collector-4']);
      const square = (a: number, b: number) => {
        addRoad(n, v(a, a), v(b, a), { cs: 'local-2' });
        addRoad(n, v(b, a), v(b, b), { cs: 'local-2' });
        addRoad(n, v(b, b), v(a, b), { cs: 'local-2' });
        addRoad(n, v(a, b), v(a, a), { cs: 'local-2' });
      };
      square(100, 500);
      addRoad(n, v(250, 280), v(350, 300), { cs: 'local-2' });
    });
    const bs = blocks.blocks();
    expectValid(net, bs);
    expect(bs.length).toBe(2);
    expect(blocks.blockAt(v(50, 50))!.holes.length).toBe(1);
    expect(blocks.blockAt(v(200, 200))!.holes.length).toBe(1);
  });

  it('退化的面（路口挤在一起、红线自相交或面积不足 1 格²）被忽略', () => {
    // 绕过规划直接读入：边长只有 12 m 的三角形，路面严重重叠
    const tri = (side: number) => {
      const pts = [v(0, 0), v(side, 0), v(side / 2, (side * Math.sqrt(3)) / 2)];
      const third = (a: Vec2, b: Vec2, k: number) => ({ x: a.x + ((b.x - a.x) * k) / 3, y: a.y + ((b.y - a.y) * k) / 3 });
      const segs = [0, 1, 2].map((i) => {
        const a = pts[i]!;
        const b = pts[(i + 1) % 3]!;
        return { id: i + 1, start: i + 1, end: ((i + 1) % 3) + 1, c1: third(a, b, 1), c2: third(a, b, 2), crossSectionId: 'collector-4' };
      });
      const nodes = pts.map((p, i) => ({ id: i + 1, x: p.x, y: p.y, elevation: 0, segments: [i + 1, ((i + 2) % 3) + 1] }));
      return RoadNetwork.fromJSON({ version: 1, crossSections: [], nodes, segments: segs });
    };
    // 边长 12、30 m：红线翻转或自相交；45 m：剩下的面积不足 1 格²（按当前次干路宽度）；90 m：正常的三角形街坊
    for (const side of [12, 30, 45, 90]) {
      const net = tri(side);
      const bs = computeBlocks(net, new GeometryCache(net));
      expect(checkBlockInvariants(net, bs)).toEqual([]);
      expect(bs.length).toBe(side === 90 ? 1 : 0);
    }
  });

  it('修路、删路、撤销时发出正确的变更事件', () => {
    const { net, blocks } = setup((n) => buildGrid(n, 3, 100));
    const undo = new UndoStack(net);
    const events: BlockChangeEvent[] = [];
    blocks.events.on('change', (e) => events.push(e));
    const before = blocks.blocks();
    const sw = before.find((b) => b.bounds.maxX < 0 && b.bounds.maxY < 0)!;

    // 在西南街坊中间修一条贯穿的路：它被分成两个
    const r = planRoad(net, v(-100, -50), v(0, -50));
    if (!r.ok) throw new Error(r.errors.join());
    undo.execute('修路', r.changeset);
    undo.undo();
    events.length = 0;
    undo.redo();
    expect(blocks.size).toBe(5);
    expect(events.length).toBe(1);
    // 新路把西南街坊一分为二；它还分割了 x = 0 上的路段，东南街坊的边界路段变了，key 也随之改变
    expect(events[0]!.removed.length).toBe(2);
    expect(events[0]!.removed).toContain(sw.key);
    expect(events[0]!.added.length).toBe(3);
    expect(events[0]!.changed).toEqual([]);
    expectValid(net, blocks.blocks());

    events.length = 0;
    undo.undo();
    expect(blocks.blocks()).toEqual(before);
    expect(events.length).toBe(1);
    expect(events[0]!.added).toContain(sw.key);

    // 删掉一条内部路：两个街坊合并
    events.length = 0;
    const inner = net.segmentIds().find((id) => {
      const s = net.getSegment(id)!;
      const a = net.getNode(s.start)!.position;
      const b = net.getNode(s.end)!.position;
      return Math.abs(a.x) < 1e-6 && Math.abs(b.x) < 1e-6 && Math.abs(Math.min(a.y, b.y) + 100) < 1e-6;
    })!;
    const rm = planRemoveSegment(net, inner);
    if (!rm.ok) throw new Error(rm.errors.join());
    undo.execute('删除', rm.changeset);
    expect(blocks.size).toBe(3);
    expectValid(net, blocks.blocks());
    expect(events[0]!.removed.length).toBe(2);
    expect(events[0]!.added.length).toBe(1);
  });

  it('确定性：同一路网两次计算，结果完全相同（包括 key 和顶点顺序）', () => {
    const build = (n: RoadNetwork) => {
      buildGrid(n, 4, 120);
      addRoad(n, v(-180, -120), v(-130, -100), { cs: 'local-2' });
      addRoad(n, v(-30, -30), v(30, 20), { cs: 'local-2', control: v(20, -20) });
    };
    const a = setup(build);
    const b = setup(build);
    expect(JSON.stringify(a.blocks.blocks())).toBe(JSON.stringify(b.blocks.blocks()));
    expect(JSON.stringify(computeBlocks(a.net, a.geo))).toBe(JSON.stringify(a.blocks.blocks()));
    // 全量重建不发出事件（结果没变）
    let fired = false;
    a.blocks.events.on('change', () => (fired = true));
    a.blocks.rebuildAll();
    expect(fired).toBe(false);
  });

  it('街坊中心点落在多边形内（不会把道路一侧的街坊算到另一侧）', () => {
    const { blocks } = setup((n) => buildGrid(n, 4, 100));
    for (const b of blocks.blocks()) {
      const c = v((b.bounds.minX + b.bounds.maxX) / 2, (b.bounds.minY + b.bounds.maxY) / 2);
      expect(pointInPolygon(c, b.polygon)).toBe(true);
    }
  });
});

describe('贴地路段围出的街坊', () => {
  it('丘陵上用贴地路围出一个街坊，即使路口节点离地超过 0.5 m', () => {
    const net = new RoadNetwork(hillyGround(6, 150));
    const add = (a: Vec2, b: Vec2) => {
      const r = planRoad(net, a, b, { z0: net.ground.heightAt(a.x, a.y), z1: net.ground.heightAt(b.x, b.y), profile: 'terrain' });
      if (!r.ok) throw new Error(r.errors.join('；'));
      net.applyChangeset(r.changeset, 'forward');
    };
    const [x0, y0, x1, y1] = [-150, -100, 150, 100];
    add(v(x0 - 80, y0), v(x1 + 80, y0));
    add(v(x0 - 80, y1), v(x1 + 80, y1));
    add(v(x1, y0 - 80), v(x1, y1 + 80));
    add(v(x0, y0 - 80), v(x0, y1 + 80));
    const high = net.nodeIds().filter((id) => Math.abs(nodeHeightAboveGround(net, net.getNode(id)!)) > 0.5);
    expect(high.length).toBeGreaterThan(0);
    const geo = new GeometryCache(net);
    const blocks = new BlockCache(net, geo);
    expect(blocks.blocks()).toHaveLength(1);
    expectValid(net, blocks.blocks(), geo);
  });
});

describe('街坊红线沿弯道', () => {
  it('四个转角都是弯道的环路：街坊红线就是弯道内侧人行道的外缘', () => {
    const s = 300;
    const pts = [v(0, 0), v(s, 0), v(s, s), v(0, s)];
    const { net, geo, blocks } = setup((n) => {
      for (let i = 0; i < 4; i++) addRoad(n, pts[i]!, pts[(i + 1) % 4]!, { cs: 'arterial-3board-6' });
    });
    const bs = blocks.blocks();
    expectValid(net, bs, geo);
    const ring = bs.find((b) => pointInPolygon(v(s / 2, s / 2), b.polygon))!.polygon;
    for (const nid of net.nodeIds()) {
      const surf = geo.getJunction(nid)!.bend!.surfaces;
      // 内侧一条外缘上的点都在街坊红线上（逐位相同）
      const edges = [surf[0]!.left, surf[surf.length - 1]!.right];
      const inner = edges.find((e) => pointInPolygon(e[Math.floor(e.length / 2)]!, ring) || ring.some((p) => p.x === e[1]!.x && p.y === e[1]!.y))!;
      for (const p of inner) expect(ring.some((q) => q.x === p.x && q.y === p.y)).toBe(true);
    }
  });
});
