import { describe, expect, it } from 'vitest';
import { type Changeset, cloneSegment, sameSegment } from '../commands/Changeset';
import { UndoStack } from '../commands/UndoStack';
import { computeSnap } from '../snapping/snap';
import type { SnapQuery } from '../snapping/types';
import { buildScenario } from '../testing/scenarios';
import { setAuxLanes, splitAuxLanes } from './auxSplit';
import { armMotorLanes, isIntersectionNode } from './laneLinks';
import { buildNet, divergeNet, mergeNet } from './rampTesting';
import { RoadNetwork } from './RoadNetwork';
import { mergeSeams } from './seamCleanup';
import { mergeRoad } from './seamMerge';
import type { AuxLane, RoadSegment } from './types';
import { validateNetwork } from './validate';
import { OverlayView } from './view';

// 附加车道和端点偏移在路网数据层的处理（docs/modules/ramp-data.md）：存档、比较、撤销、空间索引、接缝、切分、吸附、车道连接。

const text = (net: RoadNetwork) => JSON.stringify(net.contentJSON());

function modify(net: RoadNetwork, sid: number, edit: (s: RoadSegment) => void): Changeset {
  const before = cloneSegment(net.getSegment(sid)! as RoadSegment);
  const after = cloneSegment(before);
  edit(after);
  return { nodes: { added: [], removed: [], modified: [] }, segments: { added: [], removed: [], modified: [{ before, after }] } };
}

describe('存档', () => {
  it('新字段存档往返逐字相同；没有值时不写键', () => {
    for (const net of [divergeNet(), mergeNet()]) {
      const json = JSON.stringify(net.toJSON());
      expect(json).toMatch(/"auxLanes":\[\{"width":4,/);
      expect(json).toMatch(/"(start|end)Shift":6.5/);
      expect(JSON.stringify(RoadNetwork.fromJSON(JSON.parse(json)).toJSON())).toBe(json);
      // 主线上没有附加车道的路段、匝道的另一端都不写这些键
      const segs = net.toJSON().segments;
      expect(segs.filter((s) => 'auxLanes' in s).map((s) => s.id)).toEqual([2]);
      expect(segs.filter((s) => 'startShift' in s || 'endShift' in s).map((s) => s.id)).toEqual([4]);
    }
    const lone = buildNet({ 1: { x: 0, y: 0 }, 2: { x: 300, y: 0 } }, [{ id: 1, from: 1, to: 2, aux: [{ width: 4, startTaper: 60, endTaper: 50 }] }]);
    expect(JSON.stringify(lone.toJSON().segments[0])).toMatch(/"auxLanes":\[\{"width":4,"startTaper":60,"endTaper":50\}\]/);
  });

  // 没有匝道的测试场景不写新字段、往返逐字相同，并在 network.test.ts 的序列化往返里
  it('手写的旧存档读入后内容逐字不变', () => {
    // 手写的旧存档：没有计数器，带 M3、M4 的可选字段
    const old = {
      version: 1,
      crossSections: [],
      nodes: [
        { id: 1, x: 0, y: 0, elevation: 0, segments: [1] },
        { id: 2, x: 100, y: 0, elevation: 0, segments: [1] },
      ],
      segments: [
        { id: 1, start: 1, end: 2, c1: { x: 30, y: 0 }, c2: { x: 70, y: 0 }, crossSectionId: 'local-2', speedLimitKmh: 30, noLaneChange: true },
      ],
    };
    const loaded = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(old)));
    expect(JSON.stringify(loaded.contentJSON())).toBe(JSON.stringify(old));
  });

  it('类型不对时报中文错误', () => {
    const bad = (patch: Record<string, unknown>) => {
      const data = JSON.parse(JSON.stringify(divergeNet().toJSON()));
      Object.assign(data.segments[1], patch);
      return () => RoadNetwork.fromJSON(data);
    };
    expect(bad({ auxLanes: {} })).toThrow(/路段 2 的 auxLanes 不是数组/);
    expect(bad({ auxLanes: [3] })).toThrow(/附加车道不是对象/);
    expect(bad({ auxLanes: [{ width: '4' }] })).toThrow(/auxLane.width 不是有限数字/);
    expect(bad({ auxLanes: [{ width: 4, endTaper: null }] })).toThrow(/auxLane.endTaper/);
    expect(bad({ startShift: 'x' })).toThrow(/segment.startShift 不是有限数字/);
    expect(bad({ endShift: Infinity })).toThrow(/segment.endShift/);
  });
});

describe('比较、撤销、重做', () => {
  it('sameSegment 比较附加车道和偏移；没有值与空数组不同', () => {
    const s = cloneSegment(divergeNet().getSegment(2)! as RoadSegment);
    const variants: ((x: RoadSegment) => void)[] = [
      (x) => delete x.auxLanes,
      (x) => (x.auxLanes = []),
      (x) => (x.auxLanes = [{ width: 4.5, startTaper: 80 }]),
      (x) => (x.auxLanes = [{ width: 4, startTaper: 70 }]),
      (x) => (x.auxLanes = [{ width: 4, startTaper: 80, endTaper: 40 }]),
      (x) => (x.auxLanes = [{ width: 4, startTaper: 80 }, { width: 4 }]),
      (x) => (x.startShift = 1),
      (x) => (x.endShift = 0),
    ];
    expect(sameSegment(s, cloneSegment(s))).toBe(true);
    for (const edit of variants) {
      const t = cloneSegment(s);
      edit(t);
      expect(sameSegment(s, t)).toBe(false);
    }
    // 快照与原对象互不影响
    const c = cloneSegment(s);
    (c.auxLanes![0] as { width: number }).width = 9;
    expect(s.auxLanes![0]!.width).toBe(4);
  });

  it('增删附加车道和偏移：撤销、重做后内容逐字相同；过期的变更集被拒绝；计数器不回退', () => {
    const net = divergeNet();
    const undo = new UndoStack(net);
    const before = text(net);
    const nextSeg = net.peekNextSegmentId();
    undo.execute('去掉附加车道', modify(net, 2, (s) => delete s.auxLanes));
    undo.execute('改偏移', modify(net, 4, (s) => (s.startShift = 7)));
    const after = text(net);
    expect(after).not.toBe(before);
    undo.undo();
    undo.undo();
    expect(text(net)).toBe(before);
    expect(validateNetwork(net)).toEqual([]);
    undo.redo();
    undo.redo();
    expect(text(net)).toBe(after);
    expect(net.peekNextSegmentId()).toBe(nextSeg);
    // 修改前的快照与路网不一致（附加车道已经没有了）
    const stale = modify(divergeNet(), 2, (s) => (s.auxLanes = [{ width: 4, startTaper: 70 }]));
    expect(() => net.applyChangeset(stale, 'forward')).toThrow(/路段 2 不存在或已变化/);
  });
});

describe('空间索引', () => {
  it('包围盒按附加车道满宽和端点偏移外扩', () => {
    // 索引按 64 m 的格子查询，结果偏保守；这里让外缘恰好跨过 y = −64 的格子边界来区分。
    // 中心线 y = −51.5，基本半宽 8 m 加 1 m 余量到 y = −60.5；加上 4 m 附加车道到 y = −64.5
    const y0 = -51.5;
    const road = (aux: AuxLane[] | undefined) =>
      buildNet({ 1: { x: 0, y: y0 }, 2: { x: 300, y: y0 } }, [{ id: 1, from: 1, to: 2, aux }]);
    const probe = { minX: 150, maxX: 150, minY: -64.2, maxY: -64.2 };
    const net = road([{ width: 4, startTaper: 60, endTaper: 60 }]);
    expect(net.querySegments(probe)).toEqual([1]);
    expect(road(undefined).querySegments(probe)).toEqual([]);
    // 读档重建的索引与增量维护的一致
    expect(RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON()))).querySegments(probe)).toEqual([1]);

    // 匝道曲线从节点 3 右侧（y ≈ −6.3）开始向南：不外扩时包围盒到 y ≈ −1.3，在 y = 0 的格子边界以南；
    // 按偏移外扩后跨过边界，按节点北侧的位置查询也能查到匝道
    const d = divergeNet();
    const n = d.getNode(3)!.position;
    const box = { minX: n.x, maxX: n.x, minY: n.y + 3, maxY: n.y + 3 };
    expect(d.querySegments(box)).toContain(4);
    expect(d.getCurve(4)!.bounds.maxY + 4 + 1).toBeLessThan(0);
  });
});

describe('接缝', () => {
  const chain = (first: AuxLane[] | undefined, second: AuxLane[] | undefined, extra: Partial<RoadSegment> = {}) =>
    buildNet({ 1: { x: 0, y: 0 }, 2: { x: 200, y: 0 }, 3: { x: 450, y: 0 } }, [
      { id: 1, from: 1, to: 2, aux: first, extra },
      { id: 2, from: 2, to: 3, aux: second },
    ]);

  it('两段附加车道同宽、接缝处都满宽：合成一段，外端渐变保留，曲线还原', () => {
    const net = chain([{ width: 4, startTaper: 60 }], [{ width: 4, endTaper: 50 }]);
    expect(validateNetwork(net)).toEqual([]);
    const m = mergeRoad(net, 2, new Set(), 99)!;
    expect(m).not.toBeNull();
    expect(m.segment.auxLanes).toEqual([{ width: 4, startTaper: 60, endTaper: 50 }]);
    expect(m.segment.c1.x).toBeCloseTo(150, 9);
    expect(m.segment.c2.x).toBeCloseTo(300, 9);

    const undo = new UndoStack(net);
    const before = text(net);
    const cs = mergeSeams(net, [2], net.peekNextSegmentId());
    undo.execute('合并接缝', cs);
    expect(net.segmentIds()).toEqual([3]);
    expect(net.getSegment(3)!.auxLanes).toEqual([{ width: 4, startTaper: 60, endTaper: 50 }]);
    expect(validateNetwork(net)).toEqual([]);
    undo.undo();
    expect(text(net)).toBe(before);
  });

  it('接缝处有渐变（宽度为 0）、宽度不同、只有一侧有、接缝处带偏移：不合并', () => {
    expect(mergeRoad(chain([{ width: 4, startTaper: 60, endTaper: 40 }], [{ width: 4, endTaper: 50 }]), 2, new Set(), 99)).toBeNull();
    expect(mergeRoad(chain([{ width: 4, startTaper: 60 }], [{ width: 4, startTaper: 40, endTaper: 50 }]), 2, new Set(), 99)).toBeNull();
    expect(mergeRoad(chain([{ width: 4, startTaper: 60 }], [{ width: 3.75, endTaper: 50 }]), 2, new Set(), 99)).toBeNull();
    expect(mergeRoad(chain([{ width: 4, startTaper: 60 }], undefined), 2, new Set(), 99)).toBeNull();
    expect(mergeRoad(chain(undefined, [{ width: 4, endTaper: 50 }]), 2, new Set(), 99)).toBeNull();
    const shiftedSeam = buildNet({ 1: { x: 0, y: 0 }, 2: { x: 200, y: 0 }, 3: { x: 450, y: 0 } }, [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 2, to: 3, startShift: 1 },
    ]);
    expect(mergeRoad(shiftedSeam, 2, new Set(), 99)).toBeNull();
    // 对照：都没有附加车道、没有偏移时照常合并
    expect(mergeRoad(chain(undefined, undefined), 2, new Set(), 99)).not.toBeNull();
  });

  it('偏移在整串的外端：合成后保留偏移，端点不动；反向合入时偏移换端、取负', () => {
    // 一条沿 y = −1.5 的直路在 x = 120 处切成两段；起点节点在 (0, 0)，起点偏移 1.5 把端点移到 (0, −1.5)
    const net = buildNet({ 1: { x: 0, y: 0 }, 2: { x: 120, y: -1.5 }, 3: { x: 240, y: -1.5 } }, [
      { id: 1, from: 1, to: 2, c1: { x: 40, y: -1.5 }, c2: { x: 80, y: -1.5 }, startShift: 1.5 },
      { id: 2, from: 2, to: 3, c1: { x: 160, y: -1.5 }, c2: { x: 200, y: -1.5 } },
    ]);
    const m = mergeRoad(net, 2, new Set(), 99)!;
    expect(m).not.toBeNull();
    expect(m.segment.startShift).toBe(1.5);
    expect(m.segment.endShift).toBeUndefined();
    expect(m.curve.bezier.p0.x).toBeCloseTo(0, 9);
    expect(m.curve.bezier.p0.y).toBeCloseTo(-1.5, 9);

    // 第二段反向修（3 → 2，横断面左右对称才能反向合入），节点 3 在 (240, 0)，那一端偏移 −1.5（面向西，右侧是北）把端点移到 (240, −1.5)：
    // 合成方向 1 → 3，偏移换成终点偏移 +1.5（面向东，右侧是南）
    const rev = buildNet({ 1: { x: 0, y: -1.5 }, 2: { x: 120, y: -1.5 }, 3: { x: 240, y: 0 } }, [
      { id: 1, from: 1, to: 2, cs: 'collector-4', c1: { x: 40, y: -1.5 }, c2: { x: 80, y: -1.5 } },
      { id: 2, from: 3, to: 2, cs: 'collector-4', c1: { x: 200, y: -1.5 }, c2: { x: 160, y: -1.5 }, startShift: -1.5 },
    ]);
    const r = mergeRoad(rev, 2, new Set(), 99)!;
    expect(r).not.toBeNull();
    expect(r.segment.startShift).toBeUndefined();
    expect(r.segment.endShift).toBe(1.5);
    expect(r.curve.bezier.p3.x).toBeCloseTo(240, 9);
    expect(r.curve.bezier.p3.y).toBeCloseTo(-1.5, 9);
  });

  it('有附加车道的路段不能反向合入', () => {
    const net = buildNet({ 1: { x: 0, y: 0 }, 2: { x: 200, y: 0 }, 3: { x: 450, y: 0 } }, [
      { id: 1, from: 1, to: 2, aux: [{ width: 4 }] },
      { id: 2, from: 3, to: 2, aux: [{ width: 4 }] },
    ]);
    expect(mergeRoad(net, 2, new Set(), 99)).toBeNull();
  });

  it('mergeSeams 在叠加视图上工作：拆掉附加车道之后再合成', () => {
    // 匝道拆掉后主线切开的地方合回去（M5-T5b 的用法）：先去掉附加车道，再合接缝
    const net = chain([{ width: 4, startTaper: 60 }], [{ width: 4, endTaper: 50 }]);
    const strip = modify(net, 1, (s) => delete s.auxLanes);
    const view = new OverlayView(net, strip);
    // 一侧去掉了附加车道，另一侧还有：不合并
    expect(mergeSeams(view, [2], net.peekNextSegmentId()).segments.added).toEqual([]);
  });
});

describe('切分路段时分配附加车道', () => {
  const seg = (aux: AuxLane[] | undefined, extra: Partial<RoadSegment> = {}): RoadSegment => ({
    id: 1,
    start: 1,
    end: 2,
    c1: { x: 100, y: 0 },
    c2: { x: 200, y: 0 },
    crossSectionId: 'expressway-1way-3',
    ...(aux ? { auxLanes: aux } : {}),
    ...extra,
  });

  it('没有附加车道：每段都没有', () => {
    const r = splitAuxLanes(seg(undefined), 300, [100, 200]);
    expect(r).toEqual({ ok: true, auxLanes: [undefined, undefined, undefined] });
  });

  it('各段复制，渐变留在对应端；切点正好在渐变段末端可以', () => {
    const r = splitAuxLanes(seg([{ width: 4, startTaper: 60, endTaper: 50 }]), 300, [60, 200]);
    expect(r).toEqual({ ok: true, auxLanes: [[{ width: 4, startTaper: 60 }], [{ width: 4 }], [{ width: 4, endTaper: 50 }]] });
    expect(splitAuxLanes(seg([{ width: 4, startTaper: 60 }]), 300, [])).toEqual({ ok: true, auxLanes: [[{ width: 4, startTaper: 60 }]] });
  });

  it('切点落在渐变段内、路段带偏移：拒绝', () => {
    expect(splitAuxLanes(seg([{ width: 4, startTaper: 60 }]), 300, [59])).toEqual({ ok: false, error: '切点落在附加车道的渐变段内' });
    expect(splitAuxLanes(seg([{ width: 4, endTaper: 60 }]), 300, [100, 241])).toMatchObject({ ok: false });
    expect(splitAuxLanes(seg(undefined, { endShift: 6.5 }), 300, [100])).toMatchObject({ ok: false, error: expect.stringMatching(/偏移/) });
  });

  it('切出来的各段通过校验，合回去等于原路段', () => {
    // 300 m 路段两端渐变，在 150 m 处切开
    const whole = buildNet({ 1: { x: 0, y: 0 }, 2: { x: 300, y: 0 } }, [{ id: 1, from: 1, to: 2, aux: [{ width: 4, startTaper: 60, endTaper: 50 }] }]);
    const r = splitAuxLanes(whole.getSegment(1)!, 300, [150]);
    if (!r.ok) throw new Error(r.error);
    const pieces = buildNet({ 1: { x: 0, y: 0 }, 3: { x: 150, y: 0 }, 2: { x: 300, y: 0 } }, [
      { id: 2, from: 1, to: 3, aux: r.auxLanes[0] },
      { id: 3, from: 3, to: 2, aux: r.auxLanes[1] },
    ]);
    expect(validateNetwork(pieces)).toEqual([]);
    expect(mergeRoad(pieces, 3, new Set(), 9)!.segment.auxLanes).toEqual(whole.getSegment(1)!.auxLanes);
    const s = setAuxLanes(cloneSegment(whole.getSegment(1)! as RoadSegment), undefined);
    expect('auxLanes' in s).toBe(false);
  });
});

describe('车道连接、路口判断用有效横断面', () => {
  it('附加车道在满宽的一端进出节点，渐变到 0 的一端不进出', () => {
    const net = buildNet({ 1: { x: 0, y: 0 }, 2: { x: 200, y: 0 }, 3: { x: 450, y: 0 } }, [
      { id: 1, from: 1, to: 2, aux: [{ width: 4, startTaper: 60 }] },
      { id: 2, from: 2, to: 3, aux: [{ width: 4, endTaper: 50 }] },
    ]);
    expect(armMotorLanes(net, 2).find((a) => a.segmentId === 1)!.inbound).toEqual([0, 1, 2, 3]);
    expect(armMotorLanes(net, 2).find((a) => a.segmentId === 2)!.outbound).toEqual([0, 1, 2, 3]);
    expect(armMotorLanes(net, 1)[0]!.outbound).toEqual([0, 1, 2]);
    expect(armMotorLanes(net, 3)[0]!.inbound).toEqual([0, 1, 2]);
  });

  it('isIntersectionNode：十字路口是，延续节点、断头不是', () => {
    const cross = buildScenario('cross');
    const center = cross.nodeIds().find((id) => cross.getNode(id)!.segments.length === 4)!;
    expect(isIntersectionNode(cross, center)).toBe(true);
    const cont = buildScenario('continuation');
    for (const id of cont.nodeIds()) expect(isIntersectionNode(cont, id)).toBe(false);
  });
});

describe('吸附', () => {
  const query = (x: number, y: number, radius: number): SnapQuery => ({
    cursor: { x, y },
    elevation: 0,
    radius,
    role: 'start',
    crossSectionId: 'local-2',
    start: null,
    control: null,
    previousDirection: null,
    settings: { grid: false, align: false, angle: false },
    free: false,
  });

  it('按有效横断面的外缘判断光标是否在路面上：右侧加上附加车道宽', () => {
    const net = buildNet({ 1: { x: 0, y: 0 }, 2: { x: 300, y: 0 } }, [{ id: 1, from: 1, to: 2, aux: [{ width: 4, startTaper: 60, endTaper: 60 }] }]);
    // 右侧外缘 y = −12（满宽处），左侧外缘 y = 8
    expect(computeSnap(net, query(150, -13, 2)).target).toMatchObject({ kind: 'segment', segmentId: 1 });
    expect(computeSnap(net, query(150, 11, 2)).target.kind).toBe('point');
    expect(computeSnap(net, query(150, 9.5, 2)).target).toMatchObject({ kind: 'segment', segmentId: 1 });
    // 渐变段起点附近附加车道还很窄
    expect(computeSnap(net, query(6, -11.5, 2)).target.kind).toBe('point');
    const plain = buildNet({ 1: { x: 0, y: 0 }, 2: { x: 300, y: 0 } }, [{ id: 1, from: 1, to: 2 }]);
    expect(computeSnap(plain, query(150, -13, 2)).target.kind).toBe('point');
  });
});
