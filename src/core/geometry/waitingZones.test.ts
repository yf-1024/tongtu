import { describe, expect, it } from 'vitest';
import type { SignalPlan } from '../network/types';
import { WAITING_ZONE_CLEARANCE } from './constants';
import { polyline3 } from './frames';
import type { JunctionMovement, LaneConnection } from './types';
import { placeWaitingZones, waitingZoneStops } from './waitingZones';

// 左转待转区里同一条车道的左转连接（主连接和额外落点）共用一个等待点（waitingZones.ts 的 waitingZoneStops）。
// 用直线路径搭的最小路口：进口 1 的左转驶向 2，前一个相位是进口 1、3 的直行；进口 3 的直行路径横穿左转路径。

const line = (x0: number, y0: number, x1: number, y1: number) => polyline3([{ x: x0, y: y0, z: 0 }, { x: x1, y: y1, z: 0 }]);
const conn = (from: number, to: number, toLane: number, turn: LaneConnection['turn'], path: LaneConnection['path'], alternate = false): LaneConnection => ({
  from: { segment: from, laneIndex: 0 },
  to: { segment: to, laneIndex: toLane },
  turn,
  path,
  ...(alternate ? { alternate: true as const } : {}),
});

/**
 * 主连接沿 x = 0 在 y = 34 处被横穿；第二条连接沿 x = 2，在 altCross 处被横穿（null 为不相交）。
 * 第二条连接默认是额外落点，primary 为真时是同一条车道的另一条主连接（玩家把一条车道连到同一出口的两条车道）。
 */
function junction(altCross: number | null, primary = false) {
  const connections: LaneConnection[] = [
    conn(1, 2, 0, 'left', line(0, 0, 0, 40)),
    conn(1, 2, 1, 'left', line(2, 0, 2, 40), !primary),
    conn(1, 3, 0, 'straight', line(-3, 0, -3, 40)),
    conn(3, 1, 0, 'straight', line(-1, 34, 1, 34)),
    ...(altCross === null ? [] : [conn(3, 1, 1, 'straight', line(1.5, altCross, 2.5, altCross))]),
  ];
  const m = (from: number, to: number, turn: JunctionMovement['turn'], ks: number[]): JunctionMovement => ({ from, to, turn, connections: ks, fromLanes: [0] });
  const movements = [m(1, 2, 'left', [0, 1]), m(1, 3, 'straight', [2]), m(3, 1, 'straight', altCross === null ? [3] : [3, 4])];
  const arms = [
    { segmentId: 1, angle: -Math.PI / 2 },
    { segmentId: 2, angle: Math.PI },
    { segmentId: 3, angle: Math.PI / 2 },
  ];
  const plan: SignalPlan = {
    phases: [
      { movements: [{ from: 1, to: 3 }, { from: 3, to: 1 }], green: 20 },
      { movements: [{ from: 1, to: 2 }], green: 15 },
    ],
    offset: 0,
    waitingZones: [1],
  };
  return { j: { arms, movements, connections }, plan };
}

describe('左转待转区的共用等待点', () => {
  it('额外落点先被横穿时，主连接和额外落点都停在较早的那一处', () => {
    const { j, plan } = junction(20);
    const stops = waitingZoneStops(j, plan, 1);
    expect(stops.get(0)).toBeCloseTo(20 - WAITING_ZONE_CLEARANCE);
    expect(stops.get(1)).toBeCloseTo(20 - WAITING_ZONE_CLEARANCE);
  });

  it('额外落点不被横穿时，用主连接的等待点', () => {
    const { j, plan } = junction(null);
    const stops = waitingZoneStops(j, plan, 1);
    expect(stops.get(0)).toBeCloseTo(34 - WAITING_ZONE_CLEARANCE);
    expect(stops.get(1)).toBeCloseTo(34 - WAITING_ZONE_CLEARANCE);
  });

  it('额外落点自己的待转区不到最短长度时不含它，主连接的待转区照常', () => {
    const { j, plan } = junction(6);
    const stops = waitingZoneStops(j, plan, 1);
    expect(stops.get(0)).toBeCloseTo(34 - WAITING_ZONE_CLEARANCE);
    expect(stops.has(1)).toBe(false);
    // 设了待转区时这条额外落点去掉（待转区优先），主连接带上等待点
    const movementsOf = (cs: readonly LaneConnection[]) =>
      j.movements.map((m) => ({ ...m, connections: cs.flatMap((c, k) => (c.from.segment === m.from && c.to.segment === m.to ? [k] : [])) }));
    const placed = placeWaitingZones(j.connections, movementsOf, j, plan);
    expect(placed.connections.some((c) => c.alternate)).toBe(false);
    expect(placed.connections[0]!.waitStop).toBeCloseTo(34 - WAITING_ZONE_CLEARANCE);
  });

  it('同一条车道的两条主连接也共用等待点：取较早的一处', () => {
    const { j, plan } = junction(20, true);
    const stops = waitingZoneStops(j, plan, 1);
    expect(stops.get(0)).toBeCloseTo(20 - WAITING_ZONE_CLEARANCE);
    expect(stops.get(1)).toBeCloseTo(20 - WAITING_ZONE_CLEARANCE);
  });

  it('同一条车道的主连接自己的待转区不到最短长度时只不含它，另一条主连接的待转区照常', () => {
    const { j, plan } = junction(6, true);
    const stops = waitingZoneStops(j, plan, 1);
    expect(stops.get(0)).toBeCloseTo(34 - WAITING_ZONE_CLEARANCE);
    expect(stops.has(1)).toBe(false);
  });
});
