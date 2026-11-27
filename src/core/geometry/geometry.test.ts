import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planRemoveSegment } from '../network/operations';
import { RoadNetwork } from '../network/RoadNetwork';
import { armAt, junctionFrom } from '../testing/junctions';
import { addRoad, buildScenario, v } from '../testing/scenarios';
import { GeometryCache } from './GeometryCache';
import { checkGeometryInvariants } from './invariants';
import { isMotorUse, laneInfos } from '../network/crossSections';
import { CENTER_DASH, LANE_DASH_FAST, uturnSetting, LANE_DASH_SLOW, SOLID_APPROACH_LENGTH, STOP_LINE_SETBACK, STOP_LINE_WIDTH, UTURN_ZONE_FAR, laneDash } from './constants';
import { stopMarkingHalfDepth } from './controlMarkings';
import { type JunctionGeometry, type LaneConnection, type Marking, type MarkingKind, isIntersection } from './types';

function junctionsOfKind(net: RoadNetwork, cache: GeometryCache, kind: JunctionGeometry['kind']): JunctionGeometry[] {
  return net
    .nodeIds()
    .map((id) => cache.getJunction(id)!)
    .filter((j) => j.kind === kind);
}

/** 只看机动车道之间的连接（预设带非机动车道，非机动车道另有自己的连接）。 */
function motorConnections(net: RoadNetwork, j: JunctionGeometry): LaneConnection[] {
  return j.connections.filter((c) => {
    const cs = net.getCrossSection(net.getSegment(c.from.segment)!.crossSectionId)!;
    return isMotorUse(laneInfos(cs)[c.from.laneIndex]!.use);
  });
}

describe('场景结构', () => {
  it('延续：没有多边形，车道一对一相连，路面在节点处严丝合缝', () => {
    const net = buildScenario('continuation');
    const cache = new GeometryCache(net);
    const [j] = junctionsOfKind(net, cache, 'continuation');
    expect(j).toBeDefined();
    expect(j!.polygon).toEqual([]);
    expect(j!.arms.every((a) => a.cutback === 0)).toBe(true);
    // collector-4：每个方向 2 条机动车道 + 1 条非机动车道
    expect(motorConnections(net, j!).length).toBe(4);
    expect(j!.connections.length).toBe(6);
    expect(j!.connections.every((c) => c.turn === 'straight')).toBe(true);
    // 两条路段在节点处的外边缘点重合（斜接）
    const inArm = j!.arms.find((arm) => arm.end === 'end')!;
    const outArm = j!.arms.find((arm) => arm.end === 'start')!;
    const a = cache.getSegment(inArm.segmentId)!;
    const b = cache.getSegment(outArm.segmentId)!;
    for (let k = 0; k < a.surfaces.length; k++) {
      const sa = a.surfaces[k]!;
      const sb = b.surfaces[k]!;
      for (const [p, q] of [
        [sa.left[sa.left.length - 1]!, sb.left[0]!],
        [sa.right[sa.right.length - 1]!, sb.right[0]!],
      ] as const) {
        expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeLessThan(1e-9);
      }
    }
  });

  for (const [label, bendDeg] of [
    ['直接相接', 0],
    ['带 5° 折角', 5],
  ] as const) {
    it(`延续（${label}）：两侧路段每个横断面元素的边缘点在接缝处逐点重合（含高程）`, () => {
      const net = new RoadNetwork();
      for (const cs of ['collector-4', 'arterial-3board-6']) {
        const y = cs === 'collector-4' ? 0 : 300;
        const rad = (bendDeg * Math.PI) / 180;
        addRoad(net, v(0, y), v(100, y), { cs, z0: 2, z1: 4 });
        addRoad(net, v(100, y), v(100 + 100 * Math.cos(rad), y + 100 * Math.sin(rad)), { cs, z0: 4, z1: 6, mergeSeams: false });
      }
      const cache = new GeometryCache(net);
      const seams = junctionsOfKind(net, cache, 'continuation');
      expect(seams.length).toBe(2);
      for (const j of seams) {
        const a = cache.getSegment(j.arms.find((arm) => arm.end === 'end')!.segmentId)!;
        const b = cache.getSegment(j.arms.find((arm) => arm.end === 'start')!.segmentId)!;
        expect(a.endKind).toBe('continuation');
        expect(b.startKind).toBe('continuation');
        expect(a.startKind).toBe('dead-end');
        expect(b.endKind).toBe('dead-end');
        expect(a.surfaces.length).toBe(b.surfaces.length);
        for (let k = 0; k < a.surfaces.length; k++) {
          const sa = a.surfaces[k]!;
          const sb = b.surfaces[k]!;
          for (const [p, q] of [
            [sa.left[sa.left.length - 1]!, sb.left[0]!],
            [sa.right[sa.right.length - 1]!, sb.right[0]!],
          ] as const) {
            expect(Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z)).toBeLessThan(1e-9);
          }
        }
      }
    });
  }

  it('十字：中心节点 4 条臂，左转 / 直行 / 右转 / 掉头都有', () => {
    const net = buildScenario('cross');
    const cache = new GeometryCache(net);
    const js = junctionsOfKind(net, cache, 'junction');
    expect(js.length).toBe(1);
    const j = js[0]!;
    expect(j.arms.length).toBe(4);
    const turns = new Set(j.connections.map((c) => c.turn));
    expect(turns).toEqual(new Set(['left', 'straight', 'right', 'uturn']));
    // 2 条进口车道：左侧左转 + 直行 + 掉头，右侧右转 + 直行 → 每个进口 5 条机动车连接
    expect(motorConnections(net, j).length).toBe(20);
  });

  it('T 形：竖边进口没有直行，左半左转（和掉头）、右半右转', () => {
    const net = buildScenario('tee');
    const cache = new GeometryCache(net);
    const j = junctionsOfKind(net, cache, 'junction')[0]!;
    expect(j.arms.length).toBe(3);
    const stem = j.arms.find((a) => net.getSegment(a.segmentId)!.crossSectionId === 'local-2')!;
    const fromStem = motorConnections(net, j).filter((c) => c.from.segment === stem.segmentId);
    expect(fromStem.filter((c) => !c.alternate).map((c) => c.turn).sort()).toEqual(['left', 'right', 'uturn']);
    // 唯一的左转车道还可以落到出口的其他车道（额外落点），都从同一条车道出发
    const lefts = fromStem.filter((c) => c.turn === 'left');
    expect(lefts.length).toBeGreaterThan(1);
    expect(new Set(lefts.map((c) => c.from.laneIndex)).size).toBe(1);
  });

  it('T 形：竖边有两条左转车道时各自一一驶入，不加额外落点', () => {
    const { net, j } = junctionFrom([
      [-150, 0, 150, 0, 'arterial-4board-8'],
      [0, 0, 0, -150, 'arterial-4board-8'],
    ]);
    const stem = armAt(j, 270);
    const lefts = motorConnections(net, j).filter((c) => c.from.segment === stem && c.turn === 'left');
    expect(new Set(lefts.map((c) => c.from.laneIndex)).size).toBe(2);
    expect(lefts).toHaveLength(2);
    expect(lefts.some((c) => c.alternate)).toBe(false);
  });

  it('立体交叉：不生成节点，高架有桥墩', () => {
    const net = buildScenario('overpass');
    expect(net.nodeCount).toBe(4);
    expect(net.segmentCount).toBe(2);
    const cache = new GeometryCache(net);
    const ex = net.segmentIds().map((id) => cache.getSegment(id)!).find((g) => g.crossSectionId === 'expressway-6')!;
    expect(ex.piers.length).toBeGreaterThanOrEqual(Math.ceil(600 / 40));
    for (let i = 1; i < ex.piers.length; i++) {
      const a = ex.piers[i - 1]!.position;
      const b = ex.piers[i]!.position;
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThanOrEqual(40 + 1e-6);
    }
    expect(ex.piers.every((p) => p.position.z === 8 - 1)).toBe(true);
  });

  it('五路路口：5 条臂按方位角逆时针排列', () => {
    const net = buildScenario('fiveWay');
    const cache = new GeometryCache(net);
    const j = junctionsOfKind(net, cache, 'junction')[0]!;
    expect(j.arms.length).toBe(5);
    for (let i = 1; i < 5; i++) expect(j.arms[i]!.angle).toBeGreaterThan(j.arms[i - 1]!.angle);
  });

  it('断面过渡：两条臂构成变宽点（M5-T12a），没有路口多边形，留下的车道零长度直连', () => {
    const net = buildScenario('transition');
    const cache = new GeometryCache(net);
    expect(junctionsOfKind(net, cache, 'junction').length).toBe(0);
    const js = junctionsOfKind(net, cache, 'transition');
    expect(js.length).toBe(1);
    expect(js[0]!.arms.length).toBe(2);
    expect(js[0]!.polygon).toEqual([]);
    // 主干路 3 条进口车道里最外侧一条收掉，2 条接次干路的 2 条出口车道
    const from = motorConnections(net, js[0]!).filter((c) => net.getSegment(c.from.segment)!.crossSectionId === 'arterial-3board-6');
    expect(from.length).toBe(2);
    expect(new Set(from.map((c) => c.to.laneIndex)).size).toBe(2);
  });

  it('标线：十字路口进口有停止线，次干路中心是双黄线，进口 30 m 内同向分界为实线', () => {
    const net = buildScenario('cross');
    const cache = new GeometryCache(net);
    const g = cache.getSegment(net.segmentIds()[0]!)!;
    const stops = g.markings.filter((m) => m.kind === 'stop-line');
    expect(stops.length).toBe(1); // 另一端是断头
    expect(stops[0]!.width).toBe(0.4);
    const centers = g.markings.filter((m) => m.kind === 'center-line');
    expect(centers.every((m) => m.color === 'yellow')).toBe(true);
    // 掉头段以外是两条贯通的黄实线，掉头段里是虚实线（虚线靠进口车道一侧）
    const { along, lateral } = junctionEndFrame(net, cache, net.segmentIds()[0]!);
    const inZone = (m: Marking) => Math.min(...m.points.map(along)) >= -UTURN_ZONE_FAR - 1e-6;
    expect(centers.filter((m) => !inZone(m))).toHaveLength(2);
    const zone = centers.filter(inZone);
    const solid = zone.filter((m) => lateral(m.points[0]!) < 0);
    const dashed = zone.filter((m) => lateral(m.points[0]!) > 0);
    expect(solid).toHaveLength(1);
    expect(dashed.length).toBeGreaterThanOrEqual(2);
    const dividers = g.markings.filter((m) => m.kind === 'lane-divider');
    expect(dividers.length).toBeGreaterThan(2);
  });
});

/** 路段在路口那一端的坐标系：along 为离端口沿路段方向的距离（路口外为负），lateral 为面向路口时向右的横向偏移。 */
function junctionEndFrame(net: RoadNetwork, cache: GeometryCache, sid: number) {
  const seg = net.getSegment(sid)!;
  const g = cache.getSegment(sid)!;
  const atEnd = cache.getJunction(seg.end)!.kind === 'junction';
  const pts = g.centerline.points;
  const port = atEnd ? pts[pts.length - 1]! : pts[0]!;
  const prev = atEnd ? pts[pts.length - 2]! : pts[1]!;
  const len = Math.hypot(port.x - prev.x, port.y - prev.y);
  const d = { x: (port.x - prev.x) / len, y: (port.y - prev.y) / len };
  const along = (p: { x: number; y: number }) => (p.x - port.x) * d.x + (p.y - port.y) * d.y;
  const lateral = (p: { x: number; y: number }) => (p.x - port.x) * -d.y * -1 + (p.y - port.y) * d.x * -1;
  /** 一条标线离端口最近处的 along。 */
  const reach = (m: Marking) => Math.max(...m.points.map(along));
  return { g, along, lateral, reach };
}

const LONGITUDINAL: readonly MarkingKind[] = ['center-line', 'lane-divider', 'bike-divider', 'edge-line'];

describe('掉头段里分隔带开口处的标线', () => {
  it('有绿化带的进口道：掉头段里两侧各一条黄线，进口一侧虚线、驶出一侧实线，都到停止线上游边（GB 5768.3-2025 第 5.4.3 条、GB 51038-2015 第 13.2.4、13.2.6 条）', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(200, 0), { cs: 'arterial-4board-6' });
    addRoad(net, v(0, -200), v(0, 200), { cs: 'arterial-4board-6' });
    const cache = new GeometryCache(net);
    let checked = 0;
    for (const sid of net.segmentIds()) {
      const g = cache.getSegment(sid)!;
      if (!g.uturnZones.some((z) => z.openedStrips.length > 0)) continue;
      const { along, lateral, reach } = junctionEndFrame(net, cache, sid);
      const inZone = (m: Marking) => Math.min(...m.points.map(along)) >= -UTURN_ZONE_FAR - 1e-6;
      const zone = g.markings.filter((m) => m.kind === 'center-line' && inZone(m));
      const inbound = zone.filter((m) => lateral(m.points[0]!) > 0);
      const outbound = zone.filter((m) => lateral(m.points[0]!) < 0);
      expect(zone.every((m) => m.color === 'yellow')).toBe(true);
      expect(outbound).toHaveLength(1);
      expect(inbound.length).toBeGreaterThanOrEqual(2);
      const stopCut = Math.max(...zone.map(reach));
      expect(reach(outbound[0]!)).toBeCloseTo(stopCut, 6);
      expect(Math.max(...inbound.map(reach))).toBeCloseTo(stopCut, 6);
      // 驶出一侧整条实线覆盖掉头段，进口一侧是 4 m 线段的虚线
      const span = (m: Marking) => Math.max(...m.points.map(along)) - Math.min(...m.points.map(along));
      expect(span(outbound[0]!)).toBeGreaterThan(10);
      expect(inbound.every((m) => span(m) <= CENTER_DASH.length + 1e-6)).toBe(true);
      // 两条线分在分隔带两侧，间距大于双黄线
      expect(Math.abs(lateral(inbound[0]!.points[0]!) - lateral(outbound[0]!.points[0]!))).toBeGreaterThan(1);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe('路口端的标线', () => {
  it('进口方向的纵向标线截到停止线上游边，出口方向画到端口（GB 5768.3-2025 第 6.4.3 条、图 75）', () => {
    const net = buildScenario('threeBoard');
    const cache = new GeometryCache(net);
    for (const sid of net.segmentIds()) {
      const { g, lateral, reach } = junctionEndFrame(net, cache, sid);
      const stop = g.markings.filter((m) => m.kind === 'stop-line');
      expect(stop.length).toBeGreaterThan(0);
      const cut = -(STOP_LINE_SETBACK + STOP_LINE_WIDTH / 2);
      for (const m of stop) for (const p of m.points) expect(junctionEndFrame(net, cache, sid).along(p)).toBeCloseTo(-STOP_LINE_SETBACK, 6);
      const lines = g.markings.filter((m) => LONGITUDINAL.includes(m.kind));
      // 每条纵向标线最靠近路口的那一段
      const nearest = new Map<string, Marking>();
      for (const m of lines) {
        const key = `${m.kind}:${lateral(m.points[0]!).toFixed(2)}`;
        const old = nearest.get(key);
        if (!old || reach(m) > reach(old)) nearest.set(key, m);
      }
      let inbound = 0;
      let outbound = 0;
      for (const [key, m] of nearest) {
        const offset = Number(key.split(':')[1]);
        const kind = key.split(':')[0];
        // 面向路口，右侧是进口车道；中心线（双黄线 ±0.15 m）两侧都截
        if (kind === 'center-line' || offset > 0) {
          expect(reach(m)).toBeCloseTo(cut, 6);
          inbound++;
        } else {
          // 出口方向的虚线照常按 线段-间隔 排到端口：最后一段要么画到端口，要么是完整的一段
          const first = Math.min(...m.points.map(junctionEndFrame(net, cache, sid).along));
          const dash = laneDash(net.getCrossSection(net.getSegment(sid)!.crossSectionId)!.speedLimitKmh);
          const full = Math.abs(reach(m) - first - dash.length) < 1e-6;
          expect(Math.abs(reach(m)) < 1e-6 || full).toBe(true);
          outbound++;
        }
      }
      expect(inbound).toBeGreaterThan(2);
      expect(outbound).toBeGreaterThan(1);
    }
  });

  it('双向两车道的中心线：进口实线长度以内单黄实线并与让行线相接，其余 4-6 线；同向分界按限速 2-4 或 6-9 线', () => {
    const net = buildScenario('tee');
    const cache = new GeometryCache(net);
    const node = net.nodeIds().find((id) => cache.getJunction(id)!.kind === 'junction')!;
    const j = cache.getJunction(node)!;
    const side = j.arms.find((a) => Math.abs(a.angle - Math.PI / 2) < 0.1)!.segmentId;
    const { g, along, reach } = junctionEndFrame(net, cache, side);
    const all = g.markings.filter((m) => m.kind === 'center-line');
    // 支路默认停车让行：中心线截到让行线外侧那条线的上游边；掉头段（停止线前 20 m）里是虚实线，两条都截到这里
    const cut = -(STOP_LINE_SETBACK + stopMarkingHalfDepth('stop'));
    const inZone = (m: Marking) => Math.min(...m.points.map(along)) >= -UTURN_ZONE_FAR - 1e-6;
    const zone = all.filter(inZone);
    expect(zone.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...zone.map(reach))).toBeCloseTo(cut, 6);
    expect(zone.filter((m) => Math.abs(reach(m) - cut) < 1e-6)).toHaveLength(2);
    const centers = all.filter((m) => !inZone(m)).sort((p, q) => reach(q) - reach(p));
    expect(reach(centers[0]!)).toBeCloseTo(-UTURN_ZONE_FAR, 6);
    // 实线段从让行线往上游 30 m，上游接着的虚线与它相连时并成一段
    const solidStart = Math.min(...centers[0]!.points.map(along));
    expect(solidStart).toBeLessThanOrEqual(cut - SOLID_APPROACH_LENGTH + 1e-6);
    expect(solidStart).toBeGreaterThan(cut - SOLID_APPROACH_LENGTH - CENTER_DASH.length);
    expect(centers.every((m) => m.color === 'yellow' && m.points.length >= 2)).toBe(true);
    // 中间的虚线：4 m 线段、6 m 间隔
    const dashes = centers.slice(1, -1).map((m) => [Math.min(...m.points.map(along)), reach(m)] as const);
    expect(dashes.length).toBeGreaterThan(3);
    for (const [a, b] of dashes) expect(b - a).toBeCloseTo(CENTER_DASH.length, 6);
    for (let i = 1; i < dashes.length; i++) expect(dashes[i - 1]![0] - dashes[i]![1]).toBeCloseTo(CENTER_DASH.gap, 6);

    // 主干路（60 km/h）6-9 线，次干路（40 km/h）2-4 线
    const pieceLengths = (cs: string) => {
      const n = new RoadNetwork();
      addRoad(n, v(0, 0), v(300, 0), { cs });
      const c = new GeometryCache(n);
      return c.getSegment(n.segmentIds()[0]!)!.markings.filter((m) => m.kind === 'lane-divider').map((m) => Math.abs(m.points[m.points.length - 1]!.x - m.points[0]!.x));
    };
    const fast = pieceLengths('arterial-4board-6');
    expect(fast.every((x) => Math.abs(x - LANE_DASH_FAST.length) < 1e-6)).toBe(true);
    const slow = pieceLengths('collector-4');
    expect(slow.every((x) => Math.abs(x - LANE_DASH_SLOW.length) < 1e-6)).toBe(true);
  });

  it('无信号路口的优先进口（主路）不画停止线，进口方向的纵向标线画到端口', () => {
    const net = buildScenario('tee');
    const cache = new GeometryCache(net);
    const node = net.nodeIds().find((id) => cache.getJunction(id)!.kind === 'junction')!;
    const j = cache.getJunction(node)!;
    for (const arm of j.arms) {
      if (Math.abs(arm.angle - Math.PI / 2) < 0.1) continue;
      const { g, reach } = junctionEndFrame(net, cache, arm.segmentId);
      expect(g.markings.some((m) => m.kind === 'stop-line' || m.kind === 'stop-sign-line' || m.kind === 'yield-line')).toBe(false);
      const lines = g.markings.filter((m) => LONGITUDINAL.includes(m.kind));
      expect(Math.max(...lines.map(reach))).toBeCloseTo(0, 6);
      expect(lines.filter((m) => m.kind === 'center-line').every((m) => reach(m) <= 1e-6)).toBe(true);
    }
  });
});

describe('车行道边缘线', () => {
  it('机动车道与路肩 / 路缘带相邻处画实线：行车方向左侧黄色、右侧白色（GB 5768.3-2025 第 5.4.3 条）；人行道和非机动车道旁不画', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), { cs: 'expressway-6' });
    addRoad(net, v(0, 100), v(200, 100), { cs: 'ramp-1' });
    addRoad(net, v(0, 200), v(200, 200), { cs: 'collector-4' });
    const cache = new GeometryCache(net);
    const edges = (id: number) => cache.getSegment(id)!.markings.filter((m) => m.kind === 'edge-line');
    const [ex, ramp, col] = net.segmentIds();
    // 快速路：外侧路肩两条 + 中央路缘带两条
    expect(edges(ex!).length).toBe(4);
    for (const m of edges(ex!)) expect(m.color).toBe(Math.abs(m.points[0]!.y) < 2 ? 'yellow' : 'white');
    // 匝道单向：左侧路肩旁黄色（y > 0 是 forward 车道的左侧），右侧白色
    expect(edges(ramp!).length).toBe(2);
    for (const m of edges(ramp!)) expect(m.color).toBe(m.points[0]!.y > 100 ? 'yellow' : 'white');
    expect(edges(col!).length).toBe(0);
    // 快速路中央：护栏两侧的路缘带外边各一条，位于 ±(1/2 + 0.75) m
    const g = cache.getSegment(ex!)!;
    const ys = edges(ex!).map((m) => m.points[0]!.y).sort((a, b) => a - b);
    expect(ys.map((y) => Math.abs(y)).sort((a, b) => a - b)).toEqual([1.25, 1.25, 12.5, 12.5].map((x) => expect.closeTo(x, 9)));
    expect(g.markings.some((m) => m.kind === 'lane-divider')).toBe(true);
  });
});

describe('中央护栏主干路的标线', () => {
  let saved = true;
  beforeEach(() => {
    saved = uturnSetting.defaultEnabled;
    uturnSetting.defaultEnabled = true;
  });
  afterEach(() => {
    uturnSetting.defaultEnabled = saved;
  });

  it('护栏两侧路缘带旁是黄色边缘线、机非分隔带旁是白色；掉头段里护栏换成路面，黄色虚实线画在车道边，边缘线断开', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-150, 0), v(150, 0), { cs: 'arterial-3board-6-barrier' });
    addRoad(net, v(0, -120), v(0, 120), { cs: 'local-2' });
    const cache = new GeometryCache(net);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
    let zones = 0;
    for (const sid of net.segmentIds()) {
      if (net.getSegment(sid)!.crossSectionId !== 'arterial-3board-6-barrier') continue;
      const g = cache.getSegment(sid)!;
      // 车道边：护栏 0.5 m 两侧各 0.25 m 路缘带，±0.5；机非分隔带旁 ±(0.5 + 3 × 3.5)
      const edges = g.markings.filter((m) => m.kind === 'edge-line');
      for (const m of edges) {
        const y = Math.abs(m.points[0]!.y);
        expect(y === 0.5 || Math.abs(y - 11) < 1e-9, `${y}`).toBe(true);
        expect(m.color).toBe(y < 1 ? 'yellow' : 'white');
      }
      expect(g.uturnZones).toHaveLength(1);
      const z = g.uturnZones[0]!;
      zones++;
      // 掉头段里打开的是护栏，路缘带本来就是路面
      expect(z.openedStrips.map((k) => g.surfaces[k]!.element)).toEqual([{ kind: 'median', style: 'barrier', width: 0.5 }]);
      // 路段沿 x 轴向东：x = 起点 x + 弧长
      const x0 = net.getNode(net.getSegment(sid)!.start)!.position.x;
      const xFar = x0 + g.stations[z.far]!;
      const xEnd = x0 + (z.end === 'start' ? g.stations[0]! : g.stations[g.stations.length - 1]!);
      const [lo, hi] = [Math.min(xFar, xEnd), Math.max(xFar, xEnd)];
      for (const m of edges.filter((e) => e.color === 'yellow')) {
        for (const p of m.points) expect(p.x <= lo + 1e-6 || p.x >= hi - 1e-6, `${p.x} 在掉头段 [${lo}, ${hi}] 里`).toBe(true);
      }
      const centers = g.markings.filter((m) => m.kind === 'center-line');
      expect(centers.length).toBeGreaterThan(0);
      for (const m of centers) for (const p of m.points) expect(Math.abs(Math.abs(p.y) - 0.5)).toBeLessThan(1e-6);
    }
    expect(zones).toBe(2);
  });

  it('信号路口：掉头段到端口之间没有黄色边缘线（驶出一侧也不画到停止线下游）', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-150, 0), v(150, 0), { cs: 'arterial-3board-6-barrier' });
    addRoad(net, v(0, -150), v(0, 150), { cs: 'arterial-4board-6' });
    const cache = new GeometryCache(net);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
    const node = cache.nodeIds().find((id) => isIntersection(cache.getJunction(id)!))!;
    expect(cache.getJunction(node)!.control?.kind).toBe('signal');
    let zones = 0;
    for (const sid of net.segmentIds()) {
      if (net.getSegment(sid)!.crossSectionId !== 'arterial-3board-6-barrier') continue;
      const g = cache.getSegment(sid)!;
      const z = g.uturnZones[0]!;
      zones++;
      const x0 = net.getNode(net.getSegment(sid)!.start)!.position.x;
      const xFar = x0 + g.stations[z.far]!;
      const xEnd = x0 + (z.end === 'start' ? g.stations[0]! : g.stations[g.stations.length - 1]!);
      const [lo, hi] = [Math.min(xFar, xEnd), Math.max(xFar, xEnd)];
      for (const m of g.markings.filter((e) => e.kind === 'edge-line' && e.color === 'yellow')) {
        for (const p of m.points) expect(p.x <= lo + 1e-6 || p.x >= hi - 1e-6, `${p.x} 在 [${lo}, ${hi}] 里`).toBe(true);
      }
    }
    expect(zones).toBe(2);
  });
});

describe('增量更新', () => {
  it('一次局部修改只重算受影响的对象', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0));
    addRoad(net, v(-200, -100), v(-200, 100));
    addRoad(net, v(200, -100), v(200, 100));
    const cache = new GeometryCache(net);
    const events: { s: number[]; n: number[] }[] = [];
    cache.events.on('change', (e) => events.push({ s: e.segments.updated, n: e.nodes.updated }));
    const r = addRoad(net, v(0, 0), v(0, 100));
    expect(events.length).toBe(1);
    // 新路接在中间那段上：被分割的路段两端 + 新路的两端
    expect(events[0]!.n.length).toBeLessThanOrEqual(4);
    expect(events[0]!.s).toEqual(expect.arrayContaining(r.newSegmentIds));
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
  });

  it('节点类型变了，关联路段另一端的路口按新的退让上限重算，增量 = 全量', () => {
    const net = new RoadNetwork();
    const cache = new GeometryCache(net);
    const same = () => {
      const fresh = new GeometryCache(net);
      for (const id of net.nodeIds()) expect(cache.getJunction(id)).toEqual(fresh.getJunction(id));
      for (const id of net.segmentIds()) expect(cache.getSegment(id)).toEqual(fresh.getSegment(id));
      expect(checkGeometryInvariants(net, cache)).toEqual([]);
    };
    // collector-4 的路在 x = 100 处有接缝（带折角，删路后不会合成一段），x = 150 处接 local-2 丁字路
    addRoad(net, v(0, -10), v(100, 0));
    addRoad(net, v(100, 0), v(200, 0));
    const t = addRoad(net, v(150, 0), v(150, 80), { cs: 'local-2' }).startNodeId;
    const seam = net.nodeIds().find((id) => net.getNode(id)!.position.x === 100)!;
    const westArm = () => cache.getJunction(t)!.arms.find((a) => a.direction.x < -0.9)!;
    // 接缝的退让恒为 0，丁字路口西臂（50 m）退让到人行横道反推的端口 16.2 m
    expect(cache.getJunction(seam)!.kind).toBe('continuation');
    expect(westArm().cutback).toBeCloseTo(16.2, 6);
    same();
    // 接缝处再接一条路：接缝成了路口，西臂上限变成 50 m × 45% = 22.5 m，仍放得下
    const stem = addRoad(net, v(100, 0), v(100, -80), { cs: 'local-2' }).newSegmentIds[0]!;
    expect(cache.getJunction(seam)!.kind).toBe('junction');
    expect(westArm().cutback).toBeCloseTo(16.2, 6);
    expect(westArm().capped).toBe(false);
    same();
    // 删掉这条路：接缝变回延续，丁字路口跟着重算
    const rm = planRemoveSegment(net, stem);
    expect(rm.ok).toBe(true);
    if (rm.ok) net.applyChangeset(rm.changeset, 'forward');
    expect(cache.getJunction(seam)!.kind).toBe('continuation');
    expect(westArm().cutback).toBeCloseTo(16.2, 6);
    same();
  });
});
