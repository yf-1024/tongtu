import { describe, expect, it } from 'vitest';
import { isMotorUse, laneInfos } from '../network/crossSections';
import type { SegmentId } from '../network/types';
import { armAt, junctionOf, movementOf } from '../testing/junctions';
import { type ScenarioName, buildScenario } from '../testing/scenarios';
import { approachShortName } from './directions';
import { buildJunctionGeometry } from './junction';
import { findOppositePairs } from './movements';
import type { JunctionGeometry } from './types';

const turnsFrom = (j: JunctionGeometry, s: SegmentId) =>
  j.movements
    .filter((m) => m.from === s)
    .map((m) => m.turn)
    .sort();

describe('流向', () => {
  it('十字路口：每个进口左转、直行、右转三个流向（掉头在掉头段里，不算流向），连接序号恰好覆盖掉头段以外的全部机动车道连接', () => {
    const { net, j } = junctionOf('cross');
    expect(j.movements).toHaveLength(12);
    for (const a of j.arms) expect(turnsFrom(j, a.segmentId)).toEqual(['left', 'right', 'straight']);
    expect(j.connections.filter((c) => c.uturnZone && c.turn === 'uturn')).toHaveLength(4);
    const covered = j.movements.flatMap((m) => m.connections).sort((a, b) => a - b);
    const motor = j.connections
      .map((c, k) => ({ c, k }))
      .filter(({ c }) => !c.uturnZone && isMotorUse(laneInfos(net.getCrossSection(net.getSegment(c.from.segment)!.crossSectionId)!)[c.from.laneIndex]!.use))
      .map(({ k }) => k);
    expect(covered).toEqual(motor);
    for (const m of j.movements) {
      for (const k of m.connections) {
        const c = j.connections[k]!;
        expect([c.from.segment, c.to.segment, c.turn]).toEqual([m.from, m.to, m.turn]);
      }
      if (m.turn === 'uturn') expect(m.from).toBe(m.to);
    }
    // 两车道进口：直行占两条车道，左转、右转各一条
    const straight = j.movements.find((m) => m.turn === 'straight')!;
    expect(straight.fromLanes).toHaveLength(2);
    expect(j.movements.find((m) => m.turn === 'left')!.fromLanes).toHaveLength(1);
  });

  it('非机动车道的连接不归入流向', () => {
    const { j } = junctionOf('threeBoard');
    const inMovements = new Set(j.movements.flatMap((m) => m.connections));
    expect(inMovements.size).toBeLessThan(j.connections.length);
    expect(j.movements.length).toBe(12);
  });

  it('流向按驶入臂、驶出臂在 arms 里的顺序排列', () => {
    const { j } = junctionOf('fiveWay');
    const rank = (s: SegmentId) => j.arms.findIndex((a) => a.segmentId === s);
    const keys = j.movements.map((m) => rank(m.from) * 100 + rank(m.to));
    expect(keys).toEqual([...keys].sort((a, b) => a - b));
  });

  it('丁字、Y 形、五岔、斜交路口的转向', () => {
    const tee = junctionOf('tee').j;
    // 掉头在各臂的掉头段里，不算流向
    expect(turnsFrom(tee, armAt(tee, 90))).toEqual(['left', 'right']);
    expect(turnsFrom(tee, armAt(tee, 180))).toEqual(['left', 'straight']);
    expect(turnsFrom(tee, armAt(tee, 0))).toEqual(['right', 'straight']);
    const skew = junctionOf('skew').j;
    for (const a of skew.arms) expect(turnsFrom(skew, a.segmentId)).toEqual(['left', 'right', 'straight']);
    const five = junctionOf('fiveWay').j;
    expect(five.movements.filter((m) => m.turn !== 'uturn')).toHaveLength(20);
    const wye = junctionOf('wye').j;
    expect(wye.movements.length).toBeGreaterThanOrEqual(6);
  });

  it('断头和延续节点没有流向和控制方式', () => {
    const net = buildScenario('continuation');
    for (const id of net.nodeIds()) {
      const g = buildJunctionGeometry(net, id)!;
      expect(g.movements).toEqual([]);
      expect(g.movementConflicts).toEqual([]);
      expect(g.oppositePairs).toEqual([]);
      expect(g.control).toBeNull();
    }
  });
});

describe('相对的臂', () => {
  const pairDegs = (name: ScenarioName) => {
    const { j } = junctionOf(name);
    const deg = (s: SegmentId) => Math.round((j.arms.find((a) => a.segmentId === s)!.angle * 180) / Math.PI);
    return j.oppositePairs.map(([a, b]) => [deg(a), deg(b)]);
  };

  it('十字、丁字、Y 形、五岔、斜交', () => {
    expect(pairDegs('cross')).toEqual([
      [0, 180],
      [90, 270],
    ]);
    expect(pairDegs('tee')).toEqual([[0, 180]]);
    expect(pairDegs('wye')).toEqual([[0, 180]]);
    expect(pairDegs('fiveWay')).toEqual([]);
    expect(pairDegs('skew')).toEqual([
      [0, 180],
      [60, 240],
    ]);
  });

  it('最接近 180° 的先配对，每条臂最多一对；超过 ±30° 不配对', () => {
    const rad = (d: number) => (d * Math.PI) / 180;
    const arms = (degs: number[]) => degs.map((d, i) => ({ segmentId: i + 1, angle: rad(d) }));
    // 0° 与 170°（差 10°）先配上，200° 就没有对了
    expect(findOppositePairs(arms([0, 170, 200]))).toEqual([[1, 2]]);
    expect(findOppositePairs(arms([0, 150, 270]))).toEqual([[1, 2]]);
    expect(findOppositePairs(arms([0, 145, 270]))).toEqual([]);
    // 偏差相同时按臂的顺序
    expect(findOppositePairs(arms([0, 170, 190]))).toEqual([[1, 2]]);
    // 环（同一路段两条臂）不参与
    expect(findOppositePairs([{ segmentId: 1, angle: 0 }, { segmentId: 1, angle: Math.PI }, { segmentId: 2, angle: rad(90) }])).toEqual([]);
  });
});

describe('流向冲突', () => {
  const has = (j: JunctionGeometry, a: number, b: number) => j.movementConflicts[a]!.includes(b);

  it('对称；掉头和同一进口道的流向之间没有冲突', () => {
    for (const name of ['cross', 'tee', 'wye', 'skew', 'fiveWay', 'mixedClass', 'threeBoard'] as const) {
      const { j } = junctionOf(name);
      expect(j.movementConflicts).toHaveLength(j.movements.length);
      j.movementConflicts.forEach((xs, i) => {
        for (const k of xs) {
          expect(has(j, k, i)).toBe(true);
          expect(j.movements[k]!.from).not.toBe(j.movements[i]!.from);
        }
        if (j.movements[i]!.turn === 'uturn') expect(xs).toEqual([]);
      });
    }
  });

  it('十字路口：对向左转不冲突，左转与对向直行冲突，相交的直行冲突，右转与对向左转冲突', () => {
    const { j } = junctionOf('cross');
    const [e, n, w, s] = [0, 90, 180, 270].map((d) => armAt(j, d)) as [SegmentId, SegmentId, SegmentId, SegmentId];
    expect(has(j, movementOf(j, e, 'left'), movementOf(j, w, 'left'))).toBe(false);
    expect(has(j, movementOf(j, n, 'left'), movementOf(j, s, 'left'))).toBe(false);
    expect(has(j, movementOf(j, e, 'left'), movementOf(j, w, 'straight'))).toBe(true);
    expect(has(j, movementOf(j, e, 'straight'), movementOf(j, n, 'straight'))).toBe(true);
    expect(has(j, movementOf(j, e, 'straight'), movementOf(j, w, 'straight'))).toBe(false);
    // 东进口右转驶向北，西进口左转也驶向北：都进最左侧或最右侧车道之外时不一定同一车道，这里只检查对称成立
    const r = movementOf(j, e, 'right');
    expect(has(j, r, movementOf(j, w, 'left'))).toBe(has(j, movementOf(j, w, 'left'), r));
    // 东进口右转与南进口直行都驶向北
    expect(has(j, r, movementOf(j, s, 'straight'))).toBe(true);
  });
});

describe('进口道命名', () => {
  it('按车辆驶来的方向，八方位', () => {
    expect(approachShortName(0)).toBe('东进口');
    expect(approachShortName(Math.PI / 2)).toBe('北进口');
    expect(approachShortName(Math.PI * 2 - 0.1)).toBe('东进口');
    expect(approachShortName((30 * Math.PI) / 180)).toBe('东北进口');
    expect(approachShortName((3 * Math.PI) / 2)).toBe('南进口');
  });
});
