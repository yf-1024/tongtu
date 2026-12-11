import { describe, expect, it } from 'vitest';
import { UndoStack } from '../commands/UndoStack';
import { addRoad, v } from '../testing/scenarios';
import { RoadNetwork } from './RoadNetwork';
import { planRenameRoad, sameRoadSegments } from './roadNames';
import { planRemoveSegment } from './operations';

const names = (net: RoadNetwork) => net.segmentIds().map((id) => net.getSegment(id)!.name);

describe('道路命名', () => {
  it('新修的路自动起名，不同的路名字不同', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(400, 0));
    addRoad(net, v(0, 300), v(400, 300));
    const [a, b] = names(net);
    expect(a).toMatch(/^人民/);
    expect(b).toMatch(/^建设/);
  });

  it('被新路切开：两段继承原名，新路自己有名字', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(400, 0));
    const original = names(net)[0]!;
    addRoad(net, v(200, -200), v(200, 200));
    const all = names(net);
    expect(all.filter((n) => n === original)).toHaveLength(2);
    expect(all.filter((n) => n !== original && n !== undefined)).toHaveLength(2);
  });

  it('改名：整条路各段一起改，撤销恢复', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(400, 0));
    addRoad(net, v(200, -200), v(200, 200));
    const horizontal = net.segmentIds().filter((id) => net.getCurve(id)!.points.every((p) => Math.abs(p.y) < 1));
    expect(sameRoadSegments(net, horizontal[0]!)).toEqual(horizontal);
    const before = names(net);
    const r = planRenameRoad(net, horizontal[0]!, '  光华路 ');
    if (!r.ok) throw new Error(r.errors.join());
    const undo = new UndoStack(net);
    undo.execute('改名', r.changeset);
    for (const id of horizontal) expect(net.getSegment(id)!.name).toBe('光华路');
    expect(names(net).filter((n) => n === '光华路')).toHaveLength(2);
    undo.undo();
    expect(names(net)).toEqual(before);
  });

  it('改名：空名字、过长的名字被拒绝', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(400, 0));
    const id = net.segmentIds()[0]!;
    expect(planRenameRoad(net, id, '  ').ok).toBe(false);
    expect(planRenameRoad(net, id, '一二三四五六七八九十一二三').ok).toBe(false);
  });

  it('删掉路口一侧的路后两段合并：名字取较长一段的', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(600, 0));
    addRoad(net, v(200, -200), v(200, 200)); // 横路把长路切成 200 + 400
    const horizontal = net.segmentIds().filter((id) => net.getCurve(id)!.points.every((p) => Math.abs(p.y) < 1));
    const long = horizontal.find((id) => net.getCurve(id)!.length > 300)!;
    const short = horizontal.find((id) => id !== long)!;
    const r1 = planRenameRoad(net, short, '短段路');
    if (!r1.ok) throw new Error('改名失败');
    net.applyChangeset(r1.changeset, 'forward');
    // 改名把整条路一起改了：先单独把长段改回，再让两段名字不同
    net.applyChangeset(
      {
        nodes: { added: [], removed: [], modified: [] },
        segments: { added: [], removed: [], modified: [{ before: structuredClone(net.getSegment(long)!) as never, after: { ...structuredClone(net.getSegment(long)!), name: '长段路' } as never }] },
      },
      'forward',
    );
    const crossing = net.segmentIds().filter((id) => !horizontal.includes(id));
    for (const id of crossing) {
      const r = planRemoveSegment(net, id);
      if (r.ok) net.applyChangeset(r.changeset, 'forward');
    }
    const rest = net.segmentIds().filter((id) => net.getCurve(id)!.points.every((p) => Math.abs(p.y) < 1));
    expect(rest).toHaveLength(1);
    expect(net.getSegment(rest[0]!)!.name).toBe('长段路');
  });

  it('存档读写保留路名', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(400, 0));
    const copy = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    expect(names(copy)).toEqual(names(net));
    expect(names(copy)[0]).toBeTruthy();
  });
});

describe('从道路尽头接着修的路取名', () => {
  it.each([0, 20])('转角落在这个方向 %i°：沿用原路名', (deg) => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(400, 0));
    const original = names(net)[0]!;
    const a = (deg * Math.PI) / 180;
    addRoad(net, v(400, 0), v(400 + 400 * Math.cos(a), 400 * Math.sin(a)), { mergeSeams: false });
    expect(names(net)).toEqual([original, original]);
  });

  it('从老路的起点一头接出去（新路的终点接在断头上）：沿用原路名', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(400, 0));
    const original = names(net)[0]!;
    addRoad(net, v(-300, 0), v(0, 0), { mergeSeams: false });
    expect(names(net)).toEqual([original, original]);
  });

  it('转大弯超过约 30°：起新名字', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(400, 0));
    const original = names(net)[0]!;
    const a = (60 * Math.PI) / 180;
    addRoad(net, v(400, 0), v(400 + 400 * Math.cos(a), 400 * Math.sin(a)), { mergeSeams: false });
    const after = names(net);
    expect(after[0]).toBe(original);
    expect(after[1]).not.toBe(original);
  });

  it('接在路口上：起新名字', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(400, 0));
    addRoad(net, v(200, -200), v(200, 200));
    const junction = net.nodeIds().find((id) => {
      const p = net.getNode(id)!.position;
      return Math.abs(p.x - 200) < 0.01 && Math.abs(p.y) < 0.01;
    })!;
    const before = names(net);
    const r = addRoad(net, net.getNode(junction)!.position, v(600, -300), { mergeSeams: false });
    const added = net.getSegment(r.newSegmentIds[0]!)!.name;
    expect(added).not.toBeUndefined();
    expect(before).not.toContain(added);
  });

  it('道路等级不同：起新名字', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(400, 0));
    const original = names(net)[0]!;
    addRoad(net, v(400, 0), v(800, 0), { cs: 'arterial-4board-6', mergeSeams: false });
    expect(names(net)).toHaveLength(2);
    expect(names(net)[1]).not.toBe(original);
  });
});
