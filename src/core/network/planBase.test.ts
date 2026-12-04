import { describe, expect, it } from 'vitest';
import { type Changeset, cloneSegment, combineChangesets } from '../commands/Changeset';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { addRoad, planRoad, roadRequest, v } from '../testing/scenarios';
import { planDualCarriageway } from './parallelRoad';
import { planAddRoad } from './operations';
import { extendBase, networkBase, urbanRunWarnings } from './planBase';
import { RoadNetwork } from './RoadNetwork';
import { EXPRESSWAY_AT_GRADE_ADVICE, EXPRESSWAY_AT_GRADE_MESSAGE } from './rules';
import type { RoadSegment } from './types';
import { validateNetwork } from './validate';

function expectValid(net: RoadNetwork) {
  expect(validateNetwork(net)).toEqual([]);
  expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
}

function expectAtGrade(r: ReturnType<typeof planRoad>) {
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.errors).toContain(EXPRESSWAY_AT_GRADE_MESSAGE);
}

const EXPRESS = { cs: 'expressway-1way-3' };
const HIGHWAY = { cs: 'highway-1way-3' };

describe('规划基座', () => {
  it('在"路网 + 未应用的变更集"上继续规划：id 接着分配，能查到新增路段，与逐次应用的结果逐字相同', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(200, 0));
    const first = planRoad(net, v(0, -100), v(0, 100));
    if (!first.ok) throw new Error(first.errors.join('；'));
    const base = extendBase(networkBase(net), first.changeset);
    expect(base.peekNextNodeId()).toBe(net.peekNextNodeId() + 3);
    expect(base.peekNextSegmentId()).toBeGreaterThan(Math.max(...first.changeset.segments.added.map((s) => s.id)));
    // 被切开的东西向路段不在基座里，切出来的新路段能查到
    const box = { minX: -150, minY: -5, maxX: -100, maxY: 5 };
    const found = base.querySegments(box);
    expect(found).not.toContain(1);
    expect(found.length).toBe(1);
    expect(first.changeset.segments.added.map((s) => s.id)).toContain(found[0]);

    // 第二条路穿过第一条（还没应用）：生成路口
    const second = planAddRoad(base, {
      start: { kind: 'point', position: v(-100, -50) },
      end: { kind: 'point', position: v(100, 50) },
      crossSectionId: 'collector-4',
      startElevation: 0,
      endElevation: 0,
    });
    if (!second.ok) throw new Error(second.errors.join('；'));
    const combined = combineChangesets(first.changeset, second.changeset);

    // 逐次应用（每次在路网上重新规划）与一次应用合成的变更集结果相同
    const seq = new RoadNetwork();
    addRoad(seq, v(-200, 0), v(200, 0));
    addRoad(seq, v(0, -100), v(0, 100));
    addRoad(seq, v(-100, -50), v(100, 50));
    net.applyChangeset(combined, 'forward');
    expect(JSON.stringify(net.toJSON())).toBe(JSON.stringify(seq.toJSON()));
    expectValid(net);
    net.applyChangeset(combined, 'backward');
    expect(net.segmentCount).toBe(1);
  });

  it('规划时右侧的附加车道计入路面宽度（左右不对称）', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0), EXPRESS);
    // 第 1 段加一条满宽附加车道（规划基座里的未应用修改；数据层认附加车道之前不能应用到路网）
    const seg = net.getSegment(1)! as RoadSegment;
    const withAux: Changeset = {
      nodes: { added: [], removed: [], modified: [] },
      segments: { added: [], removed: [], modified: [{ before: cloneSegment(seg), after: { ...cloneSegment(seg), auxLanes: [{ width: 3.75 }] } }] },
    };
    const base = extendBase(networkBase(net), withAux);
    // 单幅 3 车道半宽 8 m，local-2 半宽 8 m，两侧各留 0.5 m：中心线相距 17.6 m 放得下
    const side = (y: number) =>
      planAddRoad(base, {
        start: { kind: 'point', position: v(0, y) },
        end: { kind: 'point', position: v(300, y) },
        crossSectionId: 'local-2',
        startElevation: 0,
        endElevation: 0,
      });
    expect(side(17.6).ok).toBe(true); // 左侧（北）不受附加车道影响
    expect(side(-17.6).ok).toBe(false); // 右侧（南）多了 3.75 m
    expect(side(-17.6 - 3.75).ok).toBe(true);
    // 在路网本身上规划：两侧都放得下
    expect(planRoad(net, v(0, -17.6), v(300, -17.6), { cs: 'local-2' }).ok).toBe(true);
  });
});

describe('高速公路禁止平交、快速路平交给建议', () => {
  it('普通道路穿过高速公路：拒绝', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0), HIGHWAY);
    expectAtGrade(planRoad(net, v(150, -100), v(150, 100)));
  });

  it('普通道路端点吸到高速公路路段中间（丁字）：拒绝', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0), HIGHWAY);
    expectAtGrade(planRoad(net, v(150, 0), v(150, 100)));
  });

  it('端点吸到高速公路节点使它成为路口：拒绝；高速公路尽头与其他道路组成 2 条臂的等级过渡：允许', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), HIGHWAY);
    addRoad(net, v(200, 0), v(400, 0), HIGHWAY);
    expectAtGrade(planRoad(net, v(200, 0), v(200, 150)));
    expectAtGrade(planRoad(net, v(200, 0), v(300, 150), HIGHWAY));
    addRoad(net, v(400, 0), v(600, 0), { cs: 'arterial-4board-6' });
    addRoad(net, v(-200, 0), v(0, 0), { cs: 'collector-4' });
    expectValid(net);
  });

  it('新修的高速公路与已有道路同层相交：拒绝；高架跨过：允许', () => {
    const net = new RoadNetwork();
    addRoad(net, v(150, -150), v(150, 150), { cs: 'collector-4' });
    expectAtGrade(planRoad(net, v(0, 0), v(300, 0), HIGHWAY));
    expectAtGrade(planRoad(net, v(0, 0), v(150, 0), HIGHWAY));
    addRoad(net, v(0, 0), v(300, 0), { ...HIGHWAY, z0: 8 });
    expectValid(net);
  });

  it('普通道路穿过单幅快速路：允许，给建议，路口自动装灯', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0), EXPRESS);
    const r = planAddRoad(net, roadRequest(net, v(150, -100), v(150, 100)));
    expect(r.ok).toBe(true);
    expect(r.warnings).toContain(EXPRESSWAY_AT_GRADE_ADVICE);
  });

  it('快速路尽头接普通道路（2 条臂）不给建议', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), EXPRESS);
    const r = planRoad(net, v(200, 0), v(400, 0), { cs: 'arterial-4board-6' });
    expect(r.ok).toBe(true);
    expect(r.warnings).not.toContain(EXPRESSWAY_AT_GRADE_ADVICE);
  });

  it('新修的单幅快速路与已有道路同层相交：允许，给建议', () => {
    const net = new RoadNetwork();
    addRoad(net, v(150, -150), v(150, 150), { cs: 'collector-4' });
    const r = planRoad(net, v(0, 0), v(300, 0), EXPRESS);
    expect(r.ok).toBe(true);
    expect(r.warnings).toContain(EXPRESSWAY_AT_GRADE_ADVICE);
  });

  it('旧存档已有的平交不给建议：切分它的臂（臂数不变）；再加一条臂给建议', () => {
    // 先用普通道路修出十字路口，再把东西向路段改成单幅快速路，模拟旧存档里已有的平交
    const build = new RoadNetwork();
    addRoad(build, v(-200, 0), v(200, 0), { cs: 'local-2' });
    addRoad(build, v(0, -200), v(0, 200), { cs: 'local-2' });
    const json = build.toJSON();
    for (const s of json.segments) {
      const a = json.nodes.find((n) => n.id === s.start)!;
      const b = json.nodes.find((n) => n.id === s.end)!;
      if (a.y === 0 && b.y === 0) (s as { crossSectionId: string }).crossSectionId = 'expressway-1way-3';
    }
    const net = RoadNetwork.fromJSON(json);
    expect(validateNetwork(net)).toEqual([]);
    const split = planRoad(net, v(-100, -120), v(100, -120), { cs: 'local-2' });
    expect(split.ok).toBe(true);
    expect(split.warnings).not.toContain(EXPRESSWAY_AT_GRADE_ADVICE);
    const more = planRoad(net, v(0, 0), v(-150, 150), { cs: 'local-2' });
    expect(more.ok).toBe(true);
    expect(more.warnings).toContain(EXPRESSWAY_AT_GRADE_ADVICE);
  });

  it('提示信息', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0), HIGHWAY);
    const r = planAddRoad(net, roadRequest(net, v(150, -100), v(150, 100)));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toEqual(['高速公路不能与其他道路平面相交，请修高架或下穿；接入用匝道工具']);
  });
});

describe('护栏贴护栏', () => {
  it('两条单幅快速路贴合（重叠 ≤ 0.05 m）通过，多重叠 0.2 m 被拒', () => {
    for (const [gap, ok] of [
      [16, true],
      [15.96, true],
      [15.8, false],
    ] as const) {
      const net = new RoadNetwork();
      addRoad(net, v(0, 0), v(300, 0), EXPRESS);
      expect(planRoad(net, v(300, gap), v(0, gap), EXPRESS).ok).toBe(ok);
      // 同向并排（接触的一侧分别是右侧护栏和左侧护栏）
      expect(planRoad(net, v(0, -gap), v(300, -gap), EXPRESS).ok).toBe(ok);
    }
  });

  it('外侧不是护栏的路：平行贴合可以，路面真重叠或斜着碰到照常报', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0), EXPRESS);
    // local-2 宽 16 m、最外是人行道：平行贴着快速路护栏可以，压进去 0.5 m 不行
    expect(planRoad(net, v(0, 16), v(300, 16), { cs: 'local-2' }).ok).toBe(true);
    expect(planRoad(net, v(0, 15.5), v(300, 15.5), { cs: 'local-2' }).ok).toBe(false);
    // 斜 15° 碰到快速路边缘：不算贴合
    expect(planRoad(net, v(100, 16 + 200 * Math.tan((15 * Math.PI) / 180)), v(300, 16), { cs: 'local-2' }).ok).toBe(false);
  });

  it('护栏贴护栏的路段十字相交时仍是重叠（立体交叉高差不够）', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0), { ...EXPRESS, z0: 8 });
    const r = planRoad(net, v(150, -150), v(150, 150), { ...EXPRESS, z0: 5 });
    expect(r.ok).toBe(false);
  });
});

describe('线形与规范的对照（只警告不报错）', () => {
  const lineWarnings = (r: { ok: boolean; warnings?: string[] }) => (r.warnings ?? []).filter((w) => w.startsWith('最小半径 ') || w.startsWith('平曲线长度 '));

  it('弯道半径低于极限值：新路照样修成，warnings 里有对照句子', () => {
    const net = new RoadNetwork();
    // 200 m 长的弦、控制点抬高 200 m：最小半径约 50 m，40 km/h 的极限值是 70 m
    const r = planRoad(net, v(0, 0), v(200, 0), { cs: 'collector-4', control: v(100, 200) });
    expect(r.ok).toBe(true);
    const w = lineWarnings(r).find((x) => x.startsWith('最小半径 '));
    expect(w).toContain('低于极限值 70 m（限速 40 km/h）');
    // 只警告：没有错误，变更集能应用
    if (r.ok) net.applyChangeset(r.changeset, 'forward');
    expect(net.segmentCount).toBeGreaterThan(0);
  });

  it('平曲线短于极限值：也是警告，不是错误', () => {
    const net = new RoadNetwork();
    // 60 m 长的弦、控制点抬高 15 m：弧长约 62 m，40 km/h 的极限值是 70 m
    const r = planRoad(net, v(0, 0), v(60, 0), { cs: 'collector-4', control: v(30, 15) });
    expect(r.ok).toBe(true);
    const w = lineWarnings(r).find((x) => x.startsWith('平曲线长度 '));
    expect(w).toContain('低于极限值 70 m（限速 40 km/h）');
  });

  it('半径和平曲线长度都不低于一般值时不提示', () => {
    const net = new RoadNetwork();
    const r = planRoad(net, v(0, 0), v(200, 0), { cs: 'collector-4', control: v(100, 50) });
    expect(r.ok).toBe(true);
    expect(lineWarnings(r)).toEqual([]);
  });

  it('匝道横断面不走城市道路的表：同样的急弯没有城市道路的线形句子', () => {
    const net = new RoadNetwork();
    const r = planRoad(net, v(0, 0), v(200, 0), { cs: 'ramp-1', control: v(100, 200) });
    expect(r.ok).toBe(true);
    expect(lineWarnings(r)).toEqual([]);
  });

  it('双幅修路新路也按城市道路表提示', () => {
    const net = new RoadNetwork();
    // 两幅各自是逐段的三次贝塞尔：半径按每段查，200 m 长、控制点抬高 60 m 的弯道每段都远小于 80 km/h 的极限半径 250 m
    const r = planDualCarriageway(net, { start: v(0, 0), end: v(200, 0), crossSectionId: 'expressway-1way-2', startElevation: 0, endElevation: 0, control: v(100, 60) });
    expect(r.ok).toBe(true);
    expect(lineWarnings(r).some((w) => w.startsWith('最小半径 ') && w.includes('低于极限值 250 m（限速 80 km/h）'))).toBe(true);
  });

  it('平曲线长度按整条弯道算：双幅路每幅由多段曲线拼成、弯道被路口切开，都不按单段报短', () => {
    // 双幅：弧长约 550 m、半径约 500 m 的弯道，每幅拆成约 70 m 的多段；80 km/h 的极限值 140 m
    const dual = planDualCarriageway(new RoadNetwork(), { start: v(560, 0), end: v(1040, 240), crossSectionId: 'expressway-1way-3', startElevation: 8, endElevation: 8, control: v(880, 0) });
    expect(dual.ok).toBe(true);
    expect(lineWarnings(dual).filter((w) => w.startsWith('平曲线长度 '))).toEqual([]);
    // 单幅：已有的路从弯道中间穿过，新路被切成两段，每段约 50 m（短于 40 km/h 的极限值 70 m），整条约 100.7 m
    const net = new RoadNetwork();
    addRoad(net, v(50, -100), v(50, 100));
    const r = planRoad(net, v(0, 0), v(100, 0), { cs: 'collector-4', control: v(50, 10) });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.newSegmentIds.length).toBe(2);
    expect(lineWarnings(r).filter((w) => w.startsWith('平曲线长度 '))).toEqual(['平曲线长度 100.7 m，低于一般值 110 m（限速 40 km/h）']);
  });

  it('一串弯道的第一段方向与修路方向相反（合成接缝后）也接得上', () => {
    // 路段方向 100 → 50 → 0，按修路方向 0 → 100 排列：第一段的 end 不是与第二段相接的节点
    const net = new RoadNetwork();
    addRoad(net, v(100, 0), v(0, 0), { cs: 'collector-4', control: v(50, 10) });
    addRoad(net, v(50, -100), v(50, 100));
    const curved = net.segmentIds().filter((id) => net.getCurve(id)!.maxCurvature > 1e-9);
    const west = curved.find((id) => net.getCurve(id)!.bounds.minX < 1)!;
    const east = curved.find((id) => id !== west)!;
    expect(urbanRunWarnings(net, [west, east])).toEqual(['平曲线长度 100.7 m，低于一般值 110 m（限速 40 km/h）']);
  });
});
