import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../math/types';
import { BUILTIN_CROSS_SECTIONS, isHalfCellWidth, totalWidth } from '../network/crossSections';
import { planAddRoad } from '../network/operations';
import { RoadNetwork } from '../network/RoadNetwork';
import { addRoad, v } from '../testing/scenarios';
import { CELL_SIZE } from '../units';
import { buildPathLine, locateOnLine, offsetPathLine, roadChainPieces } from './offsetLine';
import { alignHalfCellStart, computeSnap, measureRoad } from './snap';
import type { PlacedPoint, SnapQuery, SnapResult, SnapSettings } from './types';

const ALL: SnapSettings = { grid: true, align: true, angle: true };

function query(over: Partial<SnapQuery> & { cursor: Vec2 }): SnapQuery {
  return {
    elevation: 0,
    radius: 6,
    role: 'start',
    crossSectionId: 'local-2',
    start: null,
    control: null,
    previousDirection: null,
    settings: ALL,
    free: false,
    ...over,
  };
}

function placed(r: SnapResult): PlacedPoint {
  return { position: r.position, elevation: r.elevation, target: r.target };
}

const polar = (r: number, deg: number, o: Vec2 = v(0, 0)): Vec2 => ({
  x: o.x + r * Math.cos((deg * Math.PI) / 180),
  y: o.y + r * Math.sin((deg * Math.PI) / 180),
});

const angleOf = (d: Vec2) => (Math.atan2(d.y, d.x) * 180) / Math.PI;

/** 是否为格子边长的整数倍。 */
const onGridLine = (x: number) => Math.abs(x / CELL_SIZE - Math.round(x / CELL_SIZE)) < 1e-9;

describe('优先级', () => {
  const net = new RoadNetwork();
  addRoad(net, v(0, 0), v(200, 0), { cs: 'local-2' });

  it('节点优先于引导线', () => {
    // 光标同时离节点和延长线都很近
    const r = computeSnap(net, query({ cursor: v(203, 1) }));
    expect(r.kind).toBe('node');
    expect(r.target.kind).toBe('node');
  });

  it('引导线优先于格点；关掉对齐后才用格点', () => {
    const r = computeSnap(net, query({ cursor: v(230, 5) }));
    expect(r.kind).toBe('extension');
    // 与 x 轴平行的引导线：沿线坐标仍按格点取整
    expect(r.position).toEqual({ x: 232, y: 0 });
    expect(r.guides.length).toBe(1);
    expect(r.guides[0]!.label).toBe('延长线');
    const g = computeSnap(net, query({ cursor: v(230, 5), settings: { ...ALL, align: false } }));
    expect(g.kind).toBe('grid');
    expect(g.position).toEqual({ x: 232, y: 8 });
  });

  it('Alt 只保留对已有道路的吸附', () => {
    const r = computeSnap(net, query({ cursor: v(230, 5), free: true }));
    expect(r.kind).toBe('free');
    expect(r.position).toEqual(v(230, 5));
    expect(r.guides).toEqual([]);
    expect(computeSnap(net, query({ cursor: v(203, 1), free: true })).kind).toBe('node');
    expect(computeSnap(net, query({ cursor: v(100, 2), free: true })).kind).toBe('segment');
  });

  it('只吸附高差 ≤ 1 m 的对象，但引导线来自所有高度的道路', () => {
    const r = computeSnap(net, query({ cursor: v(100, 2), elevation: 8 }));
    expect(r.kind).not.toBe('segment');
    const e = computeSnap(net, query({ cursor: v(230, 5), elevation: 8 }));
    expect(e.kind).toBe('extension');
    expect(e.elevation).toBe(8);
  });

  it('三个开关都关掉时是自由放置', () => {
    const r = computeSnap(net, query({ cursor: v(230, 5), settings: { grid: false, align: false, angle: false } }));
    expect(r.kind).toBe('free');
    expect(r.target).toEqual({ kind: 'point', position: v(230, 5) });
  });

  it('确定性：同样的输入得到同样的结果', () => {
    const qs = [v(230, 5), v(57, 30), v(120, -27), v(-40, 3)].map((c) => query({ cursor: c }));
    for (const q of qs) expect(JSON.stringify(computeSnap(net, q))).toBe(JSON.stringify(computeSnap(net, q)));
  });
});

describe('已有道路的命中范围', () => {
  // 40 m 宽的主干路沿 x 轴，路面 y ∈ [-20, 20]；吸附半径 6 m
  const net = new RoadNetwork();
  addRoad(net, v(-200, 0), v(200, 0), { cs: 'arterial-3board-6' });

  it('宽路的整个路面都能吸附上，路面外 radius 以内也算', () => {
    for (const y of [18, -18, 23]) {
      const r = computeSnap(net, query({ cursor: v(50, y) }));
      expect(r.kind).toBe('segment');
      // 沿路坐标吸到格点
      expect(r.position.x).toBeCloseTo(48, 6);
      expect(r.position.y).toBeCloseTo(0, 6);
    }
    expect(computeSnap(net, query({ cursor: v(50, 27) })).kind).not.toBe('segment');
    expect(computeSnap(net, query({ cursor: v(50, 18), free: true })).kind).toBe('segment');
  });

  it('断头按平齐的端头判断，端头上吸附到断头节点', () => {
    expect(computeSnap(net, query({ cursor: v(207, 0) })).kind).not.toBe('node');
    // 同样宽的新路：端头上吸到断头节点本身
    const same = computeSnap(net, query({ cursor: v(203, 15), crossSectionId: 'arterial-3board-6' }));
    expect(same.kind).toBe('node');
    expect(same.position).toEqual(v(200, 0));
    // 较窄的新路（local-2）：仍是断头节点，光标靠近左侧红线一边时按左侧红线对齐（M5-T12b），新路中心线端点偏开 (40 − 16) / 2
    const r = computeSnap(net, query({ cursor: v(203, 15) }));
    expect(r.kind).toBe('node');
    expect(r.target.kind).toBe('node');
    expect(r.align).toBe('left');
    expect(r.position.x).toBeCloseTo(200, 6);
    expect(r.position.y).toBeCloseTo(12, 6);
  });

  it('几条路都在范围内时取离路面最近的，而不是离中心线最近的', () => {
    const n2 = new RoadNetwork();
    addRoad(n2, v(-200, 0), v(200, 0), { cs: 'arterial-3board-6' });
    addRoad(n2, v(-200, 40), v(200, 40), { cs: 'local-2' });
    // 离主干路路面 4 m、中心线 24 m；离支路路面 8 m、中心线 16 m
    const r = computeSnap(n2, query({ cursor: v(50, 24), radius: 10 }));
    expect(r.kind).toBe('segment');
    expect(r.position.y).toBeCloseTo(0, 6);
  });

  it('路口范围内吸附到路口节点，范围外吸附到路段', () => {
    const n2 = new RoadNetwork();
    addRoad(n2, v(-200, 0), v(200, 0), { cs: 'arterial-3board-6' });
    addRoad(n2, v(0, -200), v(0, 200), { cs: 'arterial-3board-6' });
    // 两条 40 m 主干路相交，各臂的端口退让约 23.7 m
    for (const c of [v(12, 15), v(-18, 5), v(5, -22)]) {
      const r = computeSnap(n2, query({ cursor: c }));
      expect(r.kind).toBe('node');
      expect(Math.hypot(r.position.x, r.position.y)).toBeLessThan(1e-6);
    }
    const r = computeSnap(n2, query({ cursor: v(62, 15) }));
    expect(r.kind).toBe('segment');
    expect(r.position.x).toBeCloseTo(64, 6);
  });
});

describe('格点奇偶', () => {
  it('每种整格宽的预设吸附后两侧红线都落在格线上；半格宽的一侧在格线上', () => {
    const net = new RoadNetwork();
    for (const cs of BUILTIN_CROSS_SECTIONS) {
      const hw = totalWidth(cs) / 2;
      const half = isHalfCellWidth(totalWidth(cs));
      for (const c of [v(13, 21), v(-3.9, 100.2), v(4, 4)]) {
        const r = computeSnap(net, query({ cursor: c, crossSectionId: cs.id }));
        expect(r.kind).toBe('grid');
        for (const x of [r.position.x, r.position.y]) {
          if (half) {
            expect(onGridLine(x - hw) !== onGridLine(x + hw), cs.id).toBe(true);
          } else {
            expect(onGridLine(x - hw), cs.id).toBe(true);
            expect(onGridLine(x + hw), cs.id).toBe(true);
          }
        }
      }
    }
  });

  it('单独修一幅半格宽的单幅路：方向定下来后外侧（右侧路肩一侧）红线落在格线上', () => {
    const net = new RoadNetwork();
    for (const id of ['expressway-1way-2-12m', 'expressway-1way-4-20m']) {
      const hw = totalWidth(net.getCrossSection(id)!) / 2;
      const start = computeSnap(net, query({ cursor: v(13, 21), crossSectionId: id }));
      // 四个方向：东（左侧是北）、西、北（左侧是西）、南
      const dirs = [
        { d: v(1, 0), left: v(0, 1) },
        { d: v(-1, 0), left: v(0, -1) },
        { d: v(0, 1), left: v(-1, 0) },
        { d: v(0, -1), left: v(1, 0) },
      ];
      for (const { d, left } of dirs) {
        const toward = v(start.position.x + 100 * d.x, start.position.y + 100 * d.y);
        const s = alignHalfCellStart(net, placed(start), toward, id) ?? placed(start);
        // 起点只横向挪了半格（或不挪）
        const moved = Math.hypot(s.position.x - start.position.x, s.position.y - start.position.y);
        expect([0, CELL_SIZE / 2]).toContain(moved);
        const inner = (p: Vec2) => (left.x !== 0 ? p.x + left.x * hw : p.y + left.y * hw);
        const outer = (p: Vec2) => (left.x !== 0 ? p.x - left.x * hw : p.y - left.y * hw);
        expect(onGridLine(outer(s.position)), `${id} ${d.x},${d.y}`).toBe(true);
        expect(onGridLine(inner(s.position))).toBe(false);
        // 终点吸到格点：关掉角度锁定和对齐，只用格点；外侧红线同样在格线上，与起点在同一条直线上
        const e = computeSnap(
          net,
          query({
            cursor: v(s.position.x + 100 * d.x + 1.3, s.position.y + 100 * d.y - 1.1),
            role: 'end',
            crossSectionId: id,
            start: s,
            settings: { grid: true, align: false, angle: false },
          }),
        );
        expect(e.kind).toBe('grid');
        expect(onGridLine(outer(e.position))).toBe(true);
        expect(left.x !== 0 ? e.position.x : e.position.y).toBeCloseTo(left.x !== 0 ? s.position.x : s.position.y, 9);
      }
    }
  });

  it('起点不在格点上（吸在引导线、道路上）不挪；整格宽的路不挪', () => {
    const net = new RoadNetwork();
    const p = (x: number, y: number): PlacedPoint => ({ position: v(x, y), elevation: 0, target: { kind: 'point', position: v(x, y) } });
    expect(alignHalfCellStart(net, p(2, 2), v(100, 2), 'expressway-1way-3')).toBeNull();
    // 向东画、外侧（南侧）红线 6 − 6 = 0 已在格线上；y = 2 时挪到左侧（北）半格
    expect(alignHalfCellStart(net, p(2, 6), v(100, 6), 'expressway-1way-2-12m')).toBeNull();
    expect(alignHalfCellStart(net, p(2, 2), v(100, 2), 'expressway-1way-2-12m')!.position).toEqual(v(2, 6));
    const onNode: PlacedPoint = { position: v(2, 6), elevation: 0, target: { kind: 'node', nodeId: 1 } };
    expect(alignHalfCellStart(net, onNode, v(100, 6), 'expressway-1way-2-12m')).toBeNull();
  });

  it('平行修路按整组总宽吸附：两幅外侧红线都在格线上', () => {
    const net = new RoadNetwork();
    for (const id of ['expressway-1way-2-12m', 'expressway-1way-3', 'expressway-1way-4-20m']) {
      const w = totalWidth(net.getCrossSection(id)!);
      for (const c of [v(13, 21), v(-3.9, 100.2)]) {
        const r = computeSnap(net, query({ cursor: c, crossSectionId: id, width: 2 * w }));
        expect(r.kind).toBe('grid');
        for (const x of [r.position.x, r.position.y]) {
          expect(onGridLine(x - w), id).toBe(true);
          expect(onGridLine(x + w), id).toBe(true);
        }
      }
    }
  });

  it('2 格宽吸附到格点，3 格宽吸附到格子中心', () => {
    const net = new RoadNetwork();
    expect(computeSnap(net, query({ cursor: v(13, 21), crossSectionId: 'local-2' })).position).toEqual(v(16, 24));
    expect(computeSnap(net, query({ cursor: v(13, 21), crossSectionId: 'collector-4' })).position).toEqual(v(12, 20));
  });
});

describe('平行线', () => {
  it('在 5 格主干路旁平行修 2 格支路，红线间距为整格', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 4), v(200, 4), { cs: 'arterial-3board-6' });
    const s = computeSnap(net, query({ cursor: v(50, 49) }));
    expect(s.kind).toBe('parallel');
    expect(s.guides[0]!.label).toBe('平行 · 间隔 2 格（16 m）');
    // 主干路北侧红线 4 + 20 = 24，支路南侧红线 = 中心 - 8
    expect(s.position.y - 8 - 24).toBe(2 * CELL_SIZE);
    const e = computeSnap(net, query({ cursor: v(150, 46), role: 'end', start: placed(s) }));
    expect(e.kind).toBe('parallel');
    expect(e.position.y).toBe(s.position.y);
    const r = planAddRoad(net, {
      start: s.target,
      end: e.target,
      crossSectionId: 'local-2',
      startElevation: 0,
      endElevation: 0,
    });
    expect(r.ok).toBe(true);
  });

  it('斜向道路：红线间距同样是整格，沿线长度取整格', () => {
    const net = new RoadNetwork();
    const a = v(0, 0);
    const b = polar(300, 33);
    addRoad(net, a, b, { cs: 'collector-4' });
    const n = { x: -Math.sin((33 * Math.PI) / 180), y: Math.cos((33 * Math.PI) / 180) };
    const off = (p: Vec2) => p.x * n.x + p.y * n.y;
    const s = computeSnap(net, query({ cursor: polar(60, 33 + 40) }));
    expect(s.kind).toBe('parallel');
    const gap = Math.abs(off(s.position)) - 12 - 8;
    expect(onGridLine(gap)).toBe(true);
    expect(gap).toBeGreaterThanOrEqual(CELL_SIZE);
    // 有起点、开了角度：沿线长度取整格
    const e = computeSnap(net, query({ cursor: polar(100, 33, s.position), role: 'end', start: placed(s) }));
    expect(e.kind).toBe('parallel');
    const len = Math.hypot(e.position.x - s.position.x, e.position.y - s.position.y);
    expect(onGridLine(len)).toBe(true);
  });

  it('拉近时（吸附半径 3 m）宽路旁边仍能吸到第一条平行线', () => {
    // 5 格主干路：第一条平行线离中心线 20 + 8 + 8 = 36 m；7 格主干路：28 + 8 + 8 = 44 m
    for (const [cs, line] of [
      ['arterial-3board-6', 36],
      ['arterial-4board-8', 44],
    ] as const) {
      const net = new RoadNetwork();
      addRoad(net, v(-200, 0), v(200, 0), { cs });
      for (const sign of [1, -1]) {
        const r = computeSnap(net, query({ cursor: v(50, sign * (line + 1)), radius: 3 }));
        expect(r.kind, `${cs} ${sign}`).toBe('parallel');
        expect(r.guides[0]!.label).toBe('平行 · 间隔 1 格（8 m）');
        expect(r.position.y).toBe(sign * line);
      }
    }
  });

  it('直路的平行线给出所沿的路段和偏移量（右侧为正）', () => {
    const net = new RoadNetwork();
    const sid = addRoad(net, v(-200, 0), v(200, 0), { cs: 'local-2' }).newSegmentIds[0]!;
    const half = totalWidth(BUILTIN_CROSS_SECTIONS.find((c) => c.id === 'local-2')!) / 2;
    const north = computeSnap(net, query({ cursor: v(0, 2 * half + 8) }));
    expect(north.parallelTo).toEqual({ segmentId: sid, offset: -(2 * half + CELL_SIZE) });
    const south = computeSnap(net, query({ cursor: v(0, -(2 * half + 8)) }));
    expect(south.parallelTo).toEqual({ segmentId: sid, offset: 2 * half + CELL_SIZE });
  });
});

describe('弯路的偏移线', () => {
  // 东西向弯路，向北拱起；支路沿它的外侧（北侧）修平行路
  const net = new RoadNetwork();
  const sid = addRoad(net, v(-150, 0), v(150, 0), { control: v(0, 120), cs: 'local-2' }).newSegmentIds[0]!;
  const half = totalWidth(BUILTIN_CROSS_SECTIONS.find((c) => c.id === 'local-2')!) / 2;
  const center = buildPathLine(roadChainPieces(net, sid));

  it('光标在弯道外侧：吸到离红线整格的偏移线上，引导线是弯的', () => {
    const r = computeSnap(net, query({ cursor: v(0, 60 + 2 * half + 15) }));
    expect(r.kind).toBe('parallel');
    expect(r.parallelTo?.segmentId).toBe(sid);
    const d = locateOnLine(center, r.position).distance;
    expect(d).toBeCloseTo(Math.abs(r.parallelTo!.offset), 1);
    const cells = (d - 2 * half) / CELL_SIZE;
    expect(Math.abs(cells - Math.round(cells))).toBeLessThan(0.01);
    expect(r.guides[0]!.path!.length).toBeGreaterThan(2);
    expect(r.guides[0]!.label).toMatch(/^平行 · 间隔 \d+ 格/);
  });

  it('起点在偏移线上、开了角度：终点沿线到起点的弧长取整格，仍在同一条线上', () => {
    const s = computeSnap(net, query({ cursor: v(-80, 72) }));
    expect(s.kind).toBe('parallel');
    const start: PlacedPoint = { ...placed(s), parallelTo: s.parallelTo! };
    const e = computeSnap(net, query({ cursor: v(70, 76), role: 'end', start }));
    expect(e.kind).toBe('parallel');
    expect(e.parallelTo).toEqual(s.parallelTo);
    const line = offsetPathLine(center, s.parallelTo!.offset)!;
    const a = locateOnLine(line, s.position);
    const b = locateOnLine(line, e.position);
    expect(b.distance).toBeLessThan(0.01);
    const arc = Math.abs(b.s - a.s) / CELL_SIZE;
    expect(Math.abs(arc - Math.round(arc))).toBeLessThan(1e-6);
  });

  it('关掉对齐时没有偏移线', () => {
    const r = computeSnap(net, query({ cursor: v(0, 60 + 2 * half + 15), settings: { ...ALL, align: false } }));
    expect(r.kind).not.toBe('parallel');
  });
});

describe('路口对位', () => {
  // 主干路沿 x 轴；北侧在 x = 0 和 x = 160 处各接一条支路
  const net = new RoadNetwork();
  addRoad(net, v(-200, 0), v(200, 0), { cs: 'arterial-3board-6' });
  addRoad(net, v(0, 0), v(0, 120), { cs: 'local-2' });
  addRoad(net, v(160, 0), v(160, 120), { cs: 'local-2' });
  const south: PlacedPoint = { position: v(10, -120), elevation: 0, target: { kind: 'point', position: v(10, -120) } };
  const north: PlacedPoint = { position: v(40, 120), elevation: 0, target: { kind: 'point', position: v(40, 120) } };
  const nodeAt = (p: Vec2) => net.nodeIds().find((id) => {
    const q = net.getNode(id)!.position;
    return Math.hypot(q.x - p.x, q.y - p.y) < 1e-6;
  })!;

  it('从对面接过来：对准另一侧有道路的节点，成十字', () => {
    const r = computeSnap(net, query({ cursor: v(12, 1), role: 'end', start: south }));
    expect(r.kind).toBe('junction-align');
    expect(r.target).toEqual({ kind: 'node', nodeId: nodeAt(v(0, 0)) });
    expect(r.notes).toContain('对位：与对面道路成十字');
    expect(r.notes).toContain('距相邻路口 160 m');
  });

  it('从同一侧接过来不对位（那会变成两条支路挤在一起），只给出到相邻路口的距离', () => {
    // 沿路坐标吸到格点 x = 24，在路口范围（主干路一侧的端口退让 21.35 m）以外
    const r = computeSnap(net, query({ cursor: v(22.5, 1), role: 'end', start: north }));
    expect(r.kind).toBe('segment');
    expect(r.notes).toEqual(['距相邻路口 24 m / 136 m']);
  });

  it('超过 24 m 不对位', () => {
    // 沿路坐标吸到格点 x = 32
    const r = computeSnap(net, query({ cursor: v(30, 1), role: 'end', start: south }));
    expect(r.kind).toBe('segment');
    expect(r.notes).toEqual(['距相邻路口 32 m / 128 m']);
    const r2 = computeSnap(net, query({ cursor: v(184, 1), role: 'end', start: south }));
    expect(r2.kind).toBe('junction-align');
    expect(r2.target).toEqual({ kind: 'node', nodeId: nodeAt(v(160, 0)) });
  });

  it('放起点时两侧有道路的节点都算；关掉对齐或按住 Alt 时不对位', () => {
    expect(computeSnap(net, query({ cursor: v(-23, -1) })).kind).toBe('junction-align');
    expect(computeSnap(net, query({ cursor: v(-23, -1), settings: { ...ALL, align: false } })).kind).toBe('segment');
    expect(computeSnap(net, query({ cursor: v(-23, -1), free: true })).kind).toBe('segment');
  });

  it('没有接着别的道路的节点（断头）不对位', () => {
    const r = computeSnap(net, query({ cursor: v(-185, 1), role: 'end', start: south }));
    expect(r.kind).toBe('segment');
  });

  it('已经是十字的路口不再对位（会变成五路路口）', () => {
    const n2 = new RoadNetwork();
    addRoad(n2, v(-200, 0), v(200, 0), { cs: 'arterial-3board-6' });
    addRoad(n2, v(0, -120), v(0, 120), { cs: 'local-2' });
    // 主干路臂的端口离节点 16.6 m：光标放在端口外、对位范围（24 m）内
    expect(computeSnap(n2, query({ cursor: v(22, 1), role: 'end', start: south })).kind).toBe('segment');
    expect(computeSnap(n2, query({ cursor: v(22, 1) })).kind).toBe('segment');
  });

  it('对位结果可以直接修成十字路口', () => {
    const r = computeSnap(net, query({ cursor: v(12, 1), role: 'end', start: south }));
    const plan = planAddRoad(net, {
      start: south.target,
      end: r.target,
      crossSectionId: 'local-2',
      startElevation: 0,
      endElevation: 0,
    });
    expect(plan.ok).toBe(true);
  });
});

describe('引导线交点', () => {
  it('两条延长线的交点', () => {
    const net = new RoadNetwork();
    // 两个断头都在引导线搜索范围（6 × 8 = 48 m）以内
    addRoad(net, v(60, 0), v(170, 0), { cs: 'local-2' });
    addRoad(net, v(200, -100), v(200, -30), { cs: 'local-2' });
    const r = computeSnap(net, query({ cursor: v(203, 2) }));
    expect(r.kind).toBe('guide-intersection');
    expect(r.position.x).toBeCloseTo(200, 9);
    expect(r.position.y).toBeCloseTo(0, 9);
    expect(r.guides.map((g) => g.kind)).toEqual(['extension', 'extension']);
  });

  it('角度射线与平行线的交点：角度和红线间距同时满足', () => {
    const net = new RoadNetwork();
    const a = v(0, 0);
    const b = polar(200, 20);
    addRoad(net, a, b, { cs: 'local-2' });
    const start = computeSnap(net, query({ cursor: polar(100, 20) }));
    expect(start.kind).toBe('segment');
    const r = computeSnap(net, query({ cursor: polar(60, 67, start.position), role: 'end', start: placed(start) }));
    expect(r.kind).toBe('guide-intersection');
    expect(r.guides.map((g) => g.kind).sort()).toEqual(['angle', 'parallel']);
    const d = { x: r.position.x - start.position.x, y: r.position.y - start.position.y };
    expect(angleOf(d)).toBeCloseTo(65, 9);
    // 到道路中心线的距离 = 两个半宽 + 整格
    const off = -d.x * Math.sin((20 * Math.PI) / 180) + d.y * Math.cos((20 * Math.PI) / 180);
    expect(onGridLine(off - 16)).toBe(true);
  });
});

describe('角度锁定', () => {
  const noAlign: SnapSettings = { ...ALL, align: false };
  const freeStart = (p: Vec2): PlacedPoint => ({ position: p, elevation: 0, target: { kind: 'point', position: p } });

  it('相对上一段：15° 的倍数 ±4°，长度取整格', () => {
    const net = new RoadNetwork();
    const pd = polar(1, 10);
    const r = computeSnap(net, query({ cursor: polar(100, 10 + 45 + 3), role: 'end', start: freeStart(v(0, 0)), previousDirection: pd }));
    expect(r.kind).toBe('angle');
    expect(angleOf(r.position)).toBeCloseTo(55, 9);
    expect(Math.hypot(r.position.x, r.position.y)).toBeCloseTo(96, 9);
    expect(r.guides[0]!.label).toBe('相对上一段左转 45°');
    // 超出容差：不锁定
    const f = computeSnap(net, query({ cursor: polar(100, 10 + 37.5), role: 'end', start: freeStart(v(0, 0)), previousDirection: pd }));
    expect(f.kind).toBe('grid');
  });

  it('相对起点所在道路', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), polar(200, 20), { cs: 'local-2' });
    const start = computeSnap(net, query({ cursor: polar(100, 20) }));
    const r = computeSnap(net, query({ cursor: polar(80, 67, start.position), role: 'end', start: placed(start), settings: noAlign }));
    expect(r.kind).toBe('angle');
    const d = { x: r.position.x - start.position.x, y: r.position.y - start.position.y };
    expect(angleOf(d)).toBeCloseTo(65, 9);
    expect(Math.hypot(d.x, d.y)).toBeCloseTo(80, 9);
    expect(r.guides[0]!.label).toBe('与道路成 45°');
  });

  it('没有参考方向时相对正东；至少 1 格', () => {
    const net = new RoadNetwork();
    const r = computeSnap(net, query({ cursor: polar(3, 44), role: 'end', start: freeStart(v(0, 0)) }));
    expect(r.kind).toBe('angle');
    expect(angleOf(r.position)).toBeCloseTo(45, 9);
    expect(Math.hypot(r.position.x, r.position.y)).toBeCloseTo(CELL_SIZE, 9);
    expect(r.guides[0]!.label).toBe('北偏东 45°');
  });

  it('单条引导线上，有起点时沿线长度取整格', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0), { cs: 'local-2' });
    const start = computeSnap(net, query({ cursor: v(100, 0) }));
    expect(start.kind).toBe('node');
    const r = computeSnap(net, query({ cursor: v(141, 2), role: 'end', start: placed(start) }));
    expect(r.kind).toBe('extension');
    expect(r.position).toEqual({ x: 140, y: 0 });
  });

  it('曲线控制点锁定在上一段的切线上（与上一段相切）', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0), { cs: 'local-2' });
    const start = computeSnap(net, query({ cursor: v(100, 0) }));
    const r = computeSnap(
      net,
      query({ cursor: v(150, 20), role: 'control', start: placed(start), previousDirection: v(1, 0) }),
    );
    expect(r.kind).toBe('angle');
    expect(r.position).toEqual({ x: 148, y: 0 });
    expect(r.guides[0]!.label).toBe('与上一段相切');
  });

  it('曲线终点相对起点切线锁定（控制点 → 终点）', () => {
    const net = new RoadNetwork();
    const r = computeSnap(
      net,
      query({ cursor: v(102, 60), role: 'end', start: freeStart(v(0, 0)), control: v(100, 0) }),
    );
    expect(r.kind).toBe('angle');
    expect(r.position.x).toBeCloseTo(100, 9);
    expect(r.position.y).toBeCloseTo(64, 9);
  });
});

describe('measureRoad', () => {
  const pt = (p: Vec2, z = 0): PlacedPoint => ({ position: p, elevation: z, target: { kind: 'point', position: p } });
  const base = { control: null, previousDirection: null };

  it('方位角：正北 0°、正东 90°、正南 180°、正西 270°', () => {
    const net = new RoadNetwork();
    const b = (p: Vec2) => measureRoad(net, { ...base, start: pt(v(0, 0)), end: pt(p) }).startBearing;
    expect(b(v(0, 100))).toBeCloseTo(0, 9);
    expect(b(v(100, 0))).toBeCloseTo(90, 9);
    expect(b(v(0, -100))).toBeCloseTo(180, 9);
    expect(b(v(-100, 0))).toBeCloseTo(270, 9);
    const m = measureRoad(net, { ...base, start: pt(v(0, 0)), end: pt(v(100, 100)) });
    expect(m.length).toBeCloseTo(Math.SQRT2 * 100, 6);
    expect(m.endBearing).toBeCloseTo(45, 9);
    expect(m.minRadius).toBeNull();
  });

  it('垂直丁字路口的交角为 90°；接在断头上没有交角', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(100, 0), { cs: 'local-2' });
    const s = computeSnap(net, query({ cursor: v(20, 1) }));
    expect(s.kind).toBe('segment');
    const m = measureRoad(net, { ...base, start: placed(s), end: pt(v(s.position.x, 100)) });
    expect(m.startJunctionAngle).toBeCloseTo(90, 6);
    expect(m.endJunctionAngle).toBeNull();
    const skew = measureRoad(net, { ...base, start: placed(s), end: pt(polar(100, 52, s.position)) });
    expect(skew.startJunctionAngle).toBeCloseTo(52, 6);
    const dead = computeSnap(net, query({ cursor: v(100, 0) }));
    expect(measureRoad(net, { ...base, start: placed(dead), end: pt(v(100, 100)) }).startJunctionAngle).toBeNull();
  });

  it('转角：左转为正', () => {
    const net = new RoadNetwork();
    const m = measureRoad(net, { control: null, previousDirection: v(1, 0), start: pt(v(0, 0)), end: pt(v(0, 100)) });
    expect(m.turnAngle).toBeCloseTo(90, 9);
    const r = measureRoad(net, { control: null, previousDirection: v(1, 0), start: pt(v(0, 0)), end: pt(v(100, -100)) });
    expect(r.turnAngle).toBeCloseTo(-45, 9);
  });

  it('转角：曲线用终点方向，与上一段相切时也能量出转弯', () => {
    const net = new RoadNetwork();
    // 上一段向东，曲线起点切线向东（控制点在正东），终点向北：左转 90°
    const left = measureRoad(net, {
      control: v(100, 0),
      previousDirection: v(1, 0),
      start: pt(v(0, 0)),
      end: pt(v(100, 100)),
    });
    expect(left.startBearing).toBeCloseTo(90, 9);
    expect(left.turnAngle).toBeCloseTo(90, 6);
    const right = measureRoad(net, {
      control: v(100, 0),
      previousDirection: v(1, 0),
      start: pt(v(0, 0)),
      end: pt(v(100, -100)),
    });
    expect(right.turnAngle).toBeCloseTo(-90, 6);
  });

  it('圆心角：直线为 0°；直角弯的转角总量为 90°', () => {
    const net = new RoadNetwork();
    const straight = measureRoad(net, { ...base, start: pt(v(0, 0)), end: pt(v(100, 0)) });
    expect(straight.includedAngle).toBe(0);
    // 控制点在正东：起点切线向东、终点向北，总共转 90°
    const corner = measureRoad(net, { control: v(100, 0), previousDirection: null, start: pt(v(0, 0)), end: pt(v(100, 100)) });
    expect(corner.includedAngle).toBeCloseTo(90, 1);
    // 反向的直角弯也是正数（不分左右，与转角不同）
    const right = measureRoad(net, { control: v(100, 0), previousDirection: null, start: pt(v(0, 0)), end: pt(v(100, -100)) });
    expect(right.includedAngle).toBeCloseTo(90, 1);
  });

  it('净空：跨过 8 m 高的已有道路是 8 m，沿它正上方修是那个高差，平交不算净空', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(100, 0), { cs: 'local-2', z0: 8, z1: 8 });
    const bridge = measureRoad(net, { ...base, start: pt(v(0, -100)), end: pt(v(0, 100)) });
    expect(bridge.clearance).toBeCloseTo(8, 6);
    // 沿已有道路正上方：中心线重合也能量出高差
    const above = measureRoad(net, { ...base, start: pt(v(-100, 0), 6), end: pt(v(100, 0), 6) });
    expect(above.clearance).toBeCloseTo(2, 6);
    // 平交（高差不到平交上限）不是净空
    const flat = new RoadNetwork();
    addRoad(flat, v(-100, 0), v(100, 0), { cs: 'local-2' });
    expect(measureRoad(flat, { ...base, start: pt(v(0, -100)), end: pt(v(0, 100)) }).clearance).toBeNull();
    expect(measureRoad(flat, { ...base, start: pt(v(0, -100)), end: pt(v(100, 100)) }).clearance).toBeNull();
  });

  it('曲线：最小半径与 planAddRoad 同一条曲线；坡度用两端实际高程', () => {
    const net = new RoadNetwork();
    const m = measureRoad(net, { control: v(50, 50), previousDirection: null, start: pt(v(0, 0)), end: pt(v(100, 0), 5) });
    expect(m.minRadius).not.toBeNull();
    expect(m.minRadius!).toBeGreaterThan(0);
    expect(m.startBearing).toBeCloseTo(45, 9);
    expect(m.endBearing).toBeCloseTo(135, 9);
    expect(m.grade).toBeCloseTo((5 / m.length) * 100, 9);
    // 吸附到对象时用对象的高程，而不是传入的高程
    addRoad(net, v(0, 200), v(100, 200), { z0: 6, z1: 6, cs: 'local-2' });
    const s = computeSnap(net, query({ cursor: v(100, 200), elevation: 6 }));
    const g = measureRoad(net, { ...base, start: { ...placed(s), elevation: 0 }, end: pt(v(200, 200), 0) });
    expect(g.grade).toBeCloseTo(-6, 9);
  });
});

describe('交角', () => {
  it('交角偏小不提示；< 15° 仍是错误', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-150, 0), v(150, 0), { cs: 'local-2' });
    const at = (deg: number) =>
      planAddRoad(net, {
        start: { kind: 'segment', segmentId: net.segmentIds()[0]!, t: 0.5 },
        end: { kind: 'point', position: polar(120, deg) },
        crossSectionId: 'local-2',
        startElevation: 0,
        endElevation: 0,
      });
    const r52 = at(52);
    expect(r52.ok).toBe(true);
    expect(r52.warnings.some((w) => w.startsWith('交角'))).toBe(false);
    expect(at(90).warnings.some((w) => w.startsWith('交角'))).toBe(false);
    expect(at(70).warnings.some((w) => w.startsWith('交角'))).toBe(false);
    const r10 = at(10);
    expect(r10.ok).toBe(false);
    if (!r10.ok) expect(r10.errors.some((e) => e.includes('夹角太小'))).toBe(true);
  });

  it('中途斜穿已有道路、延续断头都不提示交角', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-150, 0), v(150, 0), { cs: 'local-2' });
    const cross = planAddRoad(net, {
      start: { kind: 'point', position: polar(120, 240) },
      end: { kind: 'point', position: polar(120, 60) },
      crossSectionId: 'local-2',
      startElevation: 0,
      endElevation: 0,
    });
    expect(cross.ok).toBe(true);
    expect(cross.warnings.some((w) => w.startsWith('交角'))).toBe(false);
    const cont = planAddRoad(net, {
      start: { kind: 'point', position: v(150, 0) },
      end: { kind: 'point', position: polar(100, 40, v(150, 0)) },
      crossSectionId: 'local-2',
      startElevation: 0,
      endElevation: 0,
    });
    expect(cont.warnings.some((w) => w.startsWith('交角'))).toBe(false);
  });
});

describe('沿路对齐', () => {
  const freeStart = (p: Vec2): PlacedPoint => ({ position: p, elevation: 0, target: { kind: 'point', position: p } });
  const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

  // 两条东西向平行道路，中心线间距 40 m
  const parallel = new RoadNetwork();
  addRoad(parallel, v(-200, 0), v(200, 0), { cs: 'local-2' });
  addRoad(parallel, v(-200, 40), v(200, 40), { cs: 'local-2' });

  it('从一条路修到对面平行的路：终点吸到垂足，交角 90°', () => {
    const start = computeSnap(parallel, query({ cursor: v(21, 1) }));
    expect(start.kind).toBe('segment');
    expect(start.position.x).toBeCloseTo(24, 9);
    // 光标偏离垂足 4 m
    const end = computeSnap(parallel, query({ cursor: v(28, 41), role: 'end', start: placed(start) }));
    expect(end.kind).toBe('segment');
    expect(end.target.kind).toBe('segment');
    expect(end.position.x).toBeCloseTo(24, 6);
    expect(end.position.y).toBeCloseTo(40, 6);
    expect(end.guides.length).toBe(1);
    expect(end.guides[0]!.kind).toBe('perpendicular');
    expect(end.guides[0]!.label).toBe('垂直于道路');
    expect(dist(end.guides[0]!.from, start.position)).toBeLessThan(1e-9);
    expect(dist(end.guides[0]!.to, end.position)).toBeLessThan(1e-9);
    const m = measureRoad(parallel, { start: placed(start), end: placed(end), control: null, previousDirection: null });
    expect(m.startJunctionAngle).toBeCloseTo(90, 3);
    expect(m.endJunctionAngle).toBeCloseTo(90, 3);
    const plan = planAddRoad(parallel, {
      start: start.target,
      end: end.target,
      crossSectionId: 'local-2',
      startElevation: 0,
      endElevation: 0,
    });
    expect(plan.ok).toBe(true);
  });

  it('按住 Alt 不做对齐，仍是投影点', () => {
    const start = computeSnap(parallel, query({ cursor: v(21, 1), free: true }));
    expect(start.position.x).toBeCloseTo(21, 6);
    const end = computeSnap(parallel, query({ cursor: v(28, 41), role: 'end', start: placed(start), free: true }));
    expect(end.kind).toBe('segment');
    expect(end.position.x).toBeCloseTo(28, 6);
    expect(end.position.y).toBeCloseTo(40, 6);
    expect(end.guides).toEqual([]);
  });

  it('起点在空地（参考正东）、光标在斜路上：吸到角度锁定方向与斜路的交点', () => {
    const net = new RoadNetwork();
    const a = v(-50, 100);
    const b = v(250, 40);
    addRoad(net, a, b, { cs: 'local-2' });
    // 60° 方向与斜路中心线的交点
    const dir = polar(1, 60);
    const ab = { x: b.x - a.x, y: b.y - a.y };
    const lam = (a.x * ab.y - a.y * ab.x) / (dir.x * ab.y - dir.y * ab.x);
    const x = { x: dir.x * lam, y: dir.y * lam };
    const along = Math.hypot(ab.x, ab.y);
    const cursor = { x: x.x + (3 * ab.x) / along - (1 * ab.y) / along, y: x.y + (3 * ab.y) / along + (1 * ab.x) / along };
    const r = computeSnap(net, query({ cursor, role: 'end', start: freeStart(v(0, 0)) }));
    expect(r.kind).toBe('segment');
    expect(dist(r.position, x)).toBeLessThan(1e-6);
    expect(angleOf(r.position)).toBeCloseTo(60, 6);
    expect(r.guides.length).toBe(1);
    expect(r.guides[0]!.kind).toBe('angle');
    expect(r.guides[0]!.label).toBe('北偏东 30°');
  });

  it('正南正北的路上放起点：2 格宽吸到格点，3 格宽吸到格子中心，红线都在格线上', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, -200), v(0, 200), { cs: 'local-2' });
    const two = computeSnap(net, query({ cursor: v(2, 13), crossSectionId: 'local-2' }));
    expect(two.kind).toBe('segment');
    expect(two.position.x).toBeCloseTo(0, 9);
    expect(two.position.y).toBeCloseTo(16, 9);
    const three = computeSnap(net, query({ cursor: v(2, 13), crossSectionId: 'collector-4' }));
    expect(three.kind).toBe('segment');
    expect(three.position.y).toBeCloseTo(12, 9);
    for (const [r, id] of [[two, 'local-2'], [three, 'collector-4']] as const) {
      const hw = totalWidth(BUILTIN_CROSS_SECTIONS.find((c) => c.id === id)!) / 2;
      expect(onGridLine(r.position.y - hw)).toBe(true);
      expect(onGridLine(r.position.y + hw)).toBe(true);
    }
    // 关掉格点：投影点
    const off = computeSnap(net, query({ cursor: v(2, 13), settings: { ...ALL, grid: false } }));
    expect(off.position.y).toBeCloseTo(13, 6);
  });

  it('斜路上放起点：不做格点对齐', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), polar(300, 33), { cs: 'local-2' });
    const n = polar(1, 123);
    const p = polar(101, 33);
    const r = computeSnap(net, query({ cursor: { x: p.x + 2 * n.x, y: p.y + 2 * n.y } }));
    expect(r.kind).toBe('segment');
    expect(dist(r.position, p)).toBeLessThan(1e-6);
    expect(r.guides).toEqual([]);
  });

  it('路口对位仍然优先：24 m 内对面有路的节点照样对位', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(200, 0), { cs: 'arterial-3board-6' });
    addRoad(net, v(0, 0), v(0, 120), { cs: 'local-2' });
    // 起点到主干路的垂足 (10, 0) 离光标投影点只有 2 m
    const r = computeSnap(net, query({ cursor: v(12, 1), role: 'end', start: freeStart(v(10, -120)) }));
    expect(r.kind).toBe('junction-align');
    expect(dist(r.position, v(0, 0))).toBeLessThan(1e-9);
  });

  describe('离接缝、断头不到 8 m 时吸附到节点', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(0, 0), { cs: 'local-2' });
    addRoad(net, v(0, 0), v(101, 0), { cs: 'local-2', mergeSeams: false });
    const seam = net.nodeIds().find((id) => dist(net.getNode(id)!.position, v(0, 0)) < 1e-9)!;
    const deadEnd = net.nodeIds().find((id) => dist(net.getNode(id)!.position, v(101, 0)) < 1e-9)!;
    // 吸附半径 3 m：光标不会直接吸到节点上，只能经路段命中
    const at = (x: number, free = true, radius = 3) => computeSnap(net, query({ cursor: v(x, 2), radius, free }));

    it('接缝', () => {
      expect(net.getNode(seam)!.segments.length).toBe(2);
      expect(at(7.5).target).toEqual({ kind: 'node', nodeId: seam });
      expect(at(-7.5).target).toEqual({ kind: 'node', nodeId: seam });
      const r = at(8.5);
      expect(r.kind).toBe('segment');
      expect(r.position.x).toBeCloseTo(8.5, 6);
    });

    it('断头', () => {
      expect(at(93.5).target).toEqual({ kind: 'node', nodeId: deadEnd });
      const r = at(92.6);
      expect(r.kind).toBe('segment');
      expect(r.position.x).toBeCloseTo(92.6, 6);
    });

    it('对齐后的点离断头不到 8 m 时也吸附到节点', () => {
      // 92.6 吸到格点 96，离断头 5 m；吸附半径 6 m 时光标离断头节点仍有 8.6 m
      expect(at(92.6, false, 6).target).toEqual({ kind: 'node', nodeId: deadEnd });
    });
  });
});
