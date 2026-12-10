import { describe, expect, it } from 'vitest';
import type { Changeset } from '../commands/Changeset';
import { addRoad, v } from '../testing/scenarios';
import { RoadNetwork } from './RoadNetwork';
import { type SectionBatchPlan, pathsUsingSection, planSectionApply, planSectionBatch } from './sectionBatch';
import { segmentPath } from './segmentPath';
import type { SegmentId } from './types';
import { validateNetwork } from './validate';

/** 沿 y = 0 的路段，按 x 从西到东。 */
function axis(net: RoadNetwork): SegmentId[] {
  const mid = (id: SegmentId) => net.getCurve(id)!.points.reduce((s, p) => s + p.x, 0);
  return net
    .segmentIds()
    .filter((id) => net.getCurve(id)!.points.every((p) => Math.abs(p.y) < 1))
    .sort((a, b) => mid(a) - mid(b));
}

/** 单向路段的行车方向沿 +x。 */
function eastbound(net: RoadNetwork, sid: SegmentId): boolean {
  const s = net.getSegment(sid)!;
  return net.getNode(s.end)!.position.x > net.getNode(s.start)!.position.x;
}

/** 规划结果，必须成功。 */
function okResult(p: SectionBatchPlan) {
  const r = p.result!;
  if (!r.ok) throw new Error(r.errors.join('；'));
  return r;
}

/** 应用、检查不变量、撤销后与原来逐位相同，再应用。 */
function applyAndUndo(net: RoadNetwork, cs: Changeset): void {
  const before = JSON.stringify(net.contentJSON());
  net.applyChangeset(cs, 'forward');
  expect(validateNetwork(net)).toEqual([]);
  net.applyChangeset(cs, 'backward');
  expect(JSON.stringify(net.contentJSON())).toBe(before);
  net.applyChangeset(cs, 'forward');
}

/** 东西向长路，在 x = 200、400 与南北向横路相交。 */
function longRoad(cs = 'local-2'): RoadNetwork {
  const net = new RoadNetwork();
  addRoad(net, v(0, 0), v(600, 0), { cs });
  addRoad(net, v(200, -150), v(200, 150));
  addRoad(net, v(400, -150), v(400, 150));
  return net;
}

describe('拖动升级', () => {
  it('穿过两个路口的长路整条升级：横路不动，一个变更集撤销后逐位恢复', () => {
    const net = longRoad();
    const ids = axis(net);
    expect(ids.length).toBe(3);
    const others = net.segmentIds().filter((x) => !ids.includes(x));
    const othersBefore = others.map((id) => net.getSegment(id)!.crossSectionId);
    const path = segmentPath(net, ids[0]!, ids[2]!)!;
    const p = planSectionBatch(net, path, { kind: 'section', crossSectionId: 'collector-4' });
    expect(p.changed).toEqual(ids);
    expect(p.skipped).toEqual([]);
    const pr = okResult(p);
    expect(pr.segmentIds).toEqual([...ids].sort((a, b) => a - b));
    applyAndUndo(net, pr.changeset);
    for (const id of ids) expect(net.getSegment(id)!.crossSectionId).toBe('collector-4');
    expect(others.map((id) => net.getSegment(id)!.crossSectionId)).toEqual(othersBefore);
  });

  it('已经是目标的段不改，单击只改一段', () => {
    const net = longRoad();
    const ids = axis(net);
    const one = planSectionBatch(net, [ids[1]!], { kind: 'section', crossSectionId: 'collector-4' });
    expect(one.changed).toEqual([ids[1]]);
    const oner = okResult(one);
    net.applyChangeset(oner.changeset, 'forward');
    const all = planSectionBatch(net, segmentPath(net, ids[0]!, ids[2]!)!, { kind: 'section', crossSectionId: 'collector-4' });
    expect(all.unchanged).toEqual([ids[1]]);
    expect(all.changed).toEqual([ids[0], ids[2]]);
  });

  it('改单行：起点段是双向路时整条沿拖动方向，方向相反的段一起反过来', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0));
    addRoad(net, v(400, 0), v(200, 0)); // 方向与第一段相反
    addRoad(net, v(200, -150), v(200, 150));
    const [w, e] = axis(net);
    for (const [from, to, east] of [[w!, e!, true], [e!, w!, false]] as const) {
      const p = planSectionBatch(net, segmentPath(net, from, to)!, { kind: 'section', crossSectionId: 'local-oneway-2' });
      const pr = okResult(p);
      const copy = RoadNetwork.fromJSON(net.toJSON());
      applyAndUndo(copy, pr.changeset);
      expect([eastbound(copy, w!), eastbound(copy, e!)]).toEqual([east, east]);
      expect(pr.warnings.some((x) => x.includes('对头'))).toBe(false);
    }
  });

  it('拖到不连通的路上：两段各按自身方向改单行，不被反过来', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0));
    addRoad(net, v(400, 0), v(600, 0));
    const [w, e] = axis(net);
    const pr = okResult(planSectionBatch(net, [w!, e!], { kind: 'section', crossSectionId: 'local-oneway-2' }));
    applyAndUndo(net, pr.changeset);
    expect([eastbound(net, w!), eastbound(net, e!)]).toEqual([true, true]);
  });

  it('反转：整条路径统一成起点段反过来的方向，双向路跳过', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), { cs: 'local-oneway-2' });
    addRoad(net, v(400, 0), v(200, 0), { cs: 'local-oneway-2' }); // 与第一段对头
    addRoad(net, v(400, 0), v(600, 0), { cs: 'local-oneway-2' });
    addRoad(net, v(600, 0), v(800, 0));
    addRoad(net, v(200, -150), v(200, 150));
    addRoad(net, v(400, -150), v(400, 150));
    addRoad(net, v(600, -150), v(600, 150));
    const ids = axis(net);
    expect(ids.length).toBe(4);
    const p = planSectionBatch(net, segmentPath(net, ids[0]!, ids[3]!)!, { kind: 'reverse' });
    expect(p.unchanged).toEqual([ids[1]]); // 已经向西
    expect(p.changed).toEqual([ids[0], ids[2]]);
    expect(p.skipped).toEqual([{ segmentId: ids[3], reason: '不是单向路' }]);
    const pr = okResult(p);
    applyAndUndo(net, pr.changeset);
    expect(ids.slice(0, 3).map((id) => eastbound(net, id))).toEqual([false, false, false]);
  });

  it('不同类别的段跳过并给原因，其余照改', () => {
    const net = longRoad();
    const ids = axis(net);
    const p = planSectionBatch(net, [ids[0]!], { kind: 'section', crossSectionId: 'expressway-1way-2-12m' });
    expect(p.changed).toEqual([]);
    expect(p.result).toBeNull();
    expect(p.skipped[0]!.reason).toMatch(/类别不同/);
  });

  it('只改一段造成单向路对头时警告', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), { cs: 'local-oneway-2' });
    addRoad(net, v(200, 0), v(400, 0), { cs: 'local-oneway-2', mergeSeams: false });
    const [w] = axis(net);
    const p = planSectionBatch(net, [w!], { kind: 'reverse' });
    const pr = okResult(p);
    expect(pr.warnings).toContain('有 1 处方向相反的单向路对头');
  });
});

describe('套用到已建道路', () => {
  it('所有用了某横断面的路一次改完，其他路不动，一个变更集撤销后逐位恢复', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(400, 0), { cs: 'local-2' });
    addRoad(net, v(0, 100), v(400, 100), { cs: 'local-2' });
    addRoad(net, v(0, 200), v(400, 200), { cs: 'collector-4' });
    const before = JSON.stringify(net.contentJSON());
    const paths = pathsUsingSection(net, 'local-2');
    expect(paths.length).toBe(2);
    const p = planSectionApply(net, 'collector-4', paths);
    expect(p.changed.length).toBe(2);
    const pr = okResult(p);
    net.applyChangeset(pr.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    expect(net.segmentIds().filter((id) => net.getSegment(id)!.crossSectionId === 'collector-4').length).toBe(3);
    net.applyChangeset(pr.changeset, 'backward');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('穿过路口的长路按路口之间的每条路分别规划，和它相接的横路不动', () => {
    const net = longRoad();
    const ids = axis(net);
    const cross = net.segmentIds().filter((id) => !ids.includes(id));
    const paths = pathsUsingSection(net, 'local-2');
    expect(paths.length).toBe(3);
    expect(paths.flat().sort((a, b) => a - b)).toEqual(ids);
    const pr = okResult(planSectionApply(net, 'collector-3board-4', paths));
    net.applyChangeset(pr.changeset, 'forward');
    for (const id of ids) expect(net.getSegment(id)!.crossSectionId).toBe('collector-3board-4');
    for (const id of cross) expect(net.getSegment(id)!.crossSectionId).toBe('collector-4');
  });

  it('套用单向横断面到几条画法相反的路：各自沿原来的行车方向，不互相带偏', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(400, 0), { cs: 'local-2' });
    addRoad(net, v(400, 100), v(0, 100), { cs: 'local-2' });
    const ids = net.segmentIds();
    const east = ids.find((id) => net.getCurve(id)!.points[0]!.y === 0)!;
    const west = ids.find((id) => net.getCurve(id)!.points[0]!.y === 100)!;
    const pr = okResult(planSectionApply(net, 'local-oneway-2', pathsUsingSection(net, 'local-2')));
    net.applyChangeset(pr.changeset, 'forward');
    expect(eastbound(net, east)).toBe(true);
    expect(eastbound(net, west)).toBe(false);
  });

  it('只改一段时只动这一段', () => {
    const net = longRoad();
    const ids = axis(net);
    const pr = okResult(planSectionApply(net, 'collector-4', [[ids[1]!]]));
    net.applyChangeset(pr.changeset, 'forward');
    expect(ids.map((id) => net.getSegment(id)!.crossSectionId)).toEqual(['local-2', 'collector-4', 'local-2']);
  });
});
