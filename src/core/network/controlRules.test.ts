import { describe, expect, it } from 'vitest';
import { isJunctionNode } from '../snapping/roadWalk';
import { junctionOf, onlyJunction } from '../testing/junctions';
import { planSetApproachSign, planSetJunctionControl } from './controlOperations';
import { junctionSettingsProblems } from './controlRules';
import { planSetLaneLinks } from './laneOperations';
import { buildNet, divergeNet, mergeNet } from './rampTesting';
import { type RoadNetwork } from './RoadNetwork';
import type { RoadNode } from './types';
import { tangentControlPoint } from './view';
import { validateNetwork } from './validate';

// "是不是路口"一律按 isIntersection 判断：分合流点、分幅点虽有 3 条臂，也不能设信号、让行标志、车道连接覆盖。

/** 双向路 1 在节点 2 分成两幅：驶出幅 2（南）、驶入幅 3（北）。 */
function splitNet(): RoadNetwork {
  const N = { x: 300, y: 0 };
  return buildNet({ 1: { x: 0, y: 0 }, 2: N, 3: { x: 700, y: -8 }, 4: { x: 700, y: 8 } }, [
    { id: 1, from: 1, to: 2, cs: 'expressway-6' },
    { id: 2, from: 2, to: 3, c1: tangentControlPoint(N, { x: 1, y: 0 }, 8, 100, 'start'), c2: { x: 550, y: -8 }, startShift: 8 },
    { id: 3, from: 4, to: 2, c1: { x: 550, y: 8 }, c2: tangentControlPoint(N, { x: -1, y: 0 }, 8, 100, 'end'), endShift: 8 },
  ]);
}

const cases: [string, () => RoadNetwork, number, number][] = [
  // [名称, 路网, 节点, 有驶入机动车道的臂]
  ['分流点', () => divergeNet(), 3, 2],
  ['合流点', () => mergeNet(), 2, 1],
  ['分幅点', splitNet, 2, 1],
];

describe('分合流点、分幅点不是路口', () => {
  for (const [name, build, nid, approach] of cases) {
    it(`${name}：不能设信号、让行标志、车道连接覆盖`, () => {
      const net = build();
      expect(net.getNode(nid)!.segments.length).toBe(3);
      const notJunction = /不是路口/;
      for (const problems of [
        junctionSettingsProblems(net, nid, { kind: 'signal' }),
        junctionSettingsProblems(net, nid, { kind: 'unsignalized', signs: [{ approach, sign: 'yield' }] }),
      ]) {
        expect(problems.length).toBe(1);
        expect(problems[0]).toMatch(notJunction);
      }
      for (const r of [
        planSetJunctionControl(net, nid, { kind: 'signal' }),
        planSetApproachSign(net, nid, approach, 'stop'),
        planSetLaneLinks(net, nid, []),
      ]) {
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.errors.join('；')).toMatch(notJunction);
      }
      // 存档里带着控制方式的分合流点：校验报错
      const withControl = build();
      const before = structuredClone(withControl.getNode(nid)!) as RoadNode;
      withControl.applyChangeset(
        {
          nodes: { added: [], removed: [], modified: [{ before, after: { ...before, control: { kind: 'signal' } } }] },
          segments: { added: [], removed: [], modified: [] },
        },
        'forward',
      );
      expect(validateNetwork(withControl).some((e) => e.includes(`节点 ${nid} 不是路口`))).toBe(true);
      // 吸附的"距相邻路口"和路口对位不认它；测试工具的 onlyJunction 也不认
      expect(isJunctionNode(net, nid)).toBe(false);
      expect(() => onlyJunction(net)).toThrow('路口数 0');
    });
  }

  it('普通十字路口照常可以设让行标志，吸附认它是路口', () => {
    const { net, j } = junctionOf('cross');
    const approach = j.arms[0]!.segmentId;
    expect(junctionSettingsProblems(net, j.nodeId, { kind: 'unsignalized', signs: [{ approach, sign: 'yield' }] })).toEqual([]);
    expect(isJunctionNode(net, j.nodeId)).toBe(true);
  });
});
