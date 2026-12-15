import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../math/types';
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
  if (r.ok) return '';
  expect(r.errors).toEqual(['车道变少的渐变段长度不足']);
  return r.blocker?.detail ?? '';
}

describe('变宽相接放不下：报错里的办法', () => {
  it('路口在 300 m 处、右侧红线对齐：提示把路口挪到几米以外（挪过去恰好放得下），或改用中心对齐', () => {
    const net = wideRoad(300);
    const e = error(net, 'right');
    expect(e).toMatch(/^车道变少的渐变段至少要 499\.4 m（GB 5768\.3 第 7\.1\.2 条），较宽的路从变宽点到路口只有 300\.0 m，路口（到转角路缘弧起点）占去 [\d.]+ m，只够 [\d.]+ m。/);
    expect(e).not.toContain('续画');
    expect(e).toContain('，或改用中心对齐（渐变段 221 m）');
    const n = Number(/挪到离变宽点 (\d+) m 以外/.exec(e)![1]);
    expect(planAddRoad(wideRoad(n), narrowRequest(wideRoad(n), 'right')).ok).toBe(true);
    expect(planAddRoad(wideRoad(n - 1), narrowRequest(wideRoad(n - 1), 'right')).ok).toBe(false);
  });

  it('路口在 100 m 处：哪种对齐都放不下，写出中心对齐也要多长', () => {
    const net = wideRoad(100);
    const e = error(net, 'right');
    expect(e).toMatch(/办法：把路口挪到离变宽点 \d+ m 以外，改用中心对齐也要 221 m，仍放不下，或改用宽度更接近的道路$/);
    expect(error(net, 'center')).toMatch(/办法：把路口挪到离变宽点 \d+ m 以外，或改用宽度更接近的道路$/);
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
