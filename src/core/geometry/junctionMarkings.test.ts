import { describe, expect, it } from 'vitest';
import { pointInPolygon } from '../math/polygon';
import { RoadNetwork } from '../network/RoadNetwork';
import type { CrossSection } from '../network/types';
import { planMainSideRoad } from '../testing/combined';
import { planSetJoinMode } from '../network/joinMode';
import { addRoad, v } from '../testing/scenarios';
import { GeometryCache } from './GeometryCache';
import type { JunctionGeometry } from './types';

// 掉头导向线（docs/modules/junction-markings.md"导向线"）：掉头段里的掉头画在停止线前的路段上，
// 放不下掉头段的臂在路口里掉头，导向线在路口里；退回时的提示在路口标记页里（issue #239）。

/** 中央分隔带 width 米的双向 6 车道主干路：把 arterial-4board-6 的中央绿化带改宽，人行道相应变窄保持总宽。 */
function arterialWithMedian(net: RoadNetwork, width: number): string {
  const base = net.getCrossSection('arterial-4board-6')!;
  const median = (k: number) => base.elements[k]!.kind === 'median';
  const central = base.elements.reduce((best, e, k) => (e.kind === 'median' && (!median(best) || e.width > base.elements[best]!.width) ? k : best), 0);
  const extra = (base.elements[central]!.width - width) / 2;
  const last = base.elements.length - 1;
  const cs: CrossSection = {
    ...base,
    id: `test-uturn-median-${width}`,
    elements: base.elements.map((e, k) => (k === central ? { ...e, width } : k === 0 || k === last ? { ...e, width: e.width + extra } : e)),
  };
  net.registerCrossSection(cs);
  return cs.id;
}

/** 东西向 8 m 中央分隔带的主干路与南北向次干路十字相交；east 是把东臂截到这么长（太短时放不下掉头段）。 */
function build(east: number): JunctionGeometry {
  const net = new RoadNetwork();
  addRoad(net, v(-150, 0), v(east, 0), { cs: arterialWithMedian(net, 8) });
  addRoad(net, v(0, -120), v(0, 120), { cs: 'local-2' });
  const cache = new GeometryCache(net);
  const id = net.nodeIds().find((n) => cache.getJunction(n)?.arms.length === 4)!;
  return cache.getJunction(id)!;
}

const yellow = (j: JunctionGeometry) => j.markings.filter((m) => m.kind === 'guide-line' && m.color === 'yellow');

describe('掉头导向线的位置', () => {
  it('掉头段里的掉头：黄色导向线整条在停止线前的路段上，不进路口', () => {
    const j = build(150);
    expect(j.connections.some((c) => c.turn === 'uturn' && !c.uturnZone)).toBe(false);
    const lines = yellow(j);
    expect(lines.length).toBeGreaterThan(0);
    // 8 m 中央分隔带宽于 6 m：掉头段里的掉头画黄色导向线，整条在停止线前的路段上
    for (const m of lines) for (const p of m.points) expect(pointInPolygon(p, j.polygon)).toBe(false);
  });

  it('放不下掉头段的臂：掉头在路口里，黄色导向线在路口里，画法和路口内掉头相同', () => {
    // 东臂只有 40 m，扣掉两端退让放不下掉头段，退回路口里掉头；其余三条臂有掉头段
    const j = build(40);
    expect(j.connections.some((c) => c.turn === 'uturn' && !c.uturnZone)).toBe(true);
    const inJunction = yellow(j).filter((m) => m.points.every((p) => pointInPolygon(p, j.polygon)));
    expect(inJunction.length).toBeGreaterThan(0);
  });

  it('主辅路：中央分隔带窄于 6 m 时，掉头越到辅路车道也不画黄色导向线', () => {
    // 两侧单向辅路 + 1 m 中央分隔带的主干路：掉头从主路最左车道越到对向辅路车道，
    // 中间是 1 m 中央分隔带和 7.75 m 侧分带；侧分带不算判断导向线的分隔带（#307）
    const net = new RoadNetwork();
    const plan = planMainSideRoad(net, v(-500, 0), v(500, 0), ['local-oneway-2', 'arterial-3board-6-barrier', 'local-oneway-2'], 0);
    if (!plan.ok) throw new Error(`主辅路场景搭建失败：${plan.errors.join('；')}`);
    net.applyChangeset(plan.changeset, 'forward');
    addRoad(net, v(0, -250), v(0, 250), { cs: 'local-2' });
    const id = net.nodeIds().find((n) => net.getNode(n)!.segments.length === 4)!;
    // 掉头导向线只画在完整路口里：这个路口默认是十字辅路接入口，没有主路掉头
    const set = planSetJoinMode(net, id, 'full');
    if (!set.ok) throw new Error(set.errors.join('；'));
    net.applyChangeset(set.changeset, 'forward');
    const cache = new GeometryCache(net);
    const j = cache.getJunction(id)!;
    expect(j.connections.some((c) => c.turn === 'uturn' && c.uturnZone)).toBe(true);
    expect(yellow(j)).toHaveLength(0);
  });
});


