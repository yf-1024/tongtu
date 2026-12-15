import { describe, expect, it } from 'vitest';
import { DECK_THICKNESS } from '../geometry/constants';
import { straightBezier } from '../math/bezier';
import { pickTangentCandidate, tangentCandidates } from '../math/tangentPath';
import { scale } from '../math/vec';
import { addRoad, v } from '../testing/scenarios';
import { riverGround } from '../testing/grounds';
import { CLEARANCE_BIG, TUNNEL_BELOW_BED } from '../water';
import { RoadNetwork } from './RoadNetwork';
import { planConnectRamp } from './rampConnect';
import { planRamp } from './rampPlan';
import { waterAdjustedPath } from './rampWater';
import { partWaterChoices } from './waterCrossing';
import { findRampSite, rampDrawStart } from './rampSite';
import { validateNetwork } from './validate';

// 匝道过水快捷方式（#499）：出口匝道过水时按桥的最低净空求纵断面，坡度取匝道最大纵坡。

/** 河沿 x 轴、y ∈ [-40, 40]，岸上地面高 0；主线在河北岸 y = 200，向东。 */
function northBankNet(): { net: RoadNetwork; site: NonNullable<ReturnType<typeof findRampSite>> } {
  const net = new RoadNetwork(riverGround(80, 4));
  addRoad(net, v(-500, 200), v(500, 200), { cs: 'expressway-1way-3' });
  const site = findRampSite(net, v(0, 195), 5)!;
  return { net, site };
}

describe('匝道过水快捷方式', () => {
  it('出口匝道过河：桥面按最低净空抬高，坡度不超过匝道最大纵坡，修出的路网合法', () => {
    const { net, site } = northBankNet();
    const plan = planRamp(net, {
      kind: 'exit',
      segmentId: site.segmentId,
      s: site.s,
      far: { kind: 'point', position: v(600, -300) },
      farElevation: 0,
      crossSectionId: 'ramp-1-8m',
      water: 'bridge',
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    // 过水段纵断面由水段约束求，坡度不会超过限值
    expect(plan.warnings.filter((w) => w.startsWith('纵坡'))).toEqual([]);
    net.applyChangeset(plan.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    // 水段（y ∈ [-40, 40]）上的桥面不低于净空加桥面厚：中间跨水那一段整体在桥面高度
    const over = net.nodeIds().map((id) => net.getNode(id)!).filter((n) => Math.abs(n.position.y) <= 90);
    expect(over.length).toBeGreaterThan(0);
    for (const n of over) expect(n.elevation).toBeGreaterThanOrEqual(CLEARANCE_BIG + DECK_THICKNESS);
  });

  it('出口匝道过河用隧道：水段路面压到最深河床以下 TUNNEL_BELOW_BED', () => {
    const { net, site } = northBankNet();
    const plan = planRamp(net, {
      kind: 'exit',
      segmentId: site.segmentId,
      s: site.s,
      far: { kind: 'point', position: v(400, -200) },
      farElevation: 0,
      crossSectionId: 'ramp-1-8m',
      water: 'tunnel',
    });
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    net.applyChangeset(plan.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    // 河床最低 −4 m（河心），水下路面不高于 −4 − 6.7
    const under = net.nodeIds().map((id) => net.getNode(id)!).filter((n) => Math.abs(n.position.y) < 30);
    expect(under.length).toBeGreaterThan(0);
    for (const n of under) expect(n.elevation).toBeLessThanOrEqual(-4 - TUNNEL_BELOW_BED);
  });

  it('高速公路出口匝道过河：上下坡限值不同时，两侧都不超过各自的限值', () => {
    // JTG/T D21 的出口匝道上下坡限值不一样，包络两侧一上一下，取小的那个
    const net = new RoadNetwork(riverGround(80, 4));
    addRoad(net, v(-500, 200), v(500, 200), { cs: 'highway-1way-3' });
    const site = findRampSite(net, v(0, 195), 5)!;
    const plan = planRamp(net, {
      kind: 'exit',
      segmentId: site.segmentId,
      s: site.s,
      far: { kind: 'point', position: v(600, -300) },
      farElevation: 0,
      crossSectionId: 'ramp-1-8m',
      water: 'bridge',
    });
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    expect(plan.warnings.filter((w) => w.startsWith('纵坡'))).toEqual([]);
  });

  it('连接匝道跨河：中点按整条线的水段取桥面高程，两半在桥面上接上', () => {
    const net = new RoadNetwork(riverGround(80, 4));
    addRoad(net, v(-500, 200), v(500, 200), { cs: 'expressway-1way-3' });
    addRoad(net, v(500, -200), v(-500, -200), { cs: 'expressway-1way-3' });
    const a = findRampSite(net, v(0, 195), 5)!;
    const b = findRampSite(net, v(0, -195), 5)!;
    const from = rampDrawStart(net, a, 'exit', 'ramp-1-8m')!;
    const to = rampDrawStart(net, b, 'entry', 'ramp-1-8m')!;
    const cand = pickTangentCandidate(
      tangentCandidates({ start: from.position, startDirection: from.direction, end: to.position, endDirection: scale(to.direction, -1), minRadius: 60, floorRadius: 6 }),
    )!;
    const plan = planConnectRamp(net, {
      exitSegmentId: a.segmentId,
      exitS: a.s,
      entryPosition: b.position,
      strokes: [],
      pieces: cand.pieces,
      startElevation: from.elevation,
      endElevation: to.elevation,
      crossSectionId: 'ramp-1-8m',
      junctionLanes: 'single',
      water: 'bridge',
    });
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    expect(plan.warnings.filter((w) => w.startsWith('纵坡'))).toEqual([]);
    net.applyChangeset(plan.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    const over = net.nodeIds().map((id) => net.getNode(id)!).filter((n) => Math.abs(n.position.y) <= 90);
    expect(over.length).toBeGreaterThan(0);
    for (const n of over) expect(n.elevation).toBeGreaterThanOrEqual(CLEARANCE_BIG + DECK_THICKNESS);
  });

  it('逐水段选桥 / 隧道：两个水段一个隧道一个桥', () => {
    const riverAt = (y: number) => Math.min(Math.abs(y), Math.abs(y - 800));
    const ground = {
      flat: false,
      heightAt: (_x: number, y: number) => {
        const d = riverAt(y);
        return d < 40 ? -4 * (1 - (d / 40) ** 2) : 0;
      },
      waterLevelAt: (_x: number, y: number) => (riverAt(y) < 40 ? 0 : -Infinity),
    };
    const piece = { bezier: straightBezier(v(0, -400), v(0, 1200)), z0: 0, z1: 0, stroke: 0 };
    const r = waterAdjustedPath(ground, [piece], 4, { waterDefault: 'bridge', waterChoices: [{ index: 0, mode: 'tunnel' }] }, 0, 0, 40, 'exit', 'city');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const zs = r.pieces.flatMap((p) => [p.z0, p.z1]);
    expect(Math.min(...zs)).toBeLessThanOrEqual(-4 - TUNNEL_BELOW_BED);
    expect(Math.max(...zs)).toBeGreaterThanOrEqual(CLEARANCE_BIG + DECK_THICKNESS);
  });

  it('逐水段选择换算到后半笔：接缝落在水里时，后半笔按整条线的同一个水段选中隧道', () => {
    const ground = riverGround(80, 4);
    const prior = [straightBezier(v(0, -100), v(0, 20))];
    const part = [straightBezier(v(0, 20), v(0, 100))];
    expect(partWaterChoices(ground, prior, part, 4, [{ index: 0, mode: 'tunnel' }])).toEqual([{ index: 0, mode: 'tunnel' }]);
  });

  it('连接匝道选隧道：两半都按河床下穿', () => {
    const net = new RoadNetwork(riverGround(80, 4));
    addRoad(net, v(-500, 200), v(500, 200), { cs: 'expressway-1way-3' });
    addRoad(net, v(500, -200), v(-500, -200), { cs: 'expressway-1way-3' });
    const a = findRampSite(net, v(0, 195), 5)!;
    const b = findRampSite(net, v(0, -195), 5)!;
    const from = rampDrawStart(net, a, 'exit', 'ramp-1-8m')!;
    const to = rampDrawStart(net, b, 'entry', 'ramp-1-8m')!;
    const cand = pickTangentCandidate(
      tangentCandidates({ start: from.position, startDirection: from.direction, end: to.position, endDirection: scale(to.direction, -1), minRadius: 60, floorRadius: 6 }),
    )!;
    const plan = planConnectRamp(net, {
      exitSegmentId: a.segmentId,
      exitS: a.s,
      entryPosition: b.position,
      strokes: [],
      pieces: cand.pieces,
      startElevation: from.elevation,
      endElevation: to.elevation,
      crossSectionId: 'ramp-1-8m',
      junctionLanes: 'single',
      waterDefault: 'bridge',
      waterChoices: [{ index: 0, mode: 'tunnel' }],
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    net.applyChangeset(plan.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    const under = net.nodeIds().map((id) => net.getNode(id)!).filter((n) => Math.abs(n.position.y) < 30);
    expect(under.length).toBeGreaterThan(0);
    for (const n of under) expect(n.elevation).toBeLessThanOrEqual(-4 - TUNNEL_BELOW_BED);
  });

  it('没有水系的地面上快捷方式不起作用，规划结果与不带它相同', () => {
    const flat = new RoadNetwork();
    addRoad(flat, v(-500, 200), v(500, 200), { cs: 'expressway-1way-3' });
    const site = findRampSite(flat, v(0, 200), 5)!;
    const req = {
      kind: 'exit' as const,
      segmentId: site.segmentId,
      s: site.s,
      far: { kind: 'point' as const, position: v(400, -200) },
      farElevation: 0,
      crossSectionId: 'ramp-1-8m',
    };
    const a = planRamp(flat, req);
    const b = planRamp(flat, { ...req, water: 'bridge' });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(b.changeset).toEqual(a.changeset);
  });
});
