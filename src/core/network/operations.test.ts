import { describe, expect, it } from 'vitest';
import { FLAT_GROUND } from '../ground';
import { hillyGround, raisedGround } from '../testing/grounds';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { addRoad, planRoad, v } from '../testing/scenarios';
import { frameAt } from '../math/curve';
import { projectOnPolyline } from '../math/polyline';
import { BUILTIN_CROSS_SECTIONS } from './crossSections';
import { computeRoadPreview, findSnap, planAddRoad, planRemoveRoads, planRemoveSegment } from './operations';
import { RoadNetwork } from './RoadNetwork';
import { validateNetwork } from './validate';

function expectError(r: ReturnType<typeof planRoad>, pattern: RegExp) {
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.errors.join('；')).toMatch(pattern);
}

function expectValid(net: RoadNetwork) {
  expect(validateNetwork(net)).toEqual([]);
  expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
}

describe('planAddRoad', () => {
  it('空地到空地：2 个节点、1 条路段', () => {
    const net = new RoadNetwork();
    const r = addRoad(net, v(0, 0), v(100, 0));
    expect(r.startNodeId).toBe(1);
    expect(r.endNodeId).toBe(2);
    expect(net.nodeCount).toBe(2);
    expect(net.segmentCount).toBe(1);
    expect(net.getCurve(1)!.length).toBeCloseTo(100, 9);
    expectValid(net);
  });

  it('空地终点压在已有道路中心线上（含浮点误差）：接成丁字路口', () => {
    for (const x of [-800 + 1e-13, -800, -800 - 1e-13]) {
      const net = new RoadNetwork();
      addRoad(net, v(-800, -300), v(-800, 300));
      const r = planAddRoad(net, { start: { kind: 'point', position: v(-920, 3) }, end: { kind: 'point', position: v(x, 3) }, control: null, crossSectionId: 'collector-4', startElevation: 0, endElevation: 0 });
      if (!r.ok) throw new Error(r.errors.join('；'));
      net.applyChangeset(r.changeset, 'forward');
      expect(net.getNode(r.endNodeId)!.segments.length).toBe(3);
      expectValid(net);
    }
  });

  it('规划不修改路网', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    const before = JSON.stringify(net.toJSON());
    planRoad(net, v(50, -50), v(50, 50));
    expect(JSON.stringify(net.toJSON())).toBe(before);
  });

  it('吸附到已有节点：复用节点', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    const r = addRoad(net, v(100, 0), v(100, 100));
    expect(r.startNodeId).toBe(2);
    expect(net.nodeCount).toBe(3);
    expect(net.getNode(2)!.segments).toEqual([1, 2]);
    expectValid(net);
  });

  it('吸附到路段中间：原路段一分为二（形状不变），生成 T 形', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), { control: v(100, 40) });
    const before = net.getCurve(1)!;
    const r = addRoad(net, v(100, 20), v(100, 120));
    expect(net.getSegment(1)).toBeUndefined();
    expect(net.segmentCount).toBe(3);
    const t = net.getNode(r.startNodeId)!;
    expect(t.segments.length).toBe(3);
    // 两段新曲线拼起来与原曲线重合
    const [a, b] = net.segmentIds().filter((id) => !r.newSegmentIds.includes(id)).map((id) => net.getCurve(id)!);
    expect(a!.length + b!.length).toBeCloseTo(before.length, 6);
    for (const k of [0.1, 0.5, 0.9]) {
      const p = a!.points[Math.floor(a!.points.length * k)]!;
      // 采样折线本身离真实曲线有几厘米的弦高误差，所以比较的是"点到原曲线采样折线的距离"
      const proj = projectOnPolyline(before.points, before.stations, p).distance;
      expect(proj).toBeLessThan(0.05);
    }
    expectValid(net);
  });

  it('平面交叉：生成路口节点和 4 条路段', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(100, 0));
    const r = addRoad(net, v(0, -100), v(0, 100));
    expect(net.nodeCount).toBe(5);
    expect(net.segmentCount).toBe(4);
    expect(r.newSegmentIds.length).toBe(2);
    const center = net.nodeIds().map((id) => net.getNode(id)!).find((n) => n.segments.length === 4)!;
    expect(center.position.x).toBeCloseTo(0, 9);
    expect(center.position.y).toBeCloseTo(0, 9);
    expectValid(net);
  });

  it('高差 6 m：立体交叉，不生成节点', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(100, 0));
    addRoad(net, v(0, -150), v(0, 150), { z0: 6, z1: 6 });
    expect(net.nodeCount).toBe(4);
    expect(net.segmentCount).toBe(2);
    expectValid(net);
  });

  it('高差 3 m：净空不足', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(100, 0));
    expectError(planRoad(net, v(0, -100), v(0, 100), { z0: 3, z1: 3 }), /净空不足/);
  });

  it('高差 < 1 m 视为平面交叉（节点取已有路段的高程）', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(100, 0));
    addRoad(net, v(0, -100), v(0, 100), { z0: 0.5, z1: 0.5 });
    expect(net.nodeCount).toBe(5);
    const center = net.nodeIds().map((id) => net.getNode(id)!).find((n) => n.segments.length === 4)!;
    expect(center.elevation).toBe(0);
    expectValid(net);
  });

  it('路太短', () => {
    expectError(planRoad(new RoadNetwork(), v(0, 0), v(5, 0)), /路段长度不足 8 m/);
  });

  it('坡度：> 6% 警告，> 12% 报错', () => {
    const net = new RoadNetwork();
    const warn = planRoad(net, v(0, 0), v(100, 0), { z0: 0, z1: 8 });
    expect(warn.ok).toBe(true);
    // 城市道路按 CJJ 37 表 6.3.1 对照，不再是统一的 6%
    expect(warn.warnings.join()).toMatch(/纵坡 8\.0%/);
    expectError(planRoad(net, v(0, 0), v(100, 0), { z0: 0, z1: 13 }), /纵坡超过 12%/);
  });

  it('夹角太小', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    const a = (10 * Math.PI) / 180;
    expectError(planRoad(net, v(0, 0), v(100 * Math.cos(a), 100 * Math.sin(a))), /与已有道路夹角过小/);
  });

  it('一条路穿过多条路：每个交点都生成路口', () => {
    const net = new RoadNetwork();
    for (const x of [-100, 0, 100]) addRoad(net, v(x, -100), v(x, 100));
    const r = addRoad(net, v(-200, 0), v(200, 0));
    expect(r.newSegmentIds.length).toBe(4);
    expect(net.segmentCount).toBe(6 + 4);
    expect(net.nodeIds().filter((id) => net.getNode(id)!.segments.length === 4).length).toBe(3);
    expectValid(net);
  });

  it('新路正好穿过已有节点：复用该节点', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(0, 0));
    addRoad(net, v(0, 0), v(0, 100));
    // 节点 (0,0) 是 L 形拐角；新路从它中间穿过
    const r = addRoad(net, v(-70, -70), v(70, 70));
    const corner = net.nodeIds().map((id) => net.getNode(id)!).find((n) => n.position.x === 0 && n.position.y === 0)!;
    expect(corner.segments.length).toBe(4);
    expect(r.newSegmentIds.length).toBe(2);
    expect(net.nodeCount).toBe(5);
    expectValid(net);
  });

  it('交点离已有节点 ≤ 3 m 时复用节点，端点离路口 3–8 m 时并入路口', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0));
    const ok = addRoad(net, v(2, -100), v(2, 100));
    expect(net.getNode(1)!.segments.length).toBe(3);
    expect(ok.newSegmentIds.length).toBe(2);
    // 新路端点落在东西向道路上、离路口 5 m：并入路口，不切出 5 m 的短路段
    const net2 = new RoadNetwork();
    addRoad(net2, v(0, 0), v(200, 0));
    addRoad(net2, v(0, 0), v(-200, 0));
    addRoad(net2, v(0, 0), v(0, 100));
    const r = planRoad(net2, v(5, -100), v(5, 0));
    expect(r.ok).toBe(true);
    if (r.ok) net2.applyChangeset(r.changeset, 'forward');
    const junction = net2.nodeIds().map((id) => net2.getNode(id)!).find((n) => Math.abs(n.position.x) < 1e-6 && Math.abs(n.position.y) < 1e-6)!;
    expect(junction.segments.length).toBe(4);
    expect(net2.nodeIds().some((id) => Math.abs(net2.getNode(id)!.position.x - 5) < 1e-6 && Math.abs(net2.getNode(id)!.position.y) < 1e-6)).toBe(false);
  });

  it('曲线路两次穿过同一条路', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(200, 0));
    const r = addRoad(net, v(-100, -60), v(100, -60), { control: v(0, 120) });
    expect(r.newSegmentIds.length).toBe(3);
    expect(net.segmentCount).toBe(3 + 3);
    expectValid(net);
  });

  it('与已有道路平行且太近：路面会重叠', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0));
    // collector-4 宽 24 m：中心线相距 15 m 路面重叠；相距 32 m 时红线之间正好空一格
    expectError(planRoad(net, v(0, 15), v(200, 15)), /与相邻道路路面重叠/);
    expect(planRoad(net, v(0, 32), v(200, 32)).ok).toBe(true);
  });

  it('与已有道路共线重叠', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0));
    expect(planRoad(net, v(50, 0), v(150, 0)).ok).toBe(false);
  });

  it('弯道半径太小', () => {
    expectError(planRoad(new RoadNetwork(), v(0, 0), v(30, 0), { control: v(15, 80), cs: 'arterial-3board-6' }), /转弯半径不足/);
  });

  it('路口放不下：两个路口太近', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(100, 0), { cs: 'arterial-3board-6' });
    addRoad(net, v(0, 0), v(0, 100), { cs: 'arterial-3board-6' });
    // 第二个 T 形离第一个只有 30 m，宽路口的退让放不下
    expectError(planRoad(net, v(30, 0), v(30, -100), { cs: 'arterial-3board-6' }), /放不下|间距不足/);
  });

  it('起点太深报错；横断面不存在报错', () => {
    expectError(planRoad(new RoadNetwork(), v(0, 0), v(100, 0), { z0: -21, z1: 0 }), /离地不能低于 -20 m/);
    expectError(planRoad(new RoadNetwork(), v(0, 0), v(100, 0), { cs: 'nope' }), /横断面/);
  });

  it('所有预设都能修路并通过几何检查', () => {
    const net = new RoadNetwork();
    BUILTIN_CROSS_SECTIONS.forEach((cs, i) => addRoad(net, v(0, i * 80), v(200, i * 80), { cs: cs.id }));
    expectValid(net);
  });

  it('确定性：同样的请求得到完全相同的变更集', () => {
    const mk = () => {
      const net = new RoadNetwork();
      addRoad(net, v(-100, 0), v(100, 0));
      return planAddRoad(net, {
        start: { kind: 'point', position: v(-30, -80) },
        end: { kind: 'point', position: v(40, 90) },
        control: v(60, 0),
        crossSectionId: 'local-2',
        startElevation: 0,
        endElevation: 0,
      });
    };
    expect(JSON.stringify(mk())).toBe(JSON.stringify(mk()));
  });
});

describe('接缝和断头附近接路（路段另一端不需要退让）', () => {
  /** collector-4 的路分两次画，在 x = 100 处留下延续节点。 */
  function seamRoad(): RoadNetwork {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    addRoad(net, v(100, 0), v(200, 0), { mergeSeams: false });
    return net;
  }

  /** 从路段上弧长 s 处垂直向左接一条路。 */
  function branchAt(net: RoadNetwork, sid: number, s: number, cs: string) {
    const f = frameAt(net.getCurve(sid)!, s);
    const end = { x: f.point.x - f.tangent.y * 80, y: f.point.y + f.tangent.x * 80 };
    return planAddRoad(net, {
      start: { kind: 'segment', segmentId: sid, t: f.t },
      end: { kind: 'point', position: end },
      control: null,
      crossSectionId: cs,
      startElevation: 0,
      endElevation: 0,
    });
  }

  it('接缝东边 10–18 m 处接 local-2 丁字路都成功', () => {
    for (const d of [10, 12, 15, 18]) {
      const net = seamRoad();
      const r = addRoad(net, v(100 + d, 0), v(100 + d, 80), { cs: 'local-2' });
      expect(net.getNode(r.startNodeId)!.segments.length).toBe(3);
      expectValid(net);
    }
  });

  it('必需退让是新路半宽 + 0.5 m，只受整段长度限制：8.5 m 处 local-2（宽 16 m）放不下，ramp-1（宽 8 m）放得下', () => {
    // 接缝合不成一段（两边限速不同）时放不下；能合成时规划先合掉接缝（M5-P19），放得下
    const fixed = seamRoad();
    const east = fixed.segmentIds().find((id) => fixed.getCurve(id)!.bezier.p0.x === 100)!;
    const before = fixed.getSegment(east)!;
    fixed.applyChangeset({ nodes: { added: [], removed: [], modified: [] }, segments: { added: [], removed: [], modified: [{ before, after: { ...before, speedLimitKmh: 33 } }] }, splits: [], tempSegments: [] }, 'forward');
    expectError(planRoad(fixed, v(108.5, 0), v(108.5, 80), { cs: 'local-2' }), /空间不足/);
    expect(planRoad(seamRoad(), v(108.5, 0), v(108.5, 80), { cs: 'local-2' }).ok).toBe(true);
    const net = seamRoad();
    addRoad(net, v(108.5, 0), v(108.5, 80), { cs: 'ramp-1' });
    expectValid(net);
  });

  it('宽路 arterial-3board-6（宽 40 m）离接缝 25 m 接路成功', () => {
    const net = seamRoad();
    addRoad(net, v(125, 0), v(125, 100), { cs: 'arterial-3board-6' });
    expectValid(net);
  });

  it('直路与弯道相接的接缝两侧 18 m 处接路成功', () => {
    for (const side of ['straight', 'curved'] as const) {
      const net = new RoadNetwork();
      addRoad(net, v(0, 0), v(100, 0));
      // 弯道起点切向朝东，与直路构成延续
      addRoad(net, v(100, 0), v(200, 60), { control: v(150, 0) });
      const seam = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
      expect(new GeometryCache(net).getJunction(seam)!.kind).toBe('continuation');
      const straight = net.segmentIds().find((id) => net.getCurve(id)!.bezier.p3.x === 100)!;
      const curved = net.segmentIds().find((id) => id !== straight)!;
      const r =
        side === 'straight'
          ? branchAt(net, straight, net.getCurve(straight)!.length - 18, 'local-2')
          : branchAt(net, curved, 18, 'local-2');
      expect(r.ok).toBe(true);
      if (r.ok) net.applyChangeset(r.changeset, 'forward');
      expectValid(net);
    }
  });

  it('折角 5° 的接缝：斜接在路段方向上占去的长度计入上限', () => {
    const ang = (5 * Math.PI) / 180;
    const build = (cs: string) => {
      const net = new RoadNetwork();
      addRoad(net, v(0, 0), v(100, 0), { cs });
      addRoad(net, v(100, 0), v(100 + 150 * Math.cos(ang), 150 * Math.sin(ang)), { cs });
      const seam = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
      expect(new GeometryCache(net).getJunction(seam)!.kind).toBe('continuation');
      return net;
    };
    // collector-4 半宽 12 m：转角路缘弧起点离节点 16 m，17 m 处上限 = 17 − 1 − 12 × tan(2.5°) ≈ 15.48 m，放不下；18 m 处放得下
    expectError(planRoad(build('collector-4'), v(83, 0), v(83, -80), { cs: 'local-2' }), /空间不足/);
    const net = build('collector-4');
    addRoad(net, v(82, 0), v(82, -80), { cs: 'local-2' });
    expectValid(net);
    // 最宽的 arterial-4board-8（半宽 28 m，斜接占去约 1.22 m；弧起点 26 m）
    const wide = build('arterial-4board-8');
    addRoad(wide, v(70, 0), v(70, -80), { cs: 'local-2' });
    expectValid(wide);
  });

  it('离断头 18 m 以外接路成功（转角路缘弧起点离节点 16 m，上限 = 长度 − 1 m）', () => {
    for (const d of [18, 20, 25]) {
      const net = new RoadNetwork();
      addRoad(net, v(0, 0), v(100, 0));
      addRoad(net, v(100 - d, 0), v(100 - d, 80), { cs: 'local-2' });
      expectValid(net);
    }
  });

  it('丁字路口离接缝 12 m 建好后，在接缝处再接路：接缝成了路口，12 m 路段两端都要退让，报错', () => {
    const net = seamRoad();
    addRoad(net, v(112, 0), v(112, 80), { cs: 'local-2' });
    expectError(planRoad(net, v(100, 0), v(100, -80), { cs: 'local-2' }), /间距不足/);
    // 接缝处接窄路 ramp-1（半宽 4 m）：接缝自己的东臂只需退让 4.5 m ≤ 12 × 45%，
    // 放不下的是相邻丁字路口的西臂（必需 8.5 m），要靠检查相邻节点发现
    expectError(planRoad(net, v(100, 0), v(100, -80), { cs: 'ramp-1' }), /间距不足/);
  });

  it('先在接缝处接路，再在 12 m 处接丁字路：报错', () => {
    const net = seamRoad();
    addRoad(net, v(100, 0), v(100, -80), { cs: 'local-2' });
    expectError(planRoad(net, v(112, 0), v(112, 80), { cs: 'local-2' }), /间距不足/);
  });
});

describe('planRemoveSegment', () => {
  it('删除路段并删除孤立节点；撤销后恢复', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(100, 0));
    addRoad(net, v(0, 0), v(0, 100));
    const before = JSON.stringify(net.contentJSON());
    const stem = net.segmentIds().find((id) => net.getSegment(id)!.crossSectionId && net.getNode(net.getSegment(id)!.end)!.position.y === 100)!;
    const r = planRemoveSegment(net, stem);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    // 剩下的两段在原 T 形节点处直通，合成一段，不留接缝
    expect(net.segmentCount).toBe(1);
    expect(net.nodeCount).toBe(2);
    const cache = new GeometryCache(net);
    for (const id of net.nodeIds()) expect(cache.getJunction(id)!.kind).toBe('dead-end');
    net.applyChangeset(r.changeset, 'backward');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('不存在的路段报错', () => {
    expect(planRemoveSegment(new RoadNetwork(), 42).ok).toBe(false);
  });
});

describe('planRemoveRoads（拖选拆除）', () => {
  /** 十字路口：四条臂各一段，节点 1 在中心。 */
  function cross() {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(100, 0));
    addRoad(net, v(0, -100), v(0, 100));
    return net;
  }

  it('一次拆相邻的两条臂：一个变更集，撤销逐字还原，剩下的两条臂合成一段', () => {
    const net = cross();
    const before = JSON.stringify(net.contentJSON());
    const arms = net.segmentIds();
    expect(arms.length).toBe(4);
    const r = planRemoveRoads(net, arms.slice(0, 2));
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expectValid(net);
    expect(net.segmentIds().some((id) => arms.slice(0, 2).includes(id))).toBe(false);
    expect(net.segmentCount).toBe(1);
    net.applyChangeset(r.changeset, 'backward');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('选中接缝两侧的两段（单拆会让后一段的 id 被合并掉）：都拆掉，不报路段不存在', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(0, 0));
    addRoad(net, v(0, 0), v(100, 0));
    addRoad(net, v(0, 0), v(0, 100));
    const [a, b] = net.segmentIds();
    const r = planRemoveRoads(net, [a!, b!]);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expectValid(net);
    expect(net.segmentCount).toBe(1);
  });

  it('全拆光；只选一段与 planRemoveSegment 一致；不存在的 id 跳过', () => {
    const net = cross();
    const all = planRemoveRoads(net, net.segmentIds());
    if (!all.ok) throw new Error(all.errors.join('；'));
    net.applyChangeset(all.changeset, 'forward');
    expect(net.segmentCount).toBe(0);
    expect(net.nodeCount).toBe(0);
    const net2 = cross();
    const id = net2.segmentIds()[0]!;
    const one = planRemoveRoads(net2, [id, 999]);
    const ref = planRemoveSegment(net2, id);
    expect(one.ok && ref.ok && JSON.stringify(one.changeset)).toBe(ref.ok && JSON.stringify(ref.changeset));
    expect(planRemoveRoads(net2, [999]).ok).toBe(false);
  });
});

describe('findSnap', () => {
  const net = new RoadNetwork();
  addRoad(net, v(0, 0), v(100, 0));
  addRoad(net, v(0, 50), v(100, 50), { z0: 8, z1: 8 });

  it('节点优先于路段', () => {
    const s = findSnap(net, v(3, 1), 5);
    expect(s?.target).toEqual({ kind: 'node', nodeId: 1 });
  });
  it('路段上的投影点', () => {
    const s = findSnap(net, v(40, 2), 5);
    expect(s?.target.kind).toBe('segment');
    if (s?.target.kind === 'segment') expect(s.target.t).toBeCloseTo(0.4, 6);
    expect(s?.position.y).toBeCloseTo(0, 9);
  });
  it('给了高程只吸附高差 ≤ 1 m 的对象', () => {
    expect(findSnap(net, v(40, 2), 5, 8)).toBeNull();
    expect(findSnap(net, v(40, 48), 5, 8)?.target.kind).toBe('segment');
    expect(findSnap(net, v(40, 48), 5, 0)).toBeNull();
  });
  it('范围外返回 null', () => {
    expect(findSnap(net, v(40, 20), 5)).toBeNull();
  });
});

describe('computeRoadPreview', () => {
  it('不依赖路网，直接给出路段几何（无退让）', () => {
    const cs = BUILTIN_CROSS_SECTIONS.find((c) => c.id === 'collector-4')!;
    const g = computeRoadPreview({ start: v(0, 0), end: v(100, 0), control: v(50, 30), crossSection: cs, startElevation: 0, endElevation: 5, ground: FLAT_GROUND });
    expect(g.startCutback).toBe(0);
    expect(g.endCutback).toBe(0);
    // 人行道、非机动车道、4 条机动车道、非机动车道、人行道
    expect(g.surfaces.length).toBe(8);
    expect(g.lanes.length).toBe(6);
    const pts = g.centerline.points;
    expect(pts[0]).toEqual({ x: 0, y: 0, z: 0 });
    expect(pts[pts.length - 1]).toEqual({ x: 100, y: 0, z: 5 });
    expect(g.markings.some((m) => m.kind === 'stop-line')).toBe(false);
  });

  it('桥墩按离地高度放：地面抬高到路面高程时没有桥墩', () => {
    const cs = BUILTIN_CROSS_SECTIONS.find((c) => c.id === 'collector-4')!;
    const req = { start: v(0, 0), end: v(200, 0), crossSection: cs, startElevation: 8, endElevation: 8 };
    expect(computeRoadPreview({ ...req, ground: FLAT_GROUND }).piers.length).toBeGreaterThan(0);
    expect(computeRoadPreview({ ...req, ground: raisedGround(8) }).piers).toEqual([]);
  });

  it('地形上贴地：虚影与建成后的路面高程逐点相同，没有桥墩和隧道', () => {
    const ground = hillyGround(6, 500);
    const net = new RoadNetwork(ground);
    const a = v(-200, 0);
    const b = v(200, 0);
    const z0 = ground.heightAt(a.x, a.y);
    const z1 = ground.heightAt(b.x, b.y);
    const r = planRoad(net, a, b, { z0, z1, profile: 'terrain' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    const cs = net.getCrossSection('collector-4')!;
    const built = new GeometryCache(net).getSegment(net.segmentIds()[0]!)!;
    const preview = computeRoadPreview({ start: a, end: b, control: null, crossSection: cs, startElevation: z0, endElevation: z1, ground, profile: 'terrain' });
    expect(built.onGround).toBe(true);
    expect(preview.onGround).toBe(true);
    expect(preview.piers).toEqual([]);
    expect(preview.tunnel).toBeUndefined();
    // 虚影不做路口退让，路段两端是断头：与建成路段同一组采样点，路面高程逐点相同
    expect(preview.centerline.points.length).toBe(built.centerline.points.length);
    preview.centerline.points.forEach((p, i) => {
      const q = built.centerline.points[i]!;
      expect(q.x).toBeCloseTo(p.x, 9);
      expect(q.y).toBeCloseTo(p.y, 9);
      expect(q.z).toBeCloseTo(p.z, 9);
    });
    // 与直线剖面明显不同（确实是贴地，而不是碰巧两端连线）
    const line = computeRoadPreview({ start: a, end: b, control: null, crossSection: cs, startElevation: z0, endElevation: z1, ground });
    expect(Math.max(...preview.centerline.points.map((p, i) => Math.abs(p.z - line.centerline.points[i]!.z)))).toBeGreaterThan(1);
  });
});
