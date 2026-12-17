import { joinInfoOf } from './joinMode';
import { describe, expect, it } from 'vitest';
import { invertChangeset } from '../commands/Changeset';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { straightBezier } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { distance } from '../math/vec';
import { MAIN_SIDE_PRESETS, isCombinedSectionId, mainSideSectionId, parseCombinedSectionId } from './combinedSection';
import { partLabels, wholeRoad } from './mainSideRange';
import { planJoinRange } from './partEdit';
import { mainCrossSite, planMainAtGrade, planMainCross, withMainCrossChoices, withMainCrossings } from './mainCross';
import { mainSplitSite, throughPairs } from './mainCrossSite';
import { planCrossingRoad } from './crossingRoad';
import { planApproachWidening, planSetSegmentTraffic } from './laneOperations';
import { armMotorLanes } from './laneLinks';
import { endCapFor } from '../geometry/junctionEndCap';
import { mainCrossTrench, newLaneCount, sideLaneWidth } from './mainCrossTrench';
import { planMakeMainSide } from './mainSideEdit';
import { plannedLayout } from './planLayouts';
import { endLanes, segmentProfile } from './segmentProfile';
import { segmentElevationAt } from './view';
import { bezierPoint, tAtLength } from '../math/bezier';
import { frameAt } from '../math/curve';
import { CROSSWALK_OFFSET, UTURN_ZONE_FAR, UTURN_ZONE_LENGTH, UTURN_ZONE_NEAR } from '../geometry/constants';
import { COVER_MIN_DEPTH, COVER_PAST_PORTAL } from '../geometry/tunnel';
import { projectOnPolyline } from '../math/polyline';
import { planAddRoad, planRemoveSegment } from './operations';
import { layoutParallel, planParallelRoads } from './parallelRoad';
import { RoadNetwork } from './RoadNetwork';
import { planMainSideRoad } from '../testing/combined';
import { addRoad, buildScenario, planRoad } from '../testing/scenarios';
import type { NodeId } from './types';
import { validateNetwork } from './validate';
import { planAddSideOpening, sideOpeningChoices } from './sideOpenings';

// 主路单独下穿、上跨：主幅在路口前后单独成路段，两侧辅路合成一条组合路段与横路平交。

const v = (x: number, y: number): Vec2 => ({ x, y });
const GROUP = ['local-oneway-2', 'collector-4-32m', 'local-oneway-2'];

/** 东西走向的主辅路 x 0～1600（y = 300），x = 800 处一条南北路横穿。 */
function setup(): { net: RoadNetwork; junction: NodeId } {
  const net = new RoadNetwork();
  const roads = layoutParallel(GROUP.map((id) => net.getCrossSection(id)!), 3).map((l, i) => ({ crossSectionId: GROUP[i]!, ...l }));
  const plan = planParallelRoads(net, { pieces: [straightBezier(v(0, 300), v(1600, 300))], roads, startElevation: 0, endElevation: 0 });
  if (!plan.ok) throw new Error(plan.errors.join('；'));
  net.applyChangeset(plan.changeset, 'forward');
  const r = planAddRoad(net, { start: { kind: 'point', position: v(800, 0) }, end: { kind: 'point', position: v(800, 600) }, crossSectionId: 'collector-4', startElevation: 0, endElevation: 0 });
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  // 整条主辅路合成一条（路口旁自动合成的只有几十米）
  for (const x of [400, 1200]) {
    const trunk = net.segmentIds().find((id) => isCombinedSectionId(net.getSegment(id)!.crossSectionId) && Math.abs((net.getCurve(id)!.bezier.p0.x + net.getCurve(id)!.bezier.p3.x) / 2 - 800) < 60 && (net.getCurve(id)!.bezier.p0.x + net.getCurve(id)!.bezier.p3.x < 1600) === x < 800)!;
    const plain = wholeRoad(net, trunk).filter((id) => !isCombinedSectionId(net.getSegment(id)!.crossSectionId));
    const j = planJoinRange(net, plain);
    if (!j.ok) throw new Error(j.errors.join('；'));
    net.applyChangeset(j.changeset, 'forward');
  }
  const junction = net.nodeIds().find((id) => mainCrossSite(net, id))!;
  return { net, junction };
}

const MAIN_SIDE = MAIN_SIDE_PRESETS.find((p) => p.id.includes('|arterial-main-6|'))!.id;

/** 东西走向的主辅路（预设，一条组合路段）× x = 800 处南北向次干路（默认；可换成别的横断面）。 */
function setupPreset(cross = 'collector-4'): { net: RoadNetwork; junction: NodeId } {
  const net = new RoadNetwork();
  for (const [a, b, cs] of [
    [v(0, 300), v(1600, 300), MAIN_SIDE],
    [v(800, 0), v(800, 600), cross],
  ] as const) {
    const r = planAddRoad(net, { start: { kind: 'point', position: a }, end: { kind: 'point', position: b }, crossSectionId: cs, startElevation: 0, endElevation: 0 });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
  }
  return { net, junction: net.nodeIds().find((id) => mainCrossSite(net, id))! };
}

function expectClean(net: RoadNetwork): void {
  expect(validateNetwork(net)).toEqual([]);
  expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
}

describe('主路下穿、上跨', () => {
  for (const kind of ['under', 'over'] as const) {
    it(`${kind === 'under' ? '下穿' : '上跨'}：主幅单独成路段，辅路组合路段仍与横路成路口；回到地面复原；撤销往返`, () => {
      const { net, junction } = setup();
      expect(junction).toBeDefined();
      const before = JSON.stringify(net.contentJSON());
      const r = planMainCross(net, junction, kind);
      if (!r.ok) throw new Error(r.error);
      net.applyChangeset(r.changeset, 'forward');
      expectClean(net);
      const site = mainSplitSite(net, junction)!;
      expect(site).not.toBeNull();
      const side = parseCombinedSectionId(net.getSegment(site.inSeg)!.crossSectionId)!;
      expect(side.parts.map((p) => p.crossSectionId)).toEqual(['local-oneway-2', 'local-oneway-2']);
      expect(partLabels(net, site.inSeg).map((l) => l.name)).toEqual(['北辅路', '南辅路']);
      const z = site.mainNodes.map((id) => net.getNode(id)!.elevation);
      expect(kind === 'under' ? Math.min(...z) < -5 : Math.max(...z) > 5).toBe(true);
      expect(net.getNode(junction)!.elevation).toBe(0);
      // 原来按主干路装的信号灯留下（辅路按等级默认不装灯）
      expect(net.getNode(junction)!.control).toEqual({ kind: 'signal' });
      // 合幅点上主幅和辅路都接得上，路口上辅路与横路之间有车道连接
      const cache = new GeometryCache(net);
      for (const id of [site.a, site.b, junction]) expect(cache.getJunction(id)!.connections.length).toBeGreaterThan(0);
      // 路口仍是平交，横路能直穿；下穿、上跨的辅路组合路段两侧幅同等级，不满足仅辅路条件
      expect(cache.getJunction(junction)!.sideJoin).toBeUndefined();
      expect(
        cache
          .getJunction(junction)!
          .connections.some((c) => c.turn === 'straight' && c.from.segment !== site.inSeg && c.from.segment !== site.outSeg && c.to.segment !== site.inSeg && c.to.segment !== site.outSeg),
      ).toBe(true);
      // 桥下掉头：辅路两条臂都有默认掉头，从一侧辅路横穿分隔带回到另一侧辅路
      const uturns = cache.getJunction(junction)!.connections.filter((c) => c.turn === 'uturn');
      for (const arm of [site.inSeg, site.outSeg]) expect(uturns.some((c) => c.from.segment === arm && c.to.segment === arm)).toBe(true);
      expect(JSON.stringify(RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON()))).contentJSON())).toBe(JSON.stringify(net.contentJSON()));

      const jx = net.getNode(junction)!.position.x;
      const mainSamples = site.mainChain.flatMap((id) => {
        const c = net.getCurve(id)!;
        const out: { dx: number; z: number }[] = [];
        for (let s = 0; s <= c.length; s += 2) out.push({ dx: Math.abs(bezierPoint(c.bezier, tAtLength(c.table, s)).x - jx), z: segmentElevationAt(net, net.getSegment(id)!, s, c.length) });
        return out;
      });
      if (kind === 'under') {
        // 下穿不展宽（#262）：横路（宽 24 m）下面净空不小于 5.5 m（含竖曲线），暗埋段（比地面低 4.7 m 以上）只在路口两侧几十米
        // 坡底只按 5.5 m 净空定（#333），规划不报竖曲线、纵坡警告
        expect(r.warnings.filter((w) => /竖曲线|纵坡/.test(w))).toEqual([]);
        for (const [sid, end] of [[site.inSeg, 'end'], [site.outSeg, 'start']] as const) expect(net.getSegment(sid)![end === 'end' ? 'endApproach' : 'startApproach']).toBeUndefined();
        for (const p of mainSamples) if (p.dx <= 13) expect(p.z).toBeLessThan(-5.5 + 1e-6);
        const coveredReach = Math.max(...mainSamples.filter((p) => p.z <= -4.7).map((p) => p.dx));
        expect(coveredReach).toBeLessThan(70);
      } else {
        // 路口一端的辅路自动展宽：左转两条新车道、两条出口道展宽（4 进 4 出）
        const reach: number[] = [];
        for (const [sid, end] of [[site.inSeg, 'end'], [site.outSeg, 'start']] as const) {
          const seg = net.getSegment(sid)!;
          const w = end === 'end' ? seg.endApproach! : seg.startApproach!;
          expect(w).toMatchObject({ turn: 'left', method: 'median', lanes: 2, exitLanes: 2 });
          expect(w.length).toBeGreaterThanOrEqual(30);
          const arm = armMotorLanes(net, junction).find((a) => a.segmentId === sid)!;
          expect(arm.inbound).toHaveLength(4);
          expect(arm.outbound).toHaveLength(4);
          reach.push(w.length + w.taper);
        }
        // 展宽段加渐变段范围内主路在桥上
        for (const p of mainSamples) if (p.dx <= Math.max(...reach) + 15) expect(p.z).toBeGreaterThan(4.5);
      }
      // 两条左转车道（上跨才有展宽）画白色导向线，桥下掉头画黄色导向线
      const guides = cache.getJunction(junction)!.markings.filter((m) => m.kind === 'guide-line');
      if (kind === 'over') expect(guides.some((m) => m.color === 'white')).toBe(true);
      expect(guides.some((m) => m.color === 'yellow')).toBe(true);

      const back = planMainAtGrade(net, junction);
      if (!back.ok) throw new Error(back.error);
      net.applyChangeset(back.changeset, 'forward');
      expectClean(net);
      expect(mainCrossSite(net, junction)).not.toBeNull();
      expect(net.segmentIds().map((id) => net.getSegment(id)!).filter((s) => isCombinedSectionId(s.crossSectionId)).length).toBe(2);

      net.applyChangeset(invertChangeset(back.changeset), 'forward');
      net.applyChangeset(invertChangeset(r.changeset), 'forward');
      expect(JSON.stringify(net.contentJSON())).toBe(before);
    });
  }

  it('mainSideUnderpass：坡底只按 5.5 m 净空加深，比 3 s 规则的 7.2 m 浅', () => {
    // 主路 arterial-4board-6（60 km/h、地下一般值纵坡 4%）：原来的 3 s 加深到 4.7 + 3 × (60/3.6) × 4% + 0.5 ≈ 7.2 m
    const net = buildScenario('mainSideUnderpass');
    const junction = net.nodeIds().find((id) => mainSplitSite(net, id))!;
    const site = mainSplitSite(net, junction)!;
    expect(Math.min(...site.mainNodes.map((id) => net.getNode(id)!.elevation))).toBeGreaterThan(-7.1);
    // 横路（宽 24 m）下方路面含竖曲线仍不低于 5.5 m 净空
    const jx = net.getNode(junction)!.position.x;
    for (const id of site.mainChain) {
      const c = net.getCurve(id)!;
      for (let s = 0; s <= c.length; s += 2) {
        const p = bezierPoint(c.bezier, tAtLength(c.table, s));
        if (Math.abs(p.x - jx) <= 13) expect(segmentElevationAt(net, net.getSegment(id)!, s, c.length)).toBeLessThan(-5.5 + 1e-6);
      }
    }
  });

  it('下穿：槽只容主路，路口两侧辅路按腾出的宽度加左转和出口车道（#267）', () => {
    const { net, junction } = setupPreset();
    const r = planMainCross(net, junction, 'under');
    if (!r.ok) throw new Error(r.error);
    net.applyChangeset(r.changeset, 'forward');
    expectClean(net);
    const site = mainSplitSite(net, junction)!;
    const junctionPos = net.getNode(junction)!.position;
    const layout = plannedLayout(net, junction)!;
    for (const [sid, end] of [[site.inSeg, 'end'], [site.outSeg, 'start']] as const) {
      const seg = net.getSegment(sid)!;
      const w = (end === 'end' ? seg.endApproach : seg.startApproach)!;
      // 驶入一侧 1 条左转专用道、驶离一侧 1 条出口道；每侧腾出 5.25 m，按公式放不下第 2 条
      expect(w).toMatchObject({ turn: 'left', method: 'median', exitLanes: 1 });
      expect(w.lanes ?? 1).toBe(1);
      // 满宽段从路口端口起，渐变段紧接在后面、到下坡点收完（#291）；辅路 40 km/h 的 defaultTaper = 24 m
      const descent = site.mainNodes
        .map((id) => net.getNode(id)!)
        .filter((n) => (end === 'end' ? n.position.x < junctionPos.x : n.position.x > junctionPos.x))
        .sort((a, b) => (end === 'end' ? b.position.x - a.position.x : a.position.x - b.position.x))[0]!;
      expect(descent.elevation).toBeCloseTo(0, 9);
      const cut = endCapFor(layout, sid, end).cutback;
      const portX = end === 'end' ? junctionPos.x - cut : junctionPos.x + cut;
      expect(Math.abs(portX - descent.position.x)).toBeCloseTo(w.length + w.taper, 6);
      expect(w.taper).toBe(24);
      // 槽墙内侧离最外侧主路车道边缘 0.75 m（主路 6 车道车道边缘 ±13 m），中分带压完 29.5 m
      const trench = mainCrossTrench(net, junction, sid)!;
      expect(trench.trenchLeft).toBeCloseTo(-13.75, 9);
      expect(trench.trenchRight).toBeCloseTo(13.75, 9);
      expect(trench.medianMin).toBeCloseTo(29.5, 9);
      expect(trench.left.newLaneWidth).toBeCloseTo(4.25, 9);
      expect(newLaneCount(trench.left) + newLaneCount(trench.right)).toBe(2);
      // 中分带 38 m 压掉两侧各一条新车道和一条出口道（各 4.25 m，余宽 1.0 m 并进车道），剩 29.5 m
      const p = segmentProfile(net, seg);
      expect(p.approaches[end]!.layout.medianWidth).toBeCloseTo(29.5, 9);
      // 墙外侧（含 0.5 m 墙厚）到最靠里的辅路车道边缘只剩 0.5 m 侧向净宽，不留绿化带
      const nearest = Math.min(...endLanes(p, seg, end).map((l) => Math.min(Math.abs(l.left), Math.abs(l.right))));
      expect(nearest).toBeCloseTo(14.75, 9);
      expect(nearest - (13.75 + 0.5)).toBeCloseTo(0.5, 9);
      // 有槽的辅路臂：掉头段整段落在暗埋段上（洞口在端口线外 22.2 m，掉头段上游端在 21.2 m，留 1 m 给洞门端墙），
      // 上游端端头按宽分隔带规则沿掉头路径收口，不是收在 far 后面的半圆弧（决策记录"主路下穿暗埋段盖住路口和掉头段"）
      expect(mainCrossTrench(net, junction, sid)).not.toBeNull();
      const g = new GeometryCache(net).getSegment(sid)!;
      expect(g.uturnZones).toHaveLength(1);
      const zone = g.uturnZones[0]!;
      expect(zone.end).toBe(end);
      const portS = end === 'end' ? net.getCurve(sid)!.length - cut : cut;
      expect(Math.abs(portS - g.stations[zone.near]!)).toBeCloseTo(UTURN_ZONE_NEAR, 1);
      expect(Math.abs(portS - g.stations[zone.far]!)).toBeCloseTo(UTURN_ZONE_FAR, 1);
      expect(Math.abs(g.stations[zone.far]! - g.stations[zone.near]!)).toBeCloseTo(UTURN_ZONE_LENGTH, 1);
      const nose = g.stripEnds.find((e) => e.base === zone.far);
      expect(nose).toBeDefined();
      expect(nose!.tip).not.toBe(zone.far);
    }
    // 槽边按最外侧主路车道边缘取：单向 3 车道时两边都要离主幅中线 13.75 m，左边不能落到车道以内
    for (const id of site.mainChain) {
      const g = new GeometryCache(net).getSegment(id)!;
      if (!g.tunnelEdges) continue;
      expect(g.tunnelEdges.left.length).toBe(g.stations.length);
      for (let i = 0; i < g.stations.length; i++) {
        const c = g.centerline.points[i]!;
        expect(distance(g.tunnelEdges.left[i]!, c)).toBeCloseTo(13.75, 6);
        expect(distance(g.tunnelEdges.right[i]!, c)).toBeCloseTo(13.75, 6);
      }
    }
    // 回到地面：主路不再分开，辅路的自动展宽跟着撤销
    const back = planMainAtGrade(net, junction);
    if (!back.ok) throw new Error(back.error);
    net.applyChangeset(back.changeset, 'forward');
    expectClean(net);
    for (const id of net.getNode(junction)!.segments) {
      const arm = net.getSegment(id)!;
      expect(arm.startApproach ?? arm.endApproach).toBeUndefined();
    }
  });

  it('示例城市有槽的辅路臂都有整段在暗埋段上的 20 m 掉头段（#337）', () => {
    // demo 外环的五个下穿路口：两侧辅路臂都在盖板上设 20 m 掉头段，上游端端头沿掉头路径收口
    const net = buildScenario('demo');
    const cache = new GeometryCache(net);
    let arms = 0;
    for (const nid of net.nodeIds()) {
      const layout = plannedLayout(net, nid);
      if (!layout) continue;
      for (const arm of layout.arms) {
        if (mainCrossTrench(net, nid, arm.segmentId) === null) continue;
        arms++;
        const g = cache.getSegment(arm.segmentId)!;
        const cut = layout.cuts[layout.arms.indexOf(arm)]!.cutback;
        const c = net.getCurve(arm.segmentId)!;
        const portS = arm.end === 'start' ? cut : c.length - cut;
        const zone = g.uturnZones.find((z) => z.end === arm.end);
        expect(zone).toBeDefined();
        expect(Math.abs(portS - g.stations[zone!.near]!)).toBeCloseTo(UTURN_ZONE_NEAR, 1);
        expect(Math.abs(portS - g.stations[zone!.far]!)).toBeCloseTo(UTURN_ZONE_FAR, 1);
        expect(Math.abs(g.stations[zone!.far]! - g.stations[zone!.near]!)).toBeCloseTo(UTURN_ZONE_LENGTH, 1);
        // 整段和端头都在洞口以内
        expect(UTURN_ZONE_FAR).toBeLessThan(COVER_PAST_PORTAL);
        const nose = g.stripEnds.find((e) => e.base === zone!.far);
        expect(nose).toBeDefined();
        expect(nose!.tip).not.toBe(zone!.far);
        // 掉头段有掉头连接：同一条臂上有 uturn，连接带 uturnZone
        const uturns = cache.getJunction(nid)!.connections.filter((c) => c.turn === 'uturn' && c.from.segment === arm.segmentId && c.to.segment === arm.segmentId);
        expect(uturns.length).toBeGreaterThan(0);
        expect(uturns.some((c) => c.uturnZone)).toBe(true);
      }
    }
    expect(arms).toBe(10);
  });

  it('暗埋段盖住路口和掉头段：洞口在端口线外 22.2 m、离横道外缘 22.9 m（#337）', () => {
    for (const [scene, count] of [
      ['mainSideUnderpass', 1],
      ['demo', 5],
    ] as const) {
      const net = buildScenario(scene);
      const cache = new GeometryCache(net);
      let found = 0;
      for (const nid of net.nodeIds()) {
        const site = mainSplitSite(net, nid);
        if (!site) continue;
        if (![site.inSeg, site.outSeg].some((sid) => mainCrossTrench(net, nid, sid) !== null)) continue;
        found++;
        const portals: Vec2[] = [];
        let covered = 0;
        for (const sid of site.mainChain) {
          const c = net.getCurve(sid)!;
          for (const piece of cache.getSegment(sid)!.tunnel?.pieces ?? []) {
            if (piece.kind !== 'covered') continue;
            covered += piece.to - piece.from;
            // 暗埋段一端是洞口，另一端接着链路里的下一条主幅（在路口节点处断开成两条路段）
            if (piece.startPortal) portals.push(frameAt(c, piece.from).point);
            else expect(piece.from).toBeCloseTo(0, 6);
            if (piece.endPortal) portals.push(frameAt(c, piece.to).point);
            else expect(piece.to).toBeCloseTo(c.length, 6);
          }
        }
        expect(covered).toBeGreaterThan(0);
        // 暗埋段 = 两条辅路臂的退让 + 各自再往外 COVER_PAST_PORTAL（22.2 m）；弯道上的端口线按弧长插值，和退让差一两分米
        const layout = plannedLayout(net, nid)!;
        const cuts = new Map([site.inSeg, site.outSeg].map((sid) => [sid, layout.cuts[layout.arms.findIndex((a) => a.segmentId === sid)]!.cutback]));
        expect(covered).toBeCloseTo([...cuts.values()].reduce((a, b) => a + b, 0) + 2 * COVER_PAST_PORTAL, 0);
        // 洞口离人行横道外缘 CROSSWALK_OFFSET + COVER_PAST_PORTAL
        for (const sid of [site.inSeg, site.outSeg]) {
          const c = net.getCurve(sid)!;
          const cut = cuts.get(sid)!;
          const s = net.getSegment(sid)!.end === nid ? c.length - cut + CROSSWALK_OFFSET : cut - CROSSWALK_OFFSET;
          const edge = frameAt(c, s).point;
          const nearest = Math.min(...portals.map((p) => Math.hypot(p.x - edge.x, p.y - edge.y)));
          // 端口线按弧长插值、主幅链和辅路臂是两条曲线，两点间直线距离和弧长差一两分米
          expect(Math.abs(nearest - (CROSSWALK_OFFSET + COVER_PAST_PORTAL))).toBeLessThan(0.1);
        }
        // 洞口处路面离地不低于 COVER_MIN_DEPTH（示例城市由 demoCity 的加深后处理保证）
        for (const p of portals) {
          let best: { z: number; d: number } | null = null;
          for (const mid of site.mainChain) {
            const mc = net.getCurve(mid)!;
            const pr = projectOnPolyline(mc.points, mc.stations, p);
            const z = segmentElevationAt(net, net.getSegment(mid)!, pr.s, mc.length);
            if (!best || pr.distance < best.d) best = { z, d: pr.distance };
          }
          expect(net.ground.heightAt(p.x, p.y) - best!.z).toBeGreaterThanOrEqual(COVER_MIN_DEPTH - 1e-6);
        }
      }
      expect(found).toBe(count);
    }
  });

  it('敞开槽上方不能修地面路，盖板范围内可以（#337）', () => {
    const net = buildScenario('mainSideUnderpass');
    const junction = net.nodeIds().find((id) => mainSplitSite(net, id))!;
    const jx = net.getNode(junction)!.position.x;
    // 洞口在 x = jx ± 40.9；再往外主幅离地 4.7～5.0 m，把新路抬高 0.4 m 让净空够，
    // 验证拒绝的是敞开槽重叠（槽上方没有暗埋段顶），不是净空不足
    const r = planRoad(net, v(jx - 50, 8), v(jx - 41, 8), { cs: 'local-2', z0: 0.4, z1: 0.4 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join('；')).toMatch(/敞开槽上方不能设地面道路/);
    // 盖板顶上有暗埋段的顶板，地面路压在上面可以修
    const over = planRoad(net, v(jx - 38, 8), v(jx - 22, 8), { cs: 'local-2' });
    expect(over.ok).toBe(true);
  });

  it('新修主路下穿：被交路是 local-2 时洞口离地 ≥4.7 m、坡底一处变坡点、没有新的纵坡和 5.2.6 条警告（#337）', () => {
    const { net, junction } = setupPreset('local-2');
    const r = planMainCross(net, junction, 'under');
    if (!r.ok) throw new Error(r.error);
    net.applyChangeset(r.changeset, 'forward');
    expectClean(net);
    // 只要求没有新的纵坡和第 5.2.6 条警告：坡底两侧的凸形竖曲线半径低于一般值是纵断面的正常提示
    expect(r.warnings.filter((w) => /纵坡|5\.2\.6/.test(w))).toEqual([]);
    const site = mainSplitSite(net, junction)!;
    // 坡底一个变坡点：链上节点高程先降到最低点再升回地面
    const zs = site.mainNodes.map((id) => net.getNode(id)!.elevation);
    const lowAt = zs.indexOf(Math.min(...zs));
    for (let i = 0; i < lowAt; i++) expect(zs[i + 1]!).toBeLessThanOrEqual(zs[i]! + 1e-6);
    for (let i = lowAt; i + 1 < zs.length; i++) expect(zs[i + 1]!).toBeGreaterThanOrEqual(zs[i]! - 1e-6);
    expect(zs.filter((z) => z - Math.min(...zs) < 1e-6)).toHaveLength(1);
    // 洞口处离地不低于 COVER_MIN_DEPTH
    const layout = plannedLayout(net, junction)!;
    for (const sid of [site.inSeg, site.outSeg]) {
      const cut = layout.cuts[layout.arms.findIndex((a) => a.segmentId === sid)]!.cutback;
      const c = net.getCurve(sid)!;
      const s = net.getSegment(sid)!.end === junction ? c.length - (cut + COVER_PAST_PORTAL) : cut + COVER_PAST_PORTAL;
      const p = frameAt(c, s).point;
      let best: { z: number; d: number } | null = null;
      for (const mid of site.mainChain) {
        const mc = net.getCurve(mid)!;
        const pr = projectOnPolyline(mc.points, mc.stations, p);
        const z = segmentElevationAt(net, net.getSegment(mid)!, pr.s, mc.length);
        if (!best || pr.distance < best.d) best = { z, d: pr.distance };
      }
      expect(net.ground.heightAt(p.x, p.y) - best!.z).toBeGreaterThanOrEqual(COVER_MIN_DEPTH - 1e-6);
    }
  });

  it('丁字路口：没有左转出口的一侧辅路不设进口道展宽并提示', () => {
    // 只有上跨自动展宽（下穿不展宽，#262）
    const { net, junction } = setup();
    // 去掉横路南半段：西进口（东行）左转向北仍有出口，东进口（西行）左转向南没有
    const south = net.getNode(junction)!.segments.find((id) => {
      const c = net.getCurve(id)!.bezier;
      return Math.min(c.p0.y, c.p3.y) < 100;
    })!;
    const rm = planRemoveSegment(net, south);
    if (!rm.ok) throw new Error(rm.errors.join('；'));
    net.applyChangeset(rm.changeset, 'forward');
    const r = planMainCross(net, junction, 'over');
    if (!r.ok) throw new Error(r.error);
    net.applyChangeset(r.changeset, 'forward');
    expectClean(net);
    const arms = net.getNode(junction)!.segments.map((id) => net.getSegment(id)!).filter((s) => isCombinedSectionId(s.crossSectionId));
    const approaches = arms.map((s) => (s.end === junction ? s.endApproach : s.startApproach));
    expect(approaches.filter((w) => w !== undefined)).toHaveLength(1);
    expect(r.warnings.some((w) => w.includes('不设进口道展宽'))).toBe(true);
    // 降级带类型和哪一臂，并记在路口节点上：建成后选中路口还能查到
    expect(r.degrades).toHaveLength(1);
    expect(r.degrades![0]).toMatchObject({ code: 'approach-widening', part: 'approach' });
    const noWidening = arms.find((s) => (s.end === junction ? s.endApproach : s.startApproach) === undefined)!;
    expect(net.getNode(junction)!.approachDegrades).toEqual([{ segment: noWidening.id, text: r.degrades![0]!.text }]);
    expect(joinInfoOf(net, junction)!.reason).toContain(r.degrades![0]!.text);
  });

  it('分开段里有进出口时拒绝，写明那里是进出口', () => {
    const { net, junction } = setup();
    const west = net.getNode(junction)!.segments.find((id) => net.getSegment(id)!.end === junction && isCombinedSectionId(net.getSegment(id)!.crossSectionId))!;
    const cs = net.getCrossSection(net.getSegment(west)!.crossSectionId)!;
    const choice = sideOpeningChoices((id) => net.getCrossSection(id), cs)[0]!;
    const o = planAddSideOpening(net, west, net.getCurve(west)!.length - 160, choice.opening);
    if (!o.ok) throw new Error(o.errors.join('；'));
    net.applyChangeset(o.changeset, 'forward');
    const r = planMainCross(net, junction, 'under');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/主路下穿或上跨空间不足/);
  });

  it('换成主辅路得到的派生主幅下穿：槽同样只容主路，辅路加车道（#283）', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 300), v(1600, 300), { cs: 'arterial-3board-6-barrier' });
    addRoad(net, v(800, 0), v(800, 600), { cs: 'collector-4' });
    // 主干路整条换成主辅路，主幅是派生的 mainside:arterial-3board-6-barrier（示例城市外环的做法）
    for (const id of net.segmentIds()) {
      if (net.getSegment(id)!.crossSectionId !== 'arterial-3board-6-barrier') continue;
      const r = planMakeMainSide(net, id);
      if (!r.ok) throw new Error(r.errors.join('；'));
      net.applyChangeset(r.changeset, 'forward');
    }
    const junction = net.nodeIds().find((id) => mainCrossSite(net, id))!;
    const r = planMainCross(net, junction, 'under');
    if (!r.ok) throw new Error(r.error);
    net.applyChangeset(r.changeset, 'forward');
    expectClean(net);
    const site = mainSplitSite(net, junction)!;
    expect(site.mainChain.every((id) => net.getSegment(id)!.crossSectionId === mainSideSectionId('arterial-3board-6-barrier'))).toBe(true);
    for (const [sid, end] of [[site.inSeg, 'end'], [site.outSeg, 'start']] as const) {
      const seg = net.getSegment(sid)!;
      const w = (end === 'end' ? seg.endApproach : seg.startApproach)!;
      // 每侧加 2 条 3.25 m 的新车道：驶入一侧 2 条左转专用道、驶离一侧 2 条出口道
      expect(w).toMatchObject({ turn: 'left', method: 'median', lanes: 2, exitLanes: 2, newLaneWidth: 3.25, exitLaneWidth: 3.25 });
      // 主幅 32 m、6 车道，车道边缘 ±11 m；限速 50 km/h，侧向净宽 0.5 m，槽 ±11.5 m；每侧腾出 7.5 m，正好两条
      const trench = mainCrossTrench(net, junction, sid)!;
      expect(trench.trenchLeft).toBeCloseTo(-11.5, 9);
      expect(trench.trenchRight).toBeCloseTo(11.5, 9);
      expect(trench.medianMin).toBeCloseTo(25, 9);
      expect(newLaneCount(trench.left) + newLaneCount(trench.right)).toBe(4);
      // 中分带 38 m 压掉两侧各 2 × 3.25 m，正好剩 25 m；槽墙外缘到新车道边缘只剩 0.5 m 侧向净宽
      const p = segmentProfile(net, seg);
      expect(p.approaches[end]!.layout.medianWidth).toBeCloseTo(25, 9);
      const nearest = Math.min(...endLanes(p, seg, end).map((l) => Math.min(Math.abs(l.left), Math.abs(l.right))));
      expect(nearest).toBeCloseTo(12.5, 9);
      expect(nearest - (11.5 + 0.5)).toBeCloseTo(0.5, 9);
    }
    // 几何层按车道边缘取槽边，不按整条横断面的外缘（±16 m）
    const cache = new GeometryCache(net);
    for (const id of site.mainChain) {
      const g = cache.getSegment(id)!;
      if (!g.tunnelEdges) continue;
      for (let i = 0; i < g.stations.length; i++) {
        const c = g.centerline.points[i]!;
        expect(distance(g.tunnelEdges.left[i]!, c)).toBeCloseTo(11.5, 6);
        expect(distance(g.tunnelEdges.right[i]!, c)).toBeCloseTo(11.5, 6);
      }
    }
    // 手动只改展宽段长度时沿用新车道宽，验算不会按等宽车道误判放不下（#290）
    const sid = site.inSeg;
    const w = net.getSegment(sid)!.endApproach!;
    const edited = planApproachWidening(net, sid, 'end', { turn: 'left', length: w.length - 10, taper: w.taper, lanes: 2, exitLanes: 2, method: 'median' });
    if (!edited.ok) throw new Error(edited.errors.join('；'));
    net.applyChangeset(edited.changeset, 'forward');
    const after = net.getSegment(edited.segmentId)!.endApproach!;
    expect(after.newLaneWidth).toBeCloseTo(3.25, 9);
    expect(after.exitLaneWidth).toBeCloseTo(3.25, 9);
    // 主幅限速跨过 60 km/h 时槽变宽，辅路展宽压不下中分带，改限速要拦下（#290）
    const main = site.mainChain[0]!;
    const slower = planSetSegmentTraffic(net, main, { speedLimitKmh: 50 });
    if (!slower.ok) throw new Error(slower.errors.join('；'));
    net.applyChangeset(slower.changeset, 'forward');
    const faster = planSetSegmentTraffic(net, main, { speedLimitKmh: 80 });
    expect(faster.ok).toBe(false);
    if (!faster.ok) expect(faster.errors.join('；')).toMatch(/展宽放不下/);
  });

  it('下穿处新车道宽：余宽不到 1.5 m 并进车道，否则留绿化带（#290）', () => {
    // 腾出 7.5 m、侧向净宽 0.5 m、墙厚 0.5 m：正好 2 × 3.25 m
    expect(sideLaneWidth(7.5, 0.5)).toBeCloseTo(3.25, 9);
    // 腾出 5.25 m：放 1 条后余 1.0 m，不到分隔带最小宽度，并进车道
    expect(sideLaneWidth(5.25, 0.5)).toBeCloseTo(4.25, 9);
    // 腾出 6.5 m：放 1 条后余 2.25 m，留作绿化带，车道仍 3.25 m
    expect(sideLaneWidth(6.5, 0.5)).toBeCloseTo(3.25, 9);
  });

  it('两条主辅路交叉的路口：后换的一条穿过路口，仍能认出先做的下穿（#283）', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 300), v(1600, 300), { cs: 'arterial-3board-6-barrier' });
    addRoad(net, v(800, 0), v(800, 1400), { cs: 'arterial-3board-6-barrier' });
    const convert = (xv: boolean): void => {
      for (const id of net.segmentIds()) {
        const seg = net.getSegment(id)!;
        if (seg.crossSectionId !== 'arterial-3board-6-barrier') continue;
        const a = net.getNode(seg.start)!.position;
        const b = net.getNode(seg.end)!.position;
        if ((xv ? Math.abs(a.x - 800) : Math.abs(a.y - 300)) > 1e-6 || (xv ? Math.abs(b.x - 800) : Math.abs(b.y - 300)) > 1e-6) continue;
        const r = planMakeMainSide(net, id);
        if (!r.ok) throw new Error(r.errors.join('；'));
        net.applyChangeset(r.changeset, 'forward');
      }
    };
    convert(false);
    const junction = net.nodeIds().find((id) => mainCrossSite(net, id))!;
    const r = planMainCross(net, junction, 'under');
    if (!r.ok) throw new Error(r.error);
    net.applyChangeset(r.changeset, 'forward');
    // 南北向随后也换成主辅路，整条穿过这个路口（示例城市最后换 x = 0）
    convert(true);
    expectClean(net);
    // 认出的仍是东西向下穿的那一组主幅，而不是穿过路口的另一条主辅路
    const site = mainSplitSite(net, junction)!;
    expect(site.mainChain.length).toBeGreaterThan(0);
    for (const id of site.mainChain) {
      const seg = net.getSegment(id)!;
      expect(seg.crossSectionId).toBe(mainSideSectionId('arterial-3board-6-barrier'));
      for (const nid of [seg.start, seg.end]) expect(net.getNode(nid)!.position.y).toBeCloseTo(300, 6);
    }
  });

  for (const kind of ['under', 'over'] as const) {
    it(`主辅路穿过已有主辅路选${kind === 'under' ? '下穿' : '上跨'}：只改新路主幅，已有路主幅和辅路不动（#578）`, () => {
      const net = new RoadNetwork();
      const MAIN_GROUP = ['local-oneway-2', 'arterial-main-6', 'local-oneway-2'];
      const old = planMainSideRoad(net, v(0, 300), v(1600, 300), MAIN_GROUP, 0);
      if (!old.ok) throw new Error(old.errors.join('；'));
      net.applyChangeset(old.changeset, 'forward');
      const plan = planMainSideRoad(net, v(800, 0), v(800, 600), MAIN_GROUP, 0);
      if (!plan.ok) throw new Error(plan.errors.join('；'));
      const res = withMainCrossChoices(net, plan, [{ position: v(800, 300), mode: kind, index: 0, newElevation: 0, otherElevation: 0 }]);
      if (!res.ok) throw new Error(res.errors.join('；'));
      net.applyChangeset(res.changeset, 'forward');
      expectClean(net);
      const junction = net.nodeIds().find((id) => mainSplitSite(net, id))!;
      const site = mainSplitSite(net, junction)!;
      // 拆出来下穿、上跨的是新路（南北向）的主幅
      for (const id of site.mainChain) {
        const seg = net.getSegment(id)!;
        for (const nid of [seg.start, seg.end]) expect(net.getNode(nid)!.position.x).toBeCloseTo(800, 6);
      }
      const zs = site.mainNodes.map((id) => net.getNode(id)!.elevation);
      expect(kind === 'under' ? Math.min(...zs) < -5 : Math.max(...zs) > 5).toBe(true);
      // 已有路（东西向）仍是整组主辅路组合路段，两端和路口高程都是 0
      const other = throughPairs(net, junction).find((p) => p.inSeg !== site.inSeg && p.outSeg !== site.outSeg)!;
      for (const id of [other.inSeg, other.outSeg]) {
        expect(parseCombinedSectionId(net.getSegment(id)!.crossSectionId)!.parts.map((x) => x.crossSectionId)).toEqual(MAIN_GROUP);
        const seg = net.getSegment(id)!;
        for (const nid of [seg.start, seg.end]) expect(net.getNode(nid)!.elevation).toBe(0);
      }
      // 竖曲线警告收成一句，数值放进悬停说明
      const summary = kind === 'under' ? '主路下穿段竖曲线低于规范' : '主路上跨段竖曲线低于规范';
      expect(res.warnings.filter((w) => /竖曲线/.test(w))).toEqual([summary]);
      expect(res.warningDetails?.[summary]).toMatch(/形竖曲线(半径|长度) .*低于(一般|极限)值/);
      expect(res.warningDetails?.[summary]!.split('；')).toSatisfy((xs: string[]) => xs.length <= 2);
    });
  }

  it('普通路穿过已有主辅路选下穿：已有主辅路不动，普通路从下面穿过（#578）', () => {
    const net = new RoadNetwork();
    const old = planMainSideRoad(net, v(0, 300), v(1600, 300), ['local-oneway-2', 'arterial-main-6', 'local-oneway-2'], 0);
    if (!old.ok) throw new Error(old.errors.join('；'));
    net.applyChangeset(old.changeset, 'forward');
    const before = new Map(old.changeset.segments.added.map((x) => [x.id, JSON.stringify(net.getSegment(x.id))]));
    const beforeNodes = new Map(old.changeset.nodes.added.map((x) => [x.id, JSON.stringify(net.getNode(x.id))]));
    const r = planCrossingRoad(net, {
      kind: 'under',
      start: { kind: 'point', position: v(800, 0) },
      end: { kind: 'point', position: v(800, 600) },
      path: [straightBezier(v(800, 0), v(800, 600))],
      crossSectionId: 'collector-4',
      startElevation: 0,
      endElevation: 0,
    });
    if (!r || !r.ok) throw new Error(r && !r.ok ? r.errors.join('；') : '没有交点');
    net.applyChangeset(r.changeset, 'forward');
    expectClean(net);
    // 已有主辅路的节点和路段全部不变
    for (const [id, json] of before) expect(JSON.stringify(net.getSegment(id))).toBe(json);
    for (const [id, json] of beforeNodes) expect(JSON.stringify(net.getNode(id))).toBe(json);
  });

  it('修平行路选下穿：整组平交，只有主幅下穿', () => {
    const net = new RoadNetwork();
    const r = planAddRoad(net, { start: { kind: 'point', position: v(800, 0) }, end: { kind: 'point', position: v(800, 600) }, crossSectionId: 'collector-4', startElevation: 0, endElevation: 0 });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const plan = planMainSideRoad(net, v(0, 300), v(1600, 300), GROUP, 3);
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    const under = withMainCrossings(net, plan, 'under');
    if (!under.ok) throw new Error(under.errors.join('；'));
    net.applyChangeset(under.changeset, 'forward');
    expectClean(net);
    expect(net.nodeIds().filter((id) => mainSplitSite(net, id))).toHaveLength(1);
  });
});

describe('主路下穿放不下的提示', () => {
  it('新修的主辅路在离自己断头很近处下穿已有主辅路：放不下，报主路下穿或上跨空间不足', () => {
    const net = new RoadNetwork();
    const roads = layoutParallel(GROUP.map((id) => net.getCrossSection(id)!), 3).map((l, i) => ({ crossSectionId: GROUP[i]!, ...l }));
    const old = planParallelRoads(net, { pieces: [straightBezier(v(0, 300), v(1600, 300))], roads, startElevation: 0, endElevation: 0 });
    if (!old.ok) throw new Error(old.errors.join('；'));
    net.applyChangeset(old.changeset, 'forward');
    const plan = planMainSideRoad(net, v(60, 240), v(60, 600), GROUP, 3);
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    const r = withMainCrossings(net, plan, 'under');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toMatch(/主路下穿或上跨空间不足/);
  });
});
