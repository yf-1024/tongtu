import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../network/RoadNetwork';
import { validateNetwork } from '../network/validate';
import { SCENARIOS, type ScenarioName, buildScenario } from '../testing/scenarios';
import { ACCEPT, scenarioInTier } from '../testing/tier';
import { GeometryCache } from './GeometryCache';
import { checkGeometryInvariants } from './invariants';

// 从 geometry.test.ts 分出来，与其余几何测试并行；示例城市、双层道路只在验收档跑（src/core/testing/tier.ts）。

const names = Object.keys(SCENARIOS) as ScenarioName[];

describe('几何不变量（A9 场景）', () => {
  for (const name of names) {
    it.runIf(scenarioInTier(name))(`${name}：路网合法、几何不变量全部满足`, () => {
      const net = buildScenario(name);
      expect(validateNetwork(net)).toEqual([]);
      const cache = new GeometryCache(net);
      expect(checkGeometryInvariants(net, cache)).toEqual([]);
    });

    // 建网和几何都是确定的，"增量与全量相同"已覆盖大部分；日常档只留一个路口、一个双幅快速路场景
    it.runIf(ACCEPT ? scenarioInTier(name) : name === 'cross' || name === 'dualExpressway')(`${name}：同样的输入两次计算结果完全相同`, () => {
      const a = buildScenario(name);
      const b = buildScenario(name);
      expect(JSON.stringify(a.toJSON())).toBe(JSON.stringify(b.toJSON()));
      const ca = new GeometryCache(a);
      const cb = new GeometryCache(b);
      const dump = (net: RoadNetwork, c: GeometryCache) =>
        JSON.stringify({
          s: net.segmentIds().map((id) => c.getSegment(id)),
          n: net.nodeIds().map((id) => c.getJunction(id)),
        });
      expect(dump(a, ca)).toBe(dump(b, cb));
    });

    it.runIf(scenarioInTier(name))(`${name}：边修路边增量更新的缓存与全量重算完全相同`, () => {
      const net = new RoadNetwork();
      const cache = new GeometryCache(net);
      SCENARIOS[name](net);
      const fresh = new GeometryCache(net);
      for (const id of net.segmentIds()) expect(cache.getSegment(id)).toEqual(fresh.getSegment(id));
      for (const id of net.nodeIds()) expect(cache.getJunction(id)).toEqual(fresh.getJunction(id));
      expect(cache.segmentIds()).toEqual(net.segmentIds());
      expect(cache.nodeIds()).toEqual(net.nodeIds());
    });
  }
});
