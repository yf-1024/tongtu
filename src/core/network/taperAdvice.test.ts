import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../math/types';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { addRoad, v } from '../testing/scenarios';
import { totalWidth } from './crossSections';
import { type AddRoadRequest, planAddRoad } from './operations';
import { RoadNetwork } from './RoadNetwork';
import type { NodeId } from './types';

// 变宽相接放不下时报错里的办法（docs/modules/road-planning.md"变宽相接"）：挪路口、换对齐方式、换路，都给出数字。

const wideCs = 'arterial-4board-6';

function nodeAt(net: RoadNetwork, p: Vec2): NodeId {
  return net.nodeIds().find((id) => {
    const n = net.getNode(id)!.position;
    return Math.hypot(n.x - p.x, n.y - p.y) < 0.5;
  })!;
}

/** 从 (0, 0) 的路端按 align 向东接 collector-4（左右按画线方向，与吸附点相同）。 */
function narrowRequest(net: RoadNetwork, align: 'center' | 'left' | 'right'): AddRoadRequest {
  const half = (totalWidth(net.getCrossSection(wideCs)!) - totalWidth(net.getCrossSection('collector-4')!)) / 2;
  const y = align === 'center' ? 0 : align === 'right' ? -half : half;
  return { start: { kind: 'node', nodeId: nodeAt(net, v(0, 0)) }, end: { kind: 'point', position: v(200, y) }, crossSectionId: 'collector-4', startElevation: 0, endElevation: 0, startAlign: align };
}

/** 主干路 (−length, 0) → (0, 0)，西端接一条南北向的路成路口（farJunction 为 false 时西端是断头）。 */
function wideRoad(length: number, farJunction = true): RoadNetwork {
  const net = new RoadNetwork();
  addRoad(net, v(-length, 0), v(0, 0), { cs: wideCs });
  if (farJunction) addRoad(net, v(-length, -100), v(-length, 100));
  return net;
}

function error(net: RoadNetwork, align: 'center' | 'left' | 'right'): string {
  const r = planAddRoad(net, narrowRequest(net, align));
  expect(r.ok).toBe(false);
  return r.ok ? '' : r.errors.join('；');
}

/** 放不下时还差的米数：按中心对齐修好后的布局量可用长度（可用长度与对齐方式无关）。 */
function shortfall(net: RoadNetwork, required: number): number {
  const plan = planAddRoad(net, narrowRequest(net, 'center'));
  if (!plan.ok) throw new Error(plan.errors.join('；'));
  const copy = RoadNetwork.fromJSON(net.toJSON());
  copy.applyChangeset(plan.changeset, 'forward');
  const t = computeJunctionLayout(copy, nodeAt(copy, v(0, 0)))!.transition!;
  return Math.ceil(required - t.available);
}

describe('变宽相接放不下：报错里的办法', () => {
  it('路口在 300 m 处、右侧红线对齐：续画较宽的路差的米数，或改用中心对齐（放得下，写出渐变段长度）', () => {
    const net = wideRoad(300);
    const e = error(net, 'right');
    expect(e).toMatch(/^车道变少的渐变段至少要 499\.4 m（GB 5768\.3 第 7\.1\.2 条），较宽的路从变宽点到路口只有 300\.0 m，路口（到转角路缘弧起点）占去 [\d.]+ m，只够 [\d.]+ m。/);
    const x = shortfall(net, 499.355);
    expect(e).toContain(`办法：先把较宽的路续画 ${x} m 以上，再从新的端头接较窄的路，或改用中心对齐（渐变段 221 m）`);
  });

  it('路口在 100 m 处：哪种对齐都放不下，写出中心对齐也要多长', () => {
    const net = wideRoad(100);
    const e = error(net, 'right');
    expect(e).toMatch(/办法：先把较宽的路续画 \d+ m 以上，再从新的端头接较窄的路，改用中心对齐也要 221 m，仍放不下，或改用宽度更接近的道路$/);
    expect(error(net, 'center')).toMatch(/办法：先把较宽的路续画 \d+ m 以上，再从新的端头接较窄的路，或改用宽度更接近的道路$/);
  });

  it('较宽的路另一端是断头：建议把较宽的路再画长', () => {
    const net = wideRoad(150, false);
    expect(error(net, 'center')).toMatch(/较宽的路从变宽点到路的尽头只有 150\.0 m，只够 149\.0 m。办法：把较宽的路再画长 \d+ m 以上，或改用宽度更接近的道路$/);
  });

  it('左侧红线对齐：两侧对称的双向路换另一侧不会更短，只建议中心对齐', () => {
    const net = wideRoad(300);
    // 双向路两侧对称：左、右红线对齐一样长，都比中心对齐长，所以从右侧换左侧不会更短，只建议中心对齐
    expect(error(net, 'left')).toContain('或改用中心对齐（渐变段 221 m）');
    expect(error(net, 'left')).not.toContain('另一侧');
  });
});
