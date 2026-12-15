import { describe, expect, it } from 'vitest';
import type { Changeset, SegmentSplit } from '../commands/Changeset';
import { UndoStack } from '../commands/UndoStack';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { addRoad, planRoad, v } from '../testing/scenarios';
import type { Vec2 } from '../math/types';
import { laneInfos } from './crossSections';
import { planSetLaneLinks } from './laneOperations';
import { armMotorLanes } from './laneLinks';
import { planRemoveSegment } from './operations';
import { RoadNetwork } from './RoadNetwork';
import { mergeRoad } from './seamMerge';
import type { LaneLink, NodeId, SegmentId } from './types';
import { validateNetwork } from './validate';

// 修路穿过接缝和断头附近、拆路后不留接缝（docs/modules/road-planning.md"接缝和断头附近"）。

const content = (net: RoadNetwork) => JSON.stringify(net.contentJSON());

function nodeAt(net: RoadNetwork, p: Vec2): NodeId | undefined {
  return net.nodeIds().find((id) => {
    const n = net.getNode(id)!.position;
    return Math.hypot(n.x - p.x, n.y - p.y) < 0.5;
  });
}

function segmentsOf(net: RoadNetwork, nid: NodeId): number {
  return net.getNode(nid)!.segments.length;
}

/** 执行、撤销、重做，检查撤销后与执行前、重做后与执行后逐字相同。 */
function executeWithUndo(net: RoadNetwork, cs: Changeset): void {
  const undo = new UndoStack(net);
  const before = content(net);
  undo.execute('修改', cs);
  const after = content(net);
  expect(validateNetwork(net)).toEqual([]);
  undo.undo();
  expect(content(net)).toBe(before);
  expect(validateNetwork(net)).toEqual([]);
  undo.redo();
  expect(content(net)).toBe(after);
}

/**
 * 按"先切分、后合并"依次合成记录：每条旧路段 → 接替它的路段（与模拟 composeSplits 的规则相同）。
 * 只用来检查记录按这个顺序能把旧路段对应到新路段。
 */
function compose(splits: readonly SegmentSplit[], merges: readonly SegmentSplit[]): Map<number, number[]> {
  const map = new Map<number, number[]>();
  const isSuccessor = (s: number) => [...map.values()].some((l) => l.includes(s));
  for (const r of splits) {
    if (!isSuccessor(r.whole)) map.set(r.whole, [r.whole]);
    for (const [k, l] of map) map.set(k, l.flatMap((s) => (s === r.whole ? [...r.pieces] : [s])));
  }
  for (const r of merges) {
    const ps = new Set(r.pieces);
    for (const p of r.pieces) if (!isSuccessor(p)) map.set(p, [p]);
    for (const [k, l] of map) {
      const out: number[] = [];
      for (const s of l) {
        const x = ps.has(s) ? r.whole : s;
        if (out[out.length - 1] !== x) out.push(x);
      }
      map.set(k, out);
    }
  }
  return map;
}

/** 直路 (0,0)→(200,0)，在 (100,0) 处有一个接缝。reverse：第二段反向修。 */
function seamRoad(reverse = false): RoadNetwork {
  const net = new RoadNetwork();
  addRoad(net, v(0, 0), v(100, 0));
  if (reverse) addRoad(net, v(200, 0), v(100, 0), { mergeSeams: false });
  else addRoad(net, v(100, 0), v(200, 0), { mergeSeams: false });
  return net;
}

describe('拆路后不留接缝', () => {
  it('拆掉丁字路口的支路：直通的两段合成一段，撤销重做逐字相同', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0));
    const stem = addRoad(net, v(100, 0), v(100, 100)).newSegmentIds[0]!;
    const [a, b] = net.getNode(nodeAt(net, v(100, 0))!)!.segments.filter((s) => s !== stem);
    const r = planRemoveSegment(net, stem);
    if (!r.ok) throw new Error(r.errors.join('；'));
    executeWithUndo(net, r.changeset);
    expect(net.segmentCount).toBe(1);
    expect(net.nodeCount).toBe(2);
    expect(nodeAt(net, v(100, 0))).toBeUndefined();
    const whole = net.segmentIds()[0]!;
    expect(r.changeset.merges).toEqual([{ whole, pieces: [a, b], at: [expect.closeTo(0.5, 6)] }]);
    expect(r.changeset.splits).toEqual([]);
    // 合成的就是原来那条直路
    const seg = net.getSegment(whole)!;
    expect(seg.c1.x).toBeCloseTo(200 / 3, 6);
    expect(seg.c2.x).toBeCloseTo(400 / 3, 6);
    expect(seg.c1.y).toBeCloseTo(0, 9);
  });

  it('剩下两段横断面或路段属性不同时保留接缝', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    addRoad(net, v(100, 0), v(200, 0), { cs: 'local-2' });
    const stem = addRoad(net, v(100, 0), v(100, 100)).newSegmentIds[0]!;
    const r = planRemoveSegment(net, stem);
    if (!r.ok) throw new Error();
    net.applyChangeset(r.changeset, 'forward');
    expect(net.segmentCount).toBe(2);
    expect(r.changeset.merges ?? []).toEqual([]);
  });

  it('切线不连续（折角）时保留接缝', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    addRoad(net, v(100, 0), v(200, 20));
    const stem = addRoad(net, v(100, 0), v(100, 100)).newSegmentIds[0]!;
    const r = planRemoveSegment(net, stem);
    if (!r.ok) throw new Error();
    net.applyChangeset(r.changeset, 'forward');
    expect(net.segmentCount).toBe(2);
  });

  it('曲线被丁字路切分后拆掉支路：还原成原来的曲线', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), { control: v(100, 80) });
    const before = net.getSegment(net.segmentIds()[0]!)!;
    const stem = addRoad(net, v(100, 40), v(100, 140)).newSegmentIds[0]!;
    const r = planRemoveSegment(net, stem);
    if (!r.ok) throw new Error();
    net.applyChangeset(r.changeset, 'forward');
    expect(net.segmentCount).toBe(1);
    const after = net.getSegment(net.segmentIds()[0]!)!;
    expect(after.c1.x).toBeCloseTo(before.c1.x, 6);
    expect(after.c1.y).toBeCloseTo(before.c1.y, 6);
    expect(after.c2.x).toBeCloseTo(before.c2.x, 6);
    expect(after.c2.y).toBeCloseTo(before.c2.y, 6);
  });
});

describe('修路穿过接缝附近', () => {
  it('直路上离接缝 4 m 处横穿：成功，只生成交点处一个路口，附近不再有接缝', () => {
    const net = seamRoad();
    const r = planRoad(net, v(104, -50), v(104, 50));
    if (!r.ok) throw new Error(r.errors.join('；'));
    executeWithUndo(net, r.changeset);
    expect(nodeAt(net, v(100, 0))).toBeUndefined();
    const x = nodeAt(net, v(104, 0))!;
    expect(segmentsOf(net, x)).toBe(4);
    expect(net.segmentCount).toBe(4);
    expect(net.nodeIds().filter((id) => segmentsOf(net, id) === 2)).toEqual([]);
  });

  it('切分、合并记录按先切分后合并能把旧路段对应到新路段，撤销时同样成立', () => {
    const net = seamRoad();
    const [a, b] = net.segmentIds();
    const r = planRoad(net, v(104, -50), v(104, 50));
    if (!r.ok) throw new Error(r.errors.join('；'));
    const cs = r.changeset;
    net.applyChangeset(cs, 'forward');
    const x = nodeAt(net, v(104, 0))!;
    const p = net.getNode(x)!.segments.find((s) => net.getSegment(s)!.end === x && net.getNode(net.getSegment(s)!.start)!.position.x === 0)!;
    const q = net.getNode(x)!.segments.find((s) => net.getSegment(s)!.start === x && net.getNode(net.getSegment(s)!.end)!.position.x === 200)!;
    expect(cs.tempSegments).toHaveLength(1);
    const temp = cs.tempSegments![0]!;
    // 交点在 b 上：b 切成 [临时段, q]，a 与临时段合成 p
    expect(cs.splits).toEqual([{ whole: b, pieces: [temp, q], at: [expect.closeTo(0.04, 6)] }]);
    expect(cs.merges).toEqual([{ whole: p, pieces: [a, temp], at: [expect.closeTo(100 / 104, 6)] }]);
    expect(compose(cs.splits!, cs.merges!)).toEqual(
      new Map([
        [a, [p]],
        [b, [p, q]],
      ]),
    );
    // 撤销：切分、合并互换
    const back = compose(cs.merges!, cs.splits!);
    expect(back.get(p)).toEqual([a, b]);
    expect(back.get(q)).toEqual([b]);
    // 临时 id 不再分配
    expect(net.peekNextSegmentId()).toBeGreaterThan(temp);
  });

  it('第二段反向修、横断面左右对称：同样合成；反向那段不写记录', () => {
    const net = seamRoad(true);
    const [a, b] = net.segmentIds() as [SegmentId, SegmentId];
    const r = planRoad(net, v(104, -50), v(104, 50));
    if (!r.ok) throw new Error(r.errors.join('；'));
    executeWithUndo(net, r.changeset);
    expect(nodeAt(net, v(100, 0))).toBeUndefined();
    expect(segmentsOf(net, nodeAt(net, v(104, 0))!)).toBe(4);
    const map = compose(r.changeset.splits!, r.changeset.merges ?? []);
    // 两段一样长，合成路段取 a 的方向；b 反向，没有记录
    expect(map.has(a)).toBe(true);
    expect(map.has(b)).toBe(false);
  });

  it('单行道（横断面不对称）反向相接：合不成，新路并入接缝节点', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0), { cs: 'local-oneway-2' });
    addRoad(net, v(200, 0), v(100, 0), { cs: 'local-oneway-2' });
    const r = planRoad(net, v(104, -50), v(104, 50), { cs: 'local-2' });
    if (!r.ok) throw new Error(r.errors.join('；'));
    executeWithUndo(net, r.changeset);
    const seam = nodeAt(net, v(100, 0))!;
    expect(net.getNode(seam)!.segments.length).toBe(4);
    expect(nodeAt(net, v(104, 0))).toBeUndefined();
  });

  it('曲线接缝合不成时新路并入接缝节点', () => {
    const net = new RoadNetwork();
    // 弯道接直路：切线连续，但一条三次曲线拟合不了
    addRoad(net, v(0, 0), v(100, 100), { control: v(100, 0) });
    addRoad(net, v(100, 100), v(100, 200));
    const seam = nodeAt(net, v(100, 100))!;
    expect(mergeRoad(net, seam, new Set(), 99)).toBeNull();
    const r = planRoad(net, v(50, 104), v(150, 104));
    if (!r.ok) throw new Error(r.errors.join('；'));
    executeWithUndo(net, r.changeset);
    expect(net.getNode(seam)!.segments.length).toBe(4);
  });

  it('路口附近修路并入路口', () => {
    const net = seamRoad();
    addRoad(net, v(100, 0), v(100, 100));
    const junction = nodeAt(net, v(100, 0))!;
    const r = planRoad(net, v(104, 0), v(104, -80));
    if (!r.ok) throw new Error(r.errors.join('；'));
    executeWithUndo(net, r.changeset);
    expect(net.getNode(junction)!.segments.length).toBe(4);
    expect(nodeAt(net, v(104, 0))).toBeUndefined();
  });

  it('端点吸附在接缝附近的路段上：丁字路口，接缝合掉', () => {
    const net = seamRoad();
    const r = planRoad(net, v(105, 0), v(105, 80));
    if (!r.ok) throw new Error(r.errors.join('；'));
    executeWithUndo(net, r.changeset);
    expect(nodeAt(net, v(100, 0))).toBeUndefined();
    expect(segmentsOf(net, nodeAt(net, v(105, 0))!)).toBe(3);
  });

  it('另一端路口的车道连接改指新路段；反向的段车道号左右翻转', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    // 较短的一段反向修：合成路段取较长那段的方向
    addRoad(net, v(150, 0), v(100, 0), { mergeSeams: false });
    // (150,0) 处做成丁字路口并设定车道连接
    addRoad(net, v(150, 0), v(150, 100));
    addRoad(net, v(150, 0), v(250, 0));
    const j = nodeAt(net, v(150, 0))!;
    const b = net.getNode(j)!.segments.find((s) => net.getNode(net.getSegment(s)!.end)!.position.x === 100)!;
    const arms = armMotorLanes(net, j);
    const links: LaneLink[] = [];
    for (const from of arms) for (const k of from.inbound) for (const to of arms) if (to !== from) for (const m of to.outbound) links.push({ from: { segment: from.segmentId, laneIndex: k }, to: { segment: to.segmentId, laneIndex: m } });
    const set = planSetLaneLinks(net, j, links);
    if (!set.ok) throw new Error(set.errors.join('；'));
    net.applyChangeset(set.changeset, 'forward');
    const r = planRoad(net, v(104, -50), v(104, 50));
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.laneLinksReset).toEqual([]);
    net.applyChangeset(r.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    const after = net.getNode(j)!;
    const q = after.segments.find((s) => net.getSegment(s)!.start === nodeAt(net, v(104, 0)))!;
    const lanes = laneInfos(net.getCrossSection('collector-4')!).length;
    const mapped = links.map((l) => ({
      from: l.from.segment === b ? { segment: q, laneIndex: lanes - 1 - l.from.laneIndex } : l.from,
      to: l.to.segment === b ? { segment: q, laneIndex: lanes - 1 - l.to.laneIndex } : l.to,
    }));
    expect(after.laneLinks).toEqual(mapped);
  });

  it('合成后沿用路段属性', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0));
    const stem = addRoad(net, v(100, 0), v(100, 100)).newSegmentIds[0]!;
    // 先删支路再看：两段属性相同才合成，合成后带着同样的属性
    for (const sid of net.segmentIds().filter((s) => s !== stem)) {
      const seg = net.getSegment(sid)!;
      net.applyChangeset({ nodes: { added: [], removed: [], modified: [] }, segments: { added: [], removed: [], modified: [{ before: { ...seg }, after: { ...seg, speedLimitKmh: 30, noLaneChange: true } }] } }, 'forward');
    }
    const r = planRemoveSegment(net, stem);
    if (!r.ok) throw new Error();
    net.applyChangeset(r.changeset, 'forward');
    const seg = net.getSegment(net.segmentIds()[0]!)!;
    expect(net.segmentCount).toBe(1);
    expect(seg.speedLimitKmh).toBe(30);
    expect(seg.noLaneChange).toBe(true);
  });
});

describe('修路穿过断头附近', () => {
  it('离断头 5 m 处横穿：断头那一截被去掉，交点成为路口；撤销重做逐字相同', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    const [a] = net.segmentIds() as [SegmentId];
    const r = planRoad(net, v(95, -50), v(95, 50));
    if (!r.ok) throw new Error(r.errors.join('；'));
    executeWithUndo(net, r.changeset);
    expect(nodeAt(net, v(100, 0))).toBeUndefined();
    const x = nodeAt(net, v(95, 0))!;
    expect(segmentsOf(net, x)).toBe(3);
    const p = net.getNode(x)!.segments.find((s) => net.getNode(net.getSegment(s)!.start)!.position.x === 0)!;
    expect(r.changeset.tempSegments).toHaveLength(1);
    expect(r.changeset.splits).toEqual([{ whole: a, pieces: [p, r.changeset.tempSegments![0]], at: [expect.closeTo(0.95, 6)] }]);
  });

  it('两端都是断头、交点离两端都不到 8 m 时拒绝', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(12, 0));
    const r = planRoad(net, v(7, -50), v(7, 50));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join('；')).toMatch(/路段长度不足 8 m/);
  });
});


describe('合成、修剪后的几何', () => {
  it('增量更新的几何与全量重算相同，几何不变量成立', () => {
    const net = seamRoad();
    addRoad(net, v(-100, 60), v(300, 60));
    const cache = new GeometryCache(net);
    const same = () => {
      const fresh = new GeometryCache(net);
      for (const id of net.nodeIds()) expect(cache.getJunction(id)).toEqual(fresh.getJunction(id));
      for (const id of net.segmentIds()) expect(cache.getSegment(id)).toEqual(fresh.getSegment(id));
      expect(checkGeometryInvariants(net, cache)).toEqual([]);
    };
    const undo = new UndoStack(net);
    const cross = planRoad(net, v(104, -50), v(104, 100));
    if (!cross.ok) throw new Error(cross.errors.join('；'));
    undo.execute('修路', cross.changeset);
    same();
    // 断头 (300,60) 附近横穿
    const trim = planRoad(net, v(295, 0), v(295, 100));
    if (!trim.ok) throw new Error(trim.errors.join('；'));
    undo.execute('修路', trim.changeset);
    same();
    const stem = net.getNode(nodeAt(net, v(104, 0))!)!.segments.find((s) => net.getNode(net.getSegment(s)!.start)!.position.y === -50)!;
    const rm = planRemoveSegment(net, stem);
    if (!rm.ok) throw new Error();
    undo.execute('删除', rm.changeset);
    same();
    undo.undo();
    undo.undo();
    undo.undo();
    same();
  });

  it('一串接缝两侧都有交点时整串合成一段', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    addRoad(net, v(100, 0), v(112, 0));
    addRoad(net, v(112, 0), v(300, 0));
    // 中间一段只有 12 m，交点离两个接缝都是 6 m
    const r = planRoad(net, v(106, -60), v(106, 60));
    if (!r.ok) throw new Error(r.errors.join('；'));
    executeWithUndo(net, r.changeset);
    expect(nodeAt(net, v(100, 0))).toBeUndefined();
    expect(nodeAt(net, v(112, 0))).toBeUndefined();
    expect(net.segmentCount).toBe(4);
    expect(net.nodeIds().filter((id) => segmentsOf(net, id) === 2)).toEqual([]);
  });
});
