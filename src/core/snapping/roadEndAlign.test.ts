import { describe, expect, it } from 'vitest';
import { computeSegmentGeometry } from '../geometry/GeometryCache';
import { nodeType } from '../geometry/nodeType';
import type { Vec2 } from '../math/types';
import { totalWidth } from '../network/crossSections';
import { planAddRoad } from '../network/operations';
import { RoadNetwork } from '../network/RoadNetwork';
import { addRoad, v } from '../testing/scenarios';
import { computeSnap, roadEndAlignPoints } from './snap';
import type { SnapQuery } from './types';

// 路端的三个吸附点（docs/modules/snapping.md"语义"）：中心、左右红线，吸到哪个就按哪种方式对齐。

function query(over: Partial<SnapQuery> & { cursor: Vec2 }): SnapQuery {
  return {
    elevation: 0,
    radius: 4,
    role: 'start',
    crossSectionId: 'collector-4',
    start: null,
    control: null,
    previousDirection: null,
    settings: { grid: true, align: true, angle: true },
    free: false,
    ...over,
  };
}

/** 主干路（向东画）在 x = 0 处是断头。 */
function arterialEnd(): { net: RoadNetwork; half: number } {
  const net = new RoadNetwork();
  // 边缘对齐的渐变段约 300 m（60 km/h，公式（1）），主干路要够长
  addRoad(net, v(-400, 0), v(0, 0), { cs: 'arterial-3board-6' });
  const half = (totalWidth(net.getCrossSection('arterial-3board-6')!) - totalWidth(net.getCrossSection('collector-4')!)) / 2;
  return { net, half };
}

const nodeAt = (net: RoadNetwork, p: Vec2) => net.nodeIds().map((id) => net.getNode(id)!).find((n) => Math.hypot(n.position.x - p.x, n.position.y - p.y) < 1e-6)!;

describe('路端的对齐点', () => {
  it('较窄的新路从较宽的路端续画：中心和两侧红线三个点，左右按画线方向', () => {
    const { net, half } = arterialEnd();
    const end = nodeAt(net, v(0, 0));
    const pts = roadEndAlignPoints(net, end.id, 'collector-4', 'start');
    expect(pts.map((p) => p.align)).toEqual(['center', 'left', 'right']);
    // 向东画：左侧是北（y 为正）
    expect(pts[1]!.position.y).toBeCloseTo(half, 6);
    expect(pts[2]!.position.y).toBeCloseTo(-half, 6);
    expect(pts[1]!.position.x).toBeCloseTo(0, 6);
  });

  it('一样宽时没有对齐点（按普通节点吸附）', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(0, 0), { cs: 'collector-4' });
    expect(roadEndAlignPoints(net, nodeAt(net, v(0, 0)).id, 'collector-4', 'start')).toEqual([]);
    const r = computeSnap(net, query({ cursor: v(1, 1) }));
    expect(r.kind).toBe('node');
    expect(r.align).toBeUndefined();
  });

  it('不是断头时没有对齐点', () => {
    const { net } = arterialEnd();
    addRoad(net, v(0, 0), v(0, 150), { cs: 'collector-4' });
    expect(roadEndAlignPoints(net, nodeAt(net, v(0, 0)).id, 'local-2', 'start')).toEqual([]);
  });

  it('光标靠近哪个点就吸到哪个点，带对齐方式和说明', () => {
    const { net, half } = arterialEnd();
    const c = computeSnap(net, query({ cursor: v(1, 0.5) }));
    expect(c.align).toBe('center');
    expect(c.notes).toEqual(['中心对齐']);
    const l = computeSnap(net, query({ cursor: v(1, half + 1) }));
    expect(l.align).toBe('left');
    expect(l.target).toEqual({ kind: 'node', nodeId: nodeAt(net, v(0, 0)).id });
    expect(l.position.y).toBeCloseTo(half, 6);
    expect(l.notes).toEqual(['左侧边缘对齐']);
    const r = computeSnap(net, query({ cursor: v(-1, -half - 1) }));
    expect(r.align).toBe('right');
    expect(r.notes).toEqual(['右侧边缘对齐']);
    // 曲线控制点不吸附路端
    const ctl = computeSnap(net, query({ cursor: v(1, half + 1), role: 'control', start: { position: v(100, 0), elevation: 0, target: { kind: 'point', position: v(100, 0) } } }));
    expect(ctl.align).toBeUndefined();
  });

  it('三种对齐都修得出变宽点，较窄一条的中心线端点就是吸附点', () => {
    for (const [cursorY, align] of [
      [0.5, 'center'],
      [1, 'left'],
      [-1, 'right'],
    ] as const) {
      const { net, half } = arterialEnd();
      const y = align === 'center' ? cursorY : cursorY + Math.sign(cursorY) * half;
      const s = computeSnap(net, query({ cursor: v(1, y) }));
      expect(s.align).toBe(align);
      const res = planAddRoad(net, {
        start: s.target,
        end: { kind: 'point', position: v(200, s.position.y) },
        crossSectionId: 'collector-4',
        startElevation: 0,
        endElevation: 0,
        startAlign: s.align,
      });
      expect(res.ok, res.ok ? '' : res.errors.join('；')).toBe(true);
      if (!res.ok) continue;
      net.applyChangeset(res.changeset, 'forward');
      const n = nodeAt(net, v(0, 0));
      expect(nodeType(net, n.id)?.kind).toBe('transition');
      // 渐变段画在较宽的主干路里
      const wide = computeSegmentGeometry(net, net.getNode(n.id)!.segments.find((id) => net.getSegment(id)!.crossSectionId === 'arterial-3board-6')!)!;
      expect(wide.tapers.length).toBe(1);
      const narrow = net.getCurve(res.newSegmentIds[0]!)!;
      expect(narrow.bezier.p0.y).toBeCloseTo(s.position.y, 6);
    }
  });

  it('较宽的新路从较窄的路端续画：节点挪到新路中心线端点', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(0, 0), { cs: 'collector-4' });
    const half = (totalWidth(net.getCrossSection('arterial-3board-6')!) - totalWidth(net.getCrossSection('collector-4')!)) / 2;
    const id = nodeAt(net, v(0, 0)).id;
    const pts = roadEndAlignPoints(net, id, 'arterial-3board-6', 'start');
    expect(pts.map((p) => p.align)).toEqual(['center', 'left', 'right']);
    // 新路右侧红线与次干路右侧红线对齐：新路中心线在次干路中心线左侧（北）
    const right = pts.find((p) => p.align === 'right')!;
    expect(right.position.y).toBeCloseTo(half, 6);
    const s = computeSnap(net, query({ cursor: v(0.5, half), crossSectionId: 'arterial-3board-6' }));
    expect(s.align).toBe('right');
    const res = planAddRoad(net, {
      start: s.target,
      end: { kind: 'point', position: v(400, s.position.y) },
      crossSectionId: 'arterial-3board-6',
      startElevation: 0,
      endElevation: 0,
      startAlign: s.align,
    });
    expect(res.ok, res.ok ? '' : res.errors.join('；')).toBe(true);
    if (!res.ok) return;
    net.applyChangeset(res.changeset, 'forward');
    expect(net.getNode(id)!.position.y).toBeCloseTo(half, 6);
    expect(nodeType(net, id)?.kind).toBe('transition');
  });

  it('按右侧边缘对齐起笔后，终点吸到从对齐起点出发、平行于较宽路的延长线，不出现节点中心的延长线（M5-P10）', () => {
    const { net, half } = arterialEnd();
    const s = computeSnap(net, query({ cursor: v(0.5, -half) }));
    expect(s.align).toBe('right');
    const start = { position: s.position, elevation: 0, target: s.target, align: s.align };
    // 光标往旁边偏 8 m（节点中心那条延长线在 y = 0，离光标 > 半径）
    const r = computeSnap(net, query({ role: 'end', start, cursor: v(25, s.position.y + 2), settings: { grid: false, align: true, angle: false } }));
    expect(r.kind).toBe('extension');
    expect(r.position.y).toBeCloseTo(s.position.y, 6);
    const g = r.guides[0]!;
    expect(Math.abs(g.from.y - s.position.y)).toBeLessThan(1e-6);
    // 光标贴近节点中心的延长线时不再吸上去
    const r2 = computeSnap(net, query({ role: 'end', start, cursor: v(25, 0.5), settings: { grid: false, align: true, angle: false } }));
    expect(r2.guides.every((x) => Math.abs(x.from.y) > 1)).toBe(true);
  });

  it('终点落在路端：按到达方向分左右', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(400, 0), { cs: 'arterial-3board-6' });
    const half = (totalWidth(net.getCrossSection('arterial-3board-6')!) - totalWidth(net.getCrossSection('collector-4')!)) / 2;
    const start = { position: v(-200, 0), elevation: 0, target: { kind: 'point' as const, position: v(-200, 0) } };
    // 向东画到路端：右侧是南
    const r = computeSnap(net, query({ role: 'end', start, cursor: v(-1, -half - 0.5) }));
    expect(r.align).toBe('right');
    const res = planAddRoad(net, {
      start: { kind: 'point', position: v(-200, r.position.y) },
      end: r.target,
      crossSectionId: 'collector-4',
      startElevation: 0,
      endElevation: 0,
      endAlign: r.align,
    });
    expect(res.ok, res.ok ? '' : res.errors.join('；')).toBe(true);
  });

  it('元素对应不上的组合不给边缘对齐点', () => {
    // 三块板主干路（绿化带在非机动车道与车行道之间）接 collector-4-32m（绿化带在人行道与非机动车道之间）：
    // 元素顺序对不上，退回旧做法，只能中心对齐
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(0, 0), { cs: 'arterial-3board-6' });
    const pts = roadEndAlignPoints(net, nodeAt(net, v(0, 0)).id, 'collector-4-32m', 'start');
    expect(pts.map((p) => p.align)).toEqual(['center']);
  });
});
