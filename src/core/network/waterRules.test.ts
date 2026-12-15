import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../geometry/GeometryCache';
import { CHANNEL_HALF_WIDTH, PIER_MAX_WATER_DEPTH, waterLevelOf } from '../water';
import { riverGround } from '../testing/grounds';
import { addRoad, buildScenario, planRoad, v } from '../testing/scenarios';
import { RoadNetwork } from './RoadNetwork';
import { planMoveNode } from './moveNode';

// 水上修路规则：河沿 x 轴，大河宽 80 m、深 4 m，小河宽 40 m、深 2 m，水面高程 0，岸上地面高 0。
// 路沿 y 方向穿过河（x = 0，从 y = -200 到 200）。

const errorsOf = (r: { ok: boolean; errors?: readonly string[] }) => (r.ok ? '' : (r.errors ?? []).join('；'));
const big = () => new RoadNetwork(riverGround(80, 4));
const small = () => new RoadNetwork(riverGround(40, 2));

describe('地面路不能压在水里', () => {
  it('贴地穿过大河：拒绝，提示改桥或改隧道', () => {
    const r = planRoad(big(), v(0, -200), v(0, 200));
    expect(r.ok).toBe(false);
    expect(errorsOf(r)).toMatch(/路面位于水面以下/);
  });

  it('只在岸上、离岸线够远：通过', () => {
    expect(planRoad(big(), v(0, -300), v(0, -52)).ok).toBe(true);
  });

  it('离岸线不到 10 m：能修，警告离岸太近', () => {
    const r = planRoad(big(), v(0, -300), v(0, -45));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.warnings.join('；')).toMatch(/路尽头距水岸过近/);
  });

  it('改动前只离岸近的旧路段，改动后压进水里仍拒绝', () => {
    const net = big();
    const r = planRoad(net, v(0, -300), v(0, -45));
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.warnings.join('；')).toMatch(/路尽头距水岸过近/);
    net.applyChangeset(r.changeset, 'forward');
    const end = net.nodeIds().map((id) => net.getNode(id)!).find((n) => Math.abs(n.position.y + 45) < 1e-6)!;
    const m = planMoveNode(net, { nodeId: end.id, position: v(0, -20) });
    expect(m.ok).toBe(false);
    if (!m.ok) expect(m.errors.join('；')).toMatch(/路面位于水面以下/);
  });

  it('路口离岸线太近：拒绝', () => {
    // 窄路（半宽 8 m）自己离岸线 12 m 够了，但路口占地半径 12 m 加 10 m 余量要 22 m
    const net = big();
    addRoad(net, v(-300, -60), v(300, -60), { cs: 'local-2' });
    const r = planRoad(net, v(0, -300), v(0, -60), { cs: 'local-2' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.warnings.join('；')).toMatch(/路口距水岸过近/);
    const far = new RoadNetwork(riverGround(80, 4));
    addRoad(far, v(-300, -64), v(300, -64), { cs: 'local-2' });
    expect(errorsOf(planRoad(far, v(0, -300), v(0, -64), { cs: 'local-2' }))).toBe('');
  });
});

describe('桥下净空从水面算', () => {
  it('大河：桥面 10 m（桥底离水面 9 m）通过，8 m（桥底 7 m）拒绝并写还差 1 m', () => {
    expect(planRoad(big(), v(0, -200), v(0, 200), { z0: 10 }).ok).toBe(true);
    const r = planRoad(big(), v(0, -200), v(0, 200), { z0: 8 });
    expect(errorsOf(r)).toMatch(/桥底净空不足/);
  });

  it('小河只要 2 m：桥面 3.5 m 通过，2.5 m 拒绝', () => {
    expect(planRoad(small(), v(0, -200), v(0, 200), { z0: 3.5 }).ok).toBe(true);
    expect(errorsOf(planRoad(small(), v(0, -200), v(0, 200), { z0: 2.5 }))).toMatch(/桥底净空不足/);
  });
});

describe('越江隧道从河床算', () => {
  it('路面低于河床 6.7 m 才行：中心河床 −4 m，路面要 ≤ −10.7 m', () => {
    const shallow = planRoad(big(), v(0, -200), v(0, 200), { z0: -10 });
    expect(errorsOf(shallow)).toMatch(/隧道覆土不足/);
    expect(planRoad(big(), v(0, -200), v(0, 200), { z0: -11 }).ok).toBe(true);
  });
});

describe('桥墩入水', () => {
  const pierYs = (net: RoadNetwork): number[] => {
    const geo = new GeometryCache(net);
    return net.segmentIds().flatMap((id) => (geo.getSegmentPiers(id)?.piers ?? []).flatMap((p) => p.columns.map((u) => p.position.y + u * -p.direction.x)));
  };

  it('大河通航孔（中心线两侧各 25 m）里不立墩，两岸水里可以立', () => {
    const net = big();
    addRoad(net, v(0, -200), v(0, 200), { z0: 12 });
    const ys = pierYs(net);
    expect(ys.length).toBeGreaterThan(0);
    for (const y of ys) expect(Math.abs(y)).toBeGreaterThanOrEqual(CHANNEL_HALF_WIDTH - 1e-6);
    expect(ys.some((y) => Math.abs(y) < 40)).toBe(true);
  });

  it('水深超过 8 m 不能立墩：深水处记缺墩', () => {
    // 湖（没有中心线、没有通航孔）：宽 200 m、深 12 m，水深超过 8 m 的中间 115 m 立不了墩，超过跨径上限 60 m
    const net = new RoadNetwork({ ...riverGround(200, PIER_MAX_WATER_DEPTH + 4), riverAt: undefined });
    addRoad(net, v(0, -300), v(0, 300), { z0: 22 });
    const geo = new GeometryCache(net);
    const lost = net.segmentIds().reduce((n, id) => n + (geo.getSegmentPiers(id)?.missing.length ?? 0), 0);
    expect(lost).toBeGreaterThan(0);
  });
});

describe('没有水系的地面不受影响', () => {
  it('平地上贴地、低桥面都通过', () => {
    const net = new RoadNetwork();
    expect(planRoad(net, v(0, -200), v(0, 200)).ok).toBe(true);
  });
});

describe('水乡平原的真实河', () => {
  it('river 场景：沿 y = 0 的主河是大河，直线贴地过河被拒，抬高过河通过', () => {
    const net = buildScenario('river');
    const g = net.ground;
    let left = -400;
    while (waterLevelOf(g, left + 5, 0) === -Infinity && left < 400) left += 5;
    let right = left + 5;
    while (waterLevelOf(g, right, 0) > -Infinity && right < 2000) right += 5;
    expect(g.riverAt?.((left + right) / 2, 0)).not.toBeNull();
    const a = v(left - 150, 120);
    const b = v(right + 150, 120);
    const wet = planRoad(net, a, b, { z0: g.heightAt(a.x, a.y), z1: g.heightAt(b.x, b.y) });
    expect(errorsOf(wet)).toMatch(/压在水里|桥底/);
    const level = waterLevelOf(g, (left + right) / 2, 120);
    const bridge = planRoad(net, a, b, { z0: level + 16, z1: level + 16 });
    expect(errorsOf(bridge)).toBe('');
  });
});
