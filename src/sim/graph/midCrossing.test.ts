import { describe, expect, it } from 'vitest';
import { planAddMidCrossing } from '../../core/network/midCrossings';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import type { MidCrossingControl } from '../../core/network/types';
import { addRoad, v } from '../../core/testing/scenarios';
import { compileNetwork } from './testing';
import { EDGE_CONNECTION } from './types';
import { WALK_CORNER, WALK_CROSSWALK, WALK_SIDEWALK } from './walkTypes';

// 路段人行横道进车道图和步行网络（docs/modules/walk-network.md"路段人行横道"）。

function build(control: MidCrossingControl = 'zebra') {
  const net = new RoadNetwork();
  addRoad(net, v(-200, 0), v(200, 0), { cs: 'arterial-3board-6' });
  const r = planAddMidCrossing(net, net.segmentIds()[0]!, 200, control);
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return compileNetwork(net);
}

describe('路段人行横道进车道图', () => {
  it('一条横道；机动车连接边都穿过它一次', () => {
    const { g } = build();
    expect(g.crosswalkCount).toBe(1);
    let checked = 0;
    for (let e = 0; e < g.edgeCount; e++) {
      if (g.edgeKind[e] !== EDGE_CONNECTION) continue;
      const n = g.edgeCrossingStart[e + 1]! - g.edgeCrossingStart[e]!;
      expect(n).toBe(1);
      const i = g.edgeCrossingStart[e]!;
      expect(g.crossingWalk[i]).toBe(0);
      expect(g.crossingSOut[i]! - g.crossingSIn[i]!).toBeGreaterThan(4.5);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe('路段人行横道的画线方框', () => {
  it('4 板 8 车道路段的横道拆成两段，步行网络里是两条横道边', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(200, 0), { cs: 'arterial-4board-8' });
    const r = planAddMidCrossing(net, net.segmentIds()[0]!, 200, 'zebra');
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const { g, cache } = compileNetwork(net);
    const node = net.nodeIds().find((id) => cache.getCrosswalks(id).length > 0)!;
    expect(cache.getCrosswalks(node)[0]!.refuges.length).toBeGreaterThan(0);
    expect(g.crosswalkCount).toBe(2);
    expect(Array.from(g.crosswalkLeg)).toEqual([1, 2]);
    expect(g.walk!.edgeKind.filter((k) => k === WALK_CROSSWALK).length).toBe(2);
  });
});

describe('路段人行横道进步行网络', () => {
  it('两侧人行道各被切成两段，横道边把两侧连起来', () => {
    const { g } = build();
    const w = g.walk!;
    const count = (kind: number) => w.edgeKind.filter((k) => k === kind).length;
    expect(count(WALK_CROSSWALK)).toBe(1);
    expect(count(WALK_SIDEWALK)).toBe(4);
    expect(count(WALK_CORNER)).toBeGreaterThanOrEqual(2);
    // 横道边两端各自连到两侧人行道，全部人行道连成一块
    const seen = new Uint8Array(w.vertexCount);
    const start = w.edgeFrom[w.edgeKind.indexOf(WALK_CROSSWALK)]!;
    const stack = [start];
    seen[start] = 1;
    while (stack.length > 0) {
      const u = stack.pop()!;
      for (let k = w.vertexEdgeStart[u]!; k < w.vertexEdgeStart[u + 1]!; k++) {
        const e = w.vertexEdges[k]!;
        const o = w.edgeFrom[e] === u ? w.edgeTo[e]! : w.edgeFrom[e]!;
        if (!seen[o]) {
          seen[o] = 1;
          stack.push(o);
        }
      }
    }
    for (let e = 0; e < w.edgeCount; e++) expect(seen[w.edgeFrom[e]!]).toBe(1);
  });
});

describe('路段人行横道的按钮信号', () => {
  it('编成一个信号路口：两个相位，第二个相位没有流向，只在呼叫时放行', () => {
    const { g } = build('button');
    expect(g.signalCount).toBe(1);
    expect(g.signalActuated[0]).toBe(2);
    expect(g.signalAuto[0]).toBe(0);
    expect(g.signalPhaseStart[1]! - g.signalPhaseStart[0]!).toBe(2);
    expect(g.phaseMovementStart[1]! - g.phaseMovementStart[0]!).toBeGreaterThan(0);
    expect(g.phaseMovementStart[2]! - g.phaseMovementStart[1]!).toBe(0);
  });

  it('斑马线没有信号路口', () => {
    expect(build('zebra').g.signalCount).toBe(0);
  });
});
