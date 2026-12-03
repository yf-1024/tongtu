import { describe, expect, it } from 'vitest';
import { straightBezier } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { approachOptions } from '../network/approachRules';
import { isCombinedSectionId } from '../network/combinedSection';
import { layoutParallel, planParallelRoads } from '../network/parallelRoad';
import { planApproachWidening } from '../network/laneOperations';
import { planAddRoad } from '../network/operations';
import { partAt } from '../network/partEdit';
import { RoadNetwork } from '../network/RoadNetwork';
import { nodeType } from './nodeType';
import { GeometryCache } from './GeometryCache';
import { combinedPartAt } from './partPick';

// 替换路型点在组合路段上时按点击处的幅换：进口道展宽的渐变段里元素横移，按路面条带判断才不会落到相邻一幅。

const v = (x: number, y: number): Vec2 => ({ x, y });
const GROUP = ['local-oneway-2', 'collector-4', 'local-oneway-2'];

function setup() {
  const net = new RoadNetwork();
  const sections = GROUP.map((id) => net.getCrossSection(id)!);
  const roads = layoutParallel(sections, 3).map((l, i) => ({ crossSectionId: GROUP[i]!, ...l }));
  const p = planParallelRoads(net, { pieces: [straightBezier(v(0, 300), v(600, 300))], roads, startElevation: 0, endElevation: 0 });
  if (!p.ok) throw new Error(p.errors.join('；'));
  net.applyChangeset(p.changeset, 'forward');
  const r = planAddRoad(net, { start: { kind: 'point', position: v(300, 0) }, end: { kind: 'point', position: v(300, 600) }, crossSectionId: 'collector-4', startElevation: 0, endElevation: 0 });
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return net;
}

describe('combinedPartAt', () => {
  it('横穿组合路段逐点取幅：与路面条带一致，没有展宽时与静态幅偏移相同', () => {
    const net = setup();
    const t = net.segmentIds().map((id) => net.getSegment(id)!).find((s) => isCombinedSectionId(s.crossSectionId) && nodeType(net, s.end)!.kind === 'junction')!;
    const cache = new GeometryCache(net);
    const c = net.getCurve(t.id)!;
    const mid = c.points[Math.floor(c.points.length / 2)]!;
    const across = (k: number) => v(mid.x, mid.y - k);
    const both = [-20, 0, 20].map((k) => [combinedPartAt(net, cache.getSegment(t.id)!, t.id, across(k)), partAt(net, t.id, across(k))]);
    expect(both).toEqual([[0, 0], [1, 1], [2, 2]]);
  });

  it('进口道展宽段里点在左侧辅路的路面上：取左侧辅路', () => {
    const net = setup();
    const t = net.segmentIds().map((id) => net.getSegment(id)!).find((s) => isCombinedSectionId(s.crossSectionId) && nodeType(net, s.end)!.kind === 'junction')!;
    const left = approachOptions(net, t, 'end')!.find((o) => o.turn === 'left')!;
    const w = planApproachWidening(net, t.id, 'end', { turn: 'left', length: 70, taper: left.taper });
    if (!w.ok) throw new Error(w.errors.join('；'));
    net.applyChangeset(w.changeset, 'forward');
    const id = w.segmentId;
    const sg = new GeometryCache(net).getSegment(id)!;
    // 停止线前 20 m 处，横向逐 0.5 m 取点：每个落在路面上的点，取到的幅要与它所在条带所属的幅一致
    const n = sg.centerline.points.length;
    const p = sg.centerline.points[n - 4]!;
    const q = sg.centerline.points[n - 1]!;
    const dir = { x: (q.x - p.x) / Math.hypot(q.x - p.x, q.y - p.y), y: (q.y - p.y) / Math.hypot(q.x - p.x, q.y - p.y) };
    const right = { x: dir.y, y: -dir.x };
    const picks: number[] = [];
    for (let k = -25; k <= 25; k += 0.5) {
      const part = combinedPartAt(net, sg, id, v(p.x + right.x * k, p.y + right.y * k));
      if (part !== null) picks.push(part);
    }
    // 从左到右幅序只增不减，三幅都取到
    expect(picks).toEqual([...picks].sort((a, b) => a - b));
    expect(new Set(picks)).toEqual(new Set([0, 1, 2]));
  });
});
