import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { planSetJunctionControl } from '../../core/network/controlOperations';
import { signalTemplate } from '../../core/geometry/junctionControl';
import type { SignalState } from '../../core/geometry/signalState';
import { type JunctionGeometry, isIntersection } from '../../core/geometry/types';
import type { Vec2, Vec3 } from '../../core/math/types';
import type { NodeId, SignalPlan } from '../../core/network/types';
import { armAt, junctionFrom } from '../../core/testing/junctions';
import { SCENARIOS, type ScenarioName, buildScenario } from '../../core/testing/scenarios';
import { ACCEPT, scenariosInTier } from '../../core/testing/tier';
import {
  type SignalHeadPlacement,
  convexOverlap,
  groupLights,
  headAnchor,
  headFootprint,
  lampGroups,
  signalHeadPlacements,
} from './signalHeads';
import { NEAR_POLE_BACK, NEAR_SIDE_DISTANCE, approachPoleOptions } from './signalPoles';

function setup(name: ScenarioName) {
  const net = buildScenario(name);
  const geo = new GeometryCache(net);
  const node: NodeId = net.nodeIds().find((id) => net.getNode(id)!.segments.length >= 3)!;
  const j = geo.getJunction(node)!;
  const segmentOf = (id: number) => geo.getSegment(id);
  return { geo, j, segmentOf };
}

function planOf(j: JunctionGeometry): SignalPlan {
  if (j.control?.kind !== 'signal') throw new Error('不是信号路口');
  return j.control.plan;
}

const kinds = (j: JunctionGeometry, plan: SignalPlan, deg: number) => lampGroups(j, plan, armAt(j, deg)).map((g) => g.kind);

describe('信号灯的灯组（GB 14886 表 5、表 6）', () => {
  it('两相位（左转与直行同时放行）：每个进口一组圆形灯，左转跟随圆形灯', () => {
    const { j } = setup('cross');
    const plan = planOf(j);
    for (const deg of [0, 90, 180, 270]) expect(kinds(j, plan, deg)).toEqual(['circle']);
  });

  it('四相位（左转单独放行）：左转箭头灯组加圆形灯组，从左到右', () => {
    const { j } = setup('cross');
    const plan = signalTemplate('fourPhase', j)!;
    for (const deg of [0, 90, 180, 270]) expect(kinds(j, plan, deg)).toEqual(['left', 'circle']);
  });

  it('右转受灯控：再加右转箭头灯组；圆形灯与箭头灯同时为绿时箭头灯全灭', () => {
    const { j } = setup('cross');
    const south = armAt(j, 270);
    const plan = signalTemplate('fourPhase', j, { controlledRight: [south] })!;
    const groups = lampGroups(j, plan, south);
    expect(groups.map((g) => g.kind)).toEqual(['left', 'circle', 'right']);
    const seen = new Set<string>();
    for (let phase = 0; phase < plan.phases.length; phase++) {
      for (const stage of ['green', 'yellow', 'allRed'] as const) {
        const state: SignalState = { phase, stage, elapsed: 0 };
        const [left, circle, right] = groupLights(j, plan, state, groups);
        seen.add(`${left}/${circle}/${right}`);
        // 方向指示灯的绿色单元不与圆形灯的绿色单元同亮
        if (circle === 'green') {
          expect(left).not.toBe('green');
          expect(right).not.toBe('green');
        }
        if (stage === 'allRed') expect([left, circle, right]).toEqual(['red', 'red', 'red']);
      }
    }
    // 直行相位：圆形绿、左转箭头红；左转相位：左转箭头绿、圆形红
    expect(seen).toContain('red/green/off');
    expect(seen).toContain('green/red/red');
    expect(groupLights(j, plan, null, groups)).toEqual(['off', 'off', 'off']);
  });

  it('T 形路口的支路没有直行：圆形灯管左转', () => {
    const { j } = setup('tee');
    const plan = signalTemplate('tee', j)!;
    expect(kinds(j, plan, 90)).toEqual(['circle']);
    const g = lampGroups(j, plan, armAt(j, 90))[0]!;
    expect(g.movements.map((i) => j.movements[i]!.turn)).toEqual(['left']);
  });
});

describe('信号灯杆的位置（GB 14886 第 7 节、附录 F）', () => {
  it('十字路口：每个进口一处，在直行出口的右侧路缘外、离端口 1 m（人行道从端口外开始时退到人行道起点以外），悬臂伸到出口车道上方，灯面朝进口', () => {
    const { j, segmentOf } = setup('cross');
    const heads = signalHeadPlacements(j, planOf(j), segmentOf);
    expect(heads).toHaveLength(4);
    // 从南进口（臂朝南）驶来的车：直行出口是北臂，右侧是东
    const fromSouth = heads.find((h) => h.approach === armAt(j, 270))!;
    const north = j.arms.find((a) => a.segmentId === armAt(j, 90))!;
    // 次干路十字的端口（19.7 m）在转角路缘弧起点（19.5 m）外，人行道从端口开始：灯杆离端口 1 m
    expect(north.portCenter.y).toBeCloseTo(19.7, 6);
    expect(fromSouth.base.y).toBeCloseTo(19.7 + 1, 6);
    expect(fromSouth.base.x).toBeGreaterThan(north.carriagewayRight.x);
    expect(fromSouth.base.x).toBeLessThan(north.portRight.x);
    // 悬臂末端在北臂驶离车道（东半幅机动车道）中间的上方
    expect(fromSouth.armEnd!.x).toBeGreaterThan(0);
    expect(fromSouth.armEnd!.x).toBeLessThan(fromSouth.base.x);
    expect(fromSouth.armEnd!.y).toBeCloseTo(fromSouth.base.y, 6);
    // 灯面朝南偏东（对着南进口驶来的车道）
    expect(Math.sin(fromSouth.heading)).toBeLessThan(-0.9);
    // 四处灯杆在四个不同的角
    const corners = new Set(heads.map((h) => `${Math.sign(h.base.x)},${Math.sign(h.base.y)}`));
    expect(corners.size).toBe(4);
  });

  it('人行道从端口外的弧起点开始：灯杆退到人行道起点以外 0.8 m', () => {
    // 三块板主干路接支路：支路臂的转角路缘弧起点离节点 31 m（主干路车行道半宽 16 m + R 15 m），在端口外
    const { net, j: built } = junctionFrom([
      [-200, 0, 200, 0, 'arterial-3board-6'],
      [0, -200, 0, 200, 'local-2'],
    ]);
    const signal = planSetJunctionControl(net, built.nodeId, { kind: 'signal' });
    if (!signal.ok) throw new Error(signal.errors.join('；'));
    net.applyChangeset(signal.changeset, 'forward');
    const geo = new GeometryCache(net);
    const j = geo.getJunction(built.nodeId)!;
    const fromSouth = signalHeadPlacements(j, planOf(j), (id) => geo.getSegment(id)).find((h) => h.approach === armAt(j, 270))!;
    const north = j.arms.find((a) => a.segmentId === armAt(j, 90))!;
    expect(north.portCenter.y).toBeLessThan(31);
    expect(fromSouth.base.y).toBeCloseTo(31 + 0.8, 6);
  });

  it('不再与禁行、让行标志共用立柱：灯杆不在进口道停止线右侧', () => {
    const { j, segmentOf } = setup('cross');
    for (const h of signalHeadPlacements(j, planOf(j), segmentOf)) {
      const arm = j.arms.find((a) => a.segmentId === h.approach)!;
      // 进口右侧的路缘在 portLeft 一侧；灯杆离它远于 5 m
      expect(Math.hypot(h.base.x - arm.carriagewayLeft.x, h.base.y - arm.carriagewayLeft.y)).toBeGreaterThan(5);
    }
  });

  it('三块板：灯杆立在出口机非隔离带上，离端口 1 m', () => {
    const { j, segmentOf } = setup('threeBoard');
    const heads = signalHeadPlacements(j, planOf(j), segmentOf);
    const fromSouth = heads.find((h) => h.approach === armAt(j, 270) && h.armEnd !== null)!;
    // 6 车道机非分隔：3 条机动车道 10.5 m，隔离带 2 m，中心离路中心线 11.5 m
    expect(fromSouth.base.x).toBeCloseTo(11.5, 6);
    const north = j.arms.find((a) => a.segmentId === armAt(j, 90))!;
    expect(fromSouth.base.y).toBeCloseTo(north.portCenter.y + 1, 6);
  });

  it('停止线离出口侧灯头超过 50 m 的进口：进口右侧再加一根柱式灯杆（第 7.4.1.2 c 条）', () => {
    // 南北向三块板主干路穿过东西向 8 车道主干路：南进口停止线到北侧灯头超过 50 m
    const { net, j: built } = junctionFrom([
      [-200, 0, 200, 0, 'arterial-4board-8'],
      [0, -200, 0, 200, 'arterial-3board-6'],
    ]);
    const geo = new GeometryCache(net);
    const j = geo.getJunction(built.nodeId)!;
    const segmentOf = (id: number) => geo.getSegment(id);
    const south = armAt(j, 270);
    const options = approachPoleOptions(j, south, segmentOf)!;
    const a = headAnchor(options.main[0]!);
    expect(Math.hypot(a.x - options.stopLine.x, a.y - options.stopLine.y)).toBeGreaterThan(NEAR_SIDE_DISTANCE);
    const own = signalHeadPlacements(j, planOf(j), segmentOf).filter((h) => h.approach === south);
    expect(own).toHaveLength(2);
    const near = own.find((h) => h.armEnd === null)!;
    const arm = j.arms.find((a) => a.segmentId === south)!;
    // 南进口驶来的车右侧是东，灯杆在南臂东侧的隔离带上、让开停止线后的标志立柱，灯面朝南
    expect(near.base.x).toBeCloseTo(11.5, 6);
    expect(near.base.y).toBeCloseTo(arm.portCenter.y - NEAR_POLE_BACK, 6);
    expect(Math.sin(near.heading)).toBeCloseTo(-1, 6);
  });

  it('十字路口：每个进口只有出口一侧一根灯杆', () => {
    const { j, segmentOf } = setup('cross');
    const heads = signalHeadPlacements(j, planOf(j), segmentOf);
    expect(heads).toHaveLength(4);
    expect(new Set(heads.map((h) => h.approach)).size).toBe(4);
    expect(heads.every((h) => h.armEnd !== null)).toBe(true);
  });

  it('双向六车道的进口、停止线离灯头不到 50 m：不加进口侧灯杆（第 7.3.4 条管的是路段信号灯）', () => {
    const { j, segmentOf } = setup('mixedClass');
    const east = armAt(j, 0);
    expect(segmentOf(east)!.lanes.filter((l) => l.use !== 'bike').length).toBe(6);
    const own = signalHeadPlacements(j, signalTemplate('rotation', j)!, segmentOf).filter((h) => h.approach === east);
    expect(own).toHaveLength(1);
    expect(own[0]!.armEnd).not.toBeNull();
  });

  it('T 形路口：支路进口的灯杆在正对的主路对面路缘后，柱式；主路进口在出口右侧', () => {
    const { j, segmentOf } = setup('tee');
    // 主干路接支路默认不装灯，按 T 形模板装上
    const heads = signalHeadPlacements(j, signalTemplate('tee', j)!, segmentOf);
    const stem = armAt(j, 90);
    const fromStem = heads.filter((h) => h.approach === stem);
    expect(fromStem).toHaveLength(1);
    const h = fromStem[0]!;
    expect(h.armEnd).toBeNull();
    // 支路从北往南驶来，进口车道在西半幅；对面是主路南侧路缘
    expect(h.base.x).toBeLessThan(0);
    expect(h.base.x).toBeGreaterThan(-3.5);
    const southEdge = Math.min(...j.polygon.map((p) => p.y));
    expect(h.base.y).toBeCloseTo(southEdge - 1, 1);
    expect(Math.sin(h.heading)).toBeCloseTo(1, 6);
    // 主路东进口（从东往西）的直行出口是西臂，右侧是北
    const fromEast = heads.find((x) => x.approach === armAt(j, 0) && x.armEnd !== null)!;
    expect(fromEast.base.x).toBeLessThan(0);
    expect(fromEast.base.y).toBeGreaterThan(0);
  });
  // 五岔、Y 形、斜交等路口每个受控进口有灯、灯杆不在路面上，见下面"全部场景和示例城市"
});

describe('信号灯杆的布置检查：灯头不重叠、灯杆不在路面上', () => {
  it('Y 形路口两个进口道直行到同一条臂：出口右侧的悬臂只挂正对着它的那个进口道的灯头', () => {
    const { j, segmentOf } = setup('wye');
    const heads = signalHeadPlacements(j, planOf(j), segmentOf);
    const west = j.arms.find((a) => a.segmentId === armAt(j, 180))!;
    // 东进口（正对西臂）和 30° 方向的进口都直行到西臂；西臂出口右侧（北侧）的悬臂只有东进口的灯头
    const onWestExit = heads.filter((h) => h.armEnd !== null && h.base.x < west.portCenter.x && h.base.y > 0);
    expect(onWestExit.map((h) => h.approach)).toEqual([armAt(j, 0)]);
    const branch = heads.filter((h) => h.approach === armAt(j, 30));
    expect(branch.length).toBeGreaterThanOrEqual(1);
    for (const h of branch) expect(Math.hypot(h.base.x - onWestExit[0]!.base.x, h.base.y - onWestExit[0]!.base.y)).toBeGreaterThan(5);
  });

  // 按场景拆成单独的用例：全部场景合在一条用例里，机器忙时会超过单条超时
  const NAMES = scenariosInTier(Object.keys(SCENARIOS) as ScenarioName[]);
  const junctionCounts = new Map<ScenarioName, number>();
  it.each(NAMES)('%s：同一路口的灯头按实物大小不重叠，灯杆不在路面上，每个受控进口道都有灯', (name) => {
    junctionCounts.set(name, checkSignalHeads(name));
  });

  it('全部场景和示例城市合计检查过的路口数', () => {
    // 只跑这一条用例时，上面的逐场景用例没有跑过，补算
    const junctions = NAMES.reduce((sum, name) => sum + (junctionCounts.get(name) ?? checkSignalHeads(name)), 0);
    // 示例城市、双层道路只在验收档跑（src/core/testing/tier.ts），日常档的场景合计 17 个路口
    expect(junctions).toBeGreaterThan(ACCEPT ? 50 : 15);
  });
});

/** 检查一个场景里每个路口的灯头布置（灯头不重叠、灯杆不在路面上、每个受控进口道都有灯），返回检查过的路口数。 */
function checkSignalHeads(name: ScenarioName): number {
  let junctions = 0;
  const net = buildScenario(name);
  const geo = new GeometryCache(net);
  const segmentOf = (id: number) => geo.getSegment(id);
  const roads = roadAreas(geo);
  for (const id of net.nodeIds()) {
    const j = geo.getJunction(id);
    if (!j || !isIntersection(j)) continue;
    junctions++;
    const arms = j.arms.map((a) => a.segmentId);
    // 自动装的灯；没有自动装灯的路口按单口轮放装上；再加上灯组最多（每个进口三组或两组灯）的方案
    const plans = [
      j.control?.kind === 'signal' ? j.control.plan : signalTemplate('rotation', j),
      signalTemplate('fourPhase', j, { controlledRight: arms }) ?? signalTemplate('rotation', j, { controlledRight: arms }),
    ];
    for (const plan of plans) {
      if (!plan) continue;
      const heads = signalHeadPlacements(j, plan, segmentOf);
      const where = `${name} 节点 ${id}`;
      const controlled = new Set(arms.filter((s) => lampGroups(j, plan, s).length > 0));
      expect(new Set(heads.map((h) => h.approach)), where).toEqual(controlled);
      for (let a = 0; a < heads.length; a++) {
        for (let b = a + 1; b < heads.length; b++) {
          const ha = heads[a]!;
          const hb = heads[b]!;
          const overlap = convexOverlap(headFootprint(ha, ha.groups.length), headFootprint(hb, hb.groups.length));
          expect(overlap, `${where}：进口 ${ha.approach} 与 ${hb.approach} 的灯头重叠`).toBe(false);
        }
      }
      for (const h of heads) expect(onRoad(roads, h), `${where}：进口 ${h.approach} 的灯杆在路面上`).toBe(false);
    }
  }
  return junctions;
}

/** 一块路面：车道（含非机动车道）、画线分隔带的条带四边形和路口车行道多边形。 */
interface RoadArea {
  readonly poly: readonly Vec3[];
  /** 外包框：先用它排除，示例城市有上万块路面。 */
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

function area(poly: readonly Vec3[]): RoadArea {
  const xs = poly.map((p) => p.x);
  const ys = poly.map((p) => p.y);
  return { poly, minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

function roadAreas(geo: GeometryCache): RoadArea[] {
  const out: RoadArea[] = [];
  for (const id of geo.segmentIds()) {
    const g = geo.getSegment(id);
    if (!g) continue;
    for (const s of g.surfaces) {
      const e = s.element;
      if (e.kind === 'sidewalk' || (e.kind === 'median' && e.style !== 'paint')) continue;
      for (let i = 0; i + 1 < s.left.length; i++) out.push(area([s.left[i]!, s.left[i + 1]!, s.right[i + 1]!, s.right[i]!]));
    }
  }
  for (const id of geo.nodeIds()) {
    const j = geo.getJunction(id);
    if (j && j.polygon.length >= 3) out.push(area(j.polygon));
  }
  return out;
}

/** 灯杆底部落在同一高度（高差 1 m 以内）的路面里。 */
function onRoad(roads: readonly RoadArea[], h: SignalHeadPlacement): boolean {
  const p = h.base;
  return roads.some((r) => p.x >= r.minX && p.x <= r.maxX && p.y >= r.minY && p.y <= r.maxY && Math.abs(r.poly[0]!.z - p.z) < 1 && inside(r.poly, p));
}

function inside(poly: readonly Vec2[], p: Vec2): boolean {
  let c = false;
  for (let i = 0, k = poly.length - 1; i < poly.length; k = i++) {
    const a = poly[i]!;
    const b = poly[k]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}
