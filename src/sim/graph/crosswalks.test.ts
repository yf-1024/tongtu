import { describe, expect, it } from 'vitest';
import { EDGE_CONNECTION, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT, TURN_UTURN } from './types';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { addRoad, v } from '../../core/testing/scenarios';
import { WALK_CROSSWALK } from './walkTypes';
import { compileNetwork, compileScenario, compileScenarioFullJunctions, junctionNode } from './testing';
import { isBikeRide } from './bikeRide';

// 人行横道进车道图（docs/modules/pedestrians.md"车道图"）：横道的流量和长度、每条连接边穿过的横道。

describe('人行横道进车道图', () => {
  it('十字路口：4 条横道，流量、长度同 getCrosswalks；右转、直行、左转各穿过驶入臂和驶出臂的横道，掉头不穿', () => {
    const c = compileScenario('cross');
    const { g } = c;
    const node = junctionNode(c);
    const walks = c.cache.getCrosswalks(node);
    expect(g.crosswalkCount).toBe(4);
    walks.forEach((w, k) => {
      expect(g.crosswalkNode[k]).toBe(node);
      expect(g.crosswalkSegment[k]).toBe(w.segmentId);
      expect(g.crosswalkEnd[k]).toBe(w.end === 'end' ? 1 : 0);
      expect(g.crosswalkLength[k]).toBe(w.length);
      expect(g.crosswalkFlow[k]).toBe(w.flow);
    });
    let checked = 0;
    for (let e = 0; e < g.edgeCount; e++) {
      const list = Array.from({ length: g.edgeCrossingStart[e + 1]! - g.edgeCrossingStart[e]! }, (_, i) => g.edgeCrossingStart[e]! + i);
      if (g.edgeKind[e] !== EDGE_CONNECTION) {
        expect(list).toEqual([]);
        continue;
      }
      if (isBikeRide(g, e)) {
        // 沿横道掉头的自行车连接边：只穿过它骑的那条横道
        expect(list.length).toBeGreaterThanOrEqual(1);
        continue;
      }
      if (g.edgeTurn[e] === TURN_UTURN) {
        expect(list).toEqual([]);
        continue;
      }
      expect([TURN_LEFT, TURN_STRAIGHT, TURN_RIGHT]).toContain(g.edgeTurn[e]);
      expect(list.map((i) => g.crosswalkSegment[g.crossingWalk[i]!])).toEqual([g.edgeSegment[g.edgeInLane[e]!], g.edgeSegment[g.edgeOutLane[e]!]]);
      const [a, b] = list as [number, number];
      // 驶入横道紧接停止线，驶出横道在路径末端
      expect(g.crossingSIn[a]).toBeLessThan(1);
      expect(g.crossingSOut[b]).toBeGreaterThan(g.edgeLength[e]! - 1);
      for (const i of list) {
        const w = g.crossingWalk[i]!;
        // 横道带宽约等于横道宽度（斜穿时更长）
        expect(g.crossingSOut[i]! - g.crossingSIn[i]!).toBeGreaterThan(walks[w]!.width - 0.5);
        expect(g.crossingLo[i]).toBeGreaterThanOrEqual(0);
        expect(g.crossingHi[i]).toBeLessThanOrEqual(g.crosswalkLength[w]!);
        expect(g.crossingHi[i]! - g.crossingLo[i]!).toBeLessThan(4);
      }
      // 驶入车道在横道 x 小的一半（面向路口的右侧），驶出车道在 x 大的一半
      expect(g.crossingHi[a]).toBeLessThanOrEqual(g.crosswalkLength[g.crossingWalk[a]!]! / 2 + 0.01);
      expect(g.crossingLo[b]).toBeGreaterThanOrEqual(g.crosswalkLength[g.crossingWalk[b]!]! / 2 - 0.01);
      checked++;
    }
    expect(checked).toBeGreaterThan(8);
  });

  it('主干路有实体分隔带：横穿它的横道在方框处拆成两段，各段长度之和等于整条，其余横道不拆', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-150, 0), v(150, 0), { cs: 'collector-4' });
    addRoad(net, v(0, -150), v(0, 150), { cs: 'arterial-4board-8' });
    const c = compileNetwork(net);
    const { g } = c;
    const node = junctionNode(c);
    const walks = c.cache.getCrosswalks(node);
    const withBox = walks.filter((w) => w.refuges.length > 0);
    expect(withBox.length).toBe(2);
    expect(g.crosswalkCount).toBe(walks.length + withBox.length);
    for (const w of withBox) {
      const legs = Array.from({ length: g.crosswalkCount }, (_, i) => i).filter(
        (i) => g.crosswalkSegment[i] === w.segmentId && g.crosswalkEnd[i] === (w.end === 'end' ? 1 : 0),
      );
      expect(legs.map((i) => g.crosswalkLeg[i])).toEqual([1, 2]);
      expect(legs.reduce((sum, i) => sum + g.crosswalkLength[i]!, 0)).toBeCloseTo(w.length, 6);
      expect(Math.max(...legs.map((i) => g.crosswalkLength[i]!))).toBeCloseTo(w.walkLength, 6);
    }
    for (const w of walks.filter((x) => x.refuges.length === 0)) {
      const i = Array.from({ length: g.crosswalkCount }, (_, k) => k).find((k) => g.crosswalkSegment[k] === w.segmentId && g.crosswalkEnd[k] === (w.end === 'end' ? 1 : 0))!;
      expect(g.crosswalkLeg[i]).toBe(0);
      expect(g.crosswalkLength[i]).toBe(w.length);
    }
    // 步行网络里横道段数同样拆开
    expect(g.walk!.edgeKind.filter((k) => k === WALK_CROSSWALK).length).toBe(g.crosswalkCount);
  });

  it('主辅路组合断面：横穿它的横道按两串主辅分隔带和主幅中央分隔带拆成四段', () => {
    const c = compileScenarioFullJunctions('mainSideRoad');
    const { net, g, cache } = c;
    // 主辅路组合臂的横道两侧有两条主辅分隔带，主幅自己还有一条实体中央分隔带，三个方框、四段
    const multi = net
      .nodeIds()
      .flatMap((node) => cache.getCrosswalks(node))
      .filter((w) => w.refuges.length === 3);
    expect(multi.length).toBeGreaterThan(0);
    for (const w of multi) {
      const legs = Array.from({ length: g.crosswalkCount }, (_, i) => i).filter(
        (i) => g.crosswalkSegment[i] === w.segmentId && g.crosswalkEnd[i] === (w.end === 'end' ? 1 : 0),
      );
      expect(legs.map((i) => g.crosswalkLeg[i])).toEqual([1, 2, 3, 4]);
      expect(legs.reduce((sum, i) => sum + g.crosswalkLength[i]!, 0)).toBeCloseTo(w.length, 6);
      expect(Math.max(...legs.map((i) => g.crosswalkLength[i]!))).toBeCloseTo(w.walkLength, 6);
    }
  });
});
