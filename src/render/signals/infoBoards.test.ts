import { describe, expect, it } from 'vitest';
import { cloneNode } from '../../core/commands/Changeset';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { signalTemplate } from '../../core/geometry/junctionControl';
import { type SignalState, straightZoneBoardLit } from '../../core/geometry/signalState';
import type { RoadNode, SignalPlan } from '../../core/network/types';
import { armAt, junctionFrom } from '../../core/testing/junctions';
import { hasStraightZone, infoBoardPlacements } from './infoBoards';
import { headFootprint, signalHeadPlacements } from './signalHeads';

// 直行待行区的可变信息牌（docs/modules/junction-signs.md"信号灯和直行待行区信息牌"）：位置和亮灭。

function bigCross(zones: (j: ReturnType<typeof junctionFrom>['j']) => number[]) {
  const { net, j: j0 } = junctionFrom([
    [-150, 0, 150, 0, 'arterial-4board-8'],
    [0, -150, 0, 150, 'arterial-4board-8'],
  ]);
  const plan: SignalPlan = { ...signalTemplate('fourPhase', j0)!, straightWaitingZones: zones(j0) };
  const before = cloneNode(net.getNode(j0.nodeId)! as RoadNode);
  const after = cloneNode(before);
  after.control = { kind: 'signal', plan };
  net.applyChangeset({ nodes: { added: [], removed: [], modified: [{ before, after }] }, segments: { added: [], removed: [], modified: [] } }, 'forward');
  const geo = new GeometryCache(net);
  const j = geo.getJunction(j0.nodeId)!;
  const segmentOf = (id: number) => geo.getSegment(id);
  return { j, plan, segmentOf, heads: signalHeadPlacements(j, plan, segmentOf) };
}

describe('直行待行区的信息牌', () => {
  it('每个画出了直行待行区的进口一块，挂在出口一侧的灯杆上，牌面对着驶来的车', () => {
    const { j, heads, segmentOf } = bigCross((j) => [armAt(j, 0), armAt(j, 180)]);
    const boards = infoBoardPlacements(j, heads, segmentOf);
    expect(boards.map((b) => b.approach).sort()).toEqual([armAt(j, 0), armAt(j, 180)].sort());
    for (const b of boards) {
      expect(hasStraightZone(j, b.approach)).toBe(true);
      const arm = j.arms.find((a) => a.segmentId === b.approach)!;
      // 牌面朝向是进口道离开路口的方向（对着驶来的车）
      expect(Math.cos(b.heading - Math.atan2(arm.direction.y, arm.direction.x))).toBeCloseTo(1, 9);
      // 十字路口出口一侧有这个进口道的主灯杆：挂在它上面
      expect(b.same).not.toBeNull();
      expect(b.same!.approach).toBe(b.approach);
      // 在路口的另一侧（出口一侧）：杆底离进口道端口比离对面远
      const toPort = Math.hypot(b.base.x - arm.portCenter.x, b.base.y - arm.portCenter.y);
      expect(toPort).toBeGreaterThan(20);
      expect(headFootprint(b.same!, b.same!.groups.length).length).toBe(4);
    }
    // 没有直行待行区的进口没有信息牌
    const none = bigCross(() => []);
    expect(infoBoardPlacements(none.j, none.heads, none.segmentOf)).toEqual([]);
  });

  it('亮灭：直行第一次亮绿灯的前一个相位（横向左转）绿灯时亮，黄灯、全红和其他相位暗', () => {
    const { j, plan } = bigCross((j) => [armAt(j, 0)]);
    const e = armAt(j, 0);
    const n = plan.phases.length;
    const first = plan.phases.findIndex((p) => p.movements.some((m) => m.from === e && j.movements.find((x) => x.from === m.from && x.to === m.to)!.turn === 'straight'));
    const prev = (first - 1 + n) % n;
    for (let phase = 0; phase < n; phase++) {
      for (const stage of ['green', 'yellow', 'allRed'] as const) {
        const state: SignalState = { phase, stage, elapsed: 0 };
        expect(straightZoneBoardLit(j.movements, plan, state, e)).toBe(phase === prev && stage === 'green');
      }
    }
    // 横向左转相位的流向都是别的进口的左转
    expect(plan.phases[prev]!.movements.every((m) => m.from !== e)).toBe(true);
  });
});
